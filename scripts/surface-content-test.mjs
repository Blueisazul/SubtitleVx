// SubtitleVx — test de regresión de la superficie de subtítulos (Node 22, sin
// Chrome). Compila src/surface/surface-content.ts (script clásico) y lo ejecuta
// en un contexto vm con un DOM mínimo. Verifica:
//   - sin bootstrap de sesión no se monta nada;
//   - fuente EN visible y traducción ES manda en cuanto llega;
//   - un error de traducción conserva texto + insignia y un evento de fuente
//     posterior NO borra el error (regresión Iter18);
//   - eventos de otra sesión se ignoran; unmount solo desmonta la propietaria;
//   - si la página elimina el host, un evento propio lo recrea.
//
// Uso: node scripts/surface-content-test.mjs (exit != 0 si falla).
import { execSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import assert from "node:assert/strict";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TMP = mkdtempSync(join(tmpdir(), "surface-content-test-"));
execSync(
  `npx tsc src/surface/surface-content.ts src/chrome.d.ts --outDir "${TMP}" --module none --target es2020 --skipLibCheck`,
  { cwd: ROOT, stdio: "inherit" },
);
const CODE = readFileSync(join(TMP, "surface-content.js"), "utf8");

let t = 0;
const check = (cond, msg) => { t++; assert.ok(cond, msg); console.log("ok " + t + " - " + msg); };
const flush = async () => { await Promise.resolve(); await new Promise((r) => setImmediate(r)); };

class FakeEl {
  constructor(tag) {
    this.tagName = tag;
    this.id = "";
    this.children = [];
    this.parentNode = null;
    this.attrs = Object.create(null);
    this.dataset = {};
    this.textContent = "";
    this.shadowRoot = null;
    this._shadowRoot = null;
    this._classes = new Set();
    const self = this;
    this.style = { setProperty() { } };
    this.classList = {
      add(...cs) { for (const c of cs) self._classes.add(c); },
      remove(...cs) { for (const c of cs) self._classes.delete(c); },
      contains(c) { return self._classes.has(c); },
    };
  }
  set className(v) { this._classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get className() { return [...this._classes].join(" "); }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
    if (k === "class") this.className = v;
  }
  removeAttribute(k) { delete this.attrs[k]; }
  hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  removeChild(c) {
    const i = this.children.indexOf(c);
    if (i >= 0) this.children.splice(i, 1);
    c.parentNode = null;
    return c;
  }
  get isConnected() {
    let n = this;
    while (n.parentNode) n = n.parentNode;
    return n.tagName === "html";
  }
  attachShadow(opts) {
    this._shadowRoot = new FakeEl("#shadow");
    this.shadowRoot = opts && opts.mode === "closed" ? null : this._shadowRoot;
    return this._shadowRoot;
  }
  querySelector(sel) { return find(this, sel); }
}

function matches(el, sel) {
  if (sel.startsWith(".")) return el.classList.contains(sel.slice(1));
  if (sel.startsWith("#")) return el.id === sel.slice(1);
  return el.tagName === sel;
}
function find(root, sel) {
  for (const c of root.children) {
    if (matches(c, sel)) return c;
    const d = find(c, sel);
    if (d) return d;
  }
  return null;
}
function findById(root, id) {
  if (root.id === id) return root;
  for (const c of root.children) {
    const d = findById(c, id);
    if (d) return d;
  }
  return null;
}

function loadSurface(sessionId) {
  const state = { messages: [], listeners: [] };
  const docEl = new FakeEl("html");
  const body = new FakeEl("body");
  docEl.appendChild(body);
  const document = {
    documentElement: docEl,
    body,
    createElement: (tag) => new FakeEl(tag),
    getElementById: (id) => findById(body, id),
  };
  const chrome = {
    runtime: {
      sendMessage(msg, cb) {
        state.messages.push(msg);
        if (typeof cb === "function") cb(undefined);
        return Promise.resolve(undefined);
      },
      onMessage: {
        addListener(fn) { state.listeners.push(fn); },
        removeListener(fn) {
          const i = state.listeners.indexOf(fn);
          if (i >= 0) state.listeners.splice(i, 1);
        },
      },
    },
  };
  const sandbox = {
    document,
    chrome,
    console: { log() { }, debug() { }, warn() { }, error() { } },
    setTimeout,
    clearTimeout,
    __svxSession: sessionId,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(CODE, sandbox);
  return { state, body, sandbox };
}

const hostOf = (body) => findById(body, "svx-overlay");
const capOf = (host) => host && host._shadowRoot && host._shadowRoot.querySelector(".svx-cap");
const textOf = (host) => {
  const cap = capOf(host);
  return cap && cap.querySelector(".svx-text");
};
const badgeOf = (host) => {
  const cap = capOf(host);
  return cap && cap.querySelector(".svx-badge");
};
const dispatch = (state, msg) => {
  for (const fn of state.listeners.slice()) fn(msg, {}, () => { });
};

// A. Sin bootstrap de sesión: no monta ni anuncia.
{
  const { state, body } = loadSurface(undefined);
  check(!hostOf(body), "A: sin sesión no hay host");
  check(state.listeners.length === 0, "A: sin sesión no registra listener");
  check(state.messages.length === 0, "A: sin sesión no anuncia surface-ready");
}

// B. Ciclo completo fuente -> error -> fuente -> traducción.
{
  const { state, body } = loadSurface("S1");
  check(hostOf(body) && capOf(hostOf(body)).hasAttribute("hidden"), "B: sesión monta host vacío oculto");
  check(state.messages.some((m) => m.type === "surface-ready" && m.sessionId === "S1"),
    "B: anuncia surface-ready de la sesión");
  await flush();

  dispatch(state, { target: "surface", type: "surface-source-push",
    event: { sessionId: "S1", sourceText: "hola" } });
  let host = hostOf(body);
  check(!capOf(host).hasAttribute("hidden"), "B: la fuente EN hace visible la superficie");
  check(textOf(host).textContent === "hola", "B: pinta el texto fuente");
  check(capOf(host).attrs.lang === "en", "B: declara lang=en para la fuente");
  check(badgeOf(host).hasAttribute("hidden"), "B: sin error no hay insignia");

  dispatch(state, { target: "surface", type: "surface-push",
    event: { sessionId: "S1", status: "error" } });
  check(!badgeOf(host).hasAttribute("hidden"), "B: error muestra insignia");
  check(capOf(host).classList.contains("svx-err"), "B: error atenúa la cápsula");
  check(textOf(host).textContent === "hola", "B: error conserva el último texto");

  // Regresión Iter18: un nuevo evento de fuente no puede borrar el error.
  dispatch(state, { target: "surface", type: "surface-source-push",
    event: { sessionId: "S1", sourceText: "hola dos" } });
  check(textOf(host).textContent === "hola dos", "B: la fuente posterior actualiza el texto");
  check(!badgeOf(host).hasAttribute("hidden"), "B: la fuente posterior conserva la insignia de error");
  check(capOf(host).classList.contains("svx-err"), "B: la fuente posterior conserva el estado de error");

  dispatch(state, { target: "surface", type: "surface-push",
    event: { sessionId: "S1", status: "updated", translatedText: "hola español" } });
  check(textOf(host).textContent === "hola español", "B: la traducción sustituye a la fuente");
  check(capOf(host).attrs.lang === "es", "B: declara lang=es para la traducción");
  check(badgeOf(host).hasAttribute("hidden"), "B: la traducción apaga la insignia");
  check(!capOf(host).classList.contains("svx-err"), "B: la traducción limpia el estado de error");

  dispatch(state, { target: "surface", type: "surface-source-push",
    event: { sessionId: "S1", sourceText: "tercero" } });
  check(textOf(host).textContent === "hola español", "B: tras traducir, la fuente no sobrescribe");

  dispatch(state, { target: "surface", type: "surface-source-push",
    event: { sessionId: "S2", sourceText: "ajeno" } });
  dispatch(state, { target: "surface", type: "surface-push",
    event: { sessionId: "S2", status: "error" } });
  check(textOf(host).textContent === "hola español", "B: eventos de otra sesión se ignoran");

  dispatch(state, { target: "surface", type: "surface-unmount", sessionId: "S2" });
  check(hostOf(body), "B: unmount de otra sesión no desmonta");
  dispatch(state, { target: "surface", type: "surface-unmount", sessionId: "S1" });
  check(!hostOf(body), "B: unmount de la propietaria elimina el host");
  check(state.listeners.length === 0, "B: unmount retira el listener");
  check(state.messages.some((m) => m.type === "surface-gone" && m.sessionId === "S1"),
    "B: unmount anuncia surface-gone");
}

// C. La página elimina el host: un evento propio lo recrea antes de pintar.
{
  const { state, body } = loadSurface("S1");
  const host = hostOf(body);
  host.parentNode.removeChild(host);
  dispatch(state, { target: "surface", type: "surface-source-push",
    event: { sessionId: "S1", sourceText: "recuperado" } });
  const again = hostOf(body);
  check(again && textOf(again).textContent === "recuperado", "C: evento propio recrea host eliminado");
}

// D. Anti-regresión por secuencia: una reconciliación con un evento anterior al
// ya pintado no puede repintar texto viejo.
{
  const { state, body } = loadSurface("S1");
  dispatch(state, { target: "surface", type: "surface-push",
    event: { sessionId: "S1", status: "updated", translatedText: "nuevo", sourceSeq: 5 } });
  const host = hostOf(body);
  check(textOf(host).textContent === "nuevo", "D: pinta el evento más nuevo (seq5)");
  dispatch(state, { target: "surface", type: "surface-push",
    event: { sessionId: "S1", status: "updated", translatedText: "viejo", sourceSeq: 4 } });
  check(textOf(host).textContent === "nuevo", "D: un evento anterior (seq4) no repinta");
  dispatch(state, { target: "surface", type: "surface-push",
    event: { sessionId: "S1", status: "error", sourceSeq: 3 } });
  check(textOf(host).textContent === "nuevo" && badgeOf(host).hasAttribute("hidden"),
    "D: un error anterior tampoco marca la vista");
  dispatch(state, { target: "surface", type: "surface-push",
    event: { sessionId: "S1", status: "updated", translatedText: "aun mas nuevo", sourceSeq: 6 } });
  check(textOf(host).textContent === "aun mas nuevo", "D: un evento posterior (seq6) sí se aplica");
}

// E. Shadow cerrado y duplicado hostil con el mismo id: el teardown usa la
// referencia propia, no `getElementById`, y no deja el texto visible.
{
  const { state, body, sandbox } = loadSurface("S1");
  const real = sandbox.__svxSurface.host;
  check(real && real.shadowRoot === null, "E: el overlay usa Shadow DOM cerrado");
  dispatch(state, { target: "surface", type: "surface-push",
    event: { sessionId: "S1", status: "updated", translatedText: "secreto" } });
  check(textOf(real).textContent === "secreto", "E: pinta en el Shadow cerrado");

  const fake = new FakeEl("div");
  fake.id = "svx-overlay";
  fake.parentNode = body;
  body.children.unshift(fake);
  dispatch(state, { target: "surface", type: "surface-unmount", sessionId: "S1" });
  check(!real.isConnected, "E: unmount elimina el host real por referencia");
  check(sandbox.__svxSurface.host === null && sandbox.__svxSurface.root === null,
    "E: unmount limpia las referencias aisladas");
  check(findById(body, "svx-overlay") === fake, "E: un duplicado de la página no se confunde con el overlay");
}

console.log("\nSURFACE-CONTENT-TEST OK (" + t + " checks)");
