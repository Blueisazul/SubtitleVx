// SubtitleVx — test de regresión del scheduler de traducción (Node 22, sin deps,
// sin Chrome). Compila src/shared/translation-scheduler.ts + messages.ts a CJS
// temporal y ejercita la política latest-wins con un motor controlable.
//
// Cubre las prioridades de integración del producto:
//   - latest-wins por fuente: una resolución tardía obsoleta NO se aplica (stale).
//   - STOP: las resoluciones posteriores cuentan postStop y no se emiten.
//   - completed: aplica el final; un segundo final se suprime (duplicateFinals).
//   - error del motor: emite status "error" sin inventar final y SIN latch (se
//     siguen procesando eventos posteriores de la misma fuente).
//   - aislamiento entre sesiones: stopSession(A) no afecta a B; sin contaminación.
//   - eventos inválidos y `started` se rechazan/ignoran sin solicitar traducción.
//   - missingFinals: un completed que falla queda contabilizado.
// Uso: node scripts/tr-sched-test.mjs (exit != 0 si falla).
import { execSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TMP = mkdtempSync(join(tmpdir(), "tr-sched-test-"));
execSync(
  `"${process.execPath}" tools/typescript/bin/tsc src/shared/translation-scheduler.ts src/shared/messages.ts --outDir "${TMP}" --module commonjs --target es2020 --skipLibCheck --typeRoots tools/empty-types`,
  { cwd: ROOT, stdio: "inherit" },
);
const SCHED = await import(pathToFileURL(join(TMP, "translation-scheduler.js")).href);
const { createTranslationScheduler } = SCHED;

let t = 0;
const check = (cond, msg) => { t++; assert.ok(cond, msg); console.log("ok " + t + " - " + msg); };
const flush = () => new Promise((r) => setImmediate(r));

function defer() {
  let resolve, reject;
  const p = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { p, resolve, reject };
}

// Motor controlable: cada translate() devuelve un deferred que el test resuelve
// o rechaza a voluntad (para provocar carreras deterministas).
function makeEngine() {
  const calls = [];
  return {
    calls,
    translate(req) { const d = defer(); calls.push({ req, d }); return d.p; },
  };
}

// SttEvent v1 válido con seq explícito (el test controla el orden).
function stt(sessionId, id, kind, text, seq) {
  return {
    version: 1, type: "stt-event", sessionId, seq,
    tSendMs: 1, tWallMs: 1, audioMsFed: 1, kind, id, text,
  };
}

function harness() {
  const engine = makeEngine();
  const emitted = [];
  const sched = createTranslationScheduler("es", engine, (e) => emitted.push(e));
  return { engine, emitted, sched };
}

// A. latest-wins: la resolución tardía obsoleta NO se aplica.
{
  const { engine, emitted, sched } = harness();
  sched.accept(stt("S", "id1", "updated", "hello", 1));
  sched.accept(stt("S", "id1", "updated", "hello world", 2));
  check(engine.calls.length === 2, "A: dos solicitudes emitidas");
  engine.calls[1].d.resolve({ translatedText: "HOLA MUNDO" }); // el más nuevo resuelve primero
  await flush();
  check(emitted.length === 1 && emitted[0].sourceSeq === 2 && emitted[0].status === "updated", "A: se aplica solo el más nuevo (seq2)");
  engine.calls[0].d.resolve({ translatedText: "HOLA" }); // el obsoleto resuelve tarde
  await flush();
  const m = sched.getMetrics();
  check(emitted.length === 1, "A: la resolución tardía obsoleta no se emite");
  check(m.stale === 1, "A: contabilizada como stale=1");
  check(m.superseded === 1, "A: la solicitud previa se contó como superseded");
}

// B. Duplicado: mismo texto en updated no genera nueva solicitud.
{
  const { engine, sched } = harness();
  sched.accept(stt("S", "id1", "updated", "same", 1));
  engine.calls[0].d.resolve({ translatedText: "IGUAL" });
  await flush();
  sched.accept(stt("S", "id1", "updated", "same", 2));
  check(engine.calls.length === 1, "B: el updated duplicado no solicita traducción");
  check(sched.getMetrics().duplicate === 1, "B: contabilizado duplicate=1");
}

// C. completed: aplica final; un segundo final del mismo id se suprime.
{
  const { engine, emitted, sched } = harness();
  sched.accept(stt("S", "id1", "updated", "a", 1));
  engine.calls[0].d.resolve({ translatedText: "A" });
  await flush();
  sched.accept(stt("S", "id1", "completed", "a done", 2));
  engine.calls[1].d.resolve({ translatedText: "A LISTO" });
  await flush();
  check(emitted.length === 2 && emitted[1].status === "completed", "C: el completed se aplica como final");
  check(sched.getMetrics().appliedCompleted === 1, "C: appliedCompleted=1");
  sched.accept(stt("S", "id1", "completed", "a done again", 3));
  engine.calls[2].d.resolve({ translatedText: "OTRA VEZ" });
  await flush();
  check(emitted.length === 2, "C: un segundo final del mismo id no se emite");
  check(sched.getMetrics().duplicateFinals === 1, "C: duplicateFinals=1");
  check(sched.getMetrics().frozen === 0, "C: un final duplicado no cuenta como frozen (categorías disjuntas)");
}

// D. STOP: las resoluciones posteriores no se aplican (postStop) y los eventos
// nuevos del mismo sessionId se rechazan.
{
  const { engine, emitted, sched } = harness();
  sched.accept(stt("S", "id1", "updated", "x", 1));
  sched.stopSession("S");
  const acceptedBefore = sched.getMetrics().accepted;
  sched.accept(stt("S", "id2", "updated", "y", 2));
  check(sched.getMetrics().accepted === acceptedBefore, "D: tras STOP no se aceptan eventos nuevos");
  engine.calls[0].d.resolve({ translatedText: "X" });
  await flush();
  check(emitted.length === 0, "D: la resolución posterior a STOP no se emite");
  check(sched.getMetrics().postStop === 1, "D: contabilizada postStop=1");
}

// E. Error del motor: emite status "error", no inventa final y no bloquea.
{
  const { engine, emitted, sched } = harness();
  sched.accept(stt("S", "id1", "updated", "bad", 1));
  engine.calls[0].d.reject(new Error("translator-timeout:translate:10ms"));
  await flush();
  check(emitted.length === 1 && emitted[0].status === "error" && emitted[0].translatedText === "", "E: fallo → status error con texto vacío");
  check(emitted[0].error && emitted[0].error.includes("timeout"), "E: el error conserva la causa");
  check(sched.getMetrics().errors === 1, "E: errors=1");
  sched.accept(stt("S", "id1", "updated", "good", 2));
  check(engine.calls.length === 2, "E: un fallo no bloquea la siguiente solicitud (sin latch)");
  engine.calls[1].d.resolve({ translatedText: "BUENO" });
  await flush();
  check(emitted.length === 2 && emitted[1].status === "updated", "E: recuperación tras error");
}

// F. Aislamiento entre sesiones: stopSession(A) no contamina a B.
{
  const { engine, emitted, sched } = harness();
  sched.accept(stt("A", "idA", "updated", "uno", 1));
  sched.accept(stt("B", "idB", "updated", "two", 1));
  sched.stopSession("A");
  engine.calls[1].d.resolve({ translatedText: "DOS" }); // B resuelve
  await flush();
  engine.calls[0].d.resolve({ translatedText: "UNO" }); // A resuelve tarde
  await flush();
  check(emitted.length === 1 && emitted[0].sessionId === "B", "F: solo B se emite; A queda postStop");
  check(sched.getMetrics().postStop === 1, "F: postStop=1 (solo A)");
}

// G. stopSession con prefijo común no afecta a la sesión vecina (separador '|').
{
  const { engine, emitted, sched } = harness();
  sched.accept(stt("s1", "id1", "updated", "a", 1));
  sched.accept(stt("s1-extra", "id2", "updated", "b", 1));
  sched.stopSession("s1");
  engine.calls[1].d.resolve({ translatedText: "B" }); // s1-extra sigue viva
  await flush();
  check(emitted.length === 1 && emitted[0].sessionId === "s1-extra", "G: la sesión de prefijo vecino no se detiene");
}

// H. `started` ignorado y eventos inválidos rechazados (sin solicitud).
{
  const { engine, sched } = harness();
  sched.accept(stt("S", "id1", "started", "hi", 1));
  check(engine.calls.length === 0, "H: kind started no solicita traducción");
  const before = sched.getMetrics().accepted;
  sched.accept({});
  sched.accept(stt("S", "id2", "updated", "x".repeat(201), 2)); // texto > 200 chars
  check(sched.getMetrics().accepted === before, "H: eventos inválidos rechazados sin aceptar");
}

// I. missingFinals: un completed que falla queda contabilizado.
{
  const { engine, sched } = harness();
  sched.accept(stt("S", "id1", "completed", "final", 1));
  engine.calls[0].d.reject(new Error("boom"));
  await flush();
  check(sched.getMetrics().failedCompleted === 1, "I: failedCompleted=1");
  check(sched.getMetrics().missingFinals === 1, "I: missingFinals=1 (final solicitado sin aplicar)");
}

// J. FROZEN: tras aplicar el final, los eventos no-finales posteriores de esa
// fuente se descartan (frozen), sin solicitar traducción; la sesión y otras
// fuentes siguen vivas.
{
  const { engine, emitted, sched } = harness();
  sched.accept(stt("S", "id1", "updated", "a", 1));
  engine.calls[0].d.resolve({ translatedText: "A" });
  await flush();
  sched.accept(stt("S", "id1", "completed", "done", 2));
  engine.calls[1].d.resolve({ translatedText: "LISTO" });
  await flush();
  const callsAfterFinal = engine.calls.length;
  const emittedAfterFinal = emitted.length;
  sched.accept(stt("S", "id1", "updated", "late", 3)); // intermedio tardío post-final
  check(engine.calls.length === callsAfterFinal, "J: tras el final no se solicita traducción de eventos intermedios");
  check(emitted.length === emittedAfterFinal, "J: el intermedio tardío no se emite");
  check(sched.getMetrics().frozen === 1, "J: descartado como frozen=1");
  // Otra fuente de la MISMA sesión no está congelada.
  sched.accept(stt("S", "id2", "updated", "otra", 4));
  check(engine.calls.length === callsAfterFinal + 1, "J: otra fuente de la misma sesión sigue viva (freeze por fuente)");
}

// K. FROZEN no afecta a una fuente distinta ya finalizada: cada fuente congela
// de forma independiente; las métricas se acumulan sin interferencias.
{
  const { engine, sched } = harness();
  sched.accept(stt("S", "idA", "completed", "a", 1));
  engine.calls[0].d.resolve({ translatedText: "A" });
  await flush();
  sched.accept(stt("S", "idA", "changed", "a-late", 2));       // congelada -> frozen
  sched.accept(stt("S", "idB", "updated", "b", 3));            // viva
  engine.calls[1].d.resolve({ translatedText: "B" });
  await flush();
  check(sched.getMetrics().frozen === 1 && sched.getMetrics().appliedUpdated === 1, "K: congelada idA (frozen=1) e idB aplicada (appliedUpdated=1)");
}

// L. Réinicio de epoch: una instancia NUEVA del scheduler (nueva sesión) arranca
// descongelada; el freeze no es estado global. Es el mecanismo real de reset
// (el offscreen crea scheduler+engine por sesión).
{
  const a = harness();
  a.sched.accept(stt("S", "id1", "completed", "x", 1));
  a.engine.calls[0].d.resolve({ translatedText: "X" });
  await flush();
  check(a.sched.getMetrics().frozen === 0 && a.sched.getMetrics().appliedCompleted === 1, "L: instancia A finaliza");
  const b = harness();
  b.sched.accept(stt("S", "id1", "updated", "y", 1));
  check(b.engine.calls.length === 1, "L: una instancia nueva (nueva sesión) no hereda el freeze");
}

// M. Error tardío de una petición obsoleta: si otra más nueva ya se aplicó, el
// rechazo viejo NO emite status "error" (no apaga el último texto bueno).
{
  const { engine, emitted, sched } = harness();
  sched.accept(stt("S", "id1", "updated", "viejo", 1));
  sched.accept(stt("S", "id1", "updated", "nuevo", 2));
  engine.calls[1].d.resolve({ translatedText: "NUEVO" });
  await flush();
  check(emitted.length === 1 && emitted[0].sourceSeq === 2, "M: se aplica el más nuevo");
  engine.calls[0].d.reject(new Error("translator-timeout:translate"));
  await flush();
  check(emitted.length === 1, "M: el error obsoleto no se emite");
  check(sched.getMetrics().stale === 1 && sched.getMetrics().errors === 0,
    "M: cuenta stale=1, errors=0 (no es un fallo vigente)");
  // Un error de la petición vigente sí se emite (sin regresión).
  sched.accept(stt("S", "id1", "updated", "otro", 3));
  engine.calls[2].d.reject(new Error("boom"));
  await flush();
  check(emitted.length === 2 && emitted[1].status === "error", "M: el error de la petición vigente sí se emite");
}

console.log("\nTR-SCHED-TEST OK (" + t + " checks)");


