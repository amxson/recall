import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const __dirname = dirname(fileURLToPath(import.meta.url));
const webDir = resolve(__dirname, "..");
const repoRoot = resolve(webDir, "..");
const dataOnly = process.argv.includes("--data-only");

if (!dataOnly) {
  // 1. Build recall-wasm and sync into web/src/wasm
  const wasmCrateDir = resolve(repoRoot, "crates", "recall-wasm");
  const wasmPkgDir = resolve(wasmCrateDir, "pkg");
  const wasmOutDir = resolve(webDir, "src", "wasm");

  const cargoBin = process.env.USERPROFILE
    ? resolve(process.env.USERPROFILE, ".cargo", "bin")
    : process.env.HOME
      ? resolve(process.env.HOME, ".cargo", "bin")
      : "";

  const env = {
    ...process.env,
    PATH: cargoBin
      ? `${cargoBin}${process.platform === "win32" ? ";" : ":"}${process.env.PATH ?? ""}`
      : process.env.PATH,
  };

  const wasmPackBin = process.platform === "win32" ? "wasm-pack.exe" : "wasm-pack";
  execFileSync(wasmPackBin, ["build", wasmCrateDir, "--target", "web", "--release", "--no-opt"], {
    stdio: "inherit",
    env,
  });

  if (existsSync(wasmOutDir)) {
    rmSync(wasmOutDir, { recursive: true, force: true });
  }
  mkdirSync(wasmOutDir, { recursive: true });
  cpSync(wasmPkgDir, wasmOutDir, { recursive: true });
  rmSync(resolve(wasmOutDir, ".gitignore"), { force: true });
}

// 2. Sync pre-indexed 40-doc FastAPI snapshot, presets, and compact benchmark summary
const dataOutDir = resolve(webDir, "public", "data");
mkdirSync(dataOutDir, { recursive: true });

const snapshotSrc = resolve(repoRoot, "eval", "cache", "fastapi-heading-snapshot.json");
const presetsSrc = resolve(repoRoot, "eval", "cache", "demo-presets.json");
const benchSrc = resolve(repoRoot, "eval", "results", "benchmark_results.json");
const snapshotOut = resolve(dataOutDir, "fastapi-index.json");

if (existsSync(snapshotSrc)) {
  cpSync(snapshotSrc, snapshotOut);
}
if (existsSync(presetsSrc)) {
  cpSync(presetsSrc, resolve(dataOutDir, "demo-presets.json"));
}
if (existsSync(benchSrc)) {
  const full = JSON.parse(readFileSync(benchSrc, "utf8"));
  const compact = {
    generated_at: full.generated_at,
    corpus: full.corpus,
    queries: full.queries,
    environment: full.environment,
    summary_table: full.summary_table,
    head_to_head_heading: full.head_to_head_heading,
    criterion_native: [
      { passages: 500, bm25_ms: 0.124, cosine_ms: 0.419, hybrid_ms: 0.534 },
      { passages: 2000, bm25_ms: 0.314, cosine_ms: 1.363, hybrid_ms: 1.765 },
      { passages: 5000, bm25_ms: 0.419, cosine_ms: 2.655, hybrid_ms: 3.926 },
    ],
  };
  writeFileSync(
    resolve(dataOutDir, "benchmarks.json"),
    JSON.stringify(compact, null, 2) + "\n",
    "utf8"
  );
}

// 3. Emit compact binary index ([u32 metaLen][UTF-8 JSON meta][pad to 4B][Float32 vectors]) + gzip
if (existsSync(snapshotOut)) {
  const snap = JSON.parse(readFileSync(snapshotOut, "utf8"));
  const dim = snap.vectors.dim;
  const vecByChunkId = new Map();
  for (let i = 0; i < snap.vectors.ids.length; i++) {
    vecByChunkId.set(snap.vectors.ids[i], snap.vectors.data.slice(i * dim, (i + 1) * dim));
  }

  const docsMap = new Map();
  const sortedChunks = Object.values(snap.chunks).sort((a, b) => a.id - b.id);
  for (const chunk of sortedChunks) {
    if (!docsMap.has(chunk.doc_id)) {
      docsMap.set(chunk.doc_id, {
        doc_id: chunk.doc_id,
        url: chunk.url,
        title: chunk.title,
        saved_at_ms: chunk.saved_at_ms ?? 0,
        chunks: [],
        _chunkIds: [],
      });
    }
    const doc = docsMap.get(chunk.doc_id);
    doc.chunks.push({
      chunk_index: doc.chunks.length,
      heading: chunk.heading,
      text: chunk.text,
      anchor_phrase: chunk.anchor_phrase,
    });
    doc._chunkIds.push(chunk.id);
  }

  const documents = [];
  const flatVectors = [];
  for (const doc of docsMap.values()) {
    for (const chunkId of doc._chunkIds) {
      const vec = vecByChunkId.get(chunkId);
      if (!vec || vec.length !== dim) {
        throw new Error(`Missing or invalid vector for chunk ${chunkId}`);
      }
      for (let j = 0; j < dim; j++) {
        flatVectors.push(vec[j]);
      }
    }
    documents.push({
      doc_id: doc.doc_id,
      url: doc.url,
      title: doc.title,
      saved_at_ms: doc.saved_at_ms,
      chunks: doc.chunks,
    });
  }

  const metaBuf = Buffer.from(JSON.stringify({ dim, documents }), "utf8");
  const headerAndMetaLen = 4 + metaBuf.length;
  const padLen = (4 - (headerAndMetaLen % 4)) % 4;
  const vecBuf = Buffer.from(new Float32Array(flatVectors).buffer);

  const binary = Buffer.alloc(headerAndMetaLen + padLen + vecBuf.length);
  binary.writeUInt32LE(metaBuf.length, 0);
  metaBuf.copy(binary, 4);
  vecBuf.copy(binary, headerAndMetaLen + padLen);

  const gzipped = gzipSync(binary, { level: 9 });
  writeFileSync(resolve(dataOutDir, "fastapi-index.bin"), binary);
  writeFileSync(resolve(dataOutDir, "fastapi-index.bin.gz"), gzipped);
  console.log(
    `Emitted compact index: fastapi-index.bin (${(binary.length / 1024).toFixed(1)} KB), fastapi-index.bin.gz (${(gzipped.length / 1024).toFixed(1)} KB)`
  );
}

console.log("Synced recall-wasm and demo data assets into web/");
