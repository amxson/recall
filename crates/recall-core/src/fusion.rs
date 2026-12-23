use std::cmp::Ordering;
use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::bm25::{ChunkId, RankedHit};

pub const DEFAULT_RRF_K: f32 = 60.0;

/// Share of the hybrid score that comes from BM25. The rest comes from vector similarity.
pub const DEFAULT_KEYWORD_WEIGHT: f32 = 0.5;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct FusedHit {
    pub chunk_id: ChunkId,
    pub score: f32,
    pub bm25_rank: Option<usize>,
    pub bm25_score: Option<f32>,
    pub vector_rank: Option<usize>,
    pub vector_score: Option<f32>,
}

/// Combines keyword and semantic ranked lists via Reciprocal Rank Fusion:
/// `score(d) = sum(1 / (k + rank_i(d)))`, where ranks are 1-indexed.
pub fn reciprocal_rank_fusion(
    bm25_hits: &[RankedHit],
    vector_hits: &[RankedHit],
    k: f32,
    top_k: usize,
) -> Vec<FusedHit> {
    if top_k == 0 {
        return Vec::new();
    }
    let k = if k.is_finite() && k > 0.0 {
        k
    } else {
        DEFAULT_RRF_K
    };

    let mut merged: HashMap<ChunkId, FusedHit> = HashMap::new();

    for (idx, hit) in bm25_hits.iter().enumerate() {
        let rank = idx + 1;
        let contrib = 1.0 / (k + rank as f32);
        let entry = merged
            .entry(hit.chunk_id)
            .or_insert(empty_hit(hit.chunk_id));
        entry.score += contrib;
        entry.bm25_rank = Some(rank);
        entry.bm25_score = Some(hit.score);
    }

    for (idx, hit) in vector_hits.iter().enumerate() {
        let rank = idx + 1;
        let contrib = 1.0 / (k + rank as f32);
        let entry = merged
            .entry(hit.chunk_id)
            .or_insert(empty_hit(hit.chunk_id));
        entry.score += contrib;
        entry.vector_rank = Some(rank);
        entry.vector_score = Some(hit.score);
    }

    sort_and_truncate(merged, top_k)
}

/// Combines keyword and semantic lists by weighted score instead of rank:
/// `score(d) = w * bm25(d) / max_bm25 + (1 - w) * (cos(d) - min_cos) / (max_cos - min_cos)`.
///
/// Rank fusion throws away how far ahead a match is, so a passage that sits mid-list in both
/// retrievers can overtake a clear winner in one of them. Cosine scores from sentence embeddings
/// bunch together, so they are stretched over the range of the candidate list. BM25 already
/// starts at zero and only needs its maximum. Both lists must be sorted best first.
pub fn weighted_score_fusion(
    bm25_hits: &[RankedHit],
    vector_hits: &[RankedHit],
    keyword_weight: f32,
    top_k: usize,
) -> Vec<FusedHit> {
    if top_k == 0 {
        return Vec::new();
    }
    let weight = if keyword_weight.is_finite() {
        keyword_weight.clamp(0.0, 1.0)
    } else {
        DEFAULT_KEYWORD_WEIGHT
    };

    let mut merged: HashMap<ChunkId, FusedHit> = HashMap::new();

    let bm25_max = bm25_hits.first().map_or(0.0, |hit| hit.score);
    for (idx, hit) in bm25_hits.iter().enumerate() {
        let normalized = if bm25_max > 0.0 {
            hit.score / bm25_max
        } else {
            0.0
        };
        let entry = merged
            .entry(hit.chunk_id)
            .or_insert(empty_hit(hit.chunk_id));
        entry.score += weight * normalized;
        entry.bm25_rank = Some(idx + 1);
        entry.bm25_score = Some(hit.score);
    }

    let vector_max = vector_hits.first().map_or(0.0, |hit| hit.score);
    let vector_min = vector_hits.last().map_or(0.0, |hit| hit.score);
    let vector_range = vector_max - vector_min;
    for (idx, hit) in vector_hits.iter().enumerate() {
        // A single candidate, or several tied ones, has no range to stretch over
        let normalized = if vector_range > f32::EPSILON {
            (hit.score - vector_min) / vector_range
        } else {
            1.0
        };
        let entry = merged
            .entry(hit.chunk_id)
            .or_insert(empty_hit(hit.chunk_id));
        entry.score += (1.0 - weight) * normalized;
        entry.vector_rank = Some(idx + 1);
        entry.vector_score = Some(hit.score);
    }

    sort_and_truncate(merged, top_k)
}

fn empty_hit(chunk_id: ChunkId) -> FusedHit {
    FusedHit {
        chunk_id,
        score: 0.0,
        bm25_rank: None,
        bm25_score: None,
        vector_rank: None,
        vector_score: None,
    }
}

fn sort_and_truncate(merged: HashMap<ChunkId, FusedHit>, top_k: usize) -> Vec<FusedHit> {
    let mut results: Vec<FusedHit> = merged.into_values().collect();
    results.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(Ordering::Equal)
            .then_with(|| a.chunk_id.cmp(&b.chunk_id))
    });
    results.truncate(top_k);
    results
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hits(pairs: &[(ChunkId, f32)]) -> Vec<RankedHit> {
        pairs
            .iter()
            .map(|&(chunk_id, score)| RankedHit { chunk_id, score })
            .collect()
    }

    #[test]
    fn score_fusion_keeps_a_clear_winner_that_rank_fusion_loses() {
        // Chunk 1 is far ahead on keywords, chunk 2 is second in both lists.
        let bm25 = hits(&[(1, 12.0), (2, 4.0), (3, 3.9)]);
        let vector = hits(&[(4, 0.52), (2, 0.40), (5, 0.38), (1, 0.37), (6, 0.20)]);

        let by_rank = reciprocal_rank_fusion(&bm25, &vector, DEFAULT_RRF_K, 6);
        assert_eq!(by_rank[0].chunk_id, 2);

        let by_score = weighted_score_fusion(&bm25, &vector, DEFAULT_KEYWORD_WEIGHT, 6);
        assert_eq!(by_score[0].chunk_id, 1);
        let expected = 0.5 + 0.5 * (0.37 - 0.20) / (0.52 - 0.20);
        assert!((by_score[0].score - expected).abs() < 1e-5);
        assert_eq!(by_score[0].bm25_rank, Some(1));
        assert_eq!(by_score[0].vector_rank, Some(4));
    }

    #[test]
    fn score_fusion_handles_missing_and_single_candidate_lists() {
        assert!(weighted_score_fusion(&[], &[], 0.5, 5).is_empty());
        assert!(weighted_score_fusion(&hits(&[(1, 2.0)]), &[], 0.5, 0).is_empty());

        let only_vector = weighted_score_fusion(&[], &hits(&[(9, 0.3)]), 0.5, 5);
        assert_eq!(only_vector.len(), 1);
        assert!((only_vector[0].score - 0.5).abs() < 1e-6);

        let only_bm25 = weighted_score_fusion(&hits(&[(7, 3.0), (8, 1.5)]), &[], 0.5, 5);
        assert_eq!(only_bm25[0].chunk_id, 7);
        assert!((only_bm25[1].score - 0.25).abs() < 1e-6);
    }

    #[test]
    fn score_fusion_weight_extremes_follow_one_retriever() {
        let bm25 = hits(&[(1, 5.0), (2, 1.0)]);
        let vector = hits(&[(2, 0.9), (1, 0.1)]);
        assert_eq!(weighted_score_fusion(&bm25, &vector, 1.0, 2)[0].chunk_id, 1);
        assert_eq!(weighted_score_fusion(&bm25, &vector, 0.0, 2)[0].chunk_id, 2);
        // An unusable weight falls back to the default instead of poisoning every score
        let fallback = weighted_score_fusion(&bm25, &vector, f32::NAN, 2);
        assert!(fallback.iter().all(|hit| hit.score.is_finite()));
    }

    #[test]
    fn boosts_chunks_present_in_both_lists() {
        let bm25 = vec![
            RankedHit {
                chunk_id: 1,
                score: 9.5,
            },
            RankedHit {
                chunk_id: 2,
                score: 6.1,
            },
            RankedHit {
                chunk_id: 3,
                score: 4.0,
            },
        ];
        let vector = vec![
            RankedHit {
                chunk_id: 4,
                score: 0.91,
            },
            RankedHit {
                chunk_id: 2,
                score: 0.87,
            },
            RankedHit {
                chunk_id: 5,
                score: 0.72,
            },
        ];

        let fused = reciprocal_rank_fusion(&bm25, &vector, DEFAULT_RRF_K, 5);
        assert_eq!(fused[0].chunk_id, 2);
        assert_eq!(fused[0].bm25_rank, Some(2));
        assert_eq!(fused[0].vector_rank, Some(2));
        let expected = 2.0 / (DEFAULT_RRF_K + 2.0);
        assert!((fused[0].score - expected).abs() < 1e-6);
    }

    #[test]
    fn works_when_one_retriever_returns_empty() {
        let vector = vec![
            RankedHit {
                chunk_id: 9,
                score: 0.82,
            },
            RankedHit {
                chunk_id: 3,
                score: 0.71,
            },
        ];
        let fused = reciprocal_rank_fusion(&[], &vector, DEFAULT_RRF_K, 2);
        assert_eq!(fused.len(), 2);
        assert_eq!(fused[0].chunk_id, 9);
        assert!(fused[0].bm25_rank.is_none());
        assert_eq!(fused[0].vector_rank, Some(1));
    }
}
