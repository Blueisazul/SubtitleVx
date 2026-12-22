// PoC-1B-6 — PCM16 real → Moonshine streaming (NO E2E: fuente BufferSource, no tabCapture).
//
// Ruta A (control, =1B-5): Float32 -> chunks 1600 síncronos -> addAudio+transcribe.
// Ruta B (pipeline real): BufferSource(Float32) -> AudioContext(16000) realtime ->
//   AudioWorklet REAL svx-pcm-capture -> PcmBatcher REAL (1600/3200B) -> por bloque:
//   PCM16->Float32 -> stream.addAudio+transcribe. El reloj de audio es real (sin timers
//   para la llegada); transcribe() bloquea el hilo main y los mensajes hacen cola
//   (backpressure real por MessagePort). Ciclos repetidos reutilizan el Transcriber
//   con Stream nuevo (start/stop) para probar lifecycle.
import {
  Transcriber, ModelArch, DEFAULT_UPDATE_INTERVAL,
} from "@moonshine-ai/moonshine-wasm";
import { pcm16BytesToFloat32, concatPcm16Blocks } from "./audio/pcm-decode.js";
import {
  normWordsEn, normCharsJaKo, lcsTable, omittedRefWords,
} from "./audio/stream-sched.js";
import type {
  LineStarted, LineUpdated, LineTextChanged, LineCompleted, TranscriptErrorEvent,
} from "@moonshine-ai/moonshine-wasm";

declare const SvxAudio: any;

const REFS: Record<string, { text: string; metric: "wer" | "cer" }> = {
  "en-30s": { metric: "wer", text: "This is a speech recognition test for SubtitleVx. We are comparing two local models running entirely in the browser. The first model is small and fast. The second model is larger and may be more accurate. Both models listen to English, Japanese, and Korean voices. Our goal is real time subtitles without any server. Thank you for listening to this test recording." },
  "en-60s": { metric: "wer", text: "This is a speech recognition test for SubtitleVx. We are comparing two local models running entirely in the browser. The first model is small and fast. The second model is larger and may be more accurate. Both models listen to English, Japanese, and Korean voices. Our goal is real time subtitles without any server. Thank you for listening to this test recording. This is a speech recognition test for SubtitleVx. We are comparing two local models running entirely in the browser. The first model is small and fast. The second model is larger and may be more accurate. Both models listen to English, Japanese, and Korean voices. Our goal is real time subtitles without any server. Thank you for listening to this test recording." },
  "ja-30s": { metric: "cer", text: "これはSubtitleVxの音声認識テストです。ブラウザの中で動く二つのモデルを比べています。一つ目のモデルは小さくて速いです。二つ目のモデルは大きくて正確かもしれません。どちらのモデルも英語と日本語と韓国語を聞き取ります。目標はサーバを使わないリアルタイム字幕です。このテスト音声を聞いてくださりありがとうございます。" },
};
const URLS: Record<string, string> = {
  "en-30s": "samples/en-30s.mp3",
  "en-60s": "samples/en-60s.mp3",
  "ja-30s": "samples/ja-30s.mp3",
};
const LANGS: Record<string, string> = { "en-30s": "en", "en-60s": "en", "ja-30s": "ja" };
const BLOCK = 1600;

function toks(metric: string, s: string): string[] {
  return metric === "cer" ? normCharsJaKo(s) : normWordsEn(s);
}
function isMeaningful(metric: string, text: string): boolean {
  const t = toks(metric, text);
  return metric === "cer" ? t.length >= 4 : t.length >= 2;
}
function editRate(a: string[], b: string[]): number {
  const m = a.length, n = b.length;
  if (m === 0) return n === 0 ? 0 : 1;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return +(prev[n] / m).toFixed(3);
}
function el(id: string): HTMLElement {
  const e = document.getElementById(id);
  if (!e) throw new Error("sin #" + id);
  return e;
}
const T0 = performance.now();
function log(phase: string, msg: string): void {
  el("log").textContent += "[+" + Math.round(performance.now() - T0) + "ms][" + phase + "] " + msg + "\n";
}
async function sha256Hex(data: ArrayBufferView | ArrayBuffer): Promise<string> {
  let buf: ArrayBuffer;
  if (data instanceof ArrayBuffer) buf = data;
  else buf = new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice().buffer as ArrayBuffer;
  const h = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

interface CycleOut {
  cycle: number; wallMs: number; cumPassMs: number; maxBacklogMs: number;  blocks: number; pcmSamples: number; pcmBytes: number; tailDropped: number; lateBlocks: number;
  ctxRate: number | null; workletRate: number | null; channels: number;
  firstEventMs: number | null; firstNonEmptyMs: number | null; firstMeaningfulMs: number | null;
  firstStableMs: number | null; eventCount: number; partialCount: number; completedLines: number;
  revisions: number; finalText: string; finalScore: number | null; coverage: number | null;
  ctxClosed: boolean | null; streamClosedOk: boolean;
  cycleLoadMs?: number; // solo freshTr=1
}

// Un ciclo de streaming sobre un Float32 ya preparado. route A: síncrono por
// bloques; route B: realtime por worklet+batcher reales.
async function runCycle(
  route: "A" | "B", cycle: number, floatIn: Float32Array, channels: number,
  tr: any, metric: string, refToks: string[],
): Promise<CycleOut> {
  const stream = tr.createStream();
  const events: any[] = [];
  const tStart = performance.now();
  let fedMs = 0;
  const rec = (kind: string, line: any) => {
    events.push({ tWallMs: Math.round(performance.now() - tStart), audioMsFed: Math.round(fedMs), kind, id: String(line.id), text: String(line.text).slice(0, 200) });
  };
  stream.addListener({
    onLineStarted: (e: LineStarted) => rec("started", e.line),
    onLineUpdated: (e: LineUpdated) => rec("updated", e.line),
    onLineTextChanged: (e: LineTextChanged) => rec("changed", e.line),
    onLineCompleted: (e: LineCompleted) => rec("completed", e.line),
    onError: (e: TranscriptErrorEvent) => events.push({ tWallMs: Math.round(performance.now() - tStart), audioMsFed: Math.round(fedMs), kind: "error", id: "", text: String(e.error && (e.error as Error).message || e) }),
  });
  stream.start();
  let cumPassMs = 0, maxBacklog = 0, blocks = 0;
  let pcmSamples = 0, pcmBytes = 0, tailDropped = 0, lateBlocks = 0;
  let ctxRate: number | null = null, workletRate: number | null = null, ctxClosed: boolean | null = null;
  const pcmBufs: ArrayBuffer[] = []; // solo B: para hash + fidelidad

  const feedOne = (f32: Float32Array, audioEndMs: number): number => {
    // Retorna passMs. addAudio+transcribe síncronos (semántica real del API).
    stream.addAudio(f32, 16000);
    fedMs = audioEndMs;
    const p0 = performance.now();
    stream.transcribe();
    const passMs = performance.now() - p0;
    cumPassMs += passMs;
    const backlog = Math.max(0, cumPassMs - fedMs);
    if (backlog > maxBacklog) maxBacklog = backlog;
    return passMs;
  };

  if (route === "A") {
    for (let off = 0; off < floatIn.length; off += BLOCK) {
      const chunk = floatIn.slice(off, off + BLOCK);
      feedOne(chunk, Math.round(((off + chunk.length) / 16000) * 1000));
      blocks++;
    }
    pcmSamples = floatIn.length; pcmBytes = pcmSamples * 2;
    ctxRate = 16000;
  } else {
    const ctx = new AudioContext({ sampleRate: 16000 });
    try {
      if (ctx.state === "suspended") await ctx.resume();
      ctxRate = ctx.sampleRate;
      await ctx.audioWorklet.addModule("audio/pcm-worklet.js");
      const buf = ctx.createBuffer(1, floatIn.length, 16000);
      buf.getChannelData(0).set(floatIn);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const node = new AudioWorkletNode(ctx, "svx-pcm-capture");
      node.connect(ctx.destination);
      const batcher = new SvxAudio.PcmBatcher();
      let ended = false, delivering = true;
      log("B", "ciclo " + cycle + ": START realtime ctxRate=" + ctx.sampleRate);
      node.port.onmessage = (ev: MessageEvent) => {
        const m = ev.data;
        if (!m || m.type !== "svx-pcm-frame") return;
        if (workletRate === null) workletRate = m.sampleRate;
        for (const b of batcher.push(m.samples as Float32Array)) {
          if (!delivering) { lateBlocks++; continue; } // llegó tras el flush: evidencia
          pcmBufs.push(b.buffer.slice(0));
          const f32 = pcm16BytesToFloat32(b.buffer);
          blocks++;
          pcmSamples += f32.length; pcmBytes += b.buffer.byteLength;
          feedOne(f32, Math.round(((pcmSamples) / 16000) * 1000));
        }
      };
      src.connect(node);
      const done = new Promise<void>((res) => { src.onended = () => { ended = true; res(); }; });
      src.start();
      await done;
      await new Promise((r) => setTimeout(r, 2000)); // gracia quanta en vuelo (no métrica)
      void ended;
      tailDropped = batcher.pending();
      delivering = false;
      try { node.disconnect(); } catch { /* noop */ }
    } finally {
      try { await ctx.close(); ctxClosed = ctx.state === "closed"; } catch { ctxClosed = false; }
    }
  }

  stream.stop();
  stream.transcribe(); // flush final
  const wallMs = Math.round(performance.now() - tStart);
  let streamClosedOk = true;
  try { stream.close(); } catch { streamClosedOk = false; }

  const nonEmpty = events.filter((e) => e.text && e.text.trim().length > 0 && e.kind !== "error");
  const meaningful = events.find((e) => e.text && isMeaningful(metric, e.text));
  const completed = events.filter((e) => e.kind === "completed");
  const byId = new Map<string, string>();
  for (const e of events) if (e.id) byId.set(e.id, e.text);
  const firstStable = completed.find((e) => byId.get(e.id) === e.text) || null;
  const seen = new Map<string, string>();
  let revisions = 0;
  for (const e of events) {
    if (!e.id || e.kind === "error") continue;
    if ((e.kind === "changed" || e.kind === "updated") && seen.has(e.id) && seen.get(e.id) !== e.text) revisions++;
    seen.set(e.id, e.text);
  }
  // Texto final = última snapshot por id de línea (orden de primera aparición).
  const order: string[] = [];
  const lastText = new Map<string, string>();
  for (const e of events) {
    if (!e.id || e.kind === "error") continue;
    if (!lastText.has(e.id)) order.push(e.id);
    lastText.set(e.id, e.text);
  }
  const finalText = order.map((id) => lastText.get(id)).join(" ");
  const hypToks = toks(metric, finalText);
  // Fidelidad B: Float32 reconstruido vs entrada (solo ruta B).
  let sig: any = null;
  if (route === "B" && pcmBufs.length > 0) {
    const { bytes } = concatPcm16Blocks(pcmBufs);
    const fb = pcm16BytesToFloat32(bytes.buffer as ArrayBuffer);
    const n = Math.min(floatIn.length, fb.length);
    let mx = 0, sm = 0, eA = 0, eB = 0;
    for (let i = 0; i < n; i++) {
      const d = Math.abs(floatIn[i] - fb[i]);
      if (d > mx) mx = d;
      sm += d; eA += floatIn[i] * floatIn[i]; eB += fb[i] * fb[i];
    }
    sig = { maxAbs: +mx.toExponential(3), meanAbs: +(sm / n).toExponential(3), energyRatio: +(eB / (eA || 1)).toFixed(4), hashPCM: (await sha256Hex(bytes)).slice(0, 32) };
  }
  return {
    cycle, wallMs, cumPassMs: Math.round(cumPassMs), maxBacklogMs: Math.round(maxBacklog),
    blocks, pcmSamples, pcmBytes, tailDropped, lateBlocks,
    ctxRate, workletRate, channels,
    firstEventMs: events.length ? events[0].tWallMs : null,
    firstNonEmptyMs: nonEmpty.length ? nonEmpty[0].tWallMs : null,
    firstMeaningfulMs: meaningful ? meaningful.tWallMs : null,
    firstMeaningfulAudioMs: meaningful ? meaningful.audioMsFed : null,
    firstStableMs: firstStable ? firstStable.tWallMs : null,
    firstStableAudioMs: firstStable ? firstStable.audioMsFed : null,
    eventCount: events.length,
    partialCount: events.filter((e) => e.kind === "updated" || e.kind === "changed").length,
    completedLines: completed.length, revisions,
    finalText, finalScore: editRate(refToks, hypToks),
    coverage: refToks.length ? +(lcsTable(refToks, hypToks) / refToks.length).toFixed(3) : null,
    ctxClosed, streamClosedOk, ...(sig ? { signal: sig } : {}),
  } as CycleOut;
}

async function main(): Promise<void> {
  const q = new URLSearchParams(location.search);
  if (q.get("auto") !== "1") return;
  const archName = q.get("arch") || "TinyStreaming";
  const sampleKey = q.get("sample") || "en-30s";
  const route = (q.get("route") || "B") as "A" | "B";
  const cycles = Number(q.get("cycles") || (route === "B" ? 3 : 1));
  const noTps = q.get("notps") === "1";
  const freshTr = q.get("freshTr") === "1"; // FASE-1 cierre: Transcriber nuevo por ciclo
  const quantA = q.get("quantA") === "1"; // FASE-2 cierre: ruta A sobre Float32 redondeado-por-PCM
  const ref = REFS[sampleKey];
  const lang = LANGS[sampleKey];
  const arch = archName === "default" ? undefined : (ModelArch as any)[archName];
  if (!ref || (archName !== "default" && arch === undefined) || !(cycles >= 1)) throw new Error("parámetros inválidos");
  try {
    const dctx = new AudioContext({ sampleRate: 16000 });
    let decoded: Float32Array; let channels = 0;
    try {
      if (dctx.state === "suspended") await dctx.resume();
      const res = await fetch(URLS[sampleKey]);
      if (!res.ok) throw new Error("fetch HTTP " + res.status);
      const ab = await dctx.decodeAudioData(await res.arrayBuffer());
      channels = ab.numberOfChannels;
      decoded = new Float32Array(ab.length);
      for (let c = 0; c < channels; c++) {
        const ch = ab.getChannelData(c);
        for (let i = 0; i < ab.length; i++) decoded[i] += ch[i] / channels;
      }
    } finally {
      try { await dctx.close(); } catch { /* noop */ }
    }
    const pcmBuf = SvxAudio.monoToPcm16Bytes(decoded);
    let floatIn = pcm16BytesToFloat32(new Uint8Array(pcmBuf).slice().buffer as ArrayBuffer);
    const hashIn = await sha256Hex(floatIn);
    const audioMs = Math.round((floatIn.length / 16000) * 1000);
    log("AUDIO", "route=" + route + " samples=" + floatIn.length + " audioMs=" + audioMs + " sha=" + hashIn.slice(0, 16));
    // FASE-2: A1 = misma entrada A pero redondeada por PCM16 (solo ruta A).
    let hashOrig: string | null = null, quantMaxAbs: number | null = null;
    if (route === "A" && quantA) {
      hashOrig = hashIn;
      const rq = pcm16BytesToFloat32(SvxAudio.monoToPcm16Bytes(floatIn));
      let mx = 0;
      for (let i = 0; i < floatIn.length; i++) { const d = Math.abs(floatIn[i] - rq[i]); if (d > mx) mx = d; }
      quantMaxAbs = +mx.toExponential(3);
      floatIn = rq;
      log("AUDIO", "A1 redondeado-por-PCM maxAbs=" + quantMaxAbs + " sha=" + (await sha256Hex(floatIn)).slice(0, 16));
    }

    const loadOpts: any = { language: lang, onProgress: undefined };
    if (arch !== undefined) loadOpts.modelArch = arch;
    if (lang === "ja" && !noTps) loadOpts.options = { max_tokens_per_second: "13.0" };
    const loadOne = async (): Promise<{ tr: any; loadMs: number; bytesTotal: number }> => {
      let bytesTotal = 0;
      loadOpts.onProgress = (_l: number, total: number | undefined) => { if (typeof total === "number") bytesTotal = Math.max(bytesTotal, total); };
      const tL0 = performance.now();
      const tr = await Transcriber.load(loadOpts);
      return { tr, loadMs: Math.round(performance.now() - tL0), bytesTotal };
    };
    const mem0 = (performance as any).memory ? Math.round((performance as any).memory.usedJSHeapSize / 1048576) : null;

    const refToks = toks(ref.metric, ref.text);
    const out: any = {
      backend: "moonshine-wasm", pkg: "0.1.5", arch: archName, lang, sample: sampleKey,
      metric: ref.metric, route, audioMs, hashIn: hashIn.slice(0, 32),
      quantA: route === "A" && quantA ? { hashOrig: (hashOrig || "").slice(0, 32), quantMaxAbs } : null,
      freshTr, modelManifestBytes: 0,
      maxTokensPerSecond: lang === "ja" && !noTps ? "13.0" : null,
      updateIntervalS: DEFAULT_UPDATE_INTERVAL, cycles: [] as any[],
    };
    if (!freshTr) {
      log("LOAD", "arch=" + archName + " lang=" + lang + " (un Transcriber para todos los ciclos)");
      const { tr, loadMs, bytesTotal } = await loadOne();
      log("LOAD", "loaded in " + loadMs + "ms bytes~" + bytesTotal);
      out.loadMs = loadMs; out.modelManifestBytes = bytesTotal;
      for (let c = 1; c <= cycles; c++) {
        log("CYCLE", route + " ciclo " + c + "/" + cycles);
        out.cycles.push(await runCycle(route, c, floatIn, channels, tr, ref.metric, refToks));
      }
      try { tr.close(); } catch { /* noop */ }
    } else {
      log("LOAD", "freshTr=1: un Transcriber NUEVO por ciclo");
      for (let c = 1; c <= cycles; c++) {
        const { tr, loadMs, bytesTotal } = await loadOne();
        log("LOAD", "ciclo " + c + " loaded in " + loadMs + "ms bytes~" + bytesTotal);
        log("CYCLE", route + " ciclo " + c + "/" + cycles);
        const rec = await runCycle(route, c, floatIn, channels, tr, ref.metric, refToks);
        rec.cycleLoadMs = loadMs;
        out.cycles.push(rec);
        try { tr.close(); } catch { /* noop */ }
        out.modelManifestBytes = bytesTotal;
      }
    }
    const mem1 = (performance as any).memory ? Math.round((performance as any).memory.usedJSHeapSize / 1048576) : null;
    out.jsHeapMB = { before: mem0, after: mem1 };
    // Cross entre ciclos (estabilidad inter-ciclo): comparar textos finales.
    if (out.cycles.length > 1) {
      const base = toks(ref.metric, String(out.cycles[0].finalText));
      out.crossCycle = out.cycles.slice(1).map((cy: any, i: number) => ({
        cycle: i + 2, crossEditVsCycle1: editRate(base, toks(ref.metric, String(cy.finalText))),
      }));
    }
    (window as any).__STT_DONE = out;
    document.title = "STT-DONE";
    el("stt-json").textContent = JSON.stringify(out);
    log("DONE", "ciclos=" + out.cycles.length);
  } catch (e: any) {
    const err = { error: String((e && e.message) || e), stack: String((e && e.stack) || "").slice(0, 3000) };
    (window as any).__STT_ERROR = err;
    document.title = "STT-ERROR";
    el("stt-json").textContent = JSON.stringify(err);
    log("ERROR", err.error);
  }
}

void main();
