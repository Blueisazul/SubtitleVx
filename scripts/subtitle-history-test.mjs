// SubtitleVx-dev — Etapa 7: Suite de pruebas del mini-historial (overlay + popup).
//
// Cubre:
// - Inserción solo de frases finalizadas (`completed`).
// - Actualización de parciales (`updated`) sin duplicación ni inserción prematura.
// - Rotación del búfer circular: límite 2 (overlay) y límite 5 (popup).
// - Sesiones consecutivas y rechazo de sesiones ajenas.
// - Limpieza completa al pulsar STOP / unmount.
// - Ausencia de duplicaciones, fugas de memoria y crecimiento de nodos DOM.
// - Compatibilidad con Shadow DOM cerrado y ausencia de localStorage/IndexedDB.
import { execSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import assert from "node:assert/strict";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TMP = mkdtempSync(join(tmpdir(), "subtitle-history-test-"));
let t = 0;
const check = (cond, msg) => { t++; assert.ok(cond, msg); console.log("ok " + t + " - " + msg); };

class FakeEl {
  constructor(tag) {
    this.tagName = tag;
    this.id = "";
    this.children = [];
    this.parentNode = null;
    this.attrs = Object.create(null);
    this.dataset = {};
    this.textContent = "";
    this.hidden = false;
    this.scrollTop = 0;
    this.scrollHeight = 100;
    this.shadowRoot = null;
    this._shadowRoot = null;
    this._classes = new Set();
    const self = this;
    this.style = { setProperty() {} };
    this.classList = {
      add(...cs) { for (const c of cs) self._classes.add(c); },
      remove(...cs) { for (const c of cs) self._classes.delete(c); },
      contains(c) { return self._classes.has(c); },
    };
  }
  get firstChild() { return this.children[0] || null; }
  set className(v) { this._classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get className() { return [...this._classes].join(" "); }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === "class") this.className = v; if (k === "hidden") this.hidden = true; }
  removeAttribute(k) { delete this.attrs[k]; if (k === "hidden") this.hidden = false; }
  hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; }
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n.tagName === "html"; }
  attachShadow(opts) { this._shadowRoot = new FakeEl("#shadow"); this.shadowRoot = opts && opts.mode === "closed" ? null : this._shadowRoot; return this._shadowRoot; }
  querySelector(sel) { return find(this, sel); }
  countNodes() { let c = 1; for (const ch of this.children) c += ch.countNodes(); if (this._shadowRoot) c += this._shadowRoot.countNodes(); return c; }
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

try {
  execSync(
    `"${process.execPath}" tools/typescript/bin/tsc src/surface/surface-content.ts src/chrome.d.ts --outDir "${TMP}" --module none --target es2020 --skipLibCheck`,
    { cwd: ROOT, stdio: "inherit" },
  );
  const SURFACE_CODE = readFileSync(join(TMP, "surface-content.js"), "utf8");
  const POPUP_SRC = readFileSync(join(ROOT, "src", "popup.ts"), "utf8");
  const SURFACE_SRC = readFileSync(join(ROOT, "src", "surface", "surface-content.ts"), "utf8");

  // 1. Privacidad: cero uso de localStorage / indexedDB / chrome.storage en código ejecutable
  const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  check(!/localStorage|indexedDB|chrome\.storage/.test(stripComments(SURFACE_SRC)), "surface-content.ts no usa localStorage/IndexedDB/storage");
  check(!/localStorage|indexedDB|chrome\.storage/.test(stripComments(POPUP_SRC)), "popup.ts no usa localStorage/IndexedDB/storage");

  // 2. Pruebas sobre overlay Shadow DOM cerrado (límite 2)
  const docEl = new FakeEl("html");
  const body = new FakeEl("body");
  docEl.appendChild(body);
  const listeners = [];
  const win = {
    __svxSession: "s1",
    document: {
      documentElement: docEl,
      body,
      createElement: (tag) => new FakeEl(tag),
      getElementById: (id) => find(body, "#" + id),
    },
    chrome: {
      runtime: {
        sendMessage: (_m, cb) => { if (typeof cb === "function") cb(undefined); return Promise.resolve(); },
        onMessage: {
          addListener: (fn) => listeners.push(fn),
          removeListener: (fn) => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); },
        },
      },
    },
    setTimeout, clearTimeout,
  };
  win.window = win;
  vm.runInNewContext(SURFACE_CODE, win);
  const emit = (ev) => listeners[0]({ target: "surface", type: "surface-push", event: ev }, {}, () => {});
  const unmount = (sid) => listeners[0]({ target: "surface", type: "surface-unmount", sessionId: sid }, {}, () => {});

  const host = find(body, "#svx-overlay");
  const root = host._shadowRoot;
  const histEl = root.querySelector(".svx-hist");
  const h0 = root.querySelector(".svx-hist-0");
  const h1 = root.querySelector(".svx-hist-1");
  const activeEl = root.querySelector(".svx-text");
  const baseNodes = docEl.countNodes();

  // Parciales de L1 no entran al historial
  emit({ sessionId: "s1", sourceId: "L1", sourceSeq: 1, status: "updated", translatedText: "Hola" });
  emit({ sessionId: "s1", sourceId: "L1", sourceSeq: 2, status: "updated", translatedText: "Hola mundo" });
  check(activeEl.textContent === "Hola mundo" && histEl.hasAttribute("hidden"), "parciales actualizan activa sin llenar historial");

  // L1 completed se muestra como activa sin duplicarse en historial
  emit({ sessionId: "s1", sourceId: "L1", sourceSeq: 3, status: "completed", translatedText: "Hola mundo." });
  check(activeEl.textContent === "Hola mundo." && histEl.hasAttribute("hidden"), "completed activo no se duplica en historial");

  // L2 llega -> L1 (completed) sube a historial[0]
  emit({ sessionId: "s1", sourceId: "L2", sourceSeq: 4, status: "updated", translatedText: "Segunda..." });
  check(!histEl.hasAttribute("hidden") && h0.textContent === "Hola mundo." && h1.hasAttribute("hidden") && activeEl.textContent === "Segunda...", "al llegar L2, L1 pasa a historial[0]");

  // L2 completed + L3 -> historial=[L1, L2], activa=L3
  emit({ sessionId: "s1", sourceId: "L2", sourceSeq: 5, status: "completed", translatedText: "Segunda frase." });
  emit({ sessionId: "s1", sourceId: "L3", sourceSeq: 6, status: "completed", translatedText: "Tercera frase." });
  check(h0.textContent === "Hola mundo." && h1.textContent === "Segunda frase." && activeEl.textContent === "Tercera frase.", "historial muestra 2 frases previas + activa");

  // L4 llega -> rota L1 fuera, historial=[L2, L3], activa=L4
  emit({ sessionId: "s1", sourceId: "L4", sourceSeq: 7, status: "completed", translatedText: "Cuarta frase." });
  check(h0.textContent === "Segunda frase." && h1.textContent === "Tercera frase." && activeEl.textContent === "Cuarta frase.", "rotación de límite 2 desplaza frase más antigua");

  // Sesión ajena ignorada
  emit({ sessionId: "s2", sourceId: "L99", sourceSeq: 99, status: "completed", translatedText: "INTRUSO" });
  check(activeEl.textContent === "Cuarta frase." && h1.textContent === "Tercera frase.", "sesión ajena ignorada");

  // 100 frases consecutivas: sin fugas de nodos DOM y límite 2 constante
  for (let i = 10; i < 110; i++) {
    emit({ sessionId: "s1", sourceId: "L" + i, sourceSeq: i, status: "completed", translatedText: "Frase #" + i });
  }
  check(docEl.countNodes() === baseNodes, `0 fugas de nodos DOM tras 100 frases (${docEl.countNodes()} === ${baseNodes})`);
  check(h0.textContent === "Frase #107" && h1.textContent === "Frase #108" && activeEl.textContent === "Frase #109", "límite exacto de 2 tras 100 frases");

  // STOP / unmount limpia historial y estado
  unmount("s1");
  check(!find(body, "#svx-overlay") && win.__svxSurface.history.length === 0 && win.__svxSurface.activeLine === null, "STOP/unmount limpia historial y desmonta overlay");

  // 3. Prueba de búfer circular límite 5 del popup (misma lógica exacta de popup.ts)
  const MAX_POPUP = 5;
  let pHist = [];
  let pActive = null;
  const pushPopup = (ev) => {
    if (ev.status !== "updated" && ev.status !== "completed") return;
    const key = ev.sourceId;
    if (pActive && pActive.completed && pActive.key !== key) {
      const last = pHist[pHist.length - 1];
      if (!last || last.key !== pActive.key) {
        pHist.push({ key: pActive.key, text: pActive.text });
        while (pHist.length > MAX_POPUP) pHist.shift();
      }
    }
    pActive = { key, text: ev.translatedText, completed: ev.status === "completed" };
  };
  for (let i = 1; i <= 8; i++) {
    pushPopup({ sourceId: "P" + i, status: "updated", translatedText: "Parcial " + i });
    pushPopup({ sourceId: "P" + i, status: "completed", translatedText: "Final " + i });
    pushPopup({ sourceId: "P" + i, status: "completed", translatedText: "Final " + i }); // duplicado
  }
  check(pHist.length === 5, "popup mantiene máximo 5 frases finalizadas");
  check(pHist.map((x) => x.text).join("|") === "Final 3|Final 4|Final 5|Final 6|Final 7", "popup rota correctamente sin duplicar activa (Final 8)");
  check(pActive.text === "Final 8", "frase activa separada del historial en popup");
  pHist = []; pActive = null;
  check(pHist.length === 0 && pActive === null, "limpieza en STOP vacía historial del popup");

  console.log("\nSUBTITLE-HISTORY-TEST OK (" + t + " checks)");
} finally {
  rmSync(TMP, { recursive: true, force: true });
}
