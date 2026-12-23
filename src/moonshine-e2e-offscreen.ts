// PoC-1C — Offscreen E2E: tabCapture MediaStream -> loopback + PCM16 16kHz -> Moonshine streaming.
//
// Reutiliza: getUserMedia(tab) + loopback (PoC-0), worklet svx-pcm-capture + PcmBatcher
// (PoC-1A), ciclo stream/listeners/metricas (PoC-1B-6 ruta B), runtime dynamic0 (FASE C).
// Fuente: UNICAMENTE el MediaStream capturado (sin BufferSource/archivos/microfono).
// Documento experimental aislado; el offscreen de producto queda intacto.
//
// Protocolo (chrome.runtime.sendMessage, broadcast al resto de contextos):
//   in  {target:"e2e-offscreen", type:"e2e-ping"} -> out {target:"e2e-control", type:"e2e-pong"}
//   in  {target:"e2e-offscreen", type:"e2e-start", streamId, tabId, runId, sampleKey, maxCaptureMs}
//   in  {target:"e2e-offscreen", type:"e2e-stop"}        -> stop total + reporte recursos
//   in  {target:"e2e-offscreen", type:"e2e-stop-stt"}    -> cierra Moonshine, captura sigue
//   in  {target:"e2e-offscreen", type:"e2e-start-stt", runId, sampleKey} -> nuevo Transcriber+Stream
//   out {target:"e2e-control", type:"e2e-status"|"e2e-result"|"e2e-error", ...}
// PoC-1G.6 (MVP Fresh-Session): este documento ES el runtime de sesión de
// producto (wire histórico `e2e-*` conservado). Producto: captura tabCapture
// (stage "full") -> PCM16 -> Moonshine -> SttEvent -> scheduler -> engine ->
// TranslationEvent + STOP ordenado de 8 pasos + destroy. Solo laboratorio:
// stages "buffer" (sustituto de tabCapture sin gesto, mismos bytes y ruta),
// "tr-only" (lifecycle sin STT), "gum"/"audio"/"pcm" (aislamiento de etapa)
// y sondas tr-stats/tr-mem/tr-replay-last (tr-latest sí es superficie de
// producto: la consume el popup).
import {
  Transcriber,
} from "@moonshine-ai/moonshine-wasm";
import { pcm16BytesToFloat32 } from "./audio/pcm-decode.js";
import {
  createExtensionAssetReader,
  loadLocalMoonshineTranscriber,
  readLocalManifestJson,
} from "./asr/local-moonshine-loader.js";
import type {
  LineStarted, LineUpdated, LineTextChanged, LineCompleted, TranscriptErrorEvent,
} from "@moonshine-ai/moonshine-wasm";
// PoC-1G.4 (piloto, aditivo): scheduler + engine + validadores REALES de
// producto. Sin cambios en sus módulos; solo se instancian aquí.
import { createTranslationScheduler } from "./shared/translation-scheduler.js";
import { recheckGate } from "./shared/translation-recheck.js";
import { SubtitleStabilizer } from "./shared/subtitle-stabilizer.js";
import { LocalTranslationEngine } from "./translation/local-translation-engine.js";
import { BergamotWorkerBackend } from "./translation/bergamot-worker-backend.js";
import {
  validateSttEvent, validateTranslationEvent,
  type SttEvent, type TranslationEvent,
} from "./shared/messages.js";

declare const SvxAudio: any;

// PoC-1G.12 (I2): cota del fallo de captura (ver startGum).
const GUM_TIMEOUT_MS = 15000;

type Phase = "IDLE" | "CAPTURING" | "STT" | "STOPPING";

interface PcmStats {
  ctxRate: number | null; workletRate: number | null; trackChannels: number | null;
  trackRate: number | null; inputRate: number | null; outputRate: number;
  resampledFrames: number; resampledSamplesIn: number; resampledSamplesOut: number;
  frames: number; outOfOrder: number;
  blocks: number; pcmSamples: number; pcmBytes: number; tailDropped: number; lateBlocks: number;
  maxAbs: number; sumAbs: number;
}
interface SttStats {
  loadMs: number | null; modelBytes: number; events: any[]; firstEventMs: number | null;
  firstNonEmptyMs: number | null; firstMeaningfulMs: number | null; firstStableMs: number | null;
  eventCount: number; partialCount: number; completedLines: number; revisions: number;
  finalText: string; wallMs: number | null; cumPassMs: number; maxBacklogMs: number;
  streamClosedOk: boolean | null; trClosedOk: boolean | null;
}

let phase: Phase = "IDLE";
let runId: string | null = null;
let mediaStream: any = null;
let lbCtx: AudioContext | null = null;
let pcmCtx: AudioContext | null = null;
let workletNode: AudioWorkletNode | null = null;
let tr: any = null;
let stream: any = null;
let feeding = false; // bloques del worklet alimentan a Moonshine
let delivering = false; // ventana de gracia tras stop para lateBlocks
// PoC-1C DIAG (solo instrumentación, reversible): en stage "pcm" se drenan y
// miden los bloques del batcher SIN alimentar Moonshine (feeding sigue false,
// stream intacto, sin STT/WS). Se activa únicamente en handleStart(stage pcm).
let observeOnly = false;
let tCap0 = 0; // inicio captura (performance.now)
let tStt0 = 0; // inicio STT (performance.now)
let fedMs = 0;
let cumPassMs = 0;
let maxBacklog = 0;
let lastSeq = -1;
let pcm: PcmStats = freshPcm();
let stt: SttStats = freshStt();
let batcher: any = null;
let floatBatcher: any = null;
let resampler: any = null;
let lastError: string | null = null;

// Serialización del ciclo de vida (START/STOP/STOP-STT/START-STT). Sin esta
// cadena, un e2e-stop que llega mientras el e2e-start sigue en un await (gUM,
// carga del modelo) se ejecutaba en paralelo: el START continuaba después del
// teardown y dejaba captura/STT vivos, o el STOP se aplicaba antes de que la
// sesión existiera (already-idle) y se perdía. Las operaciones se ejecutan en
// orden de llegada; ninguna se solapa con otra.
let lifecycleChain: Promise<void> = Promise.resolve();
function enqueueLifecycle(op: () => Promise<void>): void {
  lifecycleChain = lifecycleChain.then(op, op).catch((e: any) => {
    say("e2e-error", {
      error: "lifecycle-op-failed:" + String((e && e.message) || e),
      terminal: true,
    });
  });
}

// Intención de STOP conocida de forma SÍNCRONA al recibir el mensaje. Permite
// que un START en vuelo aborte en su siguiente punto de control sin esperar a
// que el STOP encolado tenga su turno. Se limpia al arrancar una sesión nueva.
let stopIntent: string | null = null;
function stopRequestedFor(sid: string | null): boolean {
  return !!sid && stopIntent === sid;
}

// PoC-1G.4 (piloto, aditivo): pipeline de traducción en vivo.
// Un scheduler + un engine por documento (sesiones = runId; el scheduler
// soporta multi-sesión vía stoppedSessions). Sin timers, sin fetch.
const TR_TARGET = "es";
// G4-P2: cotas TR independientes (justificación en G4-P1 §3; sanos 177/322 ms,
// sondas 1-18 ms; cuelgues reales 60 s+/90 s/permanente). Solo acotan TR; el
// WASM/STT/captura quedan intactos. Un timeout NO cancela la promesa nativa
// (la API no lo permite): solo deja de esperarla; la instancia tardía se
// destruye best-effort (ver trInit) y nunca se asigna.
const TR_AVAILABILITY_TIMEOUT_MS = 5000;
const TR_CREATE_TIMEOUT_MS = 15000;
const TR_TRANSLATE_TIMEOUT_MS = 10000;
// G4-P2: época de sesión TR. Invalida continuaciones obsoletas (create tardío
// tras timeout/STOP/nuevo START). Se incrementa en cada arranque TR y en cada
// ruta de finalización (STOP, finishStage, error fatal). Sin timers persistentes.
let trEpoch = 0;
let trLateDiscarded = 0;
// G4-P2: eventos STT tempranos (llegados antes de TR listo). Política acotada
// latest-wins: solo el ÚLTIMO por fuente, con tope de fuentes. Al activarse TR
// se reinyecta ese último (sin reordenar el directo); si TR nunca se activa se
// descartan sin efecto. Nunca cola ilimitada.
const TR_EARLY_MAX_SOURCES = 20;
let trEarlyBySource = new Map<string, { kind: string; id: string; text: string; audioMsFed: number }>();
function trWithTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let t: ReturnType<typeof setTimeout> | null = null;
  const gate = new Promise<never>((_, rej) => {
    t = setTimeout(() => rej(new Error(label + ":" + ms + "ms")), ms);
  });
  return (Promise.race([p, gate]) as Promise<T>).finally(() => {
    if (t) clearTimeout(t);
  });
}
// PoC-1G.5 (OPCIÓN B): identidad de instancia por documento/scheduler para
// verificar aislamiento entre sesiones (documento fresco por sesión).
const OFFSCREEN_INSTANCE_ID = (globalThis.crypto && (globalThis.crypto as any).randomUUID)
  ? (globalThis.crypto as any).randomUUID() : ("off-" + Date.now());
let trSchedulerId: string | null = null;
const newId = (): string => (globalThis.crypto && (globalThis.crypto as any).randomUUID)
  ? (globalThis.crypto as any).randomUUID() : ("id-" + Date.now() + "-" + Math.floor(Math.random() * 1e6));
let trEngine: any = null;
let trEngineInstanceId: string | null = null;
let trScheduler: any = null;
const subtitleStabilizer = new SubtitleStabilizer({
  maxSegmentChars: 200,
  minPartialIntervalMs: 250,
  minPartialCharDelta: 4,
  maxContextSentences: 2,
});
let trActive = false;
// Un solo `tr-recheck` en vuelo: availability + posible trInit son asíncronos y
// dos clics concurrentes podrían crear dos motores o pisar la época del STOP.
let trRecheckInFlight = false;
// PoC-1G.5 §9: ninguna aceptación nueva una vez iniciado el STOP.
let trAccepting = false;
let trSeqByRun = new Map<string, number>();
let trAcceptWall = new Map<string, number>();
let trProbe: any = null;
let trLat: any[] = [];
let trLastEvent: any = null;
let trRing: any[] = [];
let trMem: any[] = [];
let trStopMetrics: any = null;
let trLastStt: any = null;
// UX en frío: último texto FUENTE (STT) difundido, para deduplicar el broadcast
// `tr-source` (sin notificaciones repetitivas). Se reinicia por sesión.
let trLastSrcText: string | null = null;
let bufSrc: any = null;
let trLatStartIdx = 0;
let trRingStartIdx = 0;

function trMemSample(label: string): any {
  // APPROXIMATE: solo JS heap del renderer (no incluye WASM lineal ni heap
  // nativo del Translator). Etiquetado como aproximado en la evidencia.
  let heap: any = null;
  try {
    const pm: any = (performance as any).memory;
    if (pm) heap = { usedJSHeapBytes: pm.usedJSHeapSize, totalJSHeapBytes: pm.totalJSHeapSize };
  } catch { /* sin performance.memory */ }
  const s = { label, tWallMs: Date.now(), approximate: true, heap };
  trMem.push(s);
  return s;
}

function trSay(ev: TranslationEvent, acceptWallMs: number, emitWallMs: number): void {
  const v = validateTranslationEvent(ev);
  const rec: any = {
    target: "tr-control", type: "tr-event", runId,
    event: ev, acceptWallMs, emitWallMs,
    latencyMs: emitWallMs - acceptWallMs,
    valid: v.ok, errors: v.ok ? [] : v.errors,
  };
  trLastEvent = rec;
  trRing.push(rec);
  if (trRing.length > 100) trRing.shift();
  trLat.push({ seq: ev.sourceSeq, id: ev.sourceId, status: ev.status, ms: rec.latencyMs, src: ev.sourceText, out: ev.translatedText });
  try {
    chrome.runtime.sendMessage(rec);
  } catch { /* consumidor puede no existir aún */ }
}

function trFeed(recEv: { kind: string; id: string; text: string; audioMsFed: number }): void {
  if (recEv.kind !== "updated" && recEv.kind !== "changed" && recEv.kind !== "completed") return;
  if (!runId) return; // sin sesión viva: ni directo ni temprano
  if (!trActive || !trAccepting || !trScheduler) {
    // G4-P2: TR aún no listo (sondeo en paralelo) o indisponible. Guardar solo
    // el último por fuente para reinyectarlo al activarse (latest-wins acotado).
    // Si TR nunca se activa, se descarta al final de la sesión sin efecto.
    if (trAccepting || trScheduler === null) {
      if (trEarlyBySource.size >= TR_EARLY_MAX_SOURCES && !trEarlyBySource.has(String(recEv.id))) {
        const oldest = trEarlyBySource.keys().next();
        if (!oldest.done) trEarlyBySource.delete(oldest.value);
      }
      trEarlyBySource.set(String(recEv.id), {
        kind: recEv.kind, id: String(recEv.id),
        text: String(recEv.text).slice(0, 200),
        audioMsFed: Math.max(0, Math.round(recEv.audioMsFed)),
      });
    }
    return;
  }
  const stabilized = subtitleStabilizer.accept({
    sessionId: runId,
    lineId: String(recEv.id),
    kind: recEv.kind as any,
    text: String(recEv.text || ""),
    nowMs: Date.now(),
  });
  if (!stabilized) return;
  const c = (trSeqByRun.get(runId) || 0) + 1;
  trSeqByRun.set(runId, c);
  const now = Date.now();
  const stt: SttEvent = {
    version: 1, type: "stt-event", sessionId: runId, seq: c,
    tSendMs: now, tWallMs: now, audioMsFed: Math.max(0, Math.round(recEv.audioMsFed)),
    kind: stabilized.kind, id: stabilized.lineId, text: stabilized.text.slice(0, 200),
  };
  const v = validateSttEvent(stt);
  if (!v.ok) return; // rechazo contado implícito: nunca entra al scheduler
  trLastStt = v.event;
  const acceptWallMs = Date.now();
  trAcceptWall.set(runId + "|" + v.event.id + "|" + v.event.seq, acceptWallMs);
  try {
    trScheduler.accept(v.event);
  } catch { /* el scheduler no lanza por diseño; red defensiva */ }
}

// UX en frío: difunde el texto FUENTE (STT) al popup/superficie para que siga
// visible cuando la traducción no está activa (descargable/no disponible/frío).
// Deduplicado por texto (una emisión por revisión real: sin ruido repetitivo) y
// etiquetado con el runId vigente; NO interviene en el pipeline de traducción ni
// descarga nada. Solo el texto no vacío se emite (conserva el último útil).
function trEmitSource(ev: { kind: string; id: string; text: string }): void {
  if (!runId) return;
  if (ev.kind !== "updated" && ev.kind !== "changed" && ev.kind !== "completed") return;
  const text = String(ev.text || "").slice(0, 200);
  if (text.length === 0) return;
  if (text === trLastSrcText) return;
  trLastSrcText = text;
  try {
    chrome.runtime.sendMessage({
      target: "tr-control", type: "tr-source", runId,
      sourceId: String(ev.id || ""), kind: ev.kind, sourceText: text,
    });
  } catch { /* consumidor puede no existir aún */ }
}

function trReplayEarly(): void {
  // G4-P2: al activarse TR, reinyectar como máximo el último evento temprano
  // por fuente a través del camino directo (trFeed), que aplica validación,
  // secuencia y latest-wins del scheduler. Llamar solo con época vigente y
  // scheduler recién creado; vacía el buffer en todos los casos.
  const pend = trEarlyBySource;
  trEarlyBySource = new Map();
  if (!trActive || !trAccepting || !trScheduler || !runId) return;
  for (const ev of pend.values()) {
    try {
      trFeed(ev);
    } catch { /* el scheduler no lanza por diseño; red defensiva */ }
  }
}

function trOnEmit(ev: TranslationEvent): void {
  const k = ev.sessionId + "|" + ev.sourceId + "|" + ev.sourceSeq;
  const a = trAcceptWall.get(k);
  trAcceptWall.delete(k);
  trSay(ev, typeof a === "number" ? a : Date.now(), Date.now());
}

function freshPcm(): PcmStats {
  return {
    ctxRate: null, workletRate: null, trackChannels: null, trackRate: null,
    inputRate: null, outputRate: 16000, resampledFrames: 0, resampledSamplesIn: 0, resampledSamplesOut: 0,
    frames: 0, outOfOrder: 0, blocks: 0, pcmSamples: 0, pcmBytes: 0,
    tailDropped: 0, lateBlocks: 0, maxAbs: 0, sumAbs: 0,
  };
}
function freshStt(): SttStats {
  return {
    loadMs: null, modelBytes: 0, events: [], firstEventMs: null,
    firstNonEmptyMs: null, firstMeaningfulMs: null, firstStableMs: null,
    eventCount: 0, partialCount: 0, completedLines: 0, revisions: 0,
    finalText: "", wallMs: null, cumPassMs: 0, maxBacklogMs: 0,
    streamClosedOk: null, trClosedOk: null,
  };
}

function say(type: "e2e-status" | "e2e-result" | "e2e-error", extra: any = {}): void {
  try {
    chrome.runtime.sendMessage({
      target: "e2e-control", type, runId, phase,
      lastError, ...extra,
    });
  } catch { /* control puede no existir aun */ }
}

function isMeaningful(text: string): boolean {
  const toks = text.toLowerCase().replace(/[^a-z' ]/g, " ").split(/\s+/).filter(Boolean);
  return toks.length >= 2;
}

// PoC-1C DIAG (FASE 2, solo observación): volcado completo de errores gUM y
// sondas pre/post. No altera el flujo; no reintenta; no oculta el primer fallo.
function errDump(e: any): any {
  const d: any = {
    name: String((e && e.name) || typeof e),
    message: String((e && e.message) || e),
  };
  try { if (e && typeof e.code !== "undefined") d.code = e.code; } catch { /* noop */ }
  try {
    const own: string[] = [];
    for (const k of Object.getOwnPropertyNames(e || {})) { if (k !== "stack") own.push(k); }
    if (own.length) d.own = own.slice(0, 12);
  } catch { /* noop */ }
  try { if (e && e.stack) d.stack = String(e.stack).slice(0, 800); } catch { /* noop */ }
  return d;
}

function trackDump(t: any): any {
  let settings: any = null;
  try { settings = t.getSettings ? t.getSettings() : null; } catch (e: any) { settings = { err: String((e && e.message) || e) }; }
  return {
    kind: t.kind ?? null, label: t.label ?? null, readyState: t.readyState ?? null,
    enabled: t.enabled ?? null, muted: t.muted ?? null, settings,
  };
}

function streamDump(ms: any): any {
  let tracks: any[] = [];
  try { tracks = (ms.getTracks ? ms.getTracks() : []).map(trackDump); } catch { /* noop */ }
  return { id: ms.id ?? null, active: ms.active ?? null, nTracks: tracks.length, tracks };
}

function gumProbe(streamId: string, tabId: number): any {
  let href = "";
  try { href = location.href; } catch { /* noop */ }
  return {
    tWall: Date.now(),
    readyState: document.readyState,
    visibility: (document as any).visibilityState ?? null,
    href,
    hasMediaDevices: !!(navigator && (navigator as any).mediaDevices),
    hasGum: !!((navigator as any).mediaDevices && typeof (navigator as any).mediaDevices.getUserMedia === "function"),
    constraints: { audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceIdLen: String(streamId).length } }, video: false },
    tabId,
    hadPrevStream: mediaStream !== null,
  };
}

function watchStream(ms: any): void {
  try {
    ms.onaddtrack = (ev: any) => say("e2e-status", { stage: "stream", ev: "addtrack", track: ev && ev.track ? trackDump(ev.track) : null });
    ms.onremovetrack = (ev: any) => say("e2e-status", { stage: "stream", ev: "removetrack", track: ev && ev.track ? trackDump(ev.track) : null });
  } catch { /* noop */ }
  try {
    for (const t of (ms.getTracks ? ms.getTracks() : [])) {
      // PoC-1G.12 (I3 Track ended cleanup): si la pista real termina
      // (cierre de la pestaña fuente), teardown automático sin STOP manual.
      t.onended = () => {
        say("e2e-status", { stage: "stream", ev: "ended", track: trackDump(t) });
        void autoStopOnTrackEnded("track.onended");
      };
      t.onmute = () => say("e2e-status", { stage: "stream", ev: "mute", track: trackDump(t) });
      t.onunmute = () => say("e2e-status", { stage: "stream", ev: "unmute", track: trackDump(t) });
    }
  } catch { /* noop */ }
}

// PoC-1G.12 (I3): auto-stop por fin de pista. Una sola vez por sesión
// (trackEndStop); handleStop emite e2e-result y el popup limpia solo
// (stop+destroy → IDLE). Sin timers, sin nuevas capas.
let trackEndStop = false;
async function autoStopOnTrackEnded(reason: string): Promise<void> {
  if (trackEndStop) return;
  if (phase !== "CAPTURING" && phase !== "STT") return;
  if (!runId) return;
  trackEndStop = true;
  say("e2e-status", { stage: "track-ended", autoStop: reason });
  await handleStop().catch(() => undefined);
}

async function startGum(streamId: string, tabId: number): Promise<void> {
  const constraints: any = {
    audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId } },
    video: false,
  };
  say("e2e-status", { stage: "gum-probe", probe: gumProbe(streamId, tabId) });
  const t0 = performance.now();
  // PoC-1G.12 (I2 Failed capture cleanup): getUserMedia sobre una pestaña
  // no capturable puede no resolver ni rechazar nunca (RUNNING silencioso
  // demostrado en 1G.11-B2). Límite acotado: gUM resuelve en <2 s en una
  // pestaña capturable; 15 s evita falsos positivos en máquinas lentas y
  // coincide con el ack-timeout del START del popup. gUM no es abortable:
  // si el timeout gana, una resolución tardía detiene sus pistas de
  // inmediato para no dejar recursos huérfanos. En este punto no existen
  // aún contextos/nodos (startGum es lo primero), así que el cleanup es
  // trivial y seguro (phase → IDLE + e2e-error; el popup recupera solo).
  const gumP = navigator.mediaDevices.getUserMedia(constraints);
  let gumTimedOut = false;
  let gumTimer: ReturnType<typeof setTimeout> | null = null;
  void Promise.resolve(gumP).then(
    (ms: any) => {
      if (gumTimedOut) {
        try {
          for (const t of (ms && ms.getTracks ? ms.getTracks() : [])) { try { t.stop(); } catch { /* noop */ } }
        } catch { /* noop */ }
      }
    },
    () => {},
  );
  try {
    mediaStream = await Promise.race([
      gumP,
      new Promise<never>((_res, rej) => {
        gumTimer = setTimeout(() => {
          gumTimedOut = true;
          rej(new Error("gum-timeout:" + GUM_TIMEOUT_MS + "ms"));
        }, GUM_TIMEOUT_MS);
      }),
    ]);
  } catch (e: any) {
    const ms = Math.round(performance.now() - t0);
    say("e2e-error", { stage: "gum", gumMs: ms, err: errDump(e) });
    const m = String((e && e.message) || "");
    if (m.indexOf("gum-timeout:") === 0) throw new Error(m);
    throw new Error("getUserMedia-failed:" + (e && e.name ? e.name : String(e)) + ":" + ((e && e.message) || ""));
  } finally {
    if (gumTimer) clearTimeout(gumTimer);
  }
  const ms = Math.round(performance.now() - t0);
  watchStream(mediaStream);
  // PoC-1G.12: handle observable del stream activo para verificación
  // controlada del auto-stop (precedente: __e2eLoopback/__e2ePcmSrc).
  // Solo observabilidad; el teardown lo dispara el evento onended real.
  try { (globalThis as any).__e2eStream = mediaStream; } catch { /* noop */ }
  try {
    const tr0 = mediaStream.getAudioTracks ? mediaStream.getAudioTracks()[0] : null;
    const s = tr0 && tr0.getSettings ? tr0.getSettings() : {};
    if (typeof s.channelCount === "number") pcm.trackChannels = s.channelCount;
    if (typeof s.sampleRate === "number") pcm.trackRate = s.sampleRate;
  } catch { /* informativo */ }
  say("e2e-status", { stage: "gum-ok", gumMs: ms, stream: streamDump(mediaStream) });
}

async function startLoopback(): Promise<void> {
  try {
    lbCtx = new AudioContext();
    if (lbCtx.state === "suspended") await lbCtx.resume().catch(() => undefined);
    const src = lbCtx.createMediaStreamSource(mediaStream);
    src.connect(lbCtx.destination);
    (globalThis as any).__e2eLoopback = {
      state: lbCtx.state, rate: lbCtx.sampleRate,
      destChannels: (lbCtx.destination as any).channelCount ?? null,
      connected: true,
    };
  } catch (e: any) {
    throw new Error("loopback-failed:" + String((e && e.message) || e));
  }
  say("e2e-status", {
    stage: "audio-ctx", lbState: lbCtx.state, lbRate: lbCtx.sampleRate,
    trackLive: (() => { try { const t = mediaStream.getAudioTracks()[0]; return t ? t.readyState : null; } catch { return null; } })(),
  });
}

// PoC-1C DIAG (FASE 3): pcmCtx sin worklet (RUN B) vs ruta PCM completa (RUN C).
// startCapture() conserva la composición original para stage "full"/"pcm".
async function startAudioCtxOnly(): Promise<void> {
  try {
    pcmCtx = new AudioContext({ sampleRate: 16000 });
    if (pcmCtx.state === "suspended") await pcmCtx.resume().catch(() => undefined);
    pcm.ctxRate = pcmCtx.sampleRate;
  } catch (e: any) {
    throw new Error("pcm-ctx-failed:" + String((e && e.message) || e));
  }
  say("e2e-status", { stage: "audio-ctx", pcmState: pcmCtx.state, pcmRate: pcmCtx.sampleRate });
}

async function startWorkletPath(): Promise<void> {
  // Ruta PCM 16 kHz (PoC-1A).
  try {
    if (!pcmCtx) throw new Error("sin-pcmCtx");
    await pcmCtx.audioWorklet.addModule("audio/pcm-worklet.js");
    const src16 = pcmCtx.createMediaStreamSource(mediaStream);
    workletNode = new AudioWorkletNode(pcmCtx, "svx-pcm-capture");
    batcher = new SvxAudio.PcmBatcher();
    floatBatcher = new SvxAudio.Float32Batcher();
    resampler = null;
    workletNode.port.onmessage = onFrame;
    src16.connect(workletNode);
    (globalThis as any).__e2ePcmSrc = src16; // evitar GC del nodo fuente
  } catch (e: any) {
    throw new Error("pcm-path-failed:" + String((e && e.message) || e));
  }
  say("e2e-status", { stage: "pcm-worklet", worklet: "loaded" });
}

function startTick(): void {
  tCap0 = performance.now();
  try { clearInterval((globalThis as any).__e2eTick); } catch { /* noop */ }
  (globalThis as any).__e2eTick = setInterval(() => {
    if (phase === "CAPTURING" || phase === "STT") {
      say("e2e-status", {
        tick: true, pcmBlocks: pcm.blocks, pcmBytes: pcm.pcmBytes,
        feeding, sttOpen: !!(stream || tr), sttEvents: stt.events.length,
      });
    }
  }, 5000);
}

// PoC-1G.4 (piloto): inyección de audio por buffer como alternativa a
// tabCapture. tabCapture exige gesto humano (activeTab) — imposible en
// automation y no sustituible por host_permissions (demostrado: sin perms,
// 127.0.0.1 y <all_urls> fallan igual). El tabCapture con gesto SIGUE siendo
// la ruta de producto (stage "full" intacto); el modo buffer alimenta LOS
// MISMOS bytes del sample por la MISMA ruta (worklet->batcher->Moonshine) y
// el resto de la cadena (STT->scheduler->engine->render) es idéntico.
async function startBufferSource(sampleUrl: string): Promise<void> {
  if (!sampleUrl) throw new Error("buffer-sin-sampleUrl");
  let ab: ArrayBuffer;
  try {
    const resp = await fetch(sampleUrl);
    if (!resp.ok) throw new Error("http-" + resp.status);
    ab = await resp.arrayBuffer();
  } catch (e: any) {
    throw new Error("buffer-fetch:" + String((e && e.message) || e));
  }
  say("e2e-status", { stage: "buffer-fetch-ok", bytes: ab.byteLength });
  await startAudioCtxOnly();
  if (!pcmCtx) throw new Error("sin-pcmCtx");
  say("e2e-status", { stage: "buffer-ctx-ok" });
  let decoded: AudioBuffer;
  try {
    decoded = await pcmCtx.decodeAudioData(ab);
  } catch (e: any) {
    throw new Error("buffer-decode:" + String((e && e.message) || e));
  }
  say("e2e-status", { stage: "buffer-decode-ok", srcRate: decoded.sampleRate });
  let buf16 = decoded;
  if (Math.abs(decoded.sampleRate - 16000) > 1) {
    const off = new OfflineAudioContext(1, Math.ceil(decoded.duration * 16000), 16000);
    const rs = off.createBufferSource();
    rs.buffer = decoded;
    rs.connect(off.destination);
    rs.start(0);
    buf16 = await off.startRendering();
  }
  const dest = pcmCtx.createMediaStreamDestination();
  bufSrc = pcmCtx.createBufferSource();
  bufSrc.buffer = buf16;
  bufSrc.loop = true;
  bufSrc.connect(dest);
  bufSrc.start(0);
  mediaStream = dest.stream;
  pcm.trackChannels = 1;
  pcm.trackRate = 16000;
  try { (globalThis as any).__e2eStream = mediaStream; } catch { /* noop */ } // PoC-1G.12: ver nota en startGum
  watchStream(mediaStream); // PoC-1G.12 (I3): armar onended también en buffer (misma garantía que en captura real)
  await startWorkletPath();
  startTick();
  say("e2e-status", {
    stage: "buffer-ok", srcRate: decoded.sampleRate, seconds: Math.round(buf16.duration * 10) / 10,
  });
}

async function startCapture(streamId: string, tabId: number): Promise<void> {
  await startGum(streamId, tabId);
  await startLoopback();
  await startAudioCtxOnly();
  await startWorkletPath();
  startTick();
}

// PoC-1C DIAG (solo métricas): drena un bloque PCM16 del batcher en modo
// observeOnly. Valida 3200 bytes/bloque (= 1600 samples, PCM_BLOCK_SAMPLES);
// ante tamaño inesperado lo reporta y no lo cuenta. feeding intacto.
function observeBlock(buf: ArrayBuffer): void {
  if (buf.byteLength !== 3200) {
    lastError = "block-size:" + buf.byteLength;
    say("e2e-error", { stage: "pcm", blockBytes: buf.byteLength });
    return;
  }
  const f32 = pcm16BytesToFloat32(buf);
  pcm.blocks++;
  pcm.pcmSamples += f32.length;
  pcm.pcmBytes += buf.byteLength;
  for (let i = 0; i < f32.length; i++) {
    const a = Math.abs(f32[i]);
    pcm.sumAbs += a;
    if (a > pcm.maxAbs) pcm.maxAbs = a;
  }
}

function onFrame(ev: MessageEvent): void {
  const m = ev.data;
  if (!m || m.type !== "svx-pcm-frame") return;
  pcm.frames++;
  const frameRate = (typeof m.sampleRate === "number" && isFinite(m.sampleRate) && m.sampleRate > 0)
    ? m.sampleRate
    : (pcm.ctxRate || 16000);
  if (pcm.workletRate === null) pcm.workletRate = frameRate;
  if (pcm.inputRate === null) pcm.inputRate = frameRate;
  if (typeof m.seq === "number") {
    if (m.seq <= lastSeq) pcm.outOfOrder++;
    lastSeq = m.seq;
  }
  const rawSamples = m.samples as Float32Array;
  let mono16k: Float32Array;
  try {
    if (!resampler || resampler.inputRate !== frameRate) {
      resampler = new SvxAudio.StreamingResampler(frameRate, 16000);
    }
    mono16k = resampler.push(rawSamples);
    if (frameRate !== 16000) {
      pcm.resampledFrames++;
      pcm.resampledSamplesIn += rawSamples.length;
      pcm.resampledSamplesOut += mono16k.length;
    }
  } catch {
    return;
  }
  if (observeOnly) {
    let blocks: Array<{ seq: number; buffer: ArrayBuffer }> = [];
    try {
      blocks = batcher.push(mono16k);
    } catch {
      return;
    }
    for (const b of blocks) observeBlock(b.buffer);
    return;
  }
  let fBlocks: Array<{ seq: number; samples: Float32Array }> = [];
  try {
    fBlocks = floatBatcher.push(mono16k);
  } catch {
    return;
  }
  for (const b of fBlocks) {
    if (!feeding) {
      if (delivering) { pcm.lateBlocks++; }
      continue;
    }
    // Etapa 3A: ruta Float32 directa a Moonshine (sin cuantización redundante
    // Float32 -> Int16 -> Float32). pcmBytes conserva la escala equivalente PCM16
    // (2 B/muestra) para compatibilidad con telemetría existente.
    const f32 = b.samples;
    pcm.blocks++;
    pcm.pcmSamples += f32.length;
    pcm.pcmBytes += f32.length * 2;
    for (let i = 0; i < f32.length; i++) {
      const a = Math.abs(f32[i]);
      pcm.sumAbs += a;
      if (a > pcm.maxAbs) pcm.maxAbs = a;
    }
    if (stream) {
      try {
        stream.addAudio(f32, 16000);
        fedMs = Math.round((pcm.pcmSamples / 16000) * 1000);
        const p0 = performance.now();
        stream.transcribe();
        const passMs = performance.now() - p0;
        cumPassMs += passMs;
        const backlog = Math.max(0, cumPassMs - fedMs);
        if (backlog > maxBacklog) maxBacklog = backlog;
      } catch (e: any) {
        lastError = "feed-failed:" + String((e && e.message) || e);
        say("e2e-error", {});
        return;
      }
    }
  }
}

// PoC-1G.4 §10 + PoC-1G.5: sonda availability() ANTES de crear el engine;
// instancias nuevas de engine+scheduler por sesión (OPCIÓN B). Ids para
// verificación de aislamiento. Sin fetch.
// G4-P2: sondeo acotado por etapas + época de sesión. Toda continuación valida
// (runId0, epoch0) ANTES de mutar globales: una resolución tardía tras
// timeout/STOP/nuevo START destruye su instancia best-effort y no asigna nada.
// Un timeout se señaliza como tr-unavailable (recuperable, STT sigue), nunca
// como e2e-error (el control lo interpretaría como fin de run).
// Etapa 4/5: Motor de traducción 100% local/offline (Bergamot WASM v0.4.5 +
// Mozilla EN->ES v2.1 en Dedicated Worker). Cero dependencia de Chrome Translator API.
async function trInit(runId0: string, epoch0: number): Promise<boolean> {
  const p0 = Date.now();
  const stale = (): boolean => runId !== runId0 || epoch0 !== trEpoch;
  const backend = new BergamotWorkerBackend();
  try {
    const workerUrl = chrome.runtime.getURL("translation/bergamot-worker.js");
    const modelBaseUrl = chrome.runtime.getURL("vendor/mt/bergamot-enes-v21/");
    await trWithTimeout(
      backend.init(workerUrl, modelBaseUrl),
      TR_CREATE_TIMEOUT_MS,
      "tr-timeout:local-bergamot-init",
    );
    trProbe = {
      sourceLanguage: "en",
      targetLanguage: TR_TARGET,
      availabilityState: "available",
      engineKind: "bergamot-wasm-v0.4.5-enes-v2.1",
      timestamp: new Date(p0).toISOString(),
      durationMs: Date.now() - p0,
      offscreenInstanceId: OFFSCREEN_INSTANCE_ID,
      epoch: epoch0,
    };
    trMemSample("post-availability-probe");
    if (stale()) {
      backend.destroy();
      trLateDiscarded++;
      return false;
    }
    const eng = new LocalTranslationEngine({
      sourceLanguage: "en",
      targetLanguage: TR_TARGET,
      backend,
      translateTimeoutMs: TR_TRANSLATE_TIMEOUT_MS,
      abortPreviousInFlight: true,
    });
    if (trEngine && trEngine !== eng) {
      try { trEngine.destroy(); } catch { /* best-effort */ }
    }
    trEngine = eng;
    trEngineInstanceId = newId();
    trScheduler = createTranslationScheduler(TR_TARGET, trEngine, trOnEmit);
    trSchedulerId = newId();
    trProbe.engineInstanceId = trEngineInstanceId;
    trProbe.schedulerInstanceId = trSchedulerId;
    trActive = true;
    trAccepting = true;
    trReplayEarly();
    return true;
  } catch (e: any) {
    try { backend.destroy(); } catch { /* best-effort */ }
    const m = String((e && e.message) || e);
    trProbe = {
      sourceLanguage: "en",
      targetLanguage: TR_TARGET,
      availabilityState: "unavailable",
      engineKind: "bergamot-wasm-v0.4.5-enes-v2.1",
      error: m.slice(0, 120),
      timestamp: new Date(p0).toISOString(),
      durationMs: Date.now() - p0,
      offscreenInstanceId: OFFSCREEN_INSTANCE_ID,
      epoch: epoch0,
    };
    if (stale()) return false;
    trActive = false;
    trAccepting = false;
    say("e2e-status", { stage: "tr-unavailable", availability: "unavailable", reason: m.slice(0, 120) });
    return false;
  }
}

async function startStt(sampleKey: string): Promise<void> {
  void sampleKey;
  tStt0 = performance.now();
  fedMs = 0; cumPassMs = 0; maxBacklog = 0;
  stt = freshStt();
  trMemSample("pre-stt");
  // G4-P2: TR se inicializa en paralelo y acotado, FUERA del camino crítico de
  // STT. El loader del modelo procede de inmediato aunque TR cuelgue para
  // siempre; los eventos STT tempranos se guardan (latest-wins acotado) y se
  // reinyectan al activarse TR. La continuación valida (runId, época): tras
  // STOP no asigna nada. Rechazos tardíos quedan observados en trInit.
  trEarlyBySource = new Map();
  const runId0 = runId as string;
  const epoch0 = ++trEpoch;
  void trInit(runId0, epoch0).then(
    () => { trMemSample("post-tr-init"); },
    () => { trMemSample("post-tr-init"); },
  );
  let bytesTotal = 0;
  const tL0 = performance.now();
  say("e2e-status", { stage: "tr-load-start" });
  let loaded: any = null;
  try {
    // Etapa 3B: carga estrictamente offline vía TranscriberFromFiles desde el
    // paquete local de la extensión (chrome-extension://). Sin fallback a CDN.
    const modelBaseUrl = chrome.runtime.getURL("vendor/models/moonshine-tiny-streaming-en/");
    const reader = createExtensionAssetReader(modelBaseUrl);
    const manifest = await readLocalManifestJson(reader);
    const localRes = await loadLocalMoonshineTranscriber({
      manifest,
      reader,
      transcriberLoader: Transcriber as any,
    });
    loaded = localRes.transcriber;
    bytesTotal = localRes.totalBytes;
  } catch (e: any) {
    const code = e && typeof e.code === "string" ? e.code + ":" : "";
    throw new Error("moonshine-load-failed:" + code + String((e && e.message) || e));
  }
  // G4-P3: carga lenta (frío/descarga) resuelta tras STOP o START nuevo: no
  // asignar stream ni alimentar; liberar lo cargado y salir sin emitir.
  if (runId !== runId0 || stopRequestedFor(runId0) || (phase !== "STT" && phase !== "CAPTURING")) {
    try { if (loaded && typeof loaded.close === "function") loaded.close(); } catch { /* best-effort */ }
    return;
  }
  tr = loaded;
  stt.loadMs = Math.round(performance.now() - tL0);
  stt.modelBytes = bytesTotal;
  stream = tr.createStream();
  const rec = (kind: string, line: any) => {
    const ev = {
      tWallMs: Math.round(performance.now() - tStt0), audioMsFed: Math.round(fedMs),
      kind, id: String(line.id), text: String(line.text).slice(0, 200),
    };
    stt.events.push(ev);
    trFeed(ev); // PoC-1G.4: STT real -> scheduler real (en vivo, sin batch)
    trEmitSource(ev); // UX en frío: fuente visible si la traducción no está activa
  };
  stream.addListener({
    onLineStarted: (e: LineStarted) => rec("started", e.line),
    onLineUpdated: (e: LineUpdated) => rec("updated", e.line),
    onLineTextChanged: (e: LineTextChanged) => rec("changed", e.line),
    onLineCompleted: (e: LineCompleted) => rec("completed", e.line),
    onError: (e: TranscriptErrorEvent) => stt.events.push({
      tWallMs: Math.round(performance.now() - tStt0), audioMsFed: Math.round(fedMs),
      kind: "error", id: "", text: String(e.error && (e.error as Error).message || e),
    }),
  });
  stream.start();
  feeding = true;
  delivering = true;
}

function finishSttMetrics(): void {
  stt.wallMs = Math.round(performance.now() - tStt0);
  stt.cumPassMs = Math.round(cumPassMs);
  stt.maxBacklogMs = Math.round(maxBacklog);
  const evs = stt.events;
  const nonEmpty = evs.filter((e) => e.text && e.text.trim().length > 0 && e.kind !== "error");
  const meaningful = evs.find((e) => e.text && isMeaningful(e.text));
  const completed = evs.filter((e) => e.kind === "completed");
  const byId = new Map<string, string>();
  for (const e of evs) if (e.id) byId.set(e.id, e.text);
  const firstStable = completed.find((e) => byId.get(e.id) === e.text) || null;
  const seen = new Map<string, string>();
  let revisions = 0;
  for (const e of evs) {
    if (!e.id || e.kind === "error") continue;
    if ((e.kind === "changed" || e.kind === "updated") && seen.has(e.id) && seen.get(e.id) !== e.text) revisions++;
    seen.set(e.id, e.text);
  }
  const order: string[] = [];
  const lastText = new Map<string, string>();
  for (const e of evs) {
    if (!e.id || e.kind === "error") continue;
    if (!lastText.has(e.id)) order.push(e.id);
    lastText.set(e.id, e.text);
  }
  stt.firstEventMs = evs.length ? evs[0].tWallMs : null;
  stt.firstNonEmptyMs = nonEmpty.length ? nonEmpty[0].tWallMs : null;
  stt.firstMeaningfulMs = meaningful ? meaningful.tWallMs : null;
  stt.firstStableMs = firstStable ? firstStable.tWallMs : null;
  stt.eventCount = evs.length;
  stt.partialCount = evs.filter((e) => e.kind === "updated" || e.kind === "changed").length;
  stt.completedLines = completed.length;
  stt.revisions = revisions;
  stt.finalText = order.map((id) => lastText.get(id)).join(" ");
}

async function closeStt(): Promise<void> {
  feeding = false;
  try {
    if (stream) {
      try { stream.stop(); } catch { /* noop */ }
      try { stream.transcribe(); } catch { /* noop */ }
      try { stream.close(); stt.streamClosedOk = true; } catch { stt.streamClosedOk = false; }
    }
  } finally {
    stream = null;
  }
  try {
    if (tr) {
      try { tr.close(); stt.trClosedOk = true; } catch { stt.trClosedOk = false; }
    }
  } finally {
    tr = null;
  }
  finishSttMetrics();
}

function pcmSnapshot(): any {
  const meanAbs = pcm.pcmSamples > 0 ? pcm.sumAbs / pcm.pcmSamples : 0;
  return {
    ...pcm, meanAbs,
    invariantBytes: pcm.blocks * 3200,
    invariantSamples: pcm.blocks * 1600,
    captureWallMs: tCap0 ? Math.round(performance.now() - tCap0) : 0,
    loopback: (globalThis as any).__e2eLoopback ?? null,
  };
}

async function cleanup(full: boolean): Promise<any> {
  delivering = false;
  await new Promise((r) => setTimeout(r, 1500)); // gracia quanta en vuelo -> lateBlocks  pcm.tailDropped = 0;
  try {
    if (floatBatcher) pcm.tailDropped = floatBatcher.pending();
    else if (batcher) pcm.tailDropped = batcher.pending();
  } catch { /* noop */ }
  const res: any = { ctxClosed: null, lbClosed: null, tracksStopped: 0 };
  try {
    if (workletNode) { try { workletNode.disconnect(); } catch { /* noop */ } }
  } catch { /* noop */ }
  workletNode = null;
  (globalThis as any).__e2ePcmSrc = null;
  batcher = null;
  floatBatcher = null;
  resampler = null;
  try {
    if (bufSrc) { try { bufSrc.stop(); } catch { /* noop */ } try { bufSrc.disconnect(); } catch { /* noop */ } }
  } catch { /* noop */ }
  bufSrc = null;
  try {
    if (pcmCtx) {
      try { await pcmCtx.close(); res.ctxClosed = pcmCtx.state === "closed"; } catch { res.ctxClosed = false; }
    }
  } catch { /* noop */ }
  pcmCtx = null;
  if (full) {
    try { clearInterval((globalThis as any).__e2eTick); } catch { /* noop */ }
    try {
      if (lbCtx) {
        try { await lbCtx.close(); res.lbClosed = lbCtx.state === "closed"; } catch { res.lbClosed = false; }
      }
    } catch { /* noop */ }
    lbCtx = null;
    try {
      if (mediaStream && mediaStream.getTracks) {
        for (const t of mediaStream.getTracks()) { try { t.stop(); res.tracksStopped++; } catch { /* noop */ } }
      }
    } catch { /* noop */ }
    mediaStream = null;
    try { (globalThis as any).__e2eStream = null; } catch { /* noop */ } // PoC-1G.12: sin handle colgado tras teardown
    lastSeq = -1;
  }
  return res;
}

async function handleStart(msg: any): Promise<void> {
  if (phase !== "IDLE") {
    say("e2e-error", { error: "busy:" + phase });
    return;
  }
  phase = "CAPTURING";
  runId = String(msg.runId || "run");
  // Una intención de STOP de otra sesión (anterior) no puede cancelar esta.
  if (stopIntent && stopIntent !== runId) stopIntent = null;
  trackEndStop = false; // PoC-1G.12 (I3): rearmar auto-stop por sesión
  // G4-P3: vigencia de esta invocación. Cada await posterior puede resolverse
  // tras STOP/destroy o tras un START nuevo (p. ej. Transcriber.load lento en
  // frío): sin guarda, la continuación emitiría con el runId global ya cambiado
  // (say etiqueta al llamar) o mataría a la sesión siguiente (auto-STOP,
  // finishStage, feeding). Toda continuación la comprueba antes de mutar/emitir.
  const hsRunId = runId;
  // Vigencia + ausencia de STOP pendiente: el STOP encolado todavía no se ha
  // ejecutado, pero su intención ya invalida las continuaciones del START.
  const hsCurrent = (): boolean => runId === hsRunId && !stopRequestedFor(hsRunId);
  const hsAlive = (): boolean =>
    hsCurrent() && (phase === "STT" || phase === "CAPTURING");
  // PoC-1H P5.2: una sesión nueva no hereda estado de traducción de la
  // anterior. En documento reutilizado, trLastEvent/trLastStt conservaban el
  // último evento/STT de S1 y tr-latest respondía runId=S2 con evento S1
  // (reproducido en navegador, P52-20261002-001). Asignación directa junto a
  // phase/runId; P5.1 sigue como segunda línea en el popup. trSeqByRun se
  // conserva: indexa por runId y la sesión nueva parte de contadores propios.
  trLastEvent = null;
  trLastStt = null;
  trLastSrcText = null;
  subtitleStabilizer.reset(runId);
  trEarlyBySource = new Map();
  trLatStartIdx = trLat.length;
  trRingStartIdx = trRing.length;
  trStopMetrics = null;
  // PoC-1H.3 (P1, diagnóstico): confirmación de recepción. Primera emisión
  // de handleStart, síncrona (ningún await previo en esta ruta): si el SW
  // hizo forward pero este status nunca aparece, el mensaje se perdió (H1).
  // Aditivo vía say (broadcast, sin sendResponse): no bloquea, no cambia el
  // flujo, el lifecycle ni O1. runId viaja en say() (global recién fijado).
  say("e2e-status", { stage: "offscreen-start-received" });
  // PoC-1C DIAG (FASE 3): stage=aísla la etapa (gum|audio|pcm|full=actual).
  // dwellMs=solo para audio/pcm (ventana de observación, single-shot, sin retry).
  const stage = String(msg.stage || "full");
  const dwellMs = Math.max(0, Number(msg.dwellMs || 8000));
  if (msg.swDiag) say("e2e-status", { stage: "sw-diag", swDiag: msg.swDiag });
  lastError = null;
  pcm = freshPcm();
  stt = freshStt();
  observeOnly = false;
  try {
    // STOP ya intencionado antes de arrancar: no crear captura; el STOP
    // encolado hace el teardown y emite el único e2e-result.
    if (!hsCurrent()) return;
    if (stage === "gum") {
      await startGum(String(msg.streamId), Number(msg.tabId));
      if (!hsCurrent()) return; // G4-P3: sesión invalidada durante el arranque
      await finishStage("gum");
      return;
    }
    if (stage === "audio") {
      await startGum(String(msg.streamId), Number(msg.tabId));
      await startLoopback();
      await startAudioCtxOnly();
      startTick();
      if (!hsCurrent()) return; // G4-P3: no etiquetar con runId ajeno
      say("e2e-status", { capture: "started", stageReached: "audio", pcm: pcmSnapshot() });
      await new Promise((r) => setTimeout(r, dwellMs));
      if (!hsCurrent()) return; // G4-P3: no cerrar sesión ajena
      await finishStage("audio");
      return;
    }
    if (stage === "tr-only") {
      // PoC-1G.5 §14: validación de lifecycle sin STT (sin audio, sin
      // Moonshine): solo sonda + engine + scheduler nuevos. STOP/destroy
      // funcionan igual; el runner controla el fin (sin auto-stop).
      say("e2e-status", { capture: "started", stageReached: "tr-only" });
      phase = "STT";
      // G4-P2: sondeo acotado por sesión (trInit ya lleva sus topes); el await
      // aquí es propio del stage de laboratorio sin STT, no del camino STT.
      { const epoch0 = ++trEpoch; await trInit(runId as string, epoch0).catch(() => false); }
      if (!hsAlive()) return; // G4-P3: STOP/destroy o START nuevo durante el sondeo
      say("e2e-status", {
        stt: "started", trOnly: true,
        availability: trProbe ? trProbe.availabilityState : null,
        engineInstanceId: trEngineInstanceId, schedulerInstanceId: trSchedulerId,
        offscreenInstanceId: OFFSCREEN_INSTANCE_ID,
      });
      return;
    }
    if (stage === "buffer") {
      await startBufferSource(String((msg as any).sampleUrl || ""));
      if (!hsCurrent()) return; // G4-P3: no etiquetar con runId ajeno
      say("e2e-status", { capture: "started", stageReached: "buffer", pcm: pcmSnapshot() });
      phase = "STT";
      await startStt(String(msg.sampleKey || "en-30s"));
      if (!hsAlive()) return; // G4-P3: sin stt:started tardío ni auto-STOP ajeno
      say("e2e-status", { stt: "started", loadMs: stt.loadMs, modelBytes: stt.modelBytes });
      // El buffer loopea indefinidamente: auto-STOP gracioso a maxCaptureMs
      // para cerrar el ciclo con e2e-result completo (la ruta tabCapture
      // conserva su propio ciclo de vida; aquí nada la altera).
      const capMs = Math.max(5000, Number(msg.maxCaptureMs || 60000));
      await new Promise((r) => setTimeout(r, capMs));
      if (!hsCurrent()) return; // G4-P3: el auto-STOP es solo de esta sesión
      if (phase === "STT" || phase === "CAPTURING") await handleStop();
      return;
    }
    await startCapture(String(msg.streamId), Number(msg.tabId));
    if (!hsCurrent()) return; // G4-P3: no etiquetar con runId ajeno
    say("e2e-status", { capture: "started", pcm: pcmSnapshot() });
    if (stage === "pcm") {
      observeOnly = true; // drenar+medir bloques sin STT (feeding sigue false)
      await new Promise((r) => setTimeout(r, dwellMs));
      observeOnly = false;
      if (!hsCurrent()) return; // G4-P3: no cerrar sesión ajena
      await finishStage("pcm");
      return;
    }
    phase = "STT";
    await startStt(String(msg.sampleKey || "en-30s"));
    if (!hsAlive()) return; // G4-P3: sin stt:started tardío
    say("e2e-status", { stt: "started", loadMs: stt.loadMs, modelBytes: stt.modelBytes });
  } catch (e: any) {
    // STOP pedido durante el arranque: no se emite e2e-error (la sesión no
    // falló; el usuario la detuvo). El STOP encolado hace el teardown y emite
    // el único e2e-result. Se deja la fase viva para que ese STOP no se
    // confunda con already-idle.
    if (!hsCurrent()) return;
    lastError = (e && e.message) || String(e);
    trEpoch++; // G4-P2: el arranque murió; ninguna continuación TR posterior es válida
    await closeStt().catch(() => undefined);
    await cleanup(true).catch(() => undefined);
    phase = "IDLE";
    // `terminal`: el coordinador puede marcar la sesión como detenida aunque
    // no haya popup (antes quedaba e2e-busy para siempre). Los errores no
    // terminales (p. ej. tr-init) no llevan esta marca.
    say("e2e-error", { error: lastError, terminal: true });
  }
}

async function finishStage(reached: string): Promise<void> {
  if (phase !== "CAPTURING") return; // un e2e-stop externo ganó la carrera; vale su resultado
  phase = "STOPPING";
  trEpoch++; // G4-P2: invalidar continuaciones TR pendientes (ver handleStop)
  await closeStt().catch(() => undefined);
  const res = await cleanup(true).catch(() => ({}));
  const out = { runId, stageReached: reached, cycle: { ...stt, events: [] }, pcm: pcmSnapshot(), resources: res };
  phase = "IDLE";
  const keep = runId;
  runId = null;
  say("e2e-result", { ...out, runId: keep });
}

async function handleStop(msg?: any): Promise<void> {
  // Puerta de sesión: un STOP tardío de otra sesión (mensaje encolado o
  // reenviado) jamás detiene la sesión vigente. Sin runId se mantiene la
  // compatibilidad del harness (opera sobre la única sesión viva).
  const sid = String((msg && msg.runId) || "");
  if (sid && (!runId || sid !== runId)) {
    if (stopIntent === sid) stopIntent = null;
    say("e2e-status", { stopped: "session-mismatch", ignoredRunId: sid });
    return;
  }
  if (phase === "IDLE") {
    if (stopIntent === sid) stopIntent = null;
    say("e2e-status", { stopped: "already-idle" });
    return;
  }
  // G4-P4: single-flight. Un segundo STOP concurrente (manual + track.onended,
  // doble mensaje) entraba durante la gracia de cleanup del primero y emitía un
  // segundo e2e-result espurio (runId null: el primero ya lo anuló). Las rutas
  // legítimas llaman desde CAPTURING/STT; ya verificadas (auto-STOP con guarda
  // de fase, finishStage con la suya, track-ended una sola vez por sesión).
  if (phase === "STOPPING") {
    say("e2e-status", { stopped: "already-stopping" });
    return;
  }
  phase = "STOPPING";
  // PoC-1G.5 §9.1: detener aceptación de inmediato (las resoluciones en
  // vuelo cuentan postStop; post-stop no se aplica).
  // G4-P2: invalidar continuaciones TR pendientes (create tardío): cualquier
  // resolución posterior se destruye sin asignar (ver trInit). Sin esperas nuevas.
  trEpoch++;
  trAccepting = false;
  trEarlyBySource = new Map();
  trLastSrcText = null;
  subtitleStabilizer.reset(null);
  // Freeze INMEDIATO: el cleanup conserva 1,5 s de gracia para los bloques de
  // audio; sin congelar ahora, una traducción en vuelo que resuelve durante esa
  // ventana se emitía después del STOP (texto tardío sobre sesión detenida).
  try {
    if (trScheduler && runId) trScheduler.stopSession(runId);
  } catch { /* red defensiva */ }
  await closeStt().catch(() => undefined);
  const res = await cleanup(true).catch(() => ({}));
  // PoC-1G.5 §9.2: freeze del scheduler de la sesión (idempotente; se adelantó
  // arriba para cubrir la ventana de gracia).
  trMemSample("post-stop");
  let trMetrics: any = null;
  try {
    if (trScheduler && runId) trScheduler.stopSession(runId);
    if (trScheduler) trMetrics = trScheduler.getMetrics();
  } catch { /* red defensiva */ }
  trStopMetrics = trMetrics;
  for (const k of [...trAcceptWall.keys()]) {
    if (runId && k.startsWith(runId + "|")) trAcceptWall.delete(k);
  }
  const lat = trLat.slice(trLatStartIdx).map((l) => l.ms);
  const srt = lat.slice().sort((a, b) => a - b);
  const ring = trRing.slice(trRingStartIdx);
  const latDetail = trLat.slice(trLatStartIdx).map((l) => ({ seq: l.seq, status: l.status, ms: l.ms, src: l.src, out: l.out }));
  const tr = {
    probe: trProbe, active: trActive, engineInstanceId: trEngineInstanceId,
    schedulerInstanceId: trSchedulerId, offscreenInstanceId: OFFSCREEN_INSTANCE_ID,
    lateDiscarded: trLateDiscarded,
    metrics: trMetrics, events: ring.length, invalidEmitted: ring.filter((r) => !r.valid).length,
    latencyMs: lat.length ? {
      n: lat.length, min: Math.min(...lat),
      p50: srt[Math.floor((lat.length - 1) / 2)],
      p95: lat.length >= 20 ? srt[Math.min(lat.length - 1, Math.floor(0.95 * lat.length))] : null,
      max: Math.max(...lat),
    } : null,
    latAll: latDetail.slice(0, 400),
    mem: trMem.slice(),
  };
  const out = { runId, cycle: { ...stt, events: stt.events.slice(0, 400) }, pcm: pcmSnapshot(), resources: res, tr };
  // PoC-1G.5 §9.5-8: destruir engine/Translator e invalidar referencias de
  // sesión DESPUÉS de capturar el resumen (documento fresco por sesión; nada
  // se reutiliza). Resoluciones tardías ya contaron postStop.
  try {
    if (trEngine && typeof trEngine.destroy === "function") trEngine.destroy();
  } catch { /* best-effort */ }
  trEngine = null;
  trEngineInstanceId = null;
  trScheduler = null;
  trSchedulerId = null;
  trActive = false;
  trAccepting = false;
  phase = "IDLE";
  const keep = runId;
  runId = null;
  if (keep && stopIntent === keep) stopIntent = null;
  say("e2e-result", { ...out, runId: keep });
}

async function handleStopStt(msg?: any): Promise<void> {
  const sid = String((msg && msg.runId) || "");
  if (sid && runId && sid !== runId) {
    say("e2e-status", { stt: "session-mismatch", ignoredRunId: sid });
    return;
  }
  if (!stream && !tr) {
    say("e2e-status", { stt: "already-closed", pcm: pcmSnapshot() });
    return;
  }
  await closeStt().catch(() => undefined);
  say("e2e-status", { stt: "closed", captureAlive: !!mediaStream, pcm: pcmSnapshot() });
}

async function handleStartStt(msg: any): Promise<void> {
  const sid = String((msg && msg.runId) || "");
  // Un START-STT tardío de otra sesión no puede apropiarse de la sesión viva
  // ni renombrarla (antes: runId = msg.runId || runId).
  if (sid && runId && sid !== runId) {
    say("e2e-error", { error: "start-stt-session-mismatch", ignoredRunId: sid });
    return;
  }
  if (phase === "IDLE" || !mediaStream) {
    say("e2e-error", { error: "no-live-capture" });
    return;
  }
  if (stream || tr) {
    say("e2e-error", { error: "stt-still-open" });
    return;
  }
  runId = String(msg.runId || runId || "run");
  try {
    await startStt(String(msg.sampleKey || "en-30s"));
    say("e2e-status", { stt: "restarted", loadMs: stt.loadMs, modelBytes: stt.modelBytes });
  } catch (e: any) {
    lastError = (e && e.message) || String(e);
    // Fallo del sub-ciclo STT: la captura sigue, pero el pipeline no puede
    // completarse; se marca terminal para que el coordinador no quede busy.
    say("e2e-error", { error: lastError, terminal: true });
  }
}

chrome.runtime.onMessage.addListener((msg: any, _sender: any, sendResponse: any) => {
  (async () => {
    if (!msg || msg.target !== "e2e-offscreen") return;
    if (msg.type === "e2e-ping") { say("e2e-status", { pong: true }); return; }
    // Ciclo de vida serializado: el orden de llegada es el orden de ejecución
    // y ninguna operación se solapa con otra (ver enqueueLifecycle).
    if (msg.type === "e2e-start") { enqueueLifecycle(() => handleStart(msg)); return; }
    if (msg.type === "e2e-stop") {
      // Intención síncrona: un START en vuelo aborta en su próximo checkpoint
      // sin esperar el turno del STOP encolado.
      const sid = String((msg as any).runId || "");
      if (sid) stopIntent = sid;
      enqueueLifecycle(() => handleStop(msg));
      return;
    }
    if (msg.type === "e2e-stop-stt") { enqueueLifecycle(() => handleStopStt(msg)); return; }
    if (msg.type === "e2e-start-stt") { enqueueLifecycle(() => handleStartStt(msg)); return; }
    // PoC-1G.4 (piloto, aditivo): consultas de traducción para consumidores.
    if (msg.type === "tr-latest") {
      try {
        sendResponse({ ok: true, runId, lastEvent: trLastEvent, active: trActive });
      } catch { /* noop */ }
      return;
    }
    if (msg.type === "tr-mem") {
      try {
        trMemSample("ondemand");
        sendResponse({ ok: true, mem: trMem.slice() });
      } catch { /* noop */ }
      return;
    }
    if (msg.type === "tr-stats") {
      try {
        sendResponse({
          ok: true, runId, active: trActive, engine: !!trEngine,
          metrics: trScheduler ? trScheduler.getMetrics() : null,
          emitted: trRing.length, lastMs: trLat.length ? trLat[trLat.length - 1].ms : null,
          probe: trProbe,
        });
      } catch { /* noop */ }
      return;
    }
    if (msg.type === "tr-recheck") {
      // UX en frío: re-comprobación EXPLÍCITA solicitada por el usuario (popup).
      // Re-lee availability (SIN crear/descargar) y, solo si el idioma ya está
      // disponible y la traducción nunca se inicializó, (re)activa el motor con
      // los eventos fuente ya almacenados (trReplayEarly). Nunca lanza descarga
      // silenciosa: `create` solo se invoca cuando availability === "available".
      if (trRecheckInFlight) {
        sendResponse({ ok: false, runId, error: "tr-recheck-busy" });
        return;
      }
      const rid = String((msg as any).runId || "");
      // Sin sesión viva o con un runId ajeno no se consulta ni se activa nada:
      // una respuesta tardía jamás puede escribir sobre otra sesión.
      const gate0 = recheckGate(runId, rid, phase, trEpoch, trEpoch);
      if (gate0 !== "ok") {
        sendResponse({
          ok: false, runId,
          error: gate0 === "session-mismatch"
            ? "tr-recheck-session-mismatch" : "tr-recheck-session-inactive",
        });
        return;
      }
      trRecheckInFlight = true;
      const epochAtEntry = trEpoch;
      try {
        const T: any = (globalThis as any).Translator;
        if (!T || typeof T.availability !== "function") {
          sendResponse({ ok: false, runId, error: "translator-surface-missing" });
          return;
        }
        const av = String(await trWithTimeout(
          T.availability({ sourceLanguage: "en", targetLanguage: TR_TARGET }),
          TR_AVAILABILITY_TIMEOUT_MS, "tr-timeout:availability"));
        // Iter19: STOP o START nuevo durante availability(). Sin esta guarda
        // la continuación podía sondear/escribir con el runId ya cambiado y
        // activar TR sobre una sesión que ya no pidió la re-comprobación.
        if (recheckGate(runId, rid, phase, trEpoch, epochAtEntry) !== "ok") {
          sendResponse({ ok: false, runId, error: "tr-recheck-session-changed" });
          return;
        }
        if (trProbe) trProbe.availabilityState = av;
        else trProbe = {
          sourceLanguage: "en", targetLanguage: TR_TARGET, availabilityState: av,
          timestamp: new Date().toISOString(), durationMs: null,
          offscreenInstanceId: OFFSCREEN_INSTANCE_ID,
        };
        let activated = trActive;
        if (av === "available" && !trActive && !trScheduler) {
          const epoch0 = ++trEpoch;
          activated = await trInit(rid, epoch0).catch(() => false);
          // El resultado de trInit solo se aplica si la sesión y la época
          // siguen siendo las de esta re-comprobación.
          if (recheckGate(runId, rid, phase, trEpoch, epoch0) !== "ok") {
            sendResponse({ ok: false, runId, error: "tr-recheck-session-changed" });
            return;
          }
          // Availability decía "available" pero la creación falló o el STOP la
          // invalidó: se informa como fallo, no como éxito silencioso.
          if (!activated) {
            sendResponse({
              ok: false, runId, availability: av, active: trActive,
              error: "tr-recheck-activation-failed",
            });
            return;
          }
        }
        sendResponse({ ok: true, runId: rid, availability: av, active: activated });
      } catch (e: any) {
        try { sendResponse({ ok: false, runId, error: String((e && e.message) || e).slice(0, 120) }); } catch { /* noop */ }
      } finally {
        trRecheckInFlight = false;
      }
      return;
    }
    if (msg.type === "tr-replay-last") {
      // Reinyecta el ÚLTIMO SttEvent real capturado (mismo objeto) para
      // observar el gate post-STOP del scheduler. Datos reales, no sintéticos.
      try {
        if (!trScheduler || !trLastStt) {
          sendResponse({ ok: false, error: "tr-replay-nothing" });
          return;
        }
        const m0 = trScheduler.getMetrics();
        trScheduler.accept(trLastStt);
        const m1 = trScheduler.getMetrics();
        const d: any = {};
        for (const k of Object.keys(m1)) {
          if (typeof (m1 as any)[k] === "number") d[k] = (m1 as any)[k] - ((m0 as any)[k] || 0);
        }
        sendResponse({ ok: true, delta: d, metrics: m1 });
      } catch (e: any) {
        try { sendResponse({ ok: false, error: String((e && e.message) || e) }); } catch { /* noop */ }
      }
      return;
    }
  })();
  // PoC-1G.5: no retener canales ajenos (ver nota equivalente en
  // service-worker.ts).
  // PoC-1H.3 (O1): `true` SOLO para mensajes con respuesta explícita
  // (tr-latest/tr-mem/tr-stats/tr-recheck/tr-replay-last, que llaman sendResponse
  // arriba). Los fire-and-forget (e2e-ping/e2e-start/e2e-stop/
  // e2e-stop-stt/e2e-start-stt) nunca responden: retornar false para no
  // retener su canal (antes `return !!(target === "e2e-offscreen")` retenía
  // también esos 5 y el sender-promesa rechazaba con "message channel
  // closed"). Sin cambios funcionales: esas ramas siguen ejecutándose igual,
  // solo ya no prometen una respuesta que nunca llegará.
  const t = (msg && (msg as any).type) as string;
  return !!(msg && msg.target === "e2e-offscreen" &&
    (t === "tr-latest" || t === "tr-mem" || t === "tr-stats" ||
      t === "tr-recheck" || t === "tr-replay-last"));
});
