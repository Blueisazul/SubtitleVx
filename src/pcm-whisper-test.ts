// PoC-1B-2 — PCM16 real → Whisper (página de integración, módulo ES).
//
// Camino A (referencia): fetch muestra -> decode 16kHz -> Float32 mono -> Whisper.
// Camino B (integración): mismo Float32 -> AudioBufferSource -> AudioWorklet REAL
//   de PoC-1A (svx-pcm-capture) -> PcmBatcher REAL (1600/3200B) -> concat PCM16 LE
//   -> pcm16BytesToFloat32 (nuevo, testeado) -> Whisper. Misma señal, dos caminos.
// Sin tabCapture (ver informe: el segmento tab->MediaStream ya validado en 1A;
// cablearlo aquí exigiría UI/gestos = arquitectura nueva, fuera de alcance).
// Sin streaming/VAD/ventanas: una llamada Whisper por camino y muestra.
import { pipeline, env } from "@huggingface/transformers";
import { pcm16BytesToFloat32, concatPcm16Blocks } from "./audio/pcm-decode.js";

declare const SvxAudio: any;

const MODELS: Record<string, string> = {
  tiny: "onnx-community/whisper-tiny",
  base: "onnx-community/whisper-base",
};
// Refs idénticas a PoC-1B-1 (duplicadas a propósito: stt-test.ts queda intacto).
const REFS: Record<string, { text: string; metric: "wer" | "cer" }> = {
  en: { metric: "wer", text: "And so my fellow Americans ask not what your country can do for you, ask what you can do for your country." },
  "en-30s": { metric: "wer", text: "This is a speech recognition test for SubtitleVx. We are comparing two local models running entirely in the browser. The first model is small and fast. The second model is larger and may be more accurate. Both models listen to English, Japanese, and Korean voices. Our goal is real time subtitles without any server. Thank you for listening to this test recording." },
};
interface SampleDef { url: string; language: string; label: string }
const SAMPLES: Record<string, SampleDef> = {
  en: { url: "samples/en-jfk.wav", language: "english", label: "EN jfk nativo ~11s" },
  "en-30s": { url: "samples/en-30s.mp3", language: "english", label: "EN tts ~27s" },
};

function el(id: string): HTMLElement {
  const e = document.getElementById(id);
  if (!e) throw new Error("sin #" + id);
  return e;
}
let DEBUG = false;
function q2debug(): boolean { return DEBUG; }
const T0 = performance.now();
function log(phase: string, msg: string): void {
  const t = "+" + Math.round(performance.now() - T0) + "ms";
  el("log").textContent += "[" + t + "][" + phase + "] " + msg + "\n";
  console.log("[PCM-POC][" + phase + "] " + msg);
}
async function sha256Hex(data: ArrayBufferView | ArrayBuffer): Promise<string> {
  let buf: ArrayBuffer;
  if (data instanceof ArrayBuffer) buf = data;
  else buf = new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice().buffer as ArrayBuffer;
  const h = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// --- scoring (duplicado de stt-test.ts; ese fichero no se toca) ---
function normWer(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9ñü\s]/g, " ").replace(/\s+/g, " ").trim();
}
function normCer(s: string): string {
  return s.replace(/[\s　、。！？「」『』（）()［\]・…〜～!?,.;:'"“”‘’—–-]+/g, "").toLowerCase();
}
function editRate(ref: string[], hyp: string[]): number {
  const m = ref.length, n = hyp.length;
  if (m === 0) return n === 0 ? 0 : 1;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ref[i - 1] === hyp[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n] / m;
}
function scoreVsRef(key: string, hyp: string): { metric: string; score: number | null } {
  const r = REFS[key];
  if (!r) return { metric: "none", score: null };
  if (r.metric === "wer") return { metric: "wer", score: +editRate(normWer(r.text).split(" ").filter(Boolean), normWer(hyp).split(" ").filter(Boolean)).toFixed(3) };
  return { metric: "cer", score: +editRate([...normCer(r.text)], [...normCer(hyp)]).toFixed(3) };
}
function crossRate(metric: string, a: string, b: string): number | null {
  if (metric === "wer") return +editRate(normWer(a).split(" ").filter(Boolean), normWer(b).split(" ").filter(Boolean)).toFixed(3);
  if (metric === "cer") return +editRate([...normCer(a)], [...normCer(b)]).toFixed(3);
  return null;
}

interface PcmCapture {
  pcmBytes: Uint8Array;
  pcmSamples: number;
  blocks: number;
  tailDropped: number;
  ctxRate: number;
  workletRate: number | null;
  firstBlockMs: number | null;
}

async function captureViaWorklet(mono16k: Float32Array): Promise<PcmCapture> {
  // Contexto realtime 16 kHz = configuración productiva (PoC-1A).
  const ctx = new AudioContext({ sampleRate: 16000 });
  try {
    if (ctx.state === "suspended") await ctx.resume();
    await ctx.audioWorklet.addModule("audio/pcm-worklet.js");
    const buf = ctx.createBuffer(1, mono16k.length, 16000);
    buf.getChannelData(0).set(mono16k);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const node = new AudioWorkletNode(ctx, "svx-pcm-capture");
    node.connect(ctx.destination); // keep-alive silencioso (el procesador no escribe salidas)
    const batcher = new SvxAudio.PcmBatcher();
    const blocks: ArrayBuffer[] = [];
    let workletRate: number | null = null;
    let firstBlockMs: number | null = null;
    const capT0 = performance.now();
    node.port.onmessage = (ev: MessageEvent) => {
      const m = ev.data;
      if (!m || m.type !== "svx-pcm-frame") return;
      if (workletRate === null) workletRate = m.sampleRate;
      for (const b of batcher.push(m.samples as Float32Array)) {
        if (firstBlockMs === null) firstBlockMs = Math.round(performance.now() - capT0);
        blocks.push(b.buffer);
      }
    };
    src.connect(node);
    log("CAPTURE", "START reproduciendo " + mono16k.length + " samples por worklet real");
    const ended = new Promise<void>((res) => { src.onended = () => res(); });
    src.start();
    await ended;
    await new Promise((r) => setTimeout(r, 500)); // gracia para quanta en vuelo
    const { bytes, samples } = concatPcm16Blocks(blocks);
    const tail = mono16k.length - samples; // cola <1600 no emitida por el batcher (evidencia, no fix)
    log("CAPTURE", "COMPLETE bloques=" + blocks.length + " bytes=" + bytes.byteLength + " tail=" + tail);
    node.disconnect();
    return { pcmBytes: bytes, pcmSamples: samples, blocks: blocks.length, tailDropped: tail, ctxRate: ctx.sampleRate, workletRate, firstBlockMs };
  } finally {
    try { await ctx.close(); } catch { /* noop */ }
    log("CAPTURE", "cleanup contexto cerrado");
  }
}

async function runOne(key: string, transcriber: any): Promise<any> {
  const s = SAMPLES[key];
  if (!s) throw new Error("muestra desconocida: " + key);
  log("START", key + " fuente=" + s.url);
  // Camino A: decode 16 kHz de referencia.
  const decCtx = new AudioContext({ sampleRate: 16000 });
  let floatA: Float32Array;
  let channels = 0;
  try {
    if (decCtx.state === "suspended") await decCtx.resume();
    const res = await fetch(s.url);
    if (!res.ok) throw new Error("fetch HTTP " + res.status);
    const ab = await res.arrayBuffer();
    const audioBuf = await decCtx.decodeAudioData(ab);
    channels = audioBuf.numberOfChannels;
    const frames = audioBuf.length;
    floatA = new Float32Array(frames);
    for (let c = 0; c < channels; c++) {
      const ch = audioBuf.getChannelData(c);
      for (let i = 0; i < frames; i++) floatA[i] += ch[i] / channels;
    }
    log("DECODE", "ctxRate=" + decCtx.sampleRate + " canales=" + channels + " frames=" + frames + " dur=" + (frames / 16000).toFixed(2) + "s");
  } finally {
    try { await decCtx.close(); } catch { /* noop */ }
  }
  const hashA = await sha256Hex(floatA);
  const iA0 = performance.now();
  const rA: any = await transcriber(floatA, { language: s.language, task: "transcribe" });
  const inferA = Math.round(performance.now() - iA0);
  const textA = String(rA.text);
  const scA = scoreVsRef(key, textA);
  log("WAV", "infer=" + inferA + "ms " + scA.metric + "=" + scA.score);
  // Camino B: worklet real + batcher real + decode nuevo.
  const cap = await captureViaWorklet(floatA);
  const hashPCM = await sha256Hex(cap.pcmBytes);
  const pcmCopy = cap.pcmBytes.slice().buffer as ArrayBuffer;
  const floatB = pcm16BytesToFloat32(pcmCopy);
  const hashB = await sha256Hex(floatB);
  const n = Math.min(floatA.length, floatB.length);
  let maxAbs = 0, sumAbs = 0, eA = 0, eB = 0;
  for (let i = 0; i < n; i++) {
    const d = Math.abs(floatA[i] - floatB[i]);
    if (d > maxAbs) maxAbs = d;
    sumAbs += d;
    eA += floatA[i] * floatA[i];
    eB += floatB[i] * floatB[i];
  }
  // Diagnóstico de anomalía (solo ?debug=1): ratio de energías + barrido de
  // desplazamiento (detecta shift temporal) + primeras muestras de cada camino.
  let diag: any = null;
  if (q2debug()) {
    const shifts = [0, 1, 64, 128, 256, 512];
    const scan: Record<number, number> = {};
    for (const sh of shifts) {
      let s = 0; const m = Math.min(n - sh, 16000);
      for (let i = 0; i < m; i++) s += Math.abs(floatA[i] - floatB[i + sh]);
      scan[sh] = +(s / m).toExponential(3) as unknown as number;
    }
    diag = {
      energyRatio: +(eB / (eA || 1)).toFixed(4),
      shiftScanMeanAbs: scan,
      headA: [...floatA.slice(0, 8)].map((v) => +v.toFixed(5)),
      headB: [...floatB.slice(0, 8)].map((v) => +v.toFixed(5)),
    };
    log("DIAG", JSON.stringify(diag));
  }
  log("CONVERT", "pcmSamples=" + cap.pcmSamples + " floatB=" + floatB.length + " maxAbs=" + maxAbs.toExponential(2) + " meanAbs=" + (sumAbs / n).toExponential(2));
  const iB0 = performance.now();
  const rB: any = await transcriber(floatB, { language: s.language, task: "transcribe" });
  const inferB = Math.round(performance.now() - iB0);
  const textB = String(rB.text);
  const scB = scoreVsRef(key, textB);
  log("PCM", "infer=" + inferB + "ms " + scB.metric + "=" + scB.score);
  const durB = cap.pcmSamples / 16000;
  return {
    key, label: s.label, language: s.language, source: s.url,
    durationS: +(floatA.length / 16000).toFixed(2),
    channels, ctxRate: 16000, workletRate: cap.workletRate,
    pcmSamples: cap.pcmSamples, pcmBytes: cap.pcmBytes.byteLength, blocks: cap.blocks,
    tailDropped: cap.tailDropped, firstBlockMs: cap.firstBlockMs,
    reconDurationS: +durB.toFixed(2),
    hashFloatA: hashA, hashPCM, hashFloatB: hashB,
    sigMaxAbs: +maxAbs.toExponential(3), sigMeanAbs: +(sumAbs / n).toExponential(3),
    energyRatioB_A: diag ? diag.energyRatio : null, diag,
    wav: { inferMs: inferA, rtf: +(inferA / 1000 / (floatA.length / 16000)).toFixed(3), text: textA, metric: scA.metric, score: scA.score },
    pcm: { inferMs: inferB, rtf: +(inferB / 1000 / durB).toFixed(3), text: textB, metric: scB.metric, score: scB.score },
    crossEditRate: crossRate(scA.metric, textA, textB),
  };
}

async function main(): Promise<void> {
  const q = new URLSearchParams(location.search);
  if (q.get("auto") !== "1") return;
  const modelKey = q.get("model") || "base";
  DEBUG = q.get("debug") === "1";
  const MODEL = MODELS[modelKey] || MODELS.base;
  const device = "webgpu", dtype = "fp32"; // configuración candidata PoC-1B-1
  const keys = (q.get("samples") || "en,en-30s").split(",").map((x) => x.trim()).filter(Boolean);
  try {
    const t0 = performance.now();
    log("LOAD", MODEL + " " + device + "/" + dtype);
    const transcriber: any = await pipeline("automatic-speech-recognition", MODEL, { device: device as any, dtype: dtype as any });
    const loadMs = Math.round(performance.now() - t0);
    log("LOAD", "loaded in " + loadMs + "ms");
    const out: any = { model: MODEL, modelKey, device, dtype, transformers: env.version, loadMs, samples: [] };
    for (const k of keys) out.samples.push(await runOne(k, transcriber));
    (window as any).__STT_DONE = out;
    document.title = "STT-DONE";
    el("stt-json").textContent = JSON.stringify(out, null, 1);
    log("DONE", "muestras=" + out.samples.length);
  } catch (e: any) {
    const err = { error: String((e && e.message) || e), stack: String((e && e.stack) || "").slice(0, 2000) };
    (window as any).__STT_ERROR = err;
    document.title = "STT-ERROR";
    el("stt-json").textContent = JSON.stringify(err);
    log("ERROR", err.error);
  }
}

void main();
