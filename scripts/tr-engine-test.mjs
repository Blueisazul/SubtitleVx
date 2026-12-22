// SubtitleVx — test de regresión del adaptador Chrome Translator
// (Node 22, sin deps, sin Chrome, determinista). Compila
// src/translation/chrome-translator-engine.ts a CJS temporal y lo ejercita con
// un host falso que respeta la interfaz real (availability/create) y promesas
// controlables. No depende de Chrome, red ni TranslateKit.
//
// Cubre:
//   - validación de argumentos de create (source/target, superficie ausente)
//   - availability unavailable -> translator-unavailable
//   - availability downloadable/downloading/desconocido -> download-required
//     (NUNCA descarga silenciosa)
//   - success: availability available + create -> translate reutiliza instancia
//   - timeouts de availability/create/translate (acotados, no cuelgan)
//   - instancia inválida (sin translate) -> create-failed:bad-instance
//   - request inválida y target mismatch
//   - destroy() idempotente y best-effort (nunca lanza)
//   - creación tardía tras timeout: la instancia no se usa (no asignada)
//   - error del motor propagado
//   - sin timers pendientes al finalizar (withTimeout limpia sus timers)
// Uso: node scripts/tr-engine-test.mjs (exit != 0 si falla).
import { execSync } from "node:child_process";
import { mkdtempSync, existsSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TMP = mkdtempSync(join(tmpdir(), "tr-engine-test-"));
execSync(
  `npx tsc src/translation/chrome-translator-engine.ts --outDir "${TMP}" --module commonjs --target es2020 --skipLibCheck`,
  { cwd: ROOT, stdio: "inherit" },
);

// tsc puede anidar por rootDir; localizar el emitido sea cual sea la estructura.
function findFile(dir, name) {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) {
      const r = findFile(p, name);
      if (r) return r;
    } else if (e === name) {
      return p;
    }
  }
  return null;
}
const ENGINE_PATH = findFile(TMP, "chrome-translator-engine.js");
if (!ENGINE_PATH) throw new Error("no se emitió chrome-translator-engine.js en " + TMP);
const { ChromeTranslatorEngine } = await import(pathToFileURL(ENGINE_PATH).href);

let t = 0;
const log = (msg) => { t++; console.log("ok " + t + " - " + msg); };
const check = (cond, msg) => { assert.ok(cond, msg); log(msg); };
const flush = () => new Promise((r) => setImmediate(r));

// Contabilidad de timers: verifica que withTimeout limpia siempre su timer
// (sin recursos pendientes). Solo el motor usa setTimeout en estas pruebas.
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

function makeInstance(impl) {
  const inst = { translateCalls: 0, destroyed: 0 };
  inst.translate = function (text) {
    inst.translateCalls++;
    return impl ? impl(text) : Promise.resolve("[" + text + "]");
  };
  inst.destroy = function () { inst.destroyed++; };
  return inst;
}

function makeHost(opts = {}) {
  const calls = { availability: 0, create: 0 };
  const availability = opts.availability ?? (() => Promise.resolve("available"));
  const create = opts.create ?? (() => Promise.resolve(makeInstance()));
  return {
    calls,
    availability(o) { calls.availability++; return availability(o); },
    create(o) { calls.create++; return create(o); },
  };
}

// Espera un rechazo cuyo mensaje contenga `substr`.
async function rejects(p, substr, msg) {
  try {
    await p;
    assert.fail(msg + " (no rechazó)");
  } catch (e) {
    const m = String((e && e.message) || e);
    assert.ok(m.includes(substr), msg + " -> mensaje inesperado: " + m);
    log(msg);
  }
}

const base = { sourceLanguage: "en", targetLanguage: "es" };

// 1. Validación de argumentos de create.
{
  await rejects(ChromeTranslatorEngine.create(null), "translator-bad-sourceLanguage", "create(null) rechazado");
  await rejects(ChromeTranslatorEngine.create({ sourceLanguage: "", targetLanguage: "es", host: makeHost() }), "translator-bad-sourceLanguage", "sourceLanguage vacío rechazado");
  await rejects(ChromeTranslatorEngine.create({ sourceLanguage: "en", targetLanguage: "", host: makeHost() }), "translator-bad-targetLanguage", "targetLanguage vacío rechazado");
}

// 2. Superficie ausente: sin host y globalThis.Translator indefinido.
{
  check(typeof globalThis.Translator === "undefined", "precondición: globalThis.Translator indefinido en Node");
  await rejects(ChromeTranslatorEngine.create({ ...base }), "translator-surface-missing", "sin host ni superficie rechazado");
}

// 3. availability unavailable -> translator-unavailable.
{
  const host = makeHost({ availability: () => Promise.resolve("unavailable") });
  await rejects(ChromeTranslatorEngine.create({ ...base, host }), "translator-unavailable", "unavailable rechazado");
  check(host.calls.create === 0, "unavailable no intenta crear (sin descarga)");
}

// 4. downloadable/downloading/desconocido -> download-required (sin descarga sigilosa).
for (const state of ["downloadable", "downloading", "raro"]) {
  const host = makeHost({ availability: () => Promise.resolve(state) });
  await rejects(ChromeTranslatorEngine.create({ ...base, host }), "translator-download-required", "estado '" + state + "' exige descarga explícita");
  check(host.calls.create === 0, "estado '" + state + "' no crea instancia");
}

// 5. Success: availability available + create; translate reutiliza instancia.
{
  const host = makeHost();
  const eng = await ChromeTranslatorEngine.create({ ...base, host });
  check(eng.initialized === true, "engine inicializado tras available");
  check(eng.availability === "available", "availability registrada = available");
  check(host.calls.availability === 1 && host.calls.create === 1, "availability y create llamados una vez");
  const r1 = await eng.translate({ sessionId: "s", sourceId: "1", sourceSeq: 1, sourceText: "hello", targetLanguage: "es" });
  check(r1.translatedText === "[hello]", "translate devuelve texto traducido");
  const r2 = await eng.translate({ sessionId: "s", sourceId: "2", sourceSeq: 2, sourceText: "world", targetLanguage: "es" });
  check(r2.translatedText === "[world]" && host.calls.create === 1, "translate reutiliza la misma instancia (no recrea)");
  eng.destroy();
  check(eng.initialized === false, "destroy marca el engine como no inicializado");
}

// 6. Timeout de availability (acotado, no cuelga).
{
  const host = makeHost({ availability: () => new Promise(() => {}) });
  await rejects(ChromeTranslatorEngine.create({ ...base, host, availabilityTimeoutMs: 5 }), "translator-timeout:availability", "timeout de availability acotado");
}

// 7. Timeout de create (acotado, no cuelga).
{
  const host = makeHost({ create: () => new Promise(() => {}) });
  await rejects(ChromeTranslatorEngine.create({ ...base, host, createTimeoutMs: 5 }), "translator-timeout:create", "timeout de create acotado");
}

// 8. Instancia inválida (sin translate) -> create-failed:bad-instance.
{
  const host = makeHost({ create: () => Promise.resolve({}) });
  await rejects(ChromeTranslatorEngine.create({ ...base, host }), "translator-create-failed:bad-instance", "instancia sin translate rechazada");
}

// 9. Rechazo del host al crear: error envuelto y conservado.
{
  const host = makeHost({ create: () => Promise.reject(new Error("host-down")) });
  await rejects(ChromeTranslatorEngine.create({ ...base, host }), "translator-create-failed:host-down", "rechazo del host envuelto");
}

// 10. destroy() idempotente y best-effort (nunca lanza aunque destroy nativo falle).
{
  const host = makeHost({ create: () => Promise.resolve(makeInstance()) });
  const eng = await ChromeTranslatorEngine.create({ ...base, host });
  eng.destroy();
  eng.destroy();
  log("destroy() idempotente no lanza");

  const hostThrow = makeHost({
    create: () => Promise.resolve({ translate: async (x) => "[" + x + "]", destroy() { throw new Error("boom"); } }),
  });
  const eng2 = await ChromeTranslatorEngine.create({ ...base, host: hostThrow });
  eng2.destroy();
  check(eng2.initialized === false, "destroy best-effort no lanza aunque el destroy nativo falle");
}

// 11. translate: request inválida y target mismatch.
{
  const host = makeHost();
  const eng = await ChromeTranslatorEngine.create({ ...base, host });
  await rejects(eng.translate(null), "translator-bad-request:not-an-object", "request no-objeto rechazada");
  await rejects(eng.translate({ targetLanguage: "es" }), "translator-bad-request:sourceText", "sourceText no-string rechazado");
  await rejects(eng.translate({ sourceText: "x", targetLanguage: "fr" }), "translator-target-mismatch", "target mismatch rechazado");
}

// 12. timeout de translate (acotado) y error del motor propagado.
{
  const host = makeHost({ create: () => Promise.resolve(makeInstance(() => new Promise(() => {}))) });
  const eng = await ChromeTranslatorEngine.create({ ...base, host, translateTimeoutMs: 5 });
  await rejects(eng.translate({ sourceText: "x", targetLanguage: "es" }), "translator-timeout:translate", "timeout de translate acotado");

  const hostErr = makeHost({ create: () => Promise.resolve(makeInstance(() => Promise.reject(new Error("engine-boom")))) });
  const engErr = await ChromeTranslatorEngine.create({ ...base, host: hostErr });
  await rejects(engErr.translate({ sourceText: "x", targetLanguage: "es" }), "engine-boom", "error del motor propagado sin enmascarar");
}

// 13. Creación tardía tras timeout: la instancia no se asigna ni se usa.
{
  const d = deferred();
  const late = makeInstance();
  const host = makeHost({ create: () => d.p });
  await rejects(ChromeTranslatorEngine.create({ ...base, host, createTimeoutMs: 5 }), "translator-timeout:create", "create timeout antes de la tardía");
  d.resolve(late);
  await flush();
  check(late.translateCalls === 0, "la instancia tardía nunca se usa (no quedó asignada)");
  check(late.destroyed === 1, "la instancia tardía se destruye (no queda Translator huérfano)");
}

// 14. Sin timers pendientes tras todas las pruebas (withTimeout limpia siempre).
{
  await flush();
  check(liveTimers === 0, "sin timers pendientes (liveTimers=0)");
}

console.log("\nTR-ENGINE-TEST OK (" + t + " checks)");
