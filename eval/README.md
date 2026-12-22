# Recall Evaluation Protocol

This directory holds the frozen corpus definition, hand-written evaluation queries, and benchmark scripts used to measure keyword (BM25), semantic (vector cosine), and hybrid (RRF) retrieval across chunking strategies.

## Frozen Corpus

- **Source:** `fastapi/fastapi` (`docs/en/docs/tutorial/*.md`)
- **Pinned release:** `v0.165.0` (`05e6df7e906c3decba377c37548019973f40bf15`)
- **Size:** 40 tutorial documentation pages

Reproduce the local corpus snapshot at any time:

```bash
python eval/fetch_corpus.py
```

The script strips MkDocs include directives and admonition fences, saves cleaned Markdown under `eval/corpus/`, and verifies/writes SHA-256 digests in `eval/corpus_manifest.json`.

## Query Authoring Rules

All evaluation queries in `eval/queries.jsonl` must be authored **before** tuning tokenizer settings, chunking parameters, or fusion weights:

1. Aim for 40–60 realistic "search from memory" queries across 4 categories:
   - `exact`: specific class/parameter/header names (`HTTPException`, `BackgroundTasks`, `jsonable_encoder`)
   - `conceptual`: paraphrased questions without exact API keywords (*"run cleanup work after returning the response"*)
   - `mixed`: partial API term + behavioral memory (*"CORS allow credentials wildcard issue"*)
   - `hard`: subtle edge cases or topics split across multiple pages
2. Each query specifies `expected_docs` (one or more `doc_id` values from `corpus_manifest.json`) and optional `expected_heading` / `evidence_phrase` to verify passage-level recall.
3. Never delete queries that perform poorly—document misses in the failure analysis.

## Held-Out Real-User Query Set (`eval/queries.heldout.jsonl`)

The author-written queries can saturate recall on a 40-doc corpus, so `eval/queries.heldout.jsonl` adds 40 question titles taken verbatim from `fastapi/fastapi` GitHub Discussions (`Questions` category).

- **Selection:** Titles were read newest first, from `2026-12-21` back to `2026-06-08`, keeping those that one of the 40 tutorial pages clearly covers and stopping at 40. That range holds 190 questions. Most skipped ones are about topics outside the corpus, such as dependencies and WebSockets, but "clearly covers" was a judgment call and it favors titles that name the feature. Expect harder results on a random sample.
- **Labels:** The question-to-page mapping was made with an AI assistant. A second AI-assisted pass mapped every title again without seeing the first answers or any search results, and three mappings changed:
  - [#16794](https://github.com/fastapi/fastapi/discussions/16794): `request-forms-and-files` to `request-form-models`, which has the section on form models with files.
  - [#16382](https://github.com/fastapi/fastapi/discussions/16382): `response-model` to `stream-json-lines` or `server-sent-events`, the two pages the title names.
  - [#16169](https://github.com/fastapi/fastapi/discussions/16169): `response-model` to `extra-models`, which has the section on `Union` in `response_model`.
- **Order of work:** The mappings in `eval/heldout_mapping_review.csv` were committed before the benchmark was first run on this set.

Run either query set with `--queries`:

```bash
node eval/run_benchmark.mjs --queries eval/queries.jsonl
node eval/run_benchmark.mjs --queries eval/queries.heldout.jsonl
```

Results are written to `eval/results/benchmark_results.<setname>.json`.
