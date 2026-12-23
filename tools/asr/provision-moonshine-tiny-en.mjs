// SubtitleVx-dev — Etapa 3B (autorizado AB-07): Aprovisionamiento verificado de
// Moonshine TinyStreaming EN (MIT) y fixture de audio EN de dominio público.
//
// 1. Consulta el manifiesto exacto desde el C ABI compilado de moonshine.wasm
//    (`sttDependencies("en", "2", false)`).
// 2. Verifica licencia oficial MIT (tag v0.1.5) y guarda LICENSE.txt.
// 3. Descarga los archivos canónicos en vendor/models/moonshine-tiny-streaming-en/,
//    comprueba tamaños exactos y genera manifest.sha256.json.
// 4. Descarga en-jfk.wav (discurso inaugural JFK 1961, Dominio Público) en samples/
//    y registra samples/MANIFEST.json.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadMoonshineModule, ModelArch } from "../../dist/vendor/moonshine/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const MODEL_DIR = path.join(ROOT, "vendor", "models", "moonshine-tiny-streaming-en");
const SAMPLES_DIR = path.join(ROOT, "samples");

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

async function fetchBuffer(url) {
  const resp = await fetch(url, { headers: { "User-Agent": "SubtitleVx-dev/1.0" } });
  if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${url}`);
  return Buffer.from(await resp.arrayBuffer());
}

fs.mkdirSync(MODEL_DIR, { recursive: true });
fs.mkdirSync(SAMPLES_DIR, { recursive: true });

console.log("[1/4] Consultando sttDependencies('en', '2', false) en moonshine.wasm...");
const mod = await loadMoonshineModule();
const rawManifest = mod.sttDependencies("en", String(ModelArch.TinyStreaming), false);
const depManifest = JSON.parse(rawManifest);
console.log("Manifest C ABI:", JSON.stringify(depManifest, null, 2));

console.log("[2/4] Verificando licencia oficial MIT (moonshine-ai/moonshine v0.1.5)...");
const licenseUrl = "https://raw.githubusercontent.com/moonshine-ai/moonshine/v0.1.5/LICENSE";
const licenseBuf = await fetchBuffer(licenseUrl);
const licenseText = licenseBuf.toString("utf8");
if (!/MIT License/i.test(licenseText) || !/Permission is hereby granted/i.test(licenseText)) {
  throw new Error("Verificación de licencia MIT fallida en " + licenseUrl);
}
fs.writeFileSync(path.join(MODEL_DIR, "LICENSE.txt"), licenseBuf);
console.log("LICENSE.txt verificado (MIT, " + licenseBuf.byteLength + " B)");

console.log("[3/4] Descargando y verificando archivos del modelo TinyStreaming EN...");
const manifestFiles = [];
const groups = depManifest.groups || [];
for (const g of groups) {
  for (const f of g.files || []) {
    const url = f.url || `${String(g.base_url).replace(/\/+$/, "")}/${String(f.name).replace(/^\/+/, "")}`;
    const dst = path.join(MODEL_DIR, f.name);
    let data;
    if (fs.existsSync(dst) && typeof f.size === "number" && fs.statSync(dst).size === f.size) {
      data = fs.readFileSync(dst);
      console.log(`  CACHE ${f.name} (${data.byteLength} B)`);
    } else {
      console.log(`  FETCH ${f.name} <- ${url}`);
      data = await fetchBuffer(url);
      if (typeof f.size === "number" && f.size >= 0 && data.byteLength !== f.size) {
        throw new Error(`Tamaño incorrecto para ${f.name}: esperado ${f.size}, obtenido ${data.byteLength}`);
      }
      fs.writeFileSync(dst, data);
      console.log(`  OK    ${f.name} (${data.byteLength} B)`);
    }
    manifestFiles.push({
      name: f.name,
      bytes: data.byteLength,
      sha256: sha256(data),
      sourceUrl: url,
    });
  }
}

const outManifest = {
  schemaVersion: 1,
  modelId: "moonshine-tiny-streaming-en",
  modelArch: "tiny_streaming",
  modelArchCode: ModelArch.TinyStreaming,
  language: "en",
  upstreamRef: "moonshine-ai/moonshine@v0.1.5",
  license: "MIT",
  licenseSource: licenseUrl,
  licenseSha256: sha256(licenseBuf),
  provisionedAt: new Date().toISOString(),
  files: manifestFiles,
};
fs.writeFileSync(path.join(MODEL_DIR, "manifest.sha256.json"), JSON.stringify(outManifest, null, 2) + "\n");
console.log("manifest.sha256.json escrito (" + manifestFiles.length + " archivos, " +
  (manifestFiles.reduce((a, x) => a + x.bytes, 0) / (1024 * 1024)).toFixed(2) + " MB totales)");

console.log("[4/4] Descargando fixture de audio EN de dominio público (en-jfk.wav)...");
const jfkUrl = "https://huggingface.co/datasets/Xenova/transformers.js-docs/resolve/main/jfk.wav";
const jfkPath = path.join(SAMPLES_DIR, "en-jfk.wav");
const jfkBuf = fs.existsSync(jfkPath) ? fs.readFileSync(jfkPath) : await fetchBuffer(jfkUrl);
if (!fs.existsSync(jfkPath)) fs.writeFileSync(jfkPath, jfkBuf);

const samplesManifest = {
  schemaVersion: 1,
  updatedAt: new Date().toISOString(),
  fixtures: [
    {
      id: "en-jfk",
      file: "en-jfk.wav",
      bytes: jfkBuf.byteLength,
      sha256: sha256(jfkBuf),
      language: "en",
      sourceUrl: jfkUrl,
      provenance: "John F. Kennedy Inaugural Address (January 20, 1961), US Federal Government work",
      license: "Public Domain",
      referenceEn: "And so, my fellow Americans: ask not what your country can do for you — ask what you can do for your country.",
      referenceEs: "Y así, mis compatriotas estadounidenses: no pregunten qué puede hacer su país por ustedes; pregunten qué pueden hacer ustedes por su país.",
    },
  ],
};
fs.writeFileSync(path.join(SAMPLES_DIR, "MANIFEST.json"), JSON.stringify(samplesManifest, null, 2) + "\n");
console.log("OK en-jfk.wav (" + jfkBuf.byteLength + " B, sha256=" + sha256(jfkBuf) + ")");
