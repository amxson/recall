import initWasm, { WasmRecallIndex } from "./wasm/recall_wasm";
import type { BenchmarkBundle, DemoPreset, IndexStats, SearchHit, SearchMode } from "./types";

type EmbedderFn = (
  input: string,
  opts: { pooling: "mean"; normalize: boolean }
) => Promise<{ data: Float32Array }>;

interface CompactBinaryMeta {
  dim: number;
  documents: {
    doc_id: string;
    url: string;
    title: string;
    saved_at_ms: number;
    chunks: { chunk_index: number; heading: string | null; text: string; anchor_phrase: string }[];
  }[];
}

let embedderPromise: Promise<EmbedderFn> | null = null;

async function getBrowserEmbedder(
  onProgress?: (pct: number) => void
): Promise<EmbedderFn> {
  if (!embedderPromise) {
    embedderPromise = (async () => {
      const { env, pipeline } = await import("@huggingface/transformers");
      env.allowLocalModels = false;
      env.useBrowserCache = typeof caches !== "undefined";
      if (env.backends?.onnx?.wasm) {
        env.backends.onnx.wasm.numThreads = 1;
      }
      const create = pipeline as unknown as (
        task: string,
        model: string,
        opts: Record<string, unknown>
      ) => Promise<EmbedderFn>;
      return create("feature-extraction", "Xenova/all-MiniLM-L6-v2", {
        dtype: "q8",
        device: "wasm",
        progress_callback: (info: { progress?: number }) => {
          if (typeof info?.progress === "number") {
            onProgress?.(Math.round(info.progress));
          }
        },
      });
    })().catch((err) => {
      embedderPromise = null;
      throw err;
    });
  }
  return embedderPromise;
}

export interface DemoEngineHandle {
  index: WasmRecallIndex;
  stats: IndexStats;
  presets: DemoPreset[];
  benchmarks: BenchmarkBundle;
  loadMs: number;
}

async function readResponseWithProgress(
  res: Response,
  onProgress?: (pct: number) => void
): Promise<Uint8Array> {
  const total = Number(res.headers.get("content-length") ?? 0);
  if (!res.body || !total) {
    const buf = new Uint8Array(await res.arrayBuffer());
    onProgress?.(85);
    return buf;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.byteLength;
    onProgress?.(Math.min(85, Math.round((received / total) * 85)));
  }
  const out = new Uint8Array(received);
  let offset = 0;
  for (const part of chunks) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

async function gunzipBytes(compressed: Uint8Array): Promise<ArrayBuffer> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("DecompressionStream unavailable");
  }
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

function hydrateBinaryIndex(buffer: ArrayBuffer): WasmRecallIndex {
  const view = new DataView(buffer);
  const metaLen = view.getUint32(0, true);
  const metaBytes = new Uint8Array(buffer, 4, metaLen);
  const meta = JSON.parse(new TextDecoder().decode(metaBytes)) as CompactBinaryMeta;
  const headerAndMetaLen = 4 + metaLen;
  const padLen = (4 - (headerAndMetaLen % 4)) % 4;
  const vecOffset = headerAndMetaLen + padLen;
  const allVectors = new Float32Array(buffer, vecOffset);

  const index = new WasmRecallIndex(meta.dim);
  let floatCursor = 0;
  for (const doc of meta.documents) {
    const floatCount = doc.chunks.length * meta.dim;
    const docVectors = allVectors.subarray(floatCursor, floatCursor + floatCount);
    floatCursor += floatCount;
    index.upsert_document(
      doc.doc_id,
      doc.url,
      doc.title,
      doc.saved_at_ms,
      JSON.stringify(doc.chunks),
      docVectors
    );
  }
  return index;
}

type FetchedIndexPayload =
  | { kind: "binary"; buffer: ArrayBuffer }
  | { kind: "json"; text: string };

async function fetchIndexPayload(
  onProgress?: (pct: number) => void
): Promise<FetchedIndexPayload> {
  if (typeof DecompressionStream !== "undefined") {
    try {
      const gzRes = await fetch("/data/fastapi-index.bin.gz");
      if (gzRes.ok) {
        const bytes = await readResponseWithProgress(gzRes, onProgress);
        const isGzip = bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
        let raw: ArrayBuffer;
        if (isGzip) {
          raw = await gunzipBytes(bytes);
        } else {
          const copy = new Uint8Array(bytes.byteLength);
          copy.set(bytes);
          raw = copy.buffer;
        }
        onProgress?.(92);
        return { kind: "binary", buffer: raw };
      }
    } catch {
      // Fall through to uncompressed binary or JSON snapshot.
    }
  }

  try {
    const binRes = await fetch("/data/fastapi-index.bin");
    if (binRes.ok) {
      const bytes = await readResponseWithProgress(binRes, onProgress);
      onProgress?.(92);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      return { kind: "binary", buffer: copy.buffer };
    }
  } catch {
    // Fall through to JSON snapshot.
  }

  const snapRes = await fetch("/data/fastapi-index.json");
  if (!snapRes.ok) {
    throw new Error("Failed to load pre-indexed FastAPI demo snapshot.");
  }
  const snapshotJson = await snapRes.text();
  onProgress?.(92);
  return { kind: "json", text: snapshotJson };
}

export async function loadDemoEngine(
  onProgress?: (pct: number) => void
): Promise<DemoEngineHandle> {
  const t0 = performance.now();
  onProgress?.(5);

  const [, payload, presetsRes, benchRes] = await Promise.all([
    initWasm(),
    fetchIndexPayload(onProgress),
    fetch("/data/demo-presets.json"),
    fetch("/data/benchmarks.json"),
  ]);

  if (!presetsRes.ok || !benchRes.ok) {
    throw new Error("Failed to load FastAPI demo presets or benchmark metadata.");
  }

  const index =
    payload.kind === "binary"
      ? hydrateBinaryIndex(payload.buffer)
      : WasmRecallIndex.from_json(payload.text);

  const [presets, benchmarks] = await Promise.all([
    presetsRes.json() as Promise<DemoPreset[]>,
    benchRes.json() as Promise<BenchmarkBundle>,
  ]);

  const stats = JSON.parse(index.stats_json()) as IndexStats;
  onProgress?.(100);

  return {
    index,
    stats,
    presets,
    benchmarks,
    loadMs: performance.now() - t0,
  };
}

export async function runDemoSearch(
  handle: DemoEngineHandle,
  query: string,
  mode: SearchMode,
  topK: number = 8,
  onModelProgress?: (pct: number) => void
): Promise<{
  hits: SearchHit[];
  embedMs: number;
  searchMs: number;
  usedPresetVector: boolean;
}> {
  const trimmed = query.trim();
  if (!trimmed) {
    return { hits: [], embedMs: 0, searchMs: 0, usedPresetVector: false };
  }

  if (mode === "keyword") {
    const t0 = performance.now();
    const hits = JSON.parse(handle.index.search_keyword_json(trimmed, topK)) as SearchHit[];
    return { hits, embedMs: 0, searchMs: performance.now() - t0, usedPresetVector: false };
  }

  const matchedPreset = handle.presets.find(
    (p) => p.query.trim().toLowerCase() === trimmed.toLowerCase()
  );

  let queryVec: Float32Array;
  let embedMs = 0;
  let usedPresetVector = false;

  if (matchedPreset) {
    queryVec = new Float32Array(matchedPreset.embedding);
    usedPresetVector = true;
  } else {
    const tEmbed = performance.now();
    const embedder = await getBrowserEmbedder(onModelProgress);
    const out = await embedder(trimmed, { pooling: "mean", normalize: true });
    queryVec = new Float32Array(out.data);
    embedMs = performance.now() - tEmbed;
  }

  const tSearch = performance.now();
  const raw =
    mode === "semantic"
      ? handle.index.search_semantic_json(queryVec, topK)
      : handle.index.search_hybrid_json(trimmed, queryVec, topK, 60);
  const searchMs = performance.now() - tSearch;

  return {
    hits: JSON.parse(raw) as SearchHit[],
    embedMs,
    searchMs,
    usedPresetVector,
  };
}
