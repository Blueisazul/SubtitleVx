// SubtitleVx — test del gate puro de vigencia de tr-recheck (Iter19).
// Uso: node scripts/translation-recheck-test.mjs (exit != 0 si falla).
import { execSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TMP = mkdtempSync(join(tmpdir(), "translation-recheck-test-"));
execSync(
  `npx tsc src/shared/translation-recheck.ts --outDir "${TMP}" --module commonjs --target es2020 --skipLibCheck`,
  { cwd: ROOT, stdio: "inherit" },
);
const { recheckGate } = await import(pathToFileURL(join(TMP, "translation-recheck.js")).href);

let t = 0;
const check = (cond, msg) => { t++; assert.ok(cond, msg); console.log("ok " + t + " - " + msg); };
const G = (runId, rid, phase, epoch, expected) => recheckGate(runId, rid, phase, epoch, expected);

// A. Sin sesión o con runId ajeno: mismatch (no se consulta ni se activa).
{
  check(G(null, "s1", "STT", 4, 4) === "session-mismatch", "A: sin sesión -> mismatch");
  check(G("s2", "s1", "STT", 4, 4) === "session-mismatch", "A: runId ajeno -> mismatch");
  check(G("", "s1", "STT", 4, 4) === "session-mismatch", "A: runId vacío -> mismatch");
}

// B. STOP o START nuevo durante el await: la época cambia y la continuación
// no puede aplicar sobre la sesión nueva.
{
  check(G("s1", "s1", "STT", 5, 4) === "session-changed", "B: STOP/nueva sesión (época) -> changed");
  check(G("s1", "s1", "IDLE", 4, 4) === "session-changed", "B: STOP (fase IDLE) -> changed");
  check(G("s1", "s1", "STOPPING", 5, 4) === "session-changed", "B: fase STOPPING -> changed");
  check(G("s1", "s1", "CAPTURING", 4, 4) === "ok", "B: CAPTURING vigente -> ok");
}

// C. Caso válido y revalidación tras activación: misma sesión, fase y época.
{
  check(G("s1", "s1", "STT", 9, 9) === "ok", "C: sesión vigente -> ok");
  check(G("s1", "s1", "STT", 10, 9) === "session-changed", "C: época posterior -> changed");
}

console.log("\nTRANSLATION-RECHECK-TEST OK (" + t + " checks)");
