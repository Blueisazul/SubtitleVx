// SubtitleVx-dev — Etapa 4 (autorizado AB-07): Aprovisionamiento AISLADO de evaluación
// para Bergamot WASM (v0.4.5) + modelo EN->ES de Mozilla Firefox Translations (MPL-2.0).
// Destino: tools/mt-eval/bergamot/ (separado del paquete de producción dist/).
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const EVAL_DIR = path.join(ROOT, "tools", "mt-eval", "bergamot");
fs.mkdirSync(EVAL_DIR, { recursive: true });

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

async function fetchBuf(url) {
  const resp = await fetch(url, { headers: { "User-Agent": "SubtitleVx-dev/1.0" }, redirect: "follow" });
  if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${url}`);
  return Buffer.from(await resp.arrayBuffer());
}

const ARTIFACTS = [
  {
    name: "bergamot-translator-worker.js",
    url: "https://github.com/browsermt/bergamot-translator/releases/download/v0.4.5/bergamot-translator-worker.js",
    gunzip: false,
    license: "MPL-2.0",
    source: "browsermt/bergamot-translator@v0.4.5",
  },
  {
    name: "bergamot-translator-worker.wasm",
    url: "https://github.com/browsermt/bergamot-translator/releases/download/v0.4.5/bergamot-translator-worker.wasm",
    gunzip: false,
    license: "MPL-2.0",
    source: "browsermt/bergamot-translator@v0.4.5",
  },
  {
    name: "BERGAMOT-LICENSE.txt",
    url: "https://raw.githubusercontent.com/browsermt/bergamot-translator/v0.4.5/LICENSE",
    gunzip: false,
    license: "MPL-2.0",
    source: "browsermt/bergamot-translator@v0.4.5",
  },
  {
    name: "MODELS-LICENSE.txt",
    url: "https://raw.githubusercontent.com/mozilla/firefox-translations-models/main/LICENSE",
    gunzip: false,
    license: "MPL-2.0",
    source: "mozilla/firefox-translations-models@main",
  },
  {
    name: "metadata.json",
    url: "https://raw.githubusercontent.com/mozilla/firefox-translations-models/main/models/tiny/enes/metadata.json",
    gunzip: false,
    license: "MPL-2.0",
    source: "mozilla/firefox-translations-models@main/models/tiny/enes",
  },
  {
    name: "model.enes.intgemm.alphas.bin",
    url: "https://firefox-settings-attachments.cdn.mozilla.net/main-workspace/translations-models/50fbae09-5219-4393-ad75-28b23f44a17d.bin",
    expectedSha256: "fa7460037a3163e03fe1d23602f964bff2331da6ee813637e092ddf37156ef53",
    gunzip: false,
    license: "MPL-2.0",
    source: "mozilla/firefox-translations-models@v1.0 (Remote Settings)",
  },
  {
    name: "lex.50.50.enes.s2t.bin",
    url: "https://firefox-settings-attachments.cdn.mozilla.net/main-workspace/translations-models/d2d8de5b-b41e-4eb0-b978-dd48725e3e77.bin",
    expectedSha256: "3a113d713dec3cf1d12bba5b138ae616e28bba4bbc7fe7fd39ba145e26b86d7f",
    gunzip: false,
    license: "MPL-2.0",
    source: "mozilla/firefox-translations-models@v1.0 (Remote Settings)",
  },
  {
    name: "vocab.enes.spm",
    url: "https://firefox-settings-attachments.cdn.mozilla.net/main-workspace/translations-models/e9c774ba-69ff-4951-8783-895aeeb05439.spm",
    expectedSha256: "909b1eea1face0d7f90a474fe29a8c0fef8d104b6e41e65616f864c964ba8845",
    gunzip: false,
    license: "MPL-2.0",
    source: "mozilla/firefox-translations-models@v1.0 (Remote Settings)",
  },
];

const entries = [];
for (const a of ARTIFACTS) {
  const dst = path.join(EVAL_DIR, a.name);
  let buf;
  if (fs.existsSync(dst) && fs.statSync(dst).size > 200) {
    buf = fs.readFileSync(dst);
    console.log(`CACHE ${a.name} (${buf.byteLength} B)`);
  } else {
    console.log(`FETCH ${a.name} <- ${a.url}`);
    const raw = await fetchBuf(a.url);
    buf = a.gunzip ? zlib.gunzipSync(raw) : raw;
    fs.writeFileSync(dst, buf);
    console.log(`OK    ${a.name} (${buf.byteLength} B${a.gunzip ? `, gz=${raw.byteLength} B` : ""})`);
  }
  const gotHash = sha256(buf);
  if (a.expectedSha256 && gotHash !== a.expectedSha256) {
    throw new Error(`SHA-256 mismatch for ${a.name}: expected ${a.expectedSha256}, got ${gotHash}`);
  }
  entries.push({
    name: a.name,
    bytes: buf.byteLength,
    sha256: gotHash,
    license: a.license,
    source: a.source,
    url: a.url,
  });
}

// Auditoría estática de licencia MPL-2.0 y CSP MV3 (eval / new Function)
const modelsLic = fs.readFileSync(path.join(EVAL_DIR, "MODELS-LICENSE.txt"), "utf8");
const workerJs = fs.readFileSync(path.join(EVAL_DIR, "bergamot-translator-worker.js"), "utf8");
const newFunctionMatches = (workerJs.match(/\bnew\s+Function\b/g) || []).length;
const evalMatches = (workerJs.match(/\beval\s*\(/g) || []).length;

const manifest = {
  schemaVersion: 1,
  evaluatedAt: new Date().toISOString(),
  isolatedEvalOnly: true,
  licenseVerifiedMpl2: /Mozilla Public License Version 2\.0/i.test(modelsLic),
  cspStaticAudit: {
    newFunctionCount: newFunctionMatches,
    evalCount: evalMatches,
    mv3CspClean: newFunctionMatches === 0 && evalMatches === 0,
  },
  totalBytes: entries.reduce((acc, e) => acc + e.bytes, 0),
  files: entries,
};

fs.writeFileSync(path.join(EVAL_DIR, "manifest.sha256.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log("\n=== BERGAMOT EVAL MANIFEST SUMMARY ===");
console.log(JSON.stringify({
  licenseVerifiedMpl2: manifest.licenseVerifiedMpl2,
  totalMB: Number((manifest.totalBytes / 1048576).toFixed(2)),
  cspStaticAudit: manifest.cspStaticAudit,
  files: entries.map((e) => ({ name: e.name, MB: Number((e.bytes / 1048576).toFixed(2)) })),
}, null, 2));
