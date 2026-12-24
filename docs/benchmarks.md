# Retrieval & Latency Benchmarks

The numbers below use the original 50 queries, which were written and committed (`eval/queries.jsonl`) **before** the benchmark harness existed. The way hybrid search combines scores was later chosen on a separate [tuning set](../eval/queries.tuning.jsonl), and the 50 queries served as a regression check.

The harder test is 40 question titles from GitHub Discussions. Hybrid scores lower there and does not beat BM25 with fixed or heading chunks. See [Held-out questions](../README.md#held-out-questions) and the raw output for the [held-out](../eval/results/benchmark_results.heldout.json) and [tuning](../eval/results/benchmark_results.tuning.json) sets.

## Test Environment & Corpus

- **Corpus:** `fastapi/fastapi` `docs/en/docs/tutorial/*.md`, pinned at `v0.165.0` (`05e6df7e906c3decba377c37548019973f40bf15`) — **40 pages, 32,824 words**
- **Queries:** 50 queries (`13` exact, `15` conceptual, `12` mixed, `10` hard) in [eval/queries.jsonl](../eval/queries.jsonl)
- **Embedding model:** `Xenova/all-MiniLM-L6-v2` (384-dim, quantized `q8` ONNX, mean pooling + L2 norm)
- **Search engine:** Compiled Rust `recall-wasm` (`Okapi BM25 k1=1.5, b=0.75`, brute-force L2 cosine). Hybrid is weighted score fusion with equal weights. RRF (`k=60`) is a baseline.
- **Host machine:** Linux x64, Intel Xeon @ 2.10GHz, Node v22.24.0
- **Scoring protocol:** Max-P passage-to-document ranking (first/highest-scoring passage per `doc_id` determines document rank for `R@1`, `R@5`, `MRR@10`, `NDCG@10`). Raw machine-generated output is checked in at [eval/results/benchmark_results.json](../eval/results/benchmark_results.json).

Reproduce locally:

```bash
python eval/fetch_corpus.py
node eval/run_benchmark.mjs
```

---

## Retrieval Accuracy & WASM Query Latency (All 12 Configurations)

*Latency measures `recall-wasm` index search only (3 passes × 50 queries after 5 warmup queries; excludes the ~10.7 ms single-query MiniLM embedding step measured in [docs/embedding-spike.md](embedding-spike.md)).*

| Method | Chunker (chunks) | R@1 | R@5 | MRR@10 | NDCG@10 | p50 (ms) | p95 (ms) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| BM25 | Fixed, 140w / 25w overlap (298) | 82.0% | 100.0% | 0.903 | 0.928 | 0.150 | 0.228 |
| Vector | Fixed, 140w / 25w overlap (298) | 90.0% | 100.0% | 0.945 | 0.959 | 0.236 | 0.278 |
| RRF | Fixed, 140w / 25w overlap (298) | 92.0% | 100.0% | 0.960 | 0.971 | 0.295 | 0.346 |
| **Hybrid** | Fixed, 140w / 25w overlap (298) | 98.0% | 100.0% | 0.990 | 0.993 | 0.293 | 0.367 |
| BM25 | Heading-aware, max 180w (430) | 82.0% | 100.0% | 0.892 | 0.919 | 0.126 | 0.158 |
| Vector | Heading-aware, max 180w (430) | 82.0% | 98.0% | 0.895 | 0.921 | 0.276 | 0.309 |
| RRF | Heading-aware, max 180w (430) | 84.0% | 100.0% | 0.920 | 0.941 | 0.338 | 0.377 |
| **Hybrid** | Heading-aware, max 180w (430) | 94.0% | 100.0% | 0.970 | 0.978 | 0.334 | 0.366 |
| BM25 | Sentence window, 4s / 1s (690) | 84.0% | 100.0% | 0.902 | 0.927 | 0.146 | 0.194 |
| Vector | Sentence window, 4s / 1s (690) | 80.0% | 98.0% | 0.883 | 0.908 | 0.382 | 0.426 |
| RRF | Sentence window, 4s / 1s (690) | 84.0% | 100.0% | 0.910 | 0.933 | 0.450 | 0.497 |
| **Hybrid** | Sentence window, 4s / 1s (690) | 90.0% | 100.0% | 0.947 | 0.961 | 0.459 | 0.536 |

### Per-Category MRR@10 Breakdown

| Configuration | Exact (n=13) | Conceptual (n=15) | Mixed (n=12) | Hard (n=10) |
| --- | ---: | ---: | ---: | ---: |
| Fixed, BM25 | 0.962 | 0.889 | 0.944 | 0.800 |
| Fixed, Vector | 0.962 | 0.917 | 0.958 | 0.950 |
| Fixed, RRF | 0.962 | 0.967 | 0.958 | 0.950 |
| Fixed, **Hybrid** | 1.000 | 1.000 | 1.000 | 0.950 |
| Heading, BM25 | 0.942 | 0.839 | 0.958 | 0.825 |
| Heading, Vector | 0.962 | 0.783 | 0.958 | 0.900 |
| Heading, RRF | 1.000 | 0.800 | 0.958 | 0.950 |
| Heading, **Hybrid** | 1.000 | 0.933 | 1.000 | 0.950 |

---

## Key Findings

### 1. Combining scores beats combining ranks
On this set, hybrid is ahead of BM25, vector and RRF with every chunker. With heading chunks it beats BM25 on **7** queries, ties **43** and loses **0**, and the counts against vector are the same. That does not carry over to the held-out set, where hybrid beats BM25 on 8 questions, loses on 6 and has the lower MRR (`0.795` vs `0.823`).

### 2. Titles help every retriever, but not every query
Putting the page title into each passage raised MRR for BM25 and vector on the held-out set with every chunker. It can also hurt: titles like "Request Body" and "First Steps" share words with many questions.

### 3. Fixed-size chunks still rank slightly better
Fixed chunks (298) reach `0.990` MRR, heading-aware (430) `0.970` and sentence windows (690) `0.947`. FastAPI pages have many one or two sentence sections, and short passages give MiniLM less to work with. The extension keeps heading chunks because they produce cleaner section names and jump-back anchors.

---

## Failure Analysis

Ranks are for heading chunks.

### Where BM25 beat vector
- **`q01`:** `"jsonable_encoder convert pydantic model to json compatible dict"`. BM25 finds `encoder` first through the exact name. Vector puts `first-steps` first and `encoder` second. Hybrid ranks it first.
- **`q21`:** `"run app directly from python script to hit breakpoints in editor"`. BM25 finds `debugging` through the rare word `breakpoints`. Vector has it fourth and RRF second. Hybrid ranks it first.
- **`q25`:** `"mark an older api route as deprecated in generated documentation"`. BM25 finds `path-operation-configuration` through `deprecated`. Vector drops it to sixth and RRF to second. Hybrid ranks it first.

### Where vector beat BM25
- **`q23`:** `"send newline delimited json objects incrementally as they are generated"`. It never says "JSON Lines". BM25 has `stream-json-lines` fourth, vector and hybrid first.
- **`q43`:** `"parameter ordering trick in python when non-default path param follows default query param"`. BM25 has `path-params-numeric-validations` fourth, vector and hybrid first.
- **`q17`:** `"intercept every incoming request and outgoing response globally to time it"`. It never says "middleware". BM25 puts `cors` first, vector and hybrid put `middleware` first.

### Where hybrid still misses first place
- **`q26`:** `"show realistic sample payload values inside swagger interactive docs"`. `first-steps` wins because it talks about the interactive docs at length. `schema-extra-example` is second.
- **`q20`** and **`q49`** are also second, behind `request-files` and `first-steps`. Neither BM25 nor vector puts either page first.

---

## Native Rust Microbenchmarks (`criterion`)

Measured with `cargo bench -p recall-core --bench search_bench` (release LTO build, 384-dim L2-normalized vectors, same host) to verify how brute-force contiguous cosine scales up to personal reading limits:

| Passages | BM25 | Brute-Force Cosine (384d) | Hybrid |
| ---: | ---: | ---: | ---: |
| 500 | 49 µs | 131 µs | 197 µs |
| 2,000 | 169 µs | 569 µs | 797 µs |
| 5,000 | 394 µs | 1.55 ms | 2.02 ms |

Even at 5,000 indexed passages (~500 saved documentation pages), exact brute-force cosine, BM25 and fusion finish in about `2 ms` natively, with deterministic results and O(1) swap-remove deletions. An approximate index such as HNSW is not needed at this size.

## Benchmark Limitations

- **Corpus size (40 pages):** High `R@5` (`98%–100%`) reflects a focused 40-page single-framework corpus; `R@1` and `MRR@10` are the discriminating signals here. A larger multi-domain corpus of 500+ saved web pages will produce harder false positives and lower absolute recall.
- **Document-level labels:** Queries are scored at the document (`doc_id`) level rather than exact character-span level, though jump-back anchors are inspected qualitatively.
- **Zero-cost single-model baseline:** Only `Xenova/all-MiniLM-L6-v2` (`q8`) was benchmarked because larger 768-dim models exceed comfortable browser download/RAM budgets for an MV3 extension.
