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
- **Weighted score fusion** that scales both scores to 0–1 and adds them with equal weight, so a clear winner in one list stays on top

Brute-force cosine is intentional here: for a personal reading index of a few thousand passages, a contiguous `f32` dot product is fast, deterministic, easy to serialize into IndexedDB, and avoids the memory and deletion overhead of an approximate graph index (HNSW).

## Architecture

```text
crates/
  recall-core/   # Tokenizer, chunkers, BM25, cosine vector store, score fusion, snapshots
  recall-cli/    # Native terminal indexer and search runner for local testing & eval
  recall-wasm/   # wasm-bindgen bindings compiled via wasm-pack for Chrome & web demo
eval/            # Frozen docs corpus manifest, queries, and benchmark runner
extension/       # Chrome MV3 extension (activeTab save, offscreen WASM + embeddings, IndexedDB)
web/             # Public zero-install demo with pre-indexed corpus and benchmark views
```

`web/src/wasm/` holds a committed `wasm-pack` build so the web demo deploys without a Rust toolchain.

## Benchmarks

![Recall benchmark view with retrieval quality, search latency, and failure analysis](docs/screenshots/recall-benchmarks.png)

*The benchmark view compares retrieval methods and chunking strategies on the original 50 queries. The latency columns measure retrieval, and query embedding time is tracked separately in the demo.*

Measured on a frozen snapshot of 40 FastAPI tutorial docs (`v0.165.0`, 32,824 words) with `Xenova/all-MiniLM-L6-v2` (`q8`) and `recall-wasm` on an Intel Xeon at 2.10 GHz, Node v22.24. **Hybrid** is what Recall ships. **RRF** is Reciprocal Rank Fusion (`k = 60`), which Recall used before and which stays in the benchmark as a baseline.

There are three query sets, and they do different jobs:

| Set | Questions | Used for |
| --- | ---: | --- |
| [Held-out](eval/queries.heldout.jsonl) | 40 titles from FastAPI GitHub Discussions | Final check only, never for tuning |
| [Tuning](eval/queries.tuning.jsonl) | 134 titles from Stack Overflow | Choosing how to combine the scores |
| [Original](eval/queries.jsonl) | 50 written for this project | Regression check |

### Held-out questions

| Method | Chunker (chunks) | R@1 | R@5 | MRR@10 | NDCG@10 |
| --- | --- | ---: | ---: | ---: | ---: |
| BM25 | Fixed (298) | 77.5% | 100.0% | 0.851 | 0.882 |
| Vector | Fixed (298) | 57.5% | 90.0% | 0.714 | 0.772 |
| RRF | Fixed (298) | 65.0% | 95.0% | 0.787 | 0.841 |
| **Hybrid** | Fixed (298) | 67.5% | 97.5% | 0.813 | 0.862 |
| BM25 | Heading (430) | 75.0% | 95.0% | 0.823 | 0.856 |
| Vector | Heading (430) | 65.0% | 90.0% | 0.760 | 0.819 |
| RRF | Heading (430) | 67.5% | 90.0% | 0.790 | 0.842 |
| **Hybrid** | Heading (430) | 70.0% | 90.0% | 0.795 | 0.845 |
| BM25 | Sentence (690) | 67.5% | 97.5% | 0.801 | 0.841 |
| Vector | Sentence (690) | 62.5% | 90.0% | 0.735 | 0.793 |
| RRF | Sentence (690) | 75.0% | 97.5% | 0.833 | 0.875 |
| **Hybrid** | Sentence (690) | 75.0% | 97.5% | 0.835 | 0.875 |

- With heading chunks, which the demo and the extension use, hybrid went from 62.5% to 70.0% R@1 and from 0.751 to 0.795 MRR compared with the previous release. R@5 slipped from 92.5% to 90.0%, which is one question.
- BM25 still beats hybrid here with fixed and heading chunks. Many of these titles name the exact API, which suits keyword search, and BM25 gained from the page titles too.
- With 40 questions, one answer moves R@1 by 2.5 points, so small gaps between rows mean little.
- The question-to-page labels were made with an AI assistant, not by hand. [eval/README.md](eval/README.md#held-out-real-user-query-set-evalqueriesheldoutjsonl) explains how questions were picked.

### What changed, and how it was chosen

1. **Scores instead of ranks.** RRF only sees positions, so a passage in the middle of both lists could overtake a clear winner in one. Hybrid now divides BM25 by its best score, stretches cosine over the top 100 candidates, and averages the two.
2. **Page titles in every passage.** A section called "Recap" says little on its own. BM25 and the embedding model now read the page title and section heading along with the text.

Both were picked on the tuning set, where hybrid with heading chunks went from 52.2% to 65.7% R@1 and from 0.676 to 0.750 MRR. The 50/50 weight is a plain default, not a fitted value. The held-out set was run once, after the design was fixed.

### Original 50 queries

| Method | Chunker (chunks) | R@1 | R@5 | MRR@10 | NDCG@10 | p50 (ms) | p95 (ms) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| BM25 | Fixed (298) | 82.0% | 100.0% | 0.903 | 0.928 | 0.150 | 0.228 |
| Vector | Fixed (298) | 90.0% | 100.0% | 0.945 | 0.959 | 0.236 | 0.278 |
| RRF | Fixed (298) | 92.0% | 100.0% | 0.960 | 0.971 | 0.295 | 0.346 |
| **Hybrid** | Fixed (298) | 98.0% | 100.0% | 0.990 | 0.993 | 0.293 | 0.367 |
| BM25 | Heading (430) | 82.0% | 100.0% | 0.892 | 0.919 | 0.126 | 0.158 |
| Vector | Heading (430) | 82.0% | 98.0% | 0.895 | 0.921 | 0.276 | 0.309 |
| RRF | Heading (430) | 84.0% | 100.0% | 0.920 | 0.941 | 0.338 | 0.377 |
| **Hybrid** | Heading (430) | 94.0% | 100.0% | 0.970 | 0.978 | 0.334 | 0.366 |
| BM25 | Sentence (690) | 84.0% | 100.0% | 0.902 | 0.927 | 0.146 | 0.194 |
| Vector | Sentence (690) | 80.0% | 98.0% | 0.883 | 0.908 | 0.382 | 0.426 |
| RRF | Sentence (690) | 84.0% | 100.0% | 0.910 | 0.933 | 0.450 | 0.497 |
| **Hybrid** | Sentence (690) | 90.0% | 100.0% | 0.947 | 0.961 | 0.459 | 0.536 |

These queries were written for this project, so they are easier than questions from strangers.

- **Native Rust scaling (`criterion`, 384-dim):** hybrid search takes `0.20 ms` at 500 passages, `0.80 ms` at 2,000 and `2.02 ms` at 5,000.
- **Chunking:** fixed 140-word chunks still rank a little better than heading-aware ones (`MRR 0.990` vs `0.970`). Recall uses heading chunks because they give cleaner section titles to jump back to.
- See [docs/benchmarks.md](docs/benchmarks.md) for per-category scores, failure cases and raw results.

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

## Limitations (v0.2 scope)

- On questions that name an exact API, **Keyword** mode can rank better than **Hybrid**.
- Pages saved before v0.2 keep their old index entries. Save a page again to include its title in search.
- Click-to-save only (`activeTab`); does not passively scrape browsing history.
- Focused on readable documentation pages and articles; PDFs, login-walled apps, and heavy canvas SPAs are out of scope for now.
- Brute-force cosine targets personal reading scale (up to ~10k–20k passages), not web-scale corpora.
- **Next:** int8 vector quantization and an optional HNSW index above ~20k passages.
