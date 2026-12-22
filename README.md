# Recall

Local-first hybrid search for pages you have read. Save a documentation page or article in Chrome, search it later from memory using keywords or rough concepts, and jump straight back to the highlighted passage on the original page.

Recall runs locally and needs no account. The Chrome extension saves pages you choose. The browser demo runs the same Rust/WASM search engine on a built-in FastAPI collection.

[Add to Chrome](https://chromewebstore.google.com/detail/recall/hgfalkafpdgjdnkijabmboagnlagomjj) · [Try the FastAPI search demo](https://recall.amarasfaw.com/)

![Recall browser demo with hybrid search results for FastAPI Background Tasks](docs/screenshots/recall-search.png)

*The browser demo searches 40 pre-indexed FastAPI tutorial pages. Try a preset or enter your own query, compare BM25, Vector, and Hybrid, and open the matching passage. Use the Chrome extension to save pages from your own browsing.*

## Why

Browser history only matches page titles and URLs. Bookmarks pile up without searching the actual text inside them. If you remember *reading* an explanation of dependency overrides or background tasks last week—but not the title or exact wording—standard history search misses it.

Recall indexes saved passages locally and combines:
- **BM25** for exact identifiers, flags, error codes, and technical terms
- **Brute-force L2-normalized cosine similarity** over dense embeddings for paraphrased or conceptual queries
- **Reciprocal Rank Fusion (RRF, `k = 60`)** to merge both rankings without tuning fragile score weights

Brute-force cosine is intentional here: for a personal reading index of a few thousand passages, a contiguous `f32` dot product is fast, deterministic, easy to serialize into IndexedDB, and avoids the memory and deletion overhead of an approximate graph index (HNSW).

## Architecture

```text
crates/
  recall-core/   # Tokenizer, chunkers, BM25, cosine vector store, RRF fusion, snapshots
  recall-cli/    # Native terminal indexer and search runner for local testing & eval
  recall-wasm/   # wasm-bindgen bindings compiled via wasm-pack for Chrome & web demo
eval/            # Frozen docs corpus manifest, queries, and benchmark runner
extension/       # Chrome MV3 extension (activeTab save, offscreen WASM + embeddings, IndexedDB)
web/             # Public zero-install demo with pre-indexed corpus and benchmark views
```

`web/src/wasm/` holds a committed `wasm-pack` build so the web demo deploys without a Rust toolchain.

## Benchmarks

![Recall benchmark view with retrieval quality, search latency, and failure analysis](docs/screenshots/recall-benchmarks.png)

*The benchmark view compares retrieval methods and chunking strategies on the same 50 queries. The latency columns measure retrieval, and query embedding time is tracked separately in the demo.*

Measured against a frozen snapshot of 40 FastAPI tutorial docs (`v0.165.0`, 32,824 words) using 50 pre-written queries committed in [eval/queries.jsonl](eval/queries.jsonl) prior to running [eval/run_benchmark.mjs](eval/run_benchmark.mjs) (`Xenova/all-MiniLM-L6-v2` `q8`, `recall-wasm`, Intel i7-1165G7, Node v26.13). These queries were written for this project, so they are easier than questions from strangers. The [held-out set](#held-out-questions) below is the harder test.

| Method | Chunker (chunks) | R@1 | R@5 | MRR@10 | NDCG@10 | p50 (ms) | p95 (ms) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| BM25 | Fixed (298) | 80.0% | 100.0% | 0.893 | 0.921 | 0.134 | 0.345 |
| Vector | Fixed (298) | 90.0% | 100.0% | 0.942 | 0.957 | 0.225 | 0.325 |
| **Hybrid (RRF)** | **Fixed (298)** | **94.0%** | **100.0%** | **0.970** | **0.978** | **0.282** | **0.437** |
| BM25 | Heading (430) | 78.0% | 100.0% | 0.872 | 0.905 | 0.118 | 0.180 |
| Vector | Heading (430) | 82.0% | 100.0% | 0.891 | 0.918 | 0.315 | 0.608 |
| **Hybrid (RRF)** | **Heading (430)** | **88.0%** | **100.0%** | **0.937** | **0.953** | **0.368** | **0.717** |
| BM25 | Sentence (690) | 80.0% | 100.0% | 0.882 | 0.912 | 0.177 | 0.270 |
| Vector | Sentence (690) | 78.0% | 98.0% | 0.859 | 0.889 | 0.507 | 0.703 |
| **Hybrid (RRF)** | **Sentence (690)** | **84.0%** | **100.0%** | **0.903** | **0.928** | **0.536** | **0.734** |

- **Native Rust scaling (`criterion`, 384-dim):** Hybrid RRF runs in `0.53 ms` at 500 passages, `1.77 ms` at 2,000 passages, and `3.93 ms` at 5,000 passages.
- **Key surprise:** Fixed-size 140w chunking beat heading-aware (`MRR 0.970` vs `0.937`) because FastAPI docs contain many 1–2 sentence sub-sections that starve MiniLM of context; heading-aware trades ~0.03 MRR for cleaner jump-back section titles.
- See [docs/benchmarks.md](docs/benchmarks.md) for per-category scores, concrete failure cases (including queries where Hybrid lost to BM25 or Vector), and raw JSON artifacts.

### Held-out questions

I also ran 40 question titles from `fastapi/fastapi` GitHub Discussions, taken verbatim. Nothing was tuned after seeing these results.

| Method | Chunker (chunks) | R@1 | R@5 | MRR@10 | NDCG@10 |
| --- | --- | ---: | ---: | ---: | ---: |
| BM25 | Fixed (298) | 77.5% | 97.5% | 0.849 | 0.881 |
| Vector | Fixed (298) | 47.5% | 90.0% | 0.648 | 0.718 |
| Hybrid (RRF) | Fixed (298) | 62.5% | 97.5% | 0.778 | 0.835 |
| BM25 | Heading (430) | 65.0% | 97.5% | 0.768 | 0.816 |
| Vector | Heading (430) | 62.5% | 82.5% | 0.726 | 0.781 |
| Hybrid (RRF) | Heading (430) | 62.5% | 92.5% | 0.751 | 0.813 |
| BM25 | Sentence (690) | 67.5% | 97.5% | 0.798 | 0.838 |
| Vector | Sentence (690) | 55.0% | 85.0% | 0.694 | 0.757 |
| Hybrid (RRF) | Sentence (690) | 72.5% | 92.5% | 0.818 | 0.863 |

- Scores drop on real questions. Hybrid with fixed chunks goes from 94.0% to 62.5% R@1.
- Hybrid does not clearly beat BM25 here. With heading chunks, which the demo uses, BM25 gets 65.0% R@1 and hybrid 62.5%. Many of these titles name the exact API, which suits keyword search.
- With 40 questions, one answer moves R@1 by 2.5 points, so small gaps between rows mean little.
- The question-to-page labels were made and rechecked with an AI assistant, not by hand. [eval/README.md](eval/README.md#held-out-real-user-query-set-evalqueriesheldoutjsonl) explains how questions were picked and which labels changed.

## Save, search, and jump back

1. [Add Recall to Chrome](https://chromewebstore.google.com/detail/recall/hgfalkafpdgjdnkijabmboagnlagomjj), then open [FastAPI’s Background Tasks guide](https://fastapi.tiangolo.com/tutorial/background-tasks/). Open Recall from the toolbar or press `Alt+K`. Select **Save this page**.
2. Open the popup later and search for `BackgroundTasks` in **Keyword** mode or try `send email after returning a response` in **Hybrid** mode.
3. Choose a result to reopen the original page at the matching passage. Chrome highlights the passage when it can match the saved text.

You can close the popup or search other saved pages while indexing runs. The new page becomes searchable in **Keyword** mode once its text is saved. Its embeddings become available to **Semantic** and **Hybrid** after processing.

![Recall popup showing Keyword results while the semantic model downloads](docs/screenshots/recall-chrome-popup.jpg)

*The published Chrome extension can return keyword matches while the first-time model download is still running.*

### Load an unpacked build for development

```bash
cd extension
npm ci --ignore-scripts
npm run build
```

1. Open `chrome://extensions` in Chrome and enable **Developer mode**.
2. Click **Load unpacked** and select `extension/dist`.
3. Open any documentation page or article, press `Alt+K` (or click the Recall toolbar icon), and click **Save this page**.

See [docs/embedding-spike.md](docs/embedding-spike.md) for measured `all-MiniLM-L6-v2` (`q8`) download size, per-page indexing timings, and MV3 offscreen/CSP notes, [PRIVACY.md](PRIVACY.md) for the Chrome Web Store privacy policy, and [extension/STORE_LISTING.md](extension/STORE_LISTING.md) for submission copy and permission justifications.

## Development

```bash
# Run Rust tests across the workspace
cargo test --workspace

# Run microbenchmarks
cargo bench -p recall-core

# Build the WebAssembly package
wasm-pack build crates/recall-wasm --target web --release

# Typecheck, test, and build the Chrome extension
cd extension && npm run build && npm run typecheck && npm test

# Run the public zero-install web demo locally (or deploy `web/` directly to Vercel)
cd web && npm ci --ignore-scripts && npm run dev
```

## Limitations (v0.1 scope)

- Click-to-save only (`activeTab`); does not passively scrape browsing history.
- Focused on readable documentation pages and articles; PDFs, login-walled apps, and heavy canvas SPAs are out of scope for v0.1.
- Brute-force cosine targets personal reading scale (up to ~10k–20k passages), not web-scale corpora.
- **Next:** int8 vector quantization and an optional HNSW index above ~20k passages.
