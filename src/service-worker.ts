// SubtitleVx PoC-0 — Service Worker (MV3).
// Responsabilidad: máquina de estados + getMediaStreamId (gesto usuario) + orquestar offscreen.
// No toca DOM ni audio. No STT.
// Script clásico: todo el fichero vive dentro de esta IIFE para no fugar al
// scope global (tsc compila todas las entradas juntas y colisionaría) y para
// garantizar salida sin import/export.
(() => {

// `chrome` proviene de src/chrome.d.ts (MV3, sin @types/chrome para PoC mínimo).
// NOTA PoC-0 (SW clásico): sin imports/exports en este archivo. TypeScript genera
// `export {};` para todo fichero que contiene import/export aunque sea `import type`,
// y el manifest declara el SW como script clásico (sin `"type": "module"`), por lo
// que Chrome lo parsea como clásico y falla con `Unexpected token 'export'`
// (registration status 15). Los tipos canónicos viven en shared/*.ts; aquí se
// duplican localmente a propósito hasta que una fase futura justifique un bundler.
type CaptureState = "IDLE" | "STARTING" | "CAPTURING" | "STOPPING" | "ERROR";
interface StatusSnapshot {
  state: CaptureState;
  wsConnected: boolean;
  bytesSent: number;
  chunksSent: number;
  tabId: number | null;
  streamMime: string;
  lastError: string | null;
  startedAt: number | null;
  updatedAt: number;
}
type PopupToSwMessage =
  | { target: "service-worker"; type: "start" }
  | { target: "service-worker"; type: "stop" }
  | { target: "service-worker"; type: "get-status" };
type OffscreenToSwMessage = {
  target: "service-worker";
  type: "offscreen-status" | "offscreen-error";
  status: StatusSnapshot;
};

const WS_URL = "ws://127.0.0.1:8765";
const TIMESLICE_MS = 1000;
const START_TIMEOUT_MS = 12000;
const STOP_TIMEOUT_MS = 8000;

let state: CaptureState = "IDLE";
let lastError: string | null = null;
let tabId: number | null = null;
let startedAt: number | null = null;
// Espejo del estado reportado por offscreen (bytes/chunks/ws).
let mirror: Pick<StatusSnapshot, "wsConnected" | "bytesSent" | "chunksSent" | "streamMime"> = {
  wsConnected: false,
  bytesSent: 0,
  chunksSent: 0,
  streamMime: "",
};
let pendingStart: { requestId: string; timer: any; resolve: (v: StatusSnapshot) => void; reject: (e: any) => void } | null = null;
let pendingStop: { requestId: string; timer: any; resolve: (v: StatusSnapshot) => void } | null = null;

function snapshot(): StatusSnapshot {
  return {
    state,
    wsConnected: mirror.wsConnected,
    bytesSent: mirror.bytesSent,
    chunksSent: mirror.chunksSent,
    tabId,
    streamMime: mirror.streamMime,
    lastError,
    startedAt,
    updatedAt: Date.now(),
  };
}

function setState(next: CaptureState, err: string | null = null): void {
  state = next;
  if (next === "IDLE" && err === null) {
    // Conservamos lastError visible hasta el próximo START exitoso.
  } else if (err !== null) {
    lastError = err;
  }
  if (next === "IDLE" && pendingStart === null && pendingStop === null) {
    // Limpieza de espejo solo cuando vuelve a IDLE de forma estable.
  }
}

async function ensureOffscreen(): Promise<void> {
  // API preferida Chrome 116+: hasDocument().
  if (chrome.offscreen && typeof chrome.offscreen.hasDocument === "function") {
    const has = await chrome.offscreen.hasDocument();
    if (has) return;
  } else {
    const contexts = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
    if (contexts && contexts.length > 0) return;
  }
  await chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["USER_MEDIA"],
    justification: "Capture tab audio for SubtitleVx PoC-0 (loopback + WS echo).",
  });
}

async function getActiveTabId(): Promise<number> {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const t = tabs && tabs[0];
  if (!t || typeof t.id !== "number") throw new Error("no-active-tab");
  return t.id as number;
}

function sendToOffscreen(msg: any): void {
  chrome.runtime.sendMessage(msg);
}

async function handleStart(): Promise<StatusSnapshot> {
  // Idempotencia: START duplicado no crea segunda captura.
  if (state === "CAPTURING" || state === "STARTING") {
    return snapshot();
  }
  if (state === "STOPPING") {
    throw new Error("busy-stopping-try-again");
  }
  setState("STARTING");
  lastError = null;
  mirror = { wsConnected: false, bytesSent: 0, chunksSent: 0, streamMime: "" };
  const requestId = "req-" + Date.now() + "-" + Math.floor(Math.random() * 1e6);

  // Orden garantizado: la Promise registra timer + resolve/reject en pendingStart
  // de forma síncrona ANTES de cualquier await o envío a offscreen. Así un
  // offscreen-status/offscreen-error (incluido uno inmediato) siempre encuentra
  // pendingStart.resolve definido y no se pierde la resolución.
  return new Promise<StatusSnapshot>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingStart = null;
      setState("ERROR", "start-timeout");
      resolve(snapshot());
    }, START_TIMEOUT_MS);
    pendingStart = { requestId, timer, resolve, reject };

    void (async () => {
      try {
        const activeTabId = await getActiveTabId();
        tabId = activeTabId;
        startedAt = Date.now();
        await ensureOffscreen();
        const streamId: string = await chrome.tabCapture.getMediaStreamId({
          targetTabId: activeTabId,
        });
        sendToOffscreen({
          target: "offscreen",
          type: "start-capture",
          streamId,
          tabId: activeTabId,
          wsUrl: WS_URL,
          timesliceMs: TIMESLICE_MS,
          requestId,
        });
        // La resolución llega vía onMessage offscreen-status CAPTURING.
        // pendingStart.resolve ya está registrado (ver nota arriba).
      } catch (e: any) {
        if (pendingStart && pendingStart.requestId === requestId) {
          clearTimeout(pendingStart.timer);
          pendingStart = null;
        }
        const msg = e && e.message ? String(e.message) : String(e);
        setState("ERROR", msg);
        resolve(snapshot());
      }
    })();
  });
}

async function handleStop(): Promise<StatusSnapshot> {
  // Idempotencia: STOP en IDLE no hace crash.
  if (state === "IDLE") return snapshot();
  if (state === "STOPPING") {
    return snapshot();
  }
  // Si estaba en STARTING/ERROR/CAPTURING, pedimos limpieza a offscreen igualmente.
  setState("STOPPING");
  const requestId = "stop-" + Date.now();

  return new Promise<StatusSnapshot>((resolve) => {
    const timer = setTimeout(() => {
      pendingStop = null;
      // Timeout de STOP: forzamos IDLE con error visible para permitir reintento.
      setState("IDLE", "stop-timeout-force-idle");
      mirror.wsConnected = false;
      resolve(snapshot());
    }, STOP_TIMEOUT_MS);
    pendingStop = { requestId, timer, resolve };
    try {
      sendToOffscreen({ target: "offscreen", type: "stop-capture", requestId });
    } catch (e: any) {
      clearTimeout(timer);
      pendingStop = null;
      setState("IDLE", e && e.message ? String(e.message) : String(e));
      resolve(snapshot());
    }
  });
}

chrome.runtime.onMessage.addListener((msg: any, _sender: any, sendResponse: any) => {
  (async () => {
    // Mensajes desde popup.
    if (msg && msg.target === "service-worker") {
      const m = msg as PopupToSwMessage;
      try {
        if (m.type === "start") {
          const s = await handleStart();
          sendResponse({ ok: s.state !== "ERROR", status: s, error: s.lastError });
        } else if (m.type === "stop") {
          const s = await handleStop();
          sendResponse({ ok: true, status: s });
        } else if (m.type === "get-status") {
          sendResponse({ ok: true, status: snapshot() });
        } else {
          sendResponse({ ok: false, status: snapshot(), error: "unknown-command" });
        }
      } catch (e: any) {
        sendResponse({
          ok: false,
          status: snapshot(),
          error: e && e.message ? String(e.message) : String(e),
        });
      }
      return;
    }
    // Mensajes desde offscreen.
    if (msg && msg.target === "service-worker" && (msg.type === "offscreen-status" || msg.type === "offscreen-error")) {
      const om = msg as OffscreenToSwMessage;
      const st = om.status;
      // Actualizar espejo siempre.
      mirror.wsConnected = st.wsConnected;
      mirror.bytesSent = st.bytesSent;
      mirror.chunksSent = st.chunksSent;
      mirror.streamMime = st.streamMime;
      if (st.tabId !== null && st.tabId !== undefined) tabId = st.tabId;

      if (om.type === "offscreen-error") {
        lastError = st.lastError;
        if (pendingStart) {
          clearTimeout(pendingStart.timer);
          const r = pendingStart.resolve;
          pendingStart = null;
          setState("ERROR", lastError);
          if (r) r(snapshot());
          sendResponse(null);
          return;
        }
        if (pendingStop) {
          clearTimeout(pendingStop.timer);
          const res = pendingStop.resolve;
          pendingStop = null;
          setState("IDLE", lastError);
          mirror.wsConnected = false;
          // Notificamos al llamador de STOP vía su promesa; este sendResponse es del canal offscreen.
          res(snapshot());
          sendResponse(null);
          return;
        }
        // Error espontáneo en CAPTURING (p.ej. tab cerrada): pasar a ERROR sin auto-reload.
        if (state === "CAPTURING" || state === "STARTING") {
          setState("ERROR", lastError);
        }
        sendResponse(null);
        return;
      }

      // offscreen-status
      if (st.state === "CAPTURING" && pendingStart) {
        clearTimeout(pendingStart.timer);
        const r = pendingStart.resolve;
        pendingStart = null;
        setState("CAPTURING");
        startedAt = st.startedAt;
        if (r) r(snapshot());
      } else if (st.state === "CAPTURING" && state === "STARTING") {
        setState("CAPTURING");
      } else if (st.state === "CAPTURING" && state === "CAPTURING") {
        // Actualización periódica, nada más.
      } else if (st.state === "IDLE" && pendingStop) {
        clearTimeout(pendingStop.timer);
        const res = pendingStop.resolve;
        pendingStop = null;
        setState("IDLE");
        mirror.wsConnected = false;
        res(snapshot());
      } else if (st.state === "IDLE" && state === "STOPPING") {
        setState("IDLE");
        mirror.wsConnected = false;
      }
      sendResponse(null);
      return;
    }
  })();
  return true; // respuesta asíncrona
});

// Si la pestaña capturada se cierra, documentamos y permitimos reintento.
// El offscreen también detecta `track.onended`; aquí actuamos como red de seguridad.
chrome.tabs.onRemoved.addListener((closedId: number) => {
  if (tabId !== null && closedId === tabId && (state === "CAPTURING" || state === "STARTING")) {
    lastError = "tab-closed";
    // Pedimos limpieza best-effort; el estado final lo confirma offscreen o queda ERROR reintentable.
    try {
      sendToOffscreen({ target: "offscreen", type: "stop-capture", requestId: "tab-closed-" + Date.now() });
    } catch {
      // ignorar: offscreen puede no existir
    }
    if (state === "CAPTURING") setState("ERROR", "tab-closed");
  }
});
})();
