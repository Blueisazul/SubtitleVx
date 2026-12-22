// SubtitleVx — test de integración del coordinador de sesión del service worker
// (Node 22, sin Chrome). Compila src/service-worker.ts (script clásico, sin
// imports) a un fichero temporal y lo ejecuta en un contexto vm con un `chrome`
// falso controlable. Verifica invariantes del coordinador Fresh-Session:
//
//   - un segundo START concurrente NO crea una segunda sesión activa (I1);
//   - un START sobre sesión activa no detenida se rechaza (e2e-busy);
//   - la recuperación de documento huérfano cierra y re-crea en un solo intento
//     y NO deja temporizadores pendientes;
//   - un STOP recibido durante un START en vuelo no se pierde (se difiere y se
//     aplica al crear la sesión, con el e2e-stop forwardado DESPUÉS del start);
//   - un STOP de sesión ajena no detiene la sesión vigente;
//   - destroy sin STOP / con sesión ajena se rechaza.
//
// Uso: node scripts/sw-session-test.mjs (exit != 0 si falla).
import { execSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import assert from "node:assert/strict";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TMP = mkdtempSync(join(tmpdir(), "sw-session-test-"));
execSync(
  `"${process.execPath}" tools/typescript/bin/tsc src/service-worker.ts src/chrome.d.ts --outDir "${TMP}" --module none --target es2020 --skipLibCheck --typeRoots tools/empty-types`,
  { cwd: ROOT, stdio: "inherit" },
);
const SW_CODE = readFileSync(join(TMP, "service-worker.js"), "utf8");

let t = 0;
const check = (cond, msg) => { t++; assert.ok(cond, msg); console.log("ok " + t + " - " + msg); };
const flush = () => new Promise((r) => setImmediate(r));
function deferred() {
  let resolve, reject;
  const p = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { p, resolve, reject };
}

// chrome falso + contabilidad de timers. `offscreenDocs` simula el documento
// offscreen único. Cada carga devuelve el listener registrado por el SW.
function loadSw(opts = {}) {
  const state = {
    listener: null,
    offscreenDocs: opts.offscreenDocs ? [...opts.offscreenDocs] : [],
    runtimeMsgs: [],
    tabMsgs: [],
    liveTimers: 0,
    createCalls: 0,
    closeCalls: 0,
  };
  const _setTimeout = setTimeout;
  const _clearTimeout = clearTimeout;

  const chrome = {
    runtime: {
      onMessage: { addListener(fn) { state.listener = fn; } },
      sendMessage(msg, cb) {
        state.runtimeMsgs.push(msg);
        if (typeof cb === "function") { try { cb(undefined); } catch { /* consume */ } }
        return Promise.resolve(undefined);
      },
      get lastError() { return undefined; },
      getContexts: async () => state.offscreenDocs.map((u) => ({ documentUrl: u, contextType: "OFFSCREEN_DOCUMENT" })),
    },
    offscreen: {
      hasDocument: async () => state.offscreenDocs.length > 0,
      createDocument: async (o) => { state.createCalls++; state.offscreenDocs.push(o.url); },
      closeDocument: async () => {
        state.closeCalls++;
        if (opts.deferClose) await opts.deferClose.p;
        state.offscreenDocs.length = 0;
      },
    },
    tabCapture: {
      getMediaStreamId: opts.deferStream
        ? () => opts.deferStream.p
        : async ({ targetTabId }) => "stream-" + targetTabId,
    },
    tabs: {
      get: async (id) => ({ id, audible: true, active: true, status: "complete", discarded: false, mutedInfo: { muted: false } }),
      sendMessage: (id, msg, cb) => { state.tabMsgs.push({ id, msg }); if (typeof cb === "function") cb(undefined); },
    },
    scripting: { executeScript: async () => [{}] },
  };

  const sandbox = {
    chrome,
    console: { log() {}, debug() {}, warn() {}, error() {} },
    setTimeout: (fn, ms, ...a) => { const id = _setTimeout(fn, ms, ...a); state.liveTimers++; return id; },
    clearTimeout: (id) => { if (id !== undefined && id !== null) state.liveTimers--; return _clearTimeout(id); },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(SW_CODE, sandbox);

  const call = (msg, sender = {}) => new Promise((resolve) => {
    state.listener(msg, sender, resolve);
  });
  return { state, call };
}

const startMsg = (runId, tabId = 1) => ({ target: "service-worker", type: "e2e-start", tabId, runId });

// A. START concurrente: solo una sesión activa (I1). El segundo debe fallar en
// limpio y NO debe crear/forwardar una segunda captura.
{
  const { state, call } = loadSw();
  const [r1, r2] = await Promise.all([call(startMsg("s1")), call(startMsg("s2"))]);
  const oks = [r1, r2].filter((r) => r && r.ok === true);
  const fails = [r1, r2].filter((r) => r && r.ok === false);
  check(oks.length === 1, "A: exactamente un START concurrente tiene éxito");
  check(fails.length === 1 && String(fails[0].error).startsWith("e2e-busy"), "A: el otro START concurrente se rechaza con e2e-busy");
  check(state.createCalls === 1, "A: se crea un único documento offscreen");
  const fwd = state.runtimeMsgs.filter((m) => m && m.target === "e2e-offscreen" && m.type === "e2e-start");
  check(fwd.length === 1, "A: se forwarda un único e2e-start");
}

// B. START sobre sesión activa (secuencial): rechazo e2e-busy sin crear otra.
{
  const { state, call } = loadSw();
  const r1 = await call(startMsg("s1"));
  check(r1 && r1.ok === true, "B: primer START secuencial OK");
  const r2 = await call(startMsg("s2"));
  check(r2 && r2.ok === false && String(r2.error).startsWith("e2e-busy"), "B: segundo START secuencial rechazado (e2e-busy)");
  check(state.createCalls === 1, "B: no se crea un segundo documento");
}

// C. Recuperación de huérfano: cierra el documento previo, verifica ausencia,
// re-crea y NO deja temporizadores pendientes.
{
  const { state, call } = loadSw({ offscreenDocs: ["moonshine-e2e-offscreen.html"] });
  const r = await call(startMsg("s1"));
  await flush();
  check(r && r.ok === true, "C: START tras huérfano recuperado OK");
  check(state.closeCalls === 1, "C: se cerró el documento huérfano una vez");
  check(state.createCalls === 1, "C: se creó el documento de la sesión nueva");
  check(state.liveTimers === 0, "C: sin temporizadores pendientes tras la recuperación");
}

// D. destroy sin STOP previo: rechazo (orden de llamadas).
{
  const { call } = loadSw();
  await call(startMsg("s1"));
  const r = await call({ target: "service-worker", type: "e2e-destroy", runId: "s1" });
  check(r && r.ok === false && String(r.error).includes("without-stop"), "D: destroy sin STOP rechazado");
}

// E. destroy con sesión ajena: rechazo por mismatch.
{
  const { call } = loadSw();
  await call(startMsg("s1"));
  await call({ target: "service-worker", type: "e2e-stop", runId: "s1" });
  const r = await call({ target: "service-worker", type: "e2e-destroy", runId: "otra" });
  check(r && r.ok === false && String(r.error).includes("mismatch"), "E: destroy de sesión ajena rechazado");
}

// F. destroy correcto tras STOP: cierra el documento y libera la sesión.
{
  const { state, call } = loadSw();
  await call(startMsg("s1"));
  await call({ target: "service-worker", type: "e2e-stop", runId: "s1" });
  const r = await call({ target: "service-worker", type: "e2e-destroy", runId: "s1" });
  check(r && r.ok === true, "F: destroy tras STOP OK");
  check(state.offscreenDocs.length === 0, "F: documento cerrado tras destroy");
}

// G. STOP durante un START en vuelo: no debe perderse. La sesión aún no existe
// (e2eSession null); sin diferirlo, el e2e-stop se forwardaba ANTES del
// e2e-start y el offscreen lo ignoraba (captura queda viva, destroy falla).
{
  const { state, call } = loadSw();
  const pStart = call(startMsg("s1"));
  const pStop = call({ target: "service-worker", type: "e2e-stop", runId: "s1" });
  const [rs, rp] = await Promise.all([pStart, pStop]);
  await flush();
  check(rs && rs.ok === true, "G: START en vuelo completado OK");
  check(rp && rp.ok === true, "G: STOP durante el START aceptado");
  const fwd = state.runtimeMsgs.filter((m) => m && m.target === "e2e-offscreen");
  const iStart = fwd.findIndex((m) => m.type === "e2e-start");
  const iStop = fwd.findIndex((m) => m.type === "e2e-stop");
  check(iStart >= 0 && iStop > iStart, "G: el e2e-stop se forwarda después del e2e-start");
  const rd = await call({ target: "service-worker", type: "e2e-destroy", runId: "s1" });
  check(rd && rd.ok === true, "G: destroy inmediato OK (STOP no perdido)");
}

// H. STOP de sesión ajena durante una sesión activa: no la detiene NI se
// reenvía al offscreen (Iter19: el offscreen ignora el runId al aplicar STOP).
{
  const { state, call } = loadSw();
  await call(startMsg("s1"));
  const before = state.runtimeMsgs.filter((m) => m && m.target === "e2e-offscreen").length;
  const rp = await call({ target: "service-worker", type: "e2e-stop", runId: "otra" });
  check(rp && rp.ok === true && rp.ignored === true, "H: STOP ajeno aceptado y marcado como ignorado");
  const after = state.runtimeMsgs.filter((m) => m && m.target === "e2e-offscreen").length;
  check(after === before, "H: STOP ajeno NO se forwarda al offscreen");
  const rd = await call({ target: "service-worker", type: "e2e-destroy", runId: "s1" });
  check(rd && rd.ok === false && String(rd.error).includes("without-stop"), "H: STOP ajeno no detiene la sesión activa");
}

// H2. stop-stt/start-stt ajenos tampoco se reenvían; los de la sesión propia sí.
{
  const { state, call } = loadSw();
  await call(startMsg("s1"));
  const offscreen = () => state.runtimeMsgs.filter((m) => m && m.target === "e2e-offscreen");
  const n0 = offscreen().length;
  for (const type of ["e2e-stop-stt", "e2e-start-stt"]) {
    const r = await call({ target: "service-worker", type, runId: "otra", sampleKey: "x" });
    check(r && r.ok === true && r.ignored === true, "H2: " + type + " ajeno ignorado");
  }
  check(offscreen().length === n0, "H2: sub-ciclo STT ajeno NO se forwarda");
  const own = await call({ target: "service-worker", type: "e2e-stop-stt", runId: "s1" });
  check(own && own.ok === true && !own.ignored, "H2: stop-stt propio se forwarda");
  check(offscreen().length === n0 + 1 && offscreen()[n0].type === "e2e-stop-stt",
    "H2: stop-stt propio llega al offscreen");
  const anon = await call({ target: "service-worker", type: "e2e-stop-stt" });
  check(anon && anon.ok === true && !anon.ignored, "H2: sub-ciclo STT sin runId sigue admitido");
  check(offscreen().length === n0 + 2, "H2: sub-ciclo sin runId llega a la sesión viva");
}

// H3. STOP tardío de una sesión ya detenida no se reenvía ni afecta a la
// sesión nueva que reutiliza el documento.
{
  const { state, call } = loadSw();
  await call(startMsg("s1"));
  await call({ target: "service-worker", type: "e2e-stop", runId: "s1" });
  const offscreen = () => state.runtimeMsgs.filter((m) => m && m.target === "e2e-offscreen");
  const n0 = offscreen().length;
  const late = await call({ target: "service-worker", type: "e2e-stop", runId: "s1" });
  check(late && late.ok === true && late.ignored === true, "H3: STOP repetido de s1 ignorado");
  check(offscreen().length === n0, "H3: STOP repetido no se forwarda");
  const r2 = await call(startMsg("s2"));
  check(r2 && r2.ok === true, "H3: START de s2 tras STOP de s1 OK");
  const n1 = offscreen().length;
  const late2 = await call({ target: "service-worker", type: "e2e-stop", runId: "s1" });
  check(late2 && late2.ignored === true, "H3: STOP de s1 no afecta a s2");
  check(offscreen().length === n1, "H3: STOP de s1 no se reenvía durante s2");
  const rd = await call({ target: "service-worker", type: "e2e-destroy", runId: "s2" });
  check(rd && rd.ok === false && String(rd.error).includes("without-stop"), "H3: s2 sigue viva sin STOP");
}

// I. Reintento tras teardown: una sesión nueva arranca limpia (sin herencia).
{
  const { state, call } = loadSw();
  await call(startMsg("s1"));
  await call({ target: "service-worker", type: "e2e-stop", runId: "s1" });
  await call({ target: "service-worker", type: "e2e-destroy", runId: "s1" });
  const r2 = await call(startMsg("s2"));
  check(r2 && r2.ok === true, "I: nueva sesión tras teardown arranca OK");
  check(state.createCalls === 2, "I: se creó un documento offscreen por sesión");
}

// J. Reenvío de la FUENTE STT (Iter17): tr-source de la sesión vigente se
// reenvía a la superficie como surface-source-push; una sesión ajena no.
{
  const { state, call } = loadSw();
  await call(startMsg("s1", 7));
  const fire = (msg) => state.listener(msg, {}, () => { /* fire-and-forget */ });
  fire({ target: "tr-control", type: "tr-source", runId: "s1", sourceId: "1", kind: "updated", sourceText: "hello world" });
  await flush();
  const pushes = state.tabMsgs.filter((m) => m.msg && m.msg.target === "surface" && m.msg.type === "surface-source-push");
  check(pushes.length === 1, "J: tr-source reenviado a la superficie una vez");
  check(pushes[0].id === 7 && pushes[0].msg.event.sourceText === "hello world", "J: payload de la fuente intacto hacia la pestaña capturada");
  const n0 = state.tabMsgs.length;
  fire({ target: "tr-control", type: "tr-source", runId: "otra", sourceId: "9", kind: "updated", sourceText: "x" });
  await flush();
  check(state.tabMsgs.length === n0, "J: tr-source de sesión ajena NO se reenvía");
}

// K. get-status refleja la sesión viva (popup reabierto) y vuelve a IDLE tras
// destroy. Antes devolvía siempre IDLE/sin sessionId aunque la captura siguiera.
{
  const { call } = loadSw();
  await call(startMsg("s1"));
  const live = await call({ target: "service-worker", type: "get-status" });
  check(live && live.status && live.status.sessionId === "s1", "K: get-status expone sessionId de la sesión viva");
  check(live.status.state === "CAPTURING", "K: get-status informa CAPTURING (no IDLE)");
  await call({ target: "service-worker", type: "e2e-stop", runId: "s1" });
  const stopping = await call({ target: "service-worker", type: "get-status" });
  check(stopping.status.state === "STOPPING" && stopping.status.sessionId === "s1", "K: STOP visible como STOPPING");
  await call({ target: "service-worker", type: "e2e-destroy", runId: "s1" });
  const idle = await call({ target: "service-worker", type: "get-status" });
  check(idle.status.state === "IDLE" && idle.status.sessionId === null, "K: destroy vuelve a IDLE sin sessionId");
}

// L. STOP después de crear la sesión pero ANTES del forward del e2e-start:
// debe diferirse (no forwardarse antes del start) y aplicarse después.
{
  const d = deferred();
  const { state, call } = loadSw({ deferStream: d });
  const pStart = call(startMsg("s1"));
  await flush(); // START ya creó e2eSession y espera getMediaStreamId
  const rp = await call({ target: "service-worker", type: "e2e-stop", runId: "s1" });
  check(rp && rp.ok === true && rp.deferred === true, "L: STOP pre-forward se difiere");
  const offscreen = () => state.runtimeMsgs.filter((m) => m && m.target === "e2e-offscreen");
  check(offscreen().filter((m) => m.type === "e2e-stop").length === 0, "L: aún no se forwardó el STOP");
  d.resolve("stream-1");
  const rs = await pStart;
  await flush();
  check(rs && rs.ok === true, "L: START completa tras el STOP diferido");
  const fwd = offscreen();
  const iStart = fwd.findIndex((m) => m.type === "e2e-start");
  const iStop = fwd.findIndex((m) => m.type === "e2e-stop");
  check(iStart >= 0 && iStop > iStart, "L: STOP diferido se forwarda DESPUÉS del start");
  const rd = await call({ target: "service-worker", type: "e2e-destroy", runId: "s1" });
  check(rd && rd.ok === true, "L: destroy posible tras el STOP diferido");
}

// M. e2e-error terminal reconcilia la sesión sin popup: el siguiente START no
// queda bloqueado por e2e-busy para siempre. Un error NO terminal no libera.
{
  const { state, call } = loadSw();
  await call(startMsg("s1"));
  const fire = (msg) => state.listener(msg, {}, () => { /* broadcast */ });
  fire({ target: "e2e-control", type: "e2e-error", runId: "s1", stage: "tr-init", error: "tr-init-failed" });
  await flush();
  const busy = await call(startMsg("s2"));
  check(busy && busy.ok === false && String(busy.error).startsWith("e2e-busy"), "M: error no terminal (tr-init) NO libera la sesión");
  fire({ target: "e2e-control", type: "e2e-error", runId: "s1", error: "gum-timeout", terminal: true });
  await flush();
  const r2 = await call(startMsg("s2"));
  check(r2 && r2.ok === true, "M: error terminal libera la sesión para un START nuevo");
  await call({ target: "service-worker", type: "e2e-stop", runId: "s2" });
  await call({ target: "service-worker", type: "e2e-destroy", runId: "s2" });
}

// N. DESTROY en vuelo bloquea START (evita cerrar/borrar el documento de una
// sesión nueva); al terminar, el ciclo queda limpio.
{
  const d = deferred();
  const { state, call } = loadSw({ deferClose: d });
  await call(startMsg("s1"));
  await call({ target: "service-worker", type: "e2e-stop", runId: "s1" });
  const pDestroy = call({ target: "service-worker", type: "e2e-destroy", runId: "s1" });
  await flush();
  const r = await call(startMsg("s2"));
  check(r && r.ok === false && String(r.error).includes("destroying"), "N: START durante destroy rechazado (e2e-busy:destroying)");
  const st = await call({ target: "service-worker", type: "get-status" });
  check(st.status.destroyInFlight === true && st.status.sessionId === "s1", "N: get-status expone destroy en vuelo");
  d.resolve();
  const rd = await pDestroy;
  check(rd && rd.ok === true, "N: destroy completa tras el rechazo");
  check(state.offscreenDocs.length === 0, "N: documento cerrado al terminar destroy");
  const r2 = await call(startMsg("s2"));
  check(r2 && r2.ok === true, "N: START permitido de nuevo tras destroy");
}

console.log("\nSW-SESSION-TEST OK (" + t + " checks)");
