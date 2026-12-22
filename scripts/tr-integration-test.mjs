// SubtitleVx — test de INTEGRACIÓN scheduler de traducción + adaptador Chrome
// Translator reales (Node 22, sin Chrome, sin red). A diferencia de las suites
// unitarias, aquí el scheduler consume el adaptador REAL: verifica el contrato
// entre ambos módulos (no cada uno por separado).
//
// Cubre:
//   - camino feliz: updated + completed -> eventos updated/completed emitidos.
//   - fallo del motor: emite status "error" (texto vacío) y el STT NO se detiene.
//   - timeout del motor: acotado, se degrada a "error", sin timers pendientes.
//   - STOP con translate en vuelo: la resolución tardía cuenta postStop y no se emite.
//   - aislamiento entre sesiones: dos schedulers/engines no se contaminan.
// Uso: node scripts/tr-integration-test.mjs (exit != 0 si falla).
import { execSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TMP = mkdtempSync(join(tmpdir(), "tr-integration-test-"));
execSync(
  `"${process.execPath}" tools/typescript/bin/tsc src/shared/translation-scheduler.ts src/shared/messages.ts src/translation/chrome-translator-engine.ts --outDir "${TMP}" --module commonjs --target es2020 --skipLibCheck --typeRoots tools/empty-types`,
  { cwd: ROOT, stdio: "inherit" },
);
const SCHED = await import(pathToFileURL(join(TMP, "shared", "translation-scheduler.js")).href);
const ENG = await import(pathToFileURL(join(TMP, "translation", "chrome-translator-engine.js")).href);
const { createTranslationScheduler } = SCHED;
const { ChromeTranslatorEngine } = ENG;

let t = 0;
const check = (cond, msg) => { t++; assert.ok(cond, msg); console.log("ok " + t + " - " + msg); };
const flush = () => new Promise((r) => setImmediate(r));

let liveTimers = 0;
const _setTimeout = globalThis.setTimeout;
const _clearTimeout = globalThis.clearTimeout;
globalThis.setTimeout = function (fn, ms, ...rest) { const id = _setTimeout(fn, ms, ...rest); liveTimers++; return id; };
globalThis.clearTimeout = function (id) { if (id !== undefined && id !== null) liveTimers--; return _clearTimeout(id); };

function deferred() {
  let resolve, reject;
  const p = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { p, resolve, reject };
}

// Host falso: cada translate() devuelve un deferred controlable por el test.
function makeHost() {
  const calls = [];
  return {
    calls,
    availability: () => Promise.resolve("available"),
    create: () => Promise.resolve({ translate: (text) => { const d = deferred(); calls.push({ text, d }); return d.p; }, destroy() {} }),
  };
}

function stt(sessionId, id, kind, text, seq) {
  return { version: 1, type: "stt-event", sessionId, seq, tSendMs: 1, tWallMs: 1, audioMsFed: 1, kind, id, text };
}

async function harness(engineOpts = {}) {
  const host = makeHost();
  const engine = await ChromeTranslatorEngine.create({ sourceLanguage: "en", targetLanguage: "es", host, ...engineOpts });
  const emitted = [];
  const sched = createTranslationScheduler("es", engine, (e) => emitted.push(e));
  return { host, engine, emitted, sched };
}

// A. Camino feliz: updated + completed se emiten con el texto traducido real.
{
  const { host, emitted, sched } = await harness();
  sched.accept(stt("S", "id1", "updated", "hello", 1));
  host.calls[0].d.resolve("HOLA");
  await flush();
  sched.accept(stt("S", "id1", "completed", "hello world", 2));
  host.calls[1].d.resolve("HOLA MUNDO");
  await flush();
  check(emitted.length === 2 && emitted[0].status === "updated" && emitted[0].translatedText === "HOLA", "A: updated emitido con traducción real");
  check(emitted[1].status === "completed" && emitted[1].translatedText === "HOLA MUNDO", "A: completed emitido con traducción real");
  const m = sched.getMetrics();
  check(m.appliedUpdated === 1 && m.appliedCompleted === 1, "A: métricas appliedUpdated/appliedCompleted");
}

// B. Fallo del motor: se degrada a status "error" y el STT continúa.
{
  const { host, emitted, sched } = await harness();
  sched.accept(stt("S", "id1", "updated", "bad", 1));
  host.calls[0].d.reject(new Error("translator-create-failed:host-down"));
  await flush();
  check(emitted.length === 1 && emitted[0].status === "error" && emitted[0].translatedText === "", "B: fallo del motor -> status error con texto vacío");
  check(sched.getMetrics().errors === 1, "B: errors=1");
  sched.accept(stt("S", "id1", "updated", "good", 2));
  check(host.calls.length === 2, "B: un fallo no detiene el STT (siguiente solicitud emitida)");
  host.calls[1].d.resolve("BUENO");
  await flush();
  check(emitted.length === 2 && emitted[1].status === "updated", "B: recuperación tras el fallo");
}

// C. Timeout del motor: acotado, se degrada a "error" y no deja timers.
{
  const { host, emitted, sched } = await harness({ translateTimeoutMs: 5 });
  sched.accept(stt("S", "id1", "updated", "slow", 1));
  check(host.calls.length === 1, "C: se solicitó la traducción");
  await new Promise((r) => _setTimeout(r, 30)); // > timeout (timer propio, no contabilizado)
  await flush();
  check(emitted.length === 1 && emitted[0].status === "error" && String(emitted[0].error).includes("timeout"), "C: timeout -> status error con causa de timeout");
  check(liveTimers === 0, "C: el timeout no deja timers pendientes");
}

// D. STOP con translate en vuelo: la resolución tardía no se emite (postStop).
{
  const { host, emitted, sched } = await harness();
  sched.accept(stt("S", "id1", "updated", "x", 1));
  sched.stopSession("S");
  host.calls[0].d.resolve("X");
  await flush();
  check(emitted.length === 0, "D: la resolución posterior a STOP no se emite");
  check(sched.getMetrics().postStop === 1, "D: contabilizada postStop=1");
}

// E. Aislamiento entre sesiones: dos schedulers/engines reales no se contaminan.
{
  const a = await harness();
  const b = await harness();
  a.sched.accept(stt("A", "idA", "updated", "uno", 1));
  b.sched.accept(stt("B", "idB", "updated", "two", 1));
  a.sched.stopSession("A");
  b.host.calls[0].d.resolve("DOS");
  await flush();
  a.host.calls[0].d.resolve("UNO");
  await flush();
  check(b.emitted.length === 1 && b.emitted[0].sessionId === "B", "E: la sesión B se emite con normalidad");
  check(a.emitted.length === 0, "E: la sesión A (detenida) no emite");
  check(b.sched.getMetrics().postStop === 0 && a.sched.getMetrics().postStop === 1, "E: postStop aislado por sesión");
}

console.log("\nTR-INTEGRATION-TEST OK (" + t + " checks)");


