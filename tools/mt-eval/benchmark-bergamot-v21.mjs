// SubtitleVx-dev — Etapa 4 (autorizado AB-07): Evaluación comparativa de
// Mozilla Firefox Translations EN->ES v2.1 (MPL-2.0) sobre Bergamot v0.4.5 WASM.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const V1_DIR = path.join(ROOT, "tools", "mt-eval", "bergamot");
const V21_DIR = path.join(ROOT, "tools", "mt-eval", "bergamot-v21");
const RESULTS_DIR = path.join(ROOT, "tools", "mt-eval", "results");
fs.mkdirSync(V21_DIR, { recursive: true });
fs.mkdirSync(RESULTS_DIR, { recursive: true });

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

const V21_FILES = [
  {
    name: "model.enes.intgemm.alphas.bin",
    url: "https://firefox-settings-attachments.cdn.mozilla.net/main-workspace/translations-models/a4ba0e94-16de-4058-9a44-5bbbbb3c8640.bin",
    expectedSha256: "3b1c399511c01c84c36fae5c0524df44096288efdc8236e182b5c97d7ad2244c",
  },
  {
    name: "lex.50.50.enes.s2t.bin",
    url: "https://firefox-settings-attachments.cdn.mozilla.net/main-workspace/translations-models/1834a61e-0331-4c4a-bbc0-dda02afa8188.bin",
    expectedSha256: "7d51237c0a07027dcd61643cfbbb0f8c48597d19907ef53d2cae9d6bec2cf25c",
  },
  {
    name: "vocab.enes.spm",
    url: "https://firefox-settings-attachments.cdn.mozilla.net/main-workspace/translations-models/170634fd-511a-4a28-b723-0a1025c67feb.spm",
    expectedSha256: "5ae254fa9b15aa182e70fd2a6186b1333c63a29a48043a9224c6aa4fcac058ad",
  },
];

const entries = [];
for (const f of V21_FILES) {
  const dst = path.join(V21_DIR, f.name);
  let buf;
  if (fs.existsSync(dst) && sha256(fs.readFileSync(dst)) === f.expectedSha256) {
    buf = fs.readFileSync(dst);
  } else {
    const r = await fetch(f.url, { headers: { "User-Agent": "SubtitleVx-dev/1.0" } });
    if (!r.ok) throw new Error(`HTTP ${r.status} for ${f.url}`);
    buf = Buffer.from(await r.arrayBuffer());
    const got = sha256(buf);
    if (got !== f.expectedSha256) throw new Error(`SHA-256 mismatch for ${f.name}: ${got}`);
    fs.writeFileSync(dst, buf);
  }
  entries.push({ name: f.name, bytes: buf.byteLength, sha256: f.expectedSha256, license: "MPL-2.0", url: f.url });
}

const memStart = process.memoryUsage();
const tLoad0 = performance.now();
const wasmBinary = fs.readFileSync(path.join(V1_DIR, "bergamot-translator-worker.wasm"));
const jsCode = fs.readFileSync(path.join(V1_DIR, "bergamot-translator-worker.js"), "utf8");

const Module = await new Promise((resolve, reject) => {
  const m = {
    wasmBinary,
    print: () => {},
    printErr: (s) => { if (!/fallback gemm/i.test(String(s))) console.error("[bergamot]", s); },
    onAbort: (r) => reject(new Error("bergamot-abort:" + String(r))),
    onRuntimeInitialized: () => resolve(m),
  };
  const require = createRequire(path.join(V1_DIR, "bergamot-translator-worker.js"));
  const ctx = vm.createContext({
    Module: m, console, process, Buffer, URL, WebAssembly, TextDecoder, TextEncoder,
    Uint8Array, Int32Array, Float32Array, ArrayBuffer, DataView, performance, setTimeout, clearTimeout,
    require, __dirname: V1_DIR, __filename: path.join(V1_DIR, "bergamot-translator-worker.js"),
  });
  vm.runInContext(jsCode, ctx);
});
const wasmInitMs = Math.round(performance.now() - tLoad0);

function toAlignedMemory(filePath, alignment) {
  const buf = fs.readFileSync(filePath);
  const mem = new Module.AlignedMemory(buf.byteLength, alignment);
  mem.getByteArrayView().set(buf);
  return mem;
}

const tModel0 = performance.now();
const modelMem = toAlignedMemory(path.join(V21_DIR, "model.enes.intgemm.alphas.bin"), 256);
const lexMem = toAlignedMemory(path.join(V21_DIR, "lex.50.50.enes.s2t.bin"), 64);
const vocabMem = toAlignedMemory(path.join(V21_DIR, "vocab.enes.spm"), 64);
const vocabs = new Module.AlignedMemoryList();
vocabs.push_back(vocabMem);

const config = [
  "beam-size: 1", "normalize: 1.0", "word-penalty: 0", "max-length-break: 128",
  "mini-batch-words: 1024", "workspace: 128", "max-length-factor: 2.0", "skip-cost: true",
  "cpu-threads: 0", "quiet: true", "quiet-translation: true",
  "gemm-precision: int8shiftAlphaAll", "alignment: soft",
].join("\n");

const service = new Module.BlockingService({ cacheSize: 0 });
const model = new Module.TranslationModel(config, modelMem, lexMem, vocabs, null);
const modelLoadMs = Math.round(performance.now() - tModel0);

function translateOne(text) {
  const inputs = new Module.VectorString();
  inputs.push_back(text);
  const opts = new Module.VectorResponseOptions();
  opts.push_back({ qualityScores: false, alignment: false, html: false });
  const t0 = performance.now();
  const responses = service.translate(model, inputs, opts);
  const ms = Number((performance.now() - t0).toFixed(2));
  const out = responses.get(0).getTranslatedText();
  inputs.delete(); opts.delete(); responses.delete();
  return { ms, translatedText: out };
}

const TEST_SENTENCES = [
  { id: "jfk-recognized", en: "And so my fellow America, Ask not. What your country can do for you? Ask what you can do for your country." },
  { id: "jfk-clean", en: "And so, my fellow Americans: ask not what your country can do for you — ask what you can do for your country." },
  { id: "tech-subtitles", en: "This is a speech recognition test for SubtitleVx. Our goal is real time subtitles without any server." },
  { id: "meeting-phrase", en: "We need to deploy the service today without any downtime, and please verify the audio pipeline first." },
  { id: "idiom-conversation", en: "That makes a lot of sense, let's get straight to the point before we run out of time." },
  { id: "short-partial", en: "Thank you for listening to this test recording." },
];

translateOne("Hello world.");
const translations = TEST_SENTENCES.map((s) => {
  const res = translateOne(s.en);
  return { id: s.id, en: s.en, es: res.translatedText, ms: res.ms };
});
const latencies = translations.map((x) => x.ms).sort((a, b) => a - b);
const avgMs = Number((latencies.reduce((a, b) => a + b, 0) / latencies.length).toFixed(2));
const p95Ms = latencies[Math.min(latencies.length - 1, Math.ceil(0.95 * latencies.length) - 1)];

model.delete(); service.delete(); vocabs.delete();
const memEnd = process.memoryUsage();
const report = {
  executedAt: new Date().toISOString(),
  offlineOnly: true,
  engine: "bergamot-translator@v0.4.5",
  model: "mozilla/firefox-translations-models en->es v2.1 (base, int8)",
  license: "MPL-2.0",
  modelTotalMB: Number((entries.reduce((a, x) => a + x.bytes, 0) / 1048576).toFixed(2)),
  wasmInitMs, modelLoadMs, totalLoadMs: wasmInitMs + modelLoadMs,
  latencyMs: { min: latencies[0], avg: avgMs, p95: p95Ms, max: latencies[latencies.length - 1] },
  memoryMB: {
    rssStart: Number((memStart.rss / 1048576).toFixed(1)),
    rssEnd: Number((memEnd.rss / 1048576).toFixed(1)),
    rssDelta: Number(((memEnd.rss - memStart.rss) / 1048576).toFixed(1)),
    heapUsedEnd: Number((memEnd.heapUsed / 1048576).toFixed(1)),
  },
  files: entries,
  translations,
};

fs.writeFileSync(path.join(RESULTS_DIR, "bergamot-v21-benchmark-latest.json"), JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report, null, 2));
