// PoC-1B-1 — matriz Tiny vs Base x backends (Node 22, sin deps).
// Ejecuta celdas secuencialmente (WebGPU en headed, WASM en headless) para métricas
// comparables en el mismo host. Guarda forensics/poc-1b-1-matrix.json.
// Uso: node scripts/stt-matrix.mjs
// Requiere: servidor HTTP sirviendo dist/ en 8123 (ver stt-server.cjs en temp).
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const BASE_URL = "http://127.0.0.1:8123/stt-test.html";
const SAMPLES = "en,ko,en-30s,ja-30s,ko-30s,es-30s,en-60s";

// Celdas: webgpu headed (GPU real), wasm headless. ja (nativo sin ref) excluido de la
// matriz WER; se mantiene fuera como chequeo cualitativo manual.
const CELLS = [
  { model: "tiny", device: "webgpu", dtype: "fp32", runner: "headed" },
  { model: "tiny", device: "webgpu", dtype: "fp16", runner: "headed" },
  { model: "tiny", device: "wasm", dtype: "q8", runner: "headless" },
  { model: "base", device: "webgpu", dtype: "fp32", runner: "headed" },
  { model: "base", device: "webgpu", dtype: "fp16", runner: "headed" },
  { model: "base", device: "wasm", dtype: "q8", runner: "headless" },
];

function runCell(cell) {
  const url = `${BASE_URL}?auto=1&device=${cell.device}&dtype=${cell.dtype}&model=${cell.model}&samples=${SAMPLES}`;
  const script = join(ROOT, "scripts", cell.runner === "headed" ? "stt-headed.mjs" : "stt-headless.mjs");
  return new Promise((resolve) => {
    const p = spawn("node", [script, url, "900000"], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (d) => { out += d; process.stdout.write("[" + cell.model + "/" + cell.device + "/" + cell.dtype + "] " + d); });
    p.stderr.on("data", (d) => { process.stdout.write("[ERR] " + d); });
    p.on("close", (code) => {
      const m = out.match(/RESULT_JSON_BEGIN\n([\s\S]*?)\nRESULT_JSON_END/);
      if (m) { try { resolve({ cell, ok: true, result: JSON.parse(m[1]) }); return; } catch { /* noop */ } }
      resolve({ cell, ok: false, exitCode: code, tail: out.slice(-2000) });
    });
  });
}

const results = [];
for (const c of CELLS) {
  console.log("\n=== CELDA " + c.model + "/" + c.device + "/" + c.dtype + " (" + c.runner + ") ===");
  results.push(await runCell(c));
}
mkdirSync(join(ROOT, "forensics"), { recursive: true });
writeFileSync(join(ROOT, "forensics", "poc-1b-1-matrix.json"), JSON.stringify({ date: new Date().toISOString(), cells: results }, null, 1));
const fails = results.filter((r) => !r.ok).length;
console.log("\nMATRIX DONE. celdas=" + results.length + " fallos=" + fails);
process.exit(fails === 0 ? 0 : 1);
