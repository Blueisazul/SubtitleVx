// SubtitleVx PoC-0 — Offscreen Document.
// Responsabilidad: getUserMedia(tab) + loopback audible + MediaRecorder -> WebSocket.
// Sin STT. Sin almacenamiento. Limpieza idempotente.

// `chrome` proviene de src/chrome.d.ts. MediaRecorder usa el tipo DOM global.
// NOTA PoC-0 (script clásico vía <script src>): sin imports/exports en este
// archivo. Ver comentario equivalente en service-worker.ts: `import type`
// provoca `export {};` y el documento lo carga como script clásico.
// Tipos canónicos en shared/types.ts; duplicado local mínimo a propósito.
// Script clásico: todo el fichero vive dentro de esta IIFE (ver service-worker.ts).
(() => {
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

let mediaStream: any = null;
let audioCtx: AudioContext | null = null;
let sourceNode: MediaElementAudioSourceNode | MediaStreamAudioSourceNode | null = null;
let recorder: any = null;
let ws: WebSocket | null = null;
let capturing = false;
let stopping = false;

let tabId: number | null = null;
let streamMime = "";
let bytesSent = 0;
let chunksSent = 0;
let startedAt: number | null = null;
let lastError: string | null = null;
let statusTimer: any = null;

function snapshot(state: CaptureState): StatusSnapshot {
  return {
    state,
    wsConnected: !!ws && ws.readyState === WebSocket.OPEN,
    bytesSent,
    chunksSent,
    tabId,
    streamMime,
    lastError,
    startedAt,
    updatedAt: Date.now(),
  };
}

function report(type: "offscreen-status" | "offscreen-error", state: CaptureState): void {
  try {
    chrome.runtime.sendMessage({
      target: "service-worker",
      type,
      status: snapshot(state),
    });
  } catch {
    // Service worker dormido: se recuperará vía get-status del popup.
  }
}

function pickMime(): string {
  try {
    const cands = ["audio/webm;codecs=opus", "audio/webm", ""];
    for (const c of cands) {
      if (c === "") return "";
      if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(c)) {
        return c;
      }
    }
    return "";
  } catch {
    return "";
  }
}

async function startCapture(streamId: string, forTabId: number, wsUrl: string, timesliceMs: number): Promise<void> {
  if (capturing) throw new Error("already-capturing");
  stopping = false;
  lastError = null;
  bytesSent = 0;
  chunksSent = 0;
  tabId = forTabId;
  streamMime = "";

  // 1. MediaStream del tab.
  const constraints: any = {
    audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId } },
    video: false,
  };
  try {
    mediaStream = await navigator.mediaDevices.getUserMedia(constraints);
  } catch (e: any) {
    throw new Error("getUserMedia-failed:" + (e && e.name ? e.name : String(e)));
  }

  // 2. Loopback audible (CRÍTICO PoC-0): si esto falta, el usuario deja de oír el tab.
  try {
    audioCtx = new AudioContext();
    if (audioCtx.state === "suspended") {
      await audioCtx.resume().catch(() => undefined);
    }
    sourceNode = audioCtx.createMediaStreamSource(mediaStream);
    sourceNode.connect(audioCtx.destination);
  } catch (e: any) {
    await cleanup();
    throw new Error("audiocontext-failed:" + String((e && e.message) || e));
  }

  // Detectar cierre/navegación del tab capturado: las pistas terminan.
  try {
    const tracks = mediaStream.getAudioTracks ? mediaStream.getAudioTracks() : [];
    for (const t of tracks) {
      const prev = t.onended;
      t.onended = () => {
        if (typeof prev === "function") {
          try { (prev as any).call(t); } catch { /* ignorar */ }
        }
        void autoStopOnTrackEnded();
      };
    }
  } catch { /* no bloqueante */ }

  // 3. WebSocket localhost (provisional, sin auth).
  ws = new WebSocket(wsUrl);
  ws.binaryType = "arraybuffer";
  const wsOpen = new Promise<void>((resolve, reject) => {
    const to = setTimeout(() => reject(new Error("ws-timeout")), 8000);
    ws!.onopen = () => { clearTimeout(to); resolve(); };
    ws!.onerror = () => { clearTimeout(to); reject(new Error("ws-error")); };
  });
  ws.onclose = () => {
    if (capturing && !stopping) {
      // Caída espontánea: avisamos para que SW marque ERROR reintentable.
      lastError = "ws-closed";
      report("offscreen-error", "CAPTURING");
    }
  };
  ws.onmessage = () => { /* ack del echo, ignorado salvo conteo futuro */ };
  try {
    await wsOpen;
  } catch (e: any) {
    await cleanup();
    throw e;
  }

  // 4. MediaRecorder -> chunks binarios al WS.
  streamMime = pickMime();
  try {
    recorder = streamMime ? new MediaRecorder(mediaStream, { mimeType: streamMime }) : new MediaRecorder(mediaStream);
  } catch (e: any) {
    await cleanup();
    throw new Error("mediarecorder-init-failed:" + String((e && e.message) || e));
  }
  recorder.ondataavailable = async (ev: any) => {
    try {
      const blob = ev && ev.data;
      if (!blob || blob.size === 0) return;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      const buf: ArrayBuffer = await blob.arrayBuffer();
      ws.send(buf);
      bytesSent += buf.byteLength;
      chunksSent += 1;
    } catch {
      // No tumbar captura por un chunk; el error real se verá en ws.onclose/error.
    }
  };
  recorder.onerror = () => {
    lastError = "recorder-error";
    report("offscreen-error", "CAPTURING");
  };
  recorder.onstop = () => { /* STOP controlado llega por stopCapture() */ };
  try {
    recorder.start(timesliceMs);
  } catch (e: any) {
    await cleanup();
    throw new Error("mediarecorder-start-failed:" + String((e && e.message) || e));
  }

  capturing = true;
  startedAt = Date.now();
  // Heartbeat de estado al SW (el popup además hace polling).
  if (statusTimer) clearInterval(statusTimer);
  statusTimer = setInterval(() => {
    if (capturing) report("offscreen-status", "CAPTURING");
  }, 2000);
  report("offscreen-status", "CAPTURING");
}

async function autoStopOnTrackEnded(): Promise<void> {
  if (!capturing || stopping) return;
  lastError = "track-ended";
  await stopCapture();
  report("offscreen-error", "CAPTURING");
}

async function cleanup(): Promise<void> {
  if (statusTimer) { clearInterval(statusTimer); statusTimer = null; }
  try {
    if (recorder && recorder.state && recorder.state !== "inactive") {
      try { recorder.stop(); } catch { /* idempotente */ }
    }
  } catch { /* ignorar */ }
  recorder = null;
  try {
    if (mediaStream) {
      const tracks = mediaStream.getTracks ? mediaStream.getTracks() : [];
      for (const t of tracks) { try { t.stop(); } catch { /* ignorar */ } }
    }
  } catch { /* ignorar */ }
  mediaStream = null;
  try {
    if (sourceNode) { try { (sourceNode as any).disconnect(); } catch { /* ignorar */ } }
  } catch { /* ignorar */ }
  sourceNode = null;
  try {
    if (audioCtx) { try { await audioCtx.close(); } catch { /* ignorar */ } }
  } catch { /* ignorar */ }
  audioCtx = null;
  try {
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      try { ws.close(1000, "stop"); } catch { /* ignorar */ }
    }
  } catch { /* ignorar */ }
  // Esperar cierre sin bloquear más de ~1s.
  ws = null;
}

async function stopCapture(): Promise<void> {
  if (stopping) return; // STOP idempotente en curso
  if (!capturing && !mediaStream && !recorder && !audioCtx && !ws) {
    return; // STOP idempotente en IDLE
  }
  stopping = true;
  try {
    await cleanup();
  } finally {
    capturing = false;
    stopping = false;
    report("offscreen-status", "IDLE");
  }
}

chrome.runtime.onMessage.addListener((msg: any, _sender: any, _sendResponse: any) => {
  (async () => {
    if (!msg || msg.target !== "offscreen") return;
    if (msg.type === "start-capture") {
      try {
        await startCapture(msg.streamId, msg.tabId, msg.wsUrl, msg.timesliceMs || 1000);
      } catch (e: any) {
        lastError = (e && e.message) || String(e);
        capturing = false;
        await cleanup().catch(() => undefined);
        report("offscreen-error", "CAPTURING");
      }
    } else if (msg.type === "stop-capture") {
      try {
        await stopCapture();
      } catch (e: any) {
        lastError = (e && e.message) || String(e);
        report("offscreen-error", "IDLE");
      }
    }
  })();
  return false;
});
})();
