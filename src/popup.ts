// SubtitleVx MVP — Popup (START/STOP de sesión + estado + subtítulo).
// Sin frameworks. Hace polling get-status cada 1s (idle) + tr-latest.
// PoC-1G.8: PoC-0 retirado; único START/STOP = lifecycle MVP Fresh-Session.
// `chrome` viene de src/chrome.d.ts; `document` del lib DOM.

function sendToSw(msg: any, timeoutMs?: number): Promise<any> {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      // PoC-1G.5: ninguna encuesta puede colgar el polling para siempre (p.
      // ej. offscreen ausente mientras el SW retiene el canal con `true`).
      if (!done) { done = true; resolve({ ok: false, status: null, error: "poll-timeout" }); }
    }, typeof timeoutMs === "number" ? timeoutMs : 5000);
    try {
      chrome.runtime.sendMessage(msg, (resp: any) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (chrome.runtime.lastError) {
          resolve({ ok: false, status: null, error: chrome.runtime.lastError.message });
          return;
        }
        resolve(resp);
      });
    } catch (e: any) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ok: false, status: null, error: String((e && e.message) || e) });
    }
  });
}

// PoC-1H (D-2/D-3/D-4): render() solo gobierna el estado idle y los botones.
// Las cuatro filas WebSocket heredadas se eliminaron: no tienen fuente real,
// porque el StatusSnapshot del SW devuelve wsConnected=false y bytesSent=
// chunksSent=0 literales. Quedan sustituidas por Fase/Audio/STT/Traducción,
// todas con telemetría real.
function render(status: any): void {
  const $ = (id: string): HTMLElement | null => document.getElementById(id);
  const setText = (id: string, v: string): void => {
    const el = $(id);
    if (el) el.textContent = v;
  };
  if (!status) return;
  setText("stState", status.state);
  // D-4: sin sesión activa no existe error de sesión que mostrar, y las filas en
  // vivo se repintan SIEMPRE en este camino idle. Sin este repintado el popup
  // conserva Fase/Audio/STT/Traducción del run detenido: medido en la validación
  // dinámica D-2/D-3/D-4 (tras STOP, stState=IDLE pero stAudio/stStt/stTr
  // seguían con los valores del ciclo anterior).
  setText("stErr", LIVE_DASH);
  if (status.state === "IDLE") resetLiveFor(null);
  paintLive();
  const btnStart = $("btnStart") as HTMLButtonElement | null;
  const btnStop = $("btnStop") as HTMLButtonElement | null;
  if (btnStart) btnStart.disabled = status.state === "CAPTURING" || status.state === "STARTING" || status.state === "STOPPING";
  if (btnStop) btnStop.disabled = status.state === "IDLE";
}

async function refresh(): Promise<void> {
  // PoC-1G.7/1G.9: con sesión MVP activa, el estado idle (get-status) no debe
  // sobrescribir botones ni estado de sesión; solo sesión + subtítulo.
  // PoC-1G.12 (I2): el estado "error" también pinta sesión: el fallo de
  // START/captura queda legible (stErr) con botones de reintento en vivo
  // (START habilitado, STOP deshabilitado). Sin sesión viva: equivale a IDLE.
  if (sess && (sess.state === "starting" || sess.state === "running" || sess.state === "stopping" || sess.state === "error")) {
    paintSession();
    await refreshSubtitle();
    return;
  }
  const resp = await sendToSw({ target: "service-worker", type: "get-status" });
  const status: any = resp && resp.status;
  const st: string = String((status && status.state) || "");
  // Recuperación tras reabrir el popup: el coordinador conserva la sesión viva
  // (sessionId/stage). Sin esto el popup mostraba IDLE, no podía ver la captura
  // ni detenerla, y un START posterior se rechazaba por e2e-busy.
  if (status && status.sessionId) {
    if (!sess && (st === "CAPTURING" || st === "STARTING" || st === "STOPPING")) {
      sess = {
        id: String(status.sessionId),
        state: st === "STARTING" ? "starting" : (st === "STOPPING" ? "stopping" : "running"),
        error: status.lastError ? String(status.lastError) : null,
      };
      live = newLiveState(sess.id);
      paintSession();
      // El popup que pidió STOP pudo cerrarse antes del destroy: recuperar el
      // ciclo (stop→destroy) en vez de quedarse en "Deteniendo" para siempre.
      if (st === "STOPPING") {
        const rid = sess.id;
        void recoverAfterSpontaneousResult(rid).catch(() => undefined);
      }
      await refreshSubtitle();
      return;
    }
    // Un START observado en "starting" pasa a "running" cuando el coordinador
    // confirma la captura (el popup que lo lanzó ya lo hace por respuesta).
    if (sess && sess.id === status.sessionId && sess.state === "starting" && st === "CAPTURING") {
      sess.state = "running";
      paintSession();
    }
  } else if (sess && sess.state === "starting" && status && st === "ERROR") {
    // START falló y el coordinador ya no tiene sesión: no dejar el popup
    // clavado en "starting" (botones deshabilitados para siempre).
    sess = { id: null, state: "error", error: String(status.lastError || "start-failed").slice(0, 200) };
    paintSession();
  }
  if (status) render(status);
  await refreshSubtitle();
}

// PoC-1G.7 — cableado START/STOP real al lifecycle MVP Fresh-Session
// (Opción A: repoint directo, sin capa routing).
// PoC-1G.8: PoC-0 retirado del runtime (`start`/`stop` eliminados del SW;
// `get-status` permanece como estado idle).
// Estados mínimos como strings locales (§11: sin state machine formal).
type SessState = "idle" | "starting" | "running" | "stopping" | "stopped" | "error";
interface Sess { id: string | null; state: SessState; error: string | null; }
let sess: Sess | null = null;
let lastResult: any = null;
const sessEvents: any[] = [];
const STOP_RESULT_TIMEOUT_MS = 90000;

function sessActive(): boolean {
  return !!sess && (sess.state === "starting" || sess.state === "running" || sess.state === "stopping");
}

// ---------------------------------------------------------------------------
// PoC-1H (D-2/D-3/D-4): estado en vivo del pipeline, derivado de telemetría que
// el offscreen YA emite (ticks `e2e-status` cada 5 s) y de la consulta ya
// existente a `tr-latest`. No se toca el offscreen, el SW ni shared/*.
// ---------------------------------------------------------------------------

// Glifo de "sin medición". Se diferencia de un 0 real: mientras no ha llegado
// el primer tick válido de la sesión la celda es —; en cuanto llega un tick,
// el valor mostrado es el medido, incluido 0.
const LIVE_DASH = "—";

interface LiveState {
  // runId al que pertenece la telemetría vigente. Cambia en cada sesión para
  // que ningún dato del run anterior pueda pintarse en el siguiente.
  runId: string | null;
  // `null` = sin medición recibida todavía (no es cero).
  audioBytes: number | null;
  sttEvents: number | null;
  // Últimos flags y fase cruda del tick. `sttOpen`/`feeding` SOLO se usan para
  // derivar la etiqueta de `Fase`; nunca se muestran como métricas propias.
  sttOpen: boolean | null;
  feeding: boolean | null;
  rawPhase: string | null;
}

function newLiveState(runId: string | null): LiveState {
  return { runId, audioBytes: null, sttEvents: null, sttOpen: null, feeding: null, rawPhase: null };
}

let live: LiveState = newLiveState(null);

// Estado visible de traducción. `—` = todavía sin dato suficiente para
// afirmarlo: con active=false y sin `availabilityState` conocido NO se dice
// "no disponible", porque `active=false` también significa "aún no arrancó".
let trState: string = LIVE_DASH;
let trActiveSeen: boolean | null = null;
let trAvailability: string | null = null;
let trProbeDoneFor: string | null = null;
let trFailed: boolean = false;
// PoC-1H D-5.2 (A): error de traducción mid-session con alcance de sesión.
// Se RECALCULA en cada poll de refreshSubtitle desde el último evento de la
// sesión vigente (follow-latest): un éxito posterior lo apaga solo, sin latch.
// Sin este flag, un TranslationEvent {status:"error"} no pintaba nada y stTr
// seguía en "activa" con el subtítulo congelado (D-5.1 R2.3). Se limpia en
// resetLiveFor como el resto del estado de traducción.
let trErrorSeen: boolean = false;
// Texto FUENTE (STT EN) más reciente de la sesión vigente, recibido como
// broadcast `tr-control/tr-source`. Se muestra en su propia fila (Fuente EN)
// para que el usuario siga viendo el texto reconocido cuando la traducción no
// está activa (UX de traducción en frío). Se limpia por sesión.
let trSourceText: string | null = null;
// Re-comprobación explícita: una sola petición en vuelo y un mensaje visible
// (aria-live) con el resultado. Sin el latch, un doble clic podía lanzar dos
// re-inicializaciones concurrentes; sin el mensaje, el usuario no sabía si la
// comprobación había terminado cuando el pack seguía igual.
let trRecheckInFlight: boolean = false;
let trRecheckNote: string = "";

// Etapa 7 (AB-09): mini-historial volátil del popup (solo memoria, máximo 5
// frases finalizadas, sin disco, sin localStorage, sin IndexedDB).
const MAX_POPUP_HISTORY = 5;
interface PopupHistoryEntry {
  key: string;
  text: string;
}
let popupHistory: PopupHistoryEntry[] = [];
let popupActiveLine: { key: string; text: string; completed: boolean } | null = null;

function renderPopupHistory(): void {
  const sec = document.getElementById("histSection");
  const list = document.getElementById("stHistory");
  if (!sec || !list) return;
  while (list.firstChild) list.removeChild(list.firstChild);
  if (popupHistory.length === 0) {
    sec.setAttribute("hidden", "");
    return;
  }
  sec.removeAttribute("hidden");
  for (const item of popupHistory) {
    const div = document.createElement("div");
    div.className = "hist-item";
    div.textContent = item.text;
    list.appendChild(div);
  }
  list.scrollTop = list.scrollHeight;
}

function clearPopupHistory(): void {
  popupHistory = [];
  popupActiveLine = null;
  renderPopupHistory();
}

function ingestPopupSubtitleEvent(ev: any): void {
  if (!ev || (ev.status !== "updated" && ev.status !== "completed")) return;
  if (typeof ev.translatedText !== "string" || ev.translatedText.length === 0) return;
  const key = typeof ev.sourceId === "string" && ev.sourceId.length > 0
    ? ev.sourceId
    : ("seq:" + String(ev.sourceSeq ?? ""));
  if (popupActiveLine && popupActiveLine.completed && popupActiveLine.key !== key) {
    const last = popupHistory[popupHistory.length - 1];
    if (!last || (last.key !== popupActiveLine.key && last.text !== popupActiveLine.text)) {
      popupHistory.push({ key: popupActiveLine.key, text: popupActiveLine.text });
      while (popupHistory.length > MAX_POPUP_HISTORY) popupHistory.shift();
      renderPopupHistory();
    }
  }
  popupActiveLine = {
    key,
    text: ev.translatedText,
    completed: ev.status === "completed",
  };
}

// Traducción: una sola consulta `tr-stats` por sesión, disparada en el punto
// inequívoco de arranque del pipeline (`stt:started`). No es un bucle: el
// polling a `tr-latest` ya existente sigue siendo la fuente de `active`.
async function probeTranslationOnce(runId: string): Promise<void> {
  if (trProbeDoneFor === runId) return;
  trProbeDoneFor = runId;
  try {
    const resp: any = await sendToSw({ target: "e2e-offscreen", type: "tr-stats" } as any, 5000);
    // La sonda es asíncrona: si mientras esperaba se detuvo esta sesión o arrancó
    // otra, su respuesta NO debe pintar nada. Sin esta guarda, un `tr-stats`
    // tardío del run anterior contaminaría la sesión siguiente (D-4).
    if (!sess || sess.id !== runId || live.runId !== runId) return;
    if (resp && resp.ok === true) {
      if (resp.runId === runId && typeof resp.active === "boolean") trActiveSeen = resp.active;
      const av = resp.probe && resp.probe.availabilityState;
      if (typeof av === "string") trAvailability = av;
    } else {
      trFailed = true;
    }
  } catch { trFailed = true; }
  trState = translationLabel();
  paintLive();
}

// Re-comprobación explícita de traducción. Envía `tr-recheck` al offscreen, que
// revisa `Translator.availability()` (SIN descargar) y, si el idioma ya está
// disponible, (re)activa el motor con los eventos fuentes ya almacenados. Aquí
// solo se vuelca el resultado sobre el estado de la sesión vigente; ninguna
// llamada ajena puede pintar (guarda de runId).
async function recheckTranslation(): Promise<void> {
  // Solo una sesión realmente en ejecución y una petición en vuelo: evita el
  // botón inerte de START y las re-inicializaciones concurrentes.
  if (trRecheckInFlight) return;
  if (!sess || !sess.id || sess.state !== "running") return;
  const runId = sess.id;
  trRecheckInFlight = true;
  trRecheckNote = "comprobando traducción…";
  paintLive();
  trProbeDoneFor = runId; // la re-comprobación sustituye a la sonda única
  try {
    const resp: any = await sendToSw({ target: "e2e-offscreen", type: "tr-recheck", runId } as any, 8000);
    // Una respuesta de otra sesión no puede escribir ni pintar nada.
    if (!sess || sess.id !== runId) return;
    if (resp && resp.ok === true) {
      if (typeof resp.active === "boolean") trActiveSeen = resp.active;
      if (typeof resp.availability === "string") trAvailability = resp.availability;
      trFailed = false;
      trRecheckNote = SvxTrUx.recheckResultNote({
        ok: true,
        active: trActiveSeen === true,
        availability: trAvailability === null ? null : SvxTrUx.normalizeAvailability(trAvailability),
      });
    } else {
      trFailed = true;
      trRecheckNote = SvxTrUx.recheckResultNote({
        ok: false,
        active: false,
        availability: trAvailability === null ? null : SvxTrUx.normalizeAvailability(trAvailability),
        error: resp && resp.error ? String(resp.error) : null,
      });
    }
  } catch {
    if (sess && sess.id === runId) {
      trFailed = true;
      trRecheckNote = SvxTrUx.recheckResultNote({
        ok: false,
        active: false,
        availability: trAvailability === null ? null : SvxTrUx.normalizeAvailability(trAvailability),
        error: "timeout",
      });
    }
  } finally {
    trRecheckInFlight = false;
    if (sess && sess.id === runId) {
      trState = translationLabel();
      paintLive();
    }
  }
}

// Estado y etiqueta de traducción derivados de la máquina pura SvxTrUx
// (src/shared/translation-ux.ts, namespace global cargado por popup.html).
// Distingue activa/descargable/no disponible/error/pendiente: "descargable" ya
// NO se confunde con "no disponible", y un estado desconocido nunca se afirma.
// Un fallo (init o último evento con error) gana y al recuperarse (follow-latest)
// vuelve solo. Cargado desde global: sin imports (popup.js es script clásico).
function trStatus(): SvxTrUx.Status {
  return SvxTrUx.deriveStatus({
    active: trActiveSeen,
    availability: trAvailability === null ? null : SvxTrUx.normalizeAvailability(trAvailability),
    initFailed: trFailed,
    errorSeen: trErrorSeen,
  });
}
function translationLabel(): string {
  return SvxTrUx.label(trStatus());
}

// Anomalías de fase observadas. No se pintan nunca en las filas: solo quedan
// disponibles para diagnóstico, porque el rótulo mostrado es siempre el seguro.
const phaseAnomalies: string[] = [];
function notePhaseAnomaly(kind: string, detail: string): void {
  const line = kind + " " + detail;
  if (phaseAnomalies.length < 20) phaseAnomalies.push(line);
  try { (window as any).__phaseAnomalies = phaseAnomalies.slice(0); } catch { /* noop */ }
}

// Fase: etiqueta orientada a usuario derivada de la fase real del pipeline.
// `phase` viaja en todos los broadcasts `e2e-status`/`e2e-result`/`e2e-error`
// porque `say()` lo sella siempre; los flags `sttOpen`/`feeding` llegan en los
// ticks. Combinarlos distingue las ventanas internas del STT (modelo cargando
// vs. listo sin audio vs. transcribiendo) sin exponer CAPTURING/STT/STOPPING.
//
// NOTA (medido en D-1): el offscreen NUNCA emite phase="STOPPING" — no hay
// ningún say() entre moonshine-e2e-offscreen.ts:852 y :899. Por eso "Deteniendo"
// se decide desde el lifecycle propio del popup (`sess.state === "stopping"`),
// que es síncrono en doStop(); la rama por phase se conserva por completitud.
function livePhaseLabel(): string {
  // Lifecycle en error: salida segura y claramente identificable. No se
  // inventa una fase ni se expone el identificador de sesión.
  if (sess && sess.state === "error") return "Error";
  if (!sessActive()) return LIVE_DASH;
  if (sess && sess.state === "stopping") return "Deteniendo";
  const p = live.rawPhase;
  if (p === "CAPTURING") return "Capturando";
  if (p === "STOPPING") return "Deteniendo";
  if (p === null || p === "IDLE") return LIVE_DASH;
  if (p !== "STT") { notePhaseAnomaly("unknown-phase", String(p)); return "Error"; }
  const open = live.sttOpen === true;
  const feeding = live.feeding === true;
  if (open && feeding) return "Transcribiendo";
  if (open && !feeding) return "Modelo listo";
  if (!open && !feeding) return "Cargando modelo";
  // Combinación de flags no prevista: no se inventa etiqueta. Se registra para
  // diagnóstico y la fila muestra el mismo rótulo seguro que un error.
  notePhaseAnomaly("unexpected-flags", "sttOpen=" + live.sttOpen + ",feeding=" + live.feeding);
  return "Error";
}

function paintLive(): void {
  const $ = (id: string): HTMLElement | null => document.getElementById(id);
  const setText = (id: string, v: string): void => {
    const el = $(id);
    if (el) el.textContent = v;
  };
  setText("stPhase", livePhaseLabel());
  // `null` (sin medición) → —; número (incluido 0) → el valor medido tal cual.
  setText("stAudio", live.audioBytes === null ? LIVE_DASH : String(live.audioBytes));
  setText("stStt", live.sttEvents === null ? LIVE_DASH : String(live.sttEvents));
  setText("stTr", trState);
  // Fuente EN: el texto STT reconocido, visible aunque la traducción no esté
  // activa (nunca sustituye a la traducción; fila independiente).
  const srcText: string | null = trSourceText;
  setText("stSrc", srcText && srcText.length > 0 ? srcText : LIVE_DASH);
  const status = trStatus();
  // Un aviso de re-comprobación deja de ser cierto si la traducción pasa a
  // activa por otro camino; el resultado "reactivada" sí se conserva.
  if (status === "active" && trRecheckNote && !/reactivada/.test(trRecheckNote)) {
    trRecheckNote = "";
  }
  // Aviso persistente y accesible del estado/resultado de traducción. El
  // tooltip no basta: en táctil/teclado no se descubre y no anuncia cambios.
  const note = trRecheckInFlight ? "comprobando traducción…" : trRecheckNote;
  setText("stTrNote", note);
  // Acción explícita de re-comprobación (solo lectura de availability; NUNCA
  // descarga). Visible solo con sesión viva con id, estado degradado y sin otra
  // comprobación en vuelo. Durante START el botón ya no aparece inerte.
  const rc = $("btnTrRecheck") as HTMLButtonElement | null;
  if (rc) {
    const can = SvxTrUx.canRecheckNow(
      !!(sess && sess.id && sess.state === "running"), status, trRecheckInFlight);
    rc.hidden = !can;
    rc.disabled = trRecheckInFlight;
    rc.title = SvxTrUx.notice(status);
    rc.setAttribute("aria-busy", trRecheckInFlight ? "true" : "false");
  }
  // Preparación explícita: solo aparece con sesión viva y par descargable. El
  // clic abre una pestaña de extensión donde el usuario vuelve a confirmar; la
  // activación transitoria se consume allí, no en este popup efímero.
  const pp = $("btnTrPrepare") as HTMLButtonElement | null;
  if (pp) {
    const can = !!(
      sess && sess.id && sess.state === "running" &&
      !trRecheckInFlight && SvxTrUx.canPrepare(status, false)
    );
    pp.hidden = !can;
    pp.disabled = !can;
    pp.title = can ? "Abrir la preparación de la traducción EN→ES" : "";
  }
}

function paintSession(): void {
  const $ = (id: string): HTMLElement | null => document.getElementById(id);
  const setText = (id: string, v: string): void => {
    const el = $(id);
    if (el) el.textContent = v;
  };
  if (!sess) { paintLive(); return; }
  setText("stState", sess.state === "running" ? "MVP running" : "MVP " + sess.state);
  // D-4: la fila Error muestra SOLO sess.error. Ya no se pinta el sessionId
  // recortado aquí: una sesión sana no produce identificadores en `Error`.
  setText("stErr", sess.error ? String(sess.error) : LIVE_DASH);
  const btnStart = $("btnStart") as HTMLButtonElement | null;
  const btnStop = $("btnStop") as HTMLButtonElement | null;
  if (btnStart) btnStart.disabled = sessActive();
  if (btnStop) btnStop.disabled = !(sess && sess.state === "running");
  paintLive();
  try {
    (window as any).__sess = { id: sess.id, state: sess.state, error: sess.error };
    (window as any).__lastResult = lastResult;
  } catch { /* solo testabilidad */ }
}

// D-4 (reinicio por sesión): al empezar una sesión nueva se descartan Fase,
// Audio, STT y Traducción del run anterior. Se invoca al abrir START y en cada
// transición de lifecycle que pueda dejar residuos del run previo.
function resetLiveFor(runId: string | null): void {
  live = newLiveState(runId);
  trActiveSeen = null;
  trAvailability = null;
  trProbeDoneFor = null;
  trFailed = false;
  trErrorSeen = false;
  trSourceText = null;
  trRecheckInFlight = false;
  trRecheckNote = "";
  trState = LIVE_DASH;
  clearPopupHistory();
}

// Rama `e2e-status` del listener (PoC-1H D-2/D-4). Hasta ahora el popup solo
// procesaba e2e-result/e2e-error y descartaba el resto, incluida toda la
// telemetría en vivo. Reglas:
//   · los MÉTRICOS (Audio, STT) solo se ingieren con msg.tick === true;
//   · `phase` se acepta de cualquier e2e-status, porque say() lo sella en
//     todos los tipos y es lo que permite ver la fase sin esperar al tick;
//   · todo se filtra por el runId de la sesión activa; las sesiones ajenas,
//     anteriores o posteriores nunca pintan nada.
function onE2EStatus(msg: any): void {
  const rid = typeof msg.runId === "string" && msg.runId.length > 0 ? msg.runId : null;

  // Punto inequívoco de arranque del pipeline → sonda única de tr-stats.
  if (msg.stt === "started" && rid && sess && sess.id === rid) {
    void probeTranslationOnce(rid);
  }

  if (!rid || !sess || sess.id !== rid) {
    // runId desconocido o de otra sesión: se ignora por completo.
    return;
  }

  if (typeof msg.phase === "string" && msg.phase.length > 0) live.rawPhase = msg.phase;

  if (msg.tick === true && sess.state === "running") {
    if (typeof msg.pcmBytes === "number" && isFinite(msg.pcmBytes)) live.audioBytes = msg.pcmBytes;
    if (typeof msg.sttEvents === "number" && isFinite(msg.sttEvents)) live.sttEvents = msg.sttEvents;
    if (typeof msg.sttOpen === "boolean") live.sttOpen = msg.sttOpen;
    if (typeof msg.feeding === "boolean") live.feeding = msg.feeding;
  }

  paintLive();
}

function getPopupParams(): { stage: string; sampleUrl: string; maxCaptureMs: number } {
  // Laboratorio: popup.html?stage=buffer&sampleUrl=<URL del arnés local>.
  // Producto: sin query → stage "full" (tabCapture real con gesto).
  let q: any = null;
  try { q = new URLSearchParams(location.search); } catch { q = null; }
  const stage = (q && q.get("stage")) || "full";
  const sampleUrl = (q && q.get("sampleUrl")) || "";
  const maxMs = Number((q && q.get("maxMs")) || 3600000);
  return { stage, sampleUrl, maxCaptureMs: maxMs > 0 ? maxMs : 3600000 };
}

function resolveTabId(): Promise<number> {
  return new Promise((resolve) => {
    try {
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs: any[]) => {
        try {
          const t = tabs && tabs[0];
          if (t && typeof t.id === "number") { resolve(t.id); return; }
        } catch { /* fallback */ }
        try {
          (chrome.tabs as any).getCurrent((cur: any) => resolve(cur && typeof cur.id === "number" ? cur.id : -1));
        } catch { resolve(-1); }
      });
    } catch { resolve(-1); }
  });
}

function waitSessResult(sessionId: string, timeoutMs: number): Promise<any> {
  const t0 = Date.now();
  return new Promise((resolve) => {
    const tick = (): void => {
      for (const m of sessEvents) {
        if (m && m.type === "e2e-result" && m.runId === sessionId) { resolve({ kind: "result", msg: m }); return; }
        if (m && m.type === "e2e-error" && (m.runId === sessionId || !m.runId)) { resolve({ kind: "error", msg: m }); return; }
      }
      if (Date.now() - t0 > timeoutMs) { resolve(null); return; }
      setTimeout(tick, 500);
    };
    tick();
  });
}

async function doStart(): Promise<void> {
  if (sessActive()) return; // START idempotente durante sesión activa
  sess = { id: null, state: "starting", error: null };
  lastResult = null;
  // PoC-1H D-4: la telemetría en vivo se reinicia ANTES de pedir la sesión, de
  // modo que ningún valor del run anterior sobreviva al nuevo START.
  resetLiveFor(null);
  paintSession();
  const tabId = await resolveTabId();
  if (!(tabId > 0)) {
    sess = { id: null, state: "error", error: "no-tab" };
    paintSession();
    return;
  }
  const p = getPopupParams();
  let resp: any;
  try {
    resp = await sendToSw({
      target: "service-worker", type: "e2e-start",
      tabId, stage: p.stage, sampleUrl: p.sampleUrl,
      sampleKey: "en-30s", maxCaptureMs: p.maxCaptureMs, dwellMs: 8000,
    }, 15000);
  } catch (e: any) {
    resp = { ok: false, error: String((e && e.message) || e) };
  }
// §7: el sessionId lo genera el coordinador (SW) y lo devuelve; el popup
  // nunca inventa identificadores.
  if (resp && resp.ok === true && typeof resp.sessionId === "string" && resp.sessionId.length > 0) {
    sess = { id: resp.sessionId, state: "running", error: null };
    // La telemetría en vivo pasa a pertenecer a este runId. `sttOpen`/`feeding`
    // arrancan en null: no se afirma "Modelo listo"/"Transcribiendo" hasta que
    // llegue un tick que lo demuestre.
    live = newLiveState(sess.id);
  } else {
    sess = { id: null, state: "error", error: String((resp && (resp.error || resp.status)) || "start-failed").slice(0, 200) };
  }
paintSession();
}

// PoC-1G.7 (§12/Caso F): tras error espontáneo, stop+destroy best-effort
// para no dejar documento huérfano; si se logra, vuelta a IDLE limpio.
async function recoverAfterError(sessionId: string | null): Promise<void> {
  if (!sessionId) { sess = null; resetLiveFor(null); await refresh().catch(() => undefined); return; }
  try {
    await sendToSw({ target: "service-worker", type: "e2e-stop", runId: sessionId }, 10000);
  } catch { /* best-effort */ }
  await waitSessResult(sessionId, 10000);
  let dest: any = null;
  try {
    dest = await sendToSw({ target: "service-worker", type: "e2e-destroy", runId: sessionId }, 10000);
  } catch { /* best-effort */ }
  // Solo limpiar si el usuario no inició otra cosa mientras tanto.
  if (sess && sess.id === sessionId && sess.state === "error") {
    if (dest && dest.ok === true && dest.destroyed === true) {
      sess = null;
      // D-4: todo camino que vuelve a IDLE descarta las filas en vivo, no solo
      // doStop(). De lo contrario un error+recuperación dejaba residuos visibles.
      resetLiveFor(null);
      try { (window as any).__sess = null; } catch { /* noop */ }
      await refresh().catch(() => undefined);
    } else {
      paintSession(); // queda error legible y reintentable
    }
  }
}

// PoC-1G.12 (I3): tras un resultado espontáneo (auto-stop por fin de pista
// o fin de stage con buffer), stop+destroy best-effort para documento fresco
// y vuelta a IDLE sin STOP manual. El resultado ya existe: no se espera.
// Solo actúa si la sesión sigue en "running" (el flujo doStop usa
// "stopping" y orquesta su propio destroy; ver colector en init).
async function recoverAfterSpontaneousResult(sessionId: string | null): Promise<void> {
  if (!sessionId) return;
  try {
    await sendToSw({ target: "service-worker", type: "e2e-stop", runId: sessionId }, 10000);
  } catch { /* best-effort: marca stopped en el coordinador si sigue allí */ }
  let dest: any = null;
  try {
    dest = await sendToSw({ target: "service-worker", type: "e2e-destroy", runId: sessionId }, 10000);
  } catch { /* best-effort */ }
  // Solo limpiar si el usuario no inició otra cosa mientras tanto.
  if (sess && sess.id === sessionId && sess.state === "stopping") {
    if (dest && dest.ok === true && dest.destroyed === true) {
      sess = null;
      // D-4: mismo reinicio que doStop()/recoverAfterError() en el camino de
      // resultado espontáneo (fin de pista), que también termina en IDLE.
      resetLiveFor(null);
      try { (window as any).__sess = null; } catch { /* noop */ }
      await refresh().catch(() => undefined);
    } else {
      sess = { id: sessionId, state: "error", error: String((dest && (dest.error || "destroy-failed")) || "destroy-failed").slice(0, 200) };
      paintSession(); // queda error legible y reintentable
    }
  }
}

async function doStop(): Promise<void> {
  if (!sess || sess.state !== "running" || !sess.id) return;
  const id = sess.id;
  sess.state = "stopping";
  sess.error = null;
  paintSession();
  try {
    await sendToSw({ target: "service-worker", type: "e2e-stop", runId: id }, 15000);
  } catch { /* el resultado manda, no el ack del forward */ }
  const w = await waitSessResult(id, STOP_RESULT_TIMEOUT_MS);
  if (w && w.kind === "result") lastResult = w.msg;
  // §8: destroy explícito y confirmado tras el resultado (o best-effort si
  // el resultado no llegó: §12 STOP parcial → cleanup seguro).
  let dest: any = null;
  try {
    dest = await sendToSw({ target: "service-worker", type: "e2e-destroy", runId: id }, 15000);
  } catch (e: any) {
    dest = { ok: false, error: String((e && e.message) || e) };
  }
  if (dest && dest.ok === true && dest.destroyed === true) {
    sess = null; // IDLE: el siguiente refresh retoma idle + stale-guard limpia
    // PoC-1H D-4: al quedar IDLE se descartan Fase/Audio/STT/Traducción de la
    // sesión detenida. `stSub` mantiene su política propia (último texto), sin
    // cambios respecto a PoC-1G.6.
    resetLiveFor(null);
    try { (window as any).__sess = null; (window as any).__lastResult = lastResult; } catch { /* noop */ }
    await refresh().catch(() => undefined);
  } else {
    sess = { id, state: "error", error: String((dest && (dest.error || "destroy-failed")) || "destroy-failed").slice(0, 200) };
    paintSession();
  }
}

// PoC-1G.4 (piloto, aditivo): último TranslationEvent del offscreen E2E.
// Política EMPTY_APPLIED (§11): updated + translatedText==="" es NO-OP (no borra
// el subtítulo visible, no bloquea). Script clásico: sin imports.
// PoC-1G.6 (MVP Fresh-Session): el subtítulo es por sesión. Al cambiar
// sessionId (o al quedar sin documento tras destroy) se limpia el texto
// visible: ninguna sesión conserva datos de la anterior.
let lastSubtitle: string = "";
let lastSubtitleSession: string | null = null;
async function refreshSubtitle(): Promise<void> {
  const resp: any = await sendToSw({ target: "e2e-offscreen", type: "tr-latest" } as any);
  const ev = resp && resp.lastEvent && resp.lastEvent.event;
  const rid = (resp && typeof resp.runId === "string" && resp.runId.length > 0)
    ? resp.runId
    : (ev && typeof ev.sessionId === "string" ? ev.sessionId : null);
  // PoC-1H D-5.2: puerta de sesión compartida por todo lo que derive de esta
  // respuesta. Solo la sesión vigente (sess.id) puede mutar estado o pintar:
  // ni un active ajeno, ni un evento ajeno, ni un error ajeno. Sin sesión
  // (starting con id null, IDLE) nada pinta: aún no hay sesión que avale el
  // texto. La rama de cambio de runId de abajo conserva su limpieza.
  const sessId = (sess && sess.id) || null;
  const sameSession = !!(sessId && resp && resp.runId === sessId);
  // PoC-1H D-3: esta misma respuesta ya trae `active` (el popup lo descartaba).
  // Se reaprovecha como fuente de la fila Traducción, filtrada por sesión para
  // que un `active` de otro run no se pinte aquí. No añade mensajes ni bucles.
  if (sameSession && typeof resp.active === "boolean") {
    trActiveSeen = resp.active;
    trState = translationLabel();
    paintLive();
  }
  // PoC-1H P5.1: el EVENTO también debe pertenecer a la sesión vigente, no solo
  // la respuesta. En documento reutilizado, tr-latest responde runId=S2 con el
  // lastEvent de S1 (trLastEvent sobrevive al handleStart): pintar eso sería
  // texto ajeno con sello propio (reproducido en navegador, P51-20261002-002).
  const evSameSession = !!(sameSession && ev && ev.sessionId === sessId);
  // PoC-1H D-5.2 (A): el último evento de la sesión vigente con status "error"
  // debe verse como "error" en Traducción (D-5.1 R2.3). Recálculo por poll
  // (follow-latest, sin latch): un éxito posterior lo apaga solo. El subtítulo
  // conserva el último texto bueno (las guardas de pintado de abajo no tocan
  // los eventos de error: translatedText "" nunca pinta ni borra).
  const lastIsError = !!(evSameSession && ev.status === "error");
  if (trErrorSeen !== lastIsError) {
    trErrorSeen = lastIsError;
    trState = translationLabel();
    paintLive();
  }
  if (rid !== lastSubtitleSession) {
    // PoC-1H D-5.2 (B): la limpieza por cambio de sesión solo actúa cuando la
    // respuesta pertenece a la sesión vigente (rid === sess.id), o cuando ya no
    // hay sesión ni runId (post-destroy: ambos null). Una respuesta tardía o
    // ajena (rid ≠ sess.id) no limpia ni pinta: la sesión vigente conserva su
    // texto hasta su propio poll. Sin esta condición, una respuesta obsoleta
    // borraría transitoriamente el subtítulo vigente.
    if (rid === sessId) {
      lastSubtitleSession = rid;
      lastSubtitle = "";
      const el0 = document.getElementById("stSub");
      if (el0) el0.textContent = "—";
      clearPopupHistory();
    }
    if (!ev) return;
  }
  if (!ev) return;
  // PoC-1H D-5.2 (B) + P5.1: solo pinta un evento de la sesión vigente.
  // Sin esta puerta, una respuesta con runId ajeno pintaba texto extranjero
  // (D-5.1 R2.5); sin exigir además ev.sessionId, el evento obsoleto de un
  // documento reutilizado se pintaba con sello propio (P5.1 navegador).
  if (!evSameSession) return;
  if (ev.status === "updated" && ev.translatedText === "") return; // NO-OP
  if (typeof ev.translatedText === "string" && ev.translatedText.length > 0) {
    ingestPopupSubtitleEvent(ev);
    lastSubtitle = "[" + ev.status + "] " + ev.translatedText;
    const el = document.getElementById("stSub");
    if (el) el.textContent = lastSubtitle;
  }
}

// Abre la página de preparación en una pestaña de la extensión. No descarga
// nada por sí misma: la descarga exige un segundo clic dentro de prepare.html.
function openPreparePage(): void {
  if (!sess || !sess.id || sess.state !== "running") return;
  try {
    chrome.tabs.create({ url: chrome.runtime.getURL("prepare.html"), active: true });
  } catch {
    try { window.open(chrome.runtime.getURL("prepare.html"), "_blank"); } catch { /* noop */ }
  }
}

async function init(): Promise<void> {
  // PoC-1G.7: colector de resultado/error de la sesión MVP para orquestar el
  // STOP (stop → e2e-result → destroy). Solo lectura; el render sigue por poll.
  try {
    chrome.runtime.onMessage.addListener((msg: any) => {
      // Fuente STT (texto EN) en vivo: broadcast `tr-control/tr-source` del
      // offscreen. Solo pinta la sesión vigente (igualdad estricta de runId):
      // un texto ajeno u obsoleto jamás toca la fila Fuente EN.
      if (msg && msg.target === "tr-control" && msg.type === "tr-event" && msg.event) {
        if (sess && sess.id && msg.runId === sess.id && msg.event.sessionId === sess.id) {
          const ev = msg.event;
          if (ev.status !== "error" && typeof ev.translatedText === "string" && ev.translatedText.length > 0) {
            ingestPopupSubtitleEvent(ev);
            lastSubtitle = "[" + ev.status + "] " + ev.translatedText;
            const el = document.getElementById("stSub");
            if (el) el.textContent = lastSubtitle;
          }
        }
        return;
      }
      if (msg && msg.target === "tr-control" && msg.type === "tr-source") {
        if (sess && sess.id && msg.runId === sess.id && typeof msg.sourceText === "string") {
          const src: string = msg.sourceText;
          trSourceText = src;
          const elSrc = document.getElementById("stSrc");
          if (elSrc) elSrc.textContent = src.length > 0 ? src : LIVE_DASH;
        }
        return;
      }
      if (msg && (msg.target === "e2e-control")) {
        // PoC-1H D-2/D-4: rama de telemetría en vivo. Va ANTES del filtrado de
        // resultado/error porque hasta ahora todo e2e-status se descartaba aquí.
        if (msg.type === "e2e-status") {
          onE2EStatus(msg);
          return;
        }
        if (msg.type === "e2e-result" || msg.type === "e2e-error") {
          sessEvents.push(msg);
          if (sessEvents.length > 200) sessEvents.shift();
          if (msg.type === "e2e-result" && sess && sess.id && msg.runId === sess.id) lastResult = msg;
          // PoC-1G.12 (I3): resultado espontáneo con sesión en "running"
          // (auto-stop por track.onended o fin de stage): limpieza
          // best-effort hacia IDLE sin STOP manual. En "stopping" manda el
          // flujo doStop (su propio destroy); no interferir.
          if (msg.type === "e2e-result" && sess && sess.id && msg.runId === sess.id && sess.state === "running") {
            sess.state = "stopping";
            paintSession();
            const rid = sess.id;
            void recoverAfterSpontaneousResult(rid).catch(() => undefined);
          }
          if (msg.type === "e2e-error" && sess && sess.id && msg.runId === sess.id) {
            // D-3: un fallo explícito del Translator (stage `tr-init`) no puede
            // quedarse en «—» ni quedar tapado por un `active=false` heredado:
            // el usuario tiene que ver que la traducción falló.
            if (String(msg.stage || "") === "tr-init") {
              trFailed = true;
              trState = translationLabel();
              paintLive();
            }
          }
          // Un e2e-error de `tr-init` NO es terminal: el STT y la captura
          // siguen vivos. Tratarlo como fin de sesión detenía una captura sana.
          const nonTerminal = String(msg.stage || "") === "tr-init";
          if (msg.type === "e2e-error" && !nonTerminal && sess && sessActive() && (!msg.runId || msg.runId === sess.id)) {
            // Error espontáneo de la sesión (p. ej. buffer-fetch): estado
            // recuperable, sin colgar RUNNING para siempre. Limpieza
            // best-effort para que el reintento parta de documento fresco.
            sess.state = "error";
            sess.error = String(msg.error || msg.stage || "session-error").slice(0, 200);
            paintSession();
            const eid = sess.id;
            void recoverAfterError(eid).catch(() => undefined);
          }
        }
      }
    });
  } catch { /* sin colector no hay orquestación STOP */ }
  const btnStart = document.getElementById("btnStart") as HTMLButtonElement | null;
  const btnStop = document.getElementById("btnStop") as HTMLButtonElement | null;
  // PoC-1G.7: START/STOP reales → lifecycle MVP Fresh-Session (Opción A).
  // PoC-1G.8: PoC-0 retirado; estos son el único START/STOP del producto.
  if (btnStart) {
    btnStart.addEventListener("click", () => { void doStart().catch(() => undefined); });
  }
  if (btnStop) {
    btnStop.addEventListener("click", () => { void doStop().catch(() => undefined); });
  }
  // Re-comprobación explícita de la traducción (UX en frío): re-sondea
  // availability y, si el idioma está disponible, reactiva la traducción. Es la
  // ÚNICA vía de (re)activación tras un estado descargable/no disponible; nunca
  // ocurre sola ni descarga en silencio.
  const btnRecheck = document.getElementById("btnTrRecheck") as HTMLButtonElement | null;
  if (btnRecheck) {
    btnRecheck.addEventListener("click", () => { void recheckTranslation().catch(() => undefined); });
  }
  const btnPrepare = document.getElementById("btnTrPrepare") as HTMLButtonElement | null;
  if (btnPrepare) {
    btnPrepare.addEventListener("click", () => { openPreparePage(); });
  }
  // PoC-1G.5: el intervalo se registra ANTES del primer refresh y sin
  // await — una encuesta colgada jamás debe impedir el polling posterior.
  setInterval(() => { void refresh().catch(() => undefined); }, 1000);
  await refresh().catch(() => undefined);
}

document.addEventListener("DOMContentLoaded", () => { void init(); });
