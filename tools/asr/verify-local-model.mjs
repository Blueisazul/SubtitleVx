// SubtitleVx-dev — Etapa 3B: Verificador offline de pesos locales Moonshine.
//
// Comprueba que vendor/models/moonshine-tiny-streaming-en/ contiene los 7 archivos
// canónicos de TinyStreaming EN, LICENSE.txt y manifest.sha256.json con tamaños y
// hashes SHA-256 exactos. Sin red, sin descargas.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const MODEL_DIR = path.join(ROOT, "vendor", "models", "moonshine-tiny-streaming-en");
const REQUIRED = [
  "frontend.model.ort",
  "frontend.weights.ort",
  "encoder.ort",
  "adapter.ort",
  "cross_kv.ort",
  "decoder_kv.ort",
  "streaming_config.json",
  "tokenizer.bin",
];

function sha256File(p) {
  return createHash("sha256").update(fs.readFileSync(p)).digest("hex");
}

const result = {
  checkedAt: new Date().toISOString(),
  modelDir: MODEL_DIR,
  present: fs.existsSync(MODEL_DIR),
  hasLicense: fs.existsSync(path.join(MODEL_DIR, "LICENSE.txt")),
  hasManifest: fs.existsSync(path.join(MODEL_DIR, "manifest.sha256.json")),
  files: [],
  errors: [],
  ok: false,
};

if (!result.present) {
  result.errors.push("Directorio de pesos locales no existe aún (aprovisionamiento pendiente de autorización)");
} else {
  if (!result.hasLicense) result.errors.push("Falta LICENSE.txt (MIT)");
  if (!result.hasManifest) result.errors.push("Falta manifest.sha256.json");
  let manifest = null;
  if (result.hasManifest) {
    try { manifest = JSON.parse(fs.readFileSync(path.join(MODEL_DIR, "manifest.sha256.json"), "utf8")); }
    catch (e) { result.errors.push("manifest.sha256.json inválido: " + e.message); }
  }
  const byName = new Map((manifest?.files || []).map((f) => [f.name, f]));
  for (const name of REQUIRED) {
    const p = path.join(MODEL_DIR, name);
    if (!fs.existsSync(p)) {
      result.errors.push("Falta archivo requerido: " + name);
      continue;
    }
    const bytes = fs.statSync(p).size;
    const sha256 = sha256File(p);
    const decl = byName.get(name);
    if (!decl) result.errors.push("Archivo ausente en manifest.sha256.json: " + name);
    else {
      if (decl.bytes !== bytes) result.errors.push(`Tamaño no coincide para ${name}: ${bytes} != ${decl.bytes}`);
      if (String(decl.sha256).toLowerCase() !== sha256) result.errors.push(`SHA-256 no coincide para ${name}`);
    }
    result.files.push({ name, bytes, sha256 });
  }
}

result.ok = result.errors.length === 0;
console.log(JSON.stringify(result, null, 2));
if (!result.ok) process.exit(1);
