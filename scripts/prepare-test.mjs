// SubtitleVx — test del flujo de preparación explícita EN→ES sin Chrome.
// Compila src/prepare.ts junto a translation-ux.ts y lo ejecuta contra un DOM
// mínimo y un Translator falso. Cubre: timeout acotado, resolución tardía que
// no reactiva la UI, éxito, doble clic y rechazo NotSupportedError.
//
// Uso: node scripts/prepare-test.mjs (exit != 0 si falla).
import { execSync } from "node:child_process";
import { appendFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TMP = mkdtempSync(join(tmpdir(), "prepare-test-"));
const require = createRequire(import.meta.url);
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;

execSync(
  `npx tsc src/chrome.d.ts src/shared/translation-ux.ts src/prepare.ts --outDir "${TMP}" --module commonjs --target es2020 --skipLibCheck`,
  { cwd: ROOT, stdio: "inherit" },
);

appendFileSync(join(TMP, "shared", "translation-ux.js"), "\nmodule.exports.SvxTrUx = SvxTrUx;\n");
const UX = require(join(TMP, "shared", "translation-ux.js")).SvxTrUx;
const PREPARE_PATH = join(TMP, "prepare.js");

let t = 0;
const check = (cond, msg) => { t++; assert.ok(cond, msg); console.log("ok " + t + " - " + msg); };
const flush = () => new Promise((r) => setImmediate(r));

// Acelera los timeouts de producción (120 s, 5 s, 3 s) sin tocar el código.
globalThis.setTimeout = (fn, ms, ...args) => realSetTimeout(fn, ms >= 1000 ? 25 : ms, ...args);
globalThis.clearTimeout = (id) => realClearTimeout(id);

const ELEMENT_IDS = ["prState", "prNote", "prBar", "prBarFill", "btnPrepare", "btnClose"];
let elems = {};
let domReady = null;

function makeElement(id) {
  return {
    id, textContent: "", hidden: false, disabled: false, style: { width: "" }, listeners: {},
    addEventListener(type, fn) { this.listeners[type] = fn; },
    click() { if (this.listeners.click) this.listeners.click(); },
  };
}

function boot(translator) {
  elems = Object.fromEntries(ELEMENT_IDS.map((id) => [id, makeElement(id)]));
  domReady = null;
  globalThis.document = {
    getElementById: (id) => elems[id] || null,
    addEventListener: (type, fn) => { if (type === "DOMContentLoaded") domReady = fn; },
  };
  globalThis.chrome = {
    runtime: {
      lastError: null,
      sendMessage(_msg, cb) { if (cb) cb({ ok: false, error: "no-session" }); },
    },
    tabs: { getCurrent(cb) { cb(null); }, remove() {} },
  };
  globalThis.SvxTrUx = UX;
  globalThis.Translator = translator;
  delete require.cache[require.resolve(PREPARE_PATH)];
  require(PREPARE_PATH);
  assert.equal(typeof domReady, "function", "prepare.js registra DOMContentLoaded");
  domReady();
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function settle(ms = 40) {
  await flush();
  await new Promise((r) => realSetTimeout(r, ms));
  await flush();
}

function read() {
  return {
    state: elems.prState.textContent,
    note: elems.prNote.textContent,
    width: elems.prBarFill.style.width,
    barHidden: elems.prBar.hidden,
    btnHidden: elems.btnPrepare.hidden,
    btnDisabled: elems.btnPrepare.disabled,
    btnText: elems.btnPrepare.textContent,
  };
}

async function ready(translator) {
  boot(translator);
  await settle(10);
  return read();
}

// A. Disponible para preparar: botón visible, habilitado y con etiqueta.
{
  const state = await ready({ availability: () => Promise.resolve("downloadable"), create: () => new Promise(() => {}) });
  check(state.btnHidden === false && state.btnDisabled === false, "A: botón de preparación visible y habilitado");
  check(state.btnText === "Preparar traducción ES", "A: etiqueta de preparación");
}

// B. create() bloqueado: timeout acotado, UI recuperable y sin éxito tardío.
{
  const d = deferred();
  let created = 0;
  const late = { destroy() { this.destroyed = true; }, destroyed: false };
  const state = await ready({ availability: () => Promise.resolve("downloadable"), create: () => { created++; return d.promise; } });
  assert.equal(state.btnHidden, false);
  elems.btnPrepare.click();
  check(created === 1, "B: create() solicitado");
  check(read().state === "Preparando traducción…", "B: estado inicial de preparación");
  check(read().btnDisabled === true, "B: no se puede duplicar mientras prepara");
  await settle(60);
  const afterTimeout = read();
  check(afterTimeout.state === "No se pudo preparar", "B: timeout -> estado de fallo");
  check(/tardó demasiado/.test(afterTimeout.note), "B: timeout -> mensaje accionable");
  check(afterTimeout.btnHidden === false && afterTimeout.btnDisabled === false, "B: timeout -> se puede reintentar");
  check(afterTimeout.barHidden === true, "B: timeout -> barra oculta");
  d.resolve(late);
  await settle(20);
  check(late.destroyed === true, "B: resolución tardía -> instancia destruida");
  check(read().state === "No se pudo preparar", "B: resolución tardía no reactiva la UI");
  check(read().btnText === "Preparar traducción ES", "B: resolución tardía no cambia el botón");
}

// C. Éxito: estado preparado, disponibilidad available y botón oculto.
{
  const inst = { destroyed: false, destroy() { this.destroyed = true; } };
  const state = await ready({ availability: () => Promise.resolve("downloadable"), create: () => Promise.resolve(inst) });
  assert.equal(state.btnHidden, false);
  elems.btnPrepare.click();
  await settle(40);
  const done = read();
  check(done.state === "Traducción preparada", "C: éxito -> estado preparado");
  check(done.barHidden === false && done.width === "100%", "C: éxito -> progreso 100%");
  check(done.btnHidden === true, "C: éxito -> botón oculto");
  check(inst.destroyed === true, "C: instancia temporal destruida");
}

// D. Doble clic: una sola preparación en vuelo.
{
  const d = deferred();
  let created = 0;
  const state = await ready({ availability: () => Promise.resolve("downloadable"), create: () => { created++; return d.promise; } });
  assert.equal(state.btnHidden, false);
  elems.btnPrepare.click();
  elems.btnPrepare.click();
  check(created === 1, "D: doble clic no duplica create()");
  d.resolve({ destroy() {} });
  await settle(20);
}

// E. NotSupportedError: fallo accionable y estado no disponible.
{
  const state = await ready({
    availability: () => Promise.resolve("downloadable"),
    create: () => Promise.reject(Object.assign(new Error("unsupported"), { name: "NotSupportedError" })),
  });
  assert.equal(state.btnHidden, false);
  elems.btnPrepare.click();
  await settle(40);
  const failed = read();
  check(failed.state === "No se pudo preparar", "E: NotSupportedError -> estado de fallo");
  check(/no está disponible/.test(failed.note), "E: NotSupportedError -> mensaje específico");
  check(failed.btnHidden === true, "E: NotSupportedError -> no se ofrece reintento inútil");
}

// F. Reintento: la resolución tardía del intento viejo no pisa el nuevo.
{
  const d1 = deferred();
  const d2 = deferred();
  const old = { destroyed: false, destroy() { this.destroyed = true; } };
  const fresh = { destroyed: false, destroy() { this.destroyed = true; } };
  let created = 0;
  const state = await ready({
    availability: () => Promise.resolve("downloadable"),
    create: () => { created++; return created === 1 ? d1.promise : d2.promise; },
  });
  assert.equal(state.btnHidden, false);
  elems.btnPrepare.click();
  await settle(60);
  check(read().state === "No se pudo preparar", "F: primer intento agotado");
  elems.btnPrepare.click();
  check(created === 2, "F: reintento solicita un segundo create()");
  check(read().state === "Preparando traducción…", "F: reintento en curso");
  d1.resolve(old);
  await flush();
  check(old.destroyed === true, "F: instancia vieja destruida");
  check(read().state === "Preparando traducción…", "F: la resolución vieja no pisa el reintento");
  d2.resolve(fresh);
  await flush();
  check(read().state === "Traducción preparada", "F: el reintento completa");
  check(fresh.destroyed === true, "F: instancia nueva destruida");
}

globalThis.setTimeout = realSetTimeout;
globalThis.clearTimeout = realClearTimeout;
console.log("\nPREPARE-TEST OK (" + t + " checks)");
