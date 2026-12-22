// SubtitleVx — test de regresión del pipeline local (scripts/ci.mjs).
// Verifica que ci.mjs se detiene ante el primer fallo, propaga exit != 0 y NO
// ejecuta las etapas posteriores. Usa el fallo controlado (SUBTITLEVX_CI_FAKE_FAIL)
// para no alterar el producto ni provocar recursión con la propia batería.
// Uso: node scripts/ci-test.mjs (exit != 0 si falla).
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CI = join(ROOT, "scripts", "ci.mjs");

let t = 0;
const check = (cond, msg) => { t++; assert.ok(cond, msg); console.log("ok " + t + " - " + msg); };

function runCi(failStage, tracePath) {
  return spawnSync(process.execPath, [CI], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, SUBTITLEVX_CI_FAKE_FAIL: failStage, SUBTITLEVX_CI_TRACE: tracePath },
  });
}
const stagesOf = (tracePath) => readFileSync(tracePath, "utf8").trim().split(/\r?\n/).filter(Boolean);

const base = mkdtempSync(join(tmpdir(), "ci-test-"));
try {
  // 1. Falla en la primera etapa: no se lanza ninguna posterior.
  {
    const trace = join(base, "stage1.txt");
    const r = runCi("check", trace);
    check(r.status !== 0, "fallo en 'check' -> exit != 0");
    check(stagesOf(trace).join(",") === "check", "solo 'check' se lanzó; el resto no");
  }

  // 2. Falla en 'test': 'check' se lanza, 'build'/'verify' no.
  {
    const trace = join(base, "stage2.txt");
    const r = runCi("test", trace);
    check(r.status !== 0, "fallo en 'test' -> exit != 0");
    check(stagesOf(trace).join(",") === "check,test", "se detiene en 'test' (sin build ni verify)");
  }
} finally {
  rmSync(base, { recursive: true, force: true });
}

console.log("\nCI-TEST OK (" + t + " checks)");
