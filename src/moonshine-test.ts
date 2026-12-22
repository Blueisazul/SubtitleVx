// PoC-1B-5 — Moonshine streaming REAL (aislado, sin tabCapture/offscreen/popup).
//
// Ciclo oficial: Transcriber.load({language, modelArch}) -> createStream() ->
// stream.start() -> addAudio(chunk, 16000) + stream.transcribe() por chunk ->
// eventos onLineStarted/Updated/TextChanged/Completed -> stream.stop() (flush).
// Sin timers: alimentación síncrona; tiempo-audio aritmético, wall con
// performance.now(). Sin ventanas Whisper (eso invalidaría el PoC).
import {
  Transcriber, ModelArch, DEFAULT_UPDATE_INTERVAL,
} from "@moonshine-ai/moonshine-wasm";
import type {
  LineStarted, LineUpdated, LineTextChanged, LineCompleted, TranscriptErrorEvent,
} from "@moonshine-ai/moonshine-wasm";
import { pcm16BytesToFloat32 } from "./audio/pcm-decode.js";
import {
  normWordsEn, normCharsJaKo, lcsTable, omittedRefWords,
} from "./audio/stream-sched.js";

declare const SvxAudio: any;

const REFS: Record<string, { text: string; metric: "wer" | "cer"; lang: string }> = {
  "en-30s": { metric: "wer", lang: "english", text: "This is a speech recognition test for SubtitleVx. We are comparing two local models running entirely in the browser. The first model is small and fast. The second model is larger and may be more accurate. Both models listen to English, Japanese, and Korean voices. Our goal is real time subtitles without any server. Thank you for listening to this test recording." },
  "en-60s": { metric: "wer", lang: "english", text: "This is a speech recognition test for SubtitleVx. We are comparing two local models running entirely in the browser. The first model is small and fast. The second model is larger and may be more accurate. Both models listen to English, Japanese, and Korean voices. Our goal is real time subtitles without any server. Thank you for listening to this test recording. This is a speech recognition test for SubtitleVx. We are comparing two local models running entirely in the browser. The first model is small and fast. The second model is larger and may be more accurate. Both models listen to English, Japanese, and Korean voices. Our goal is real time subtitles without any server. Thank you for listening to this test recording." },
  "ja-30s": { metric: "cer", lang: "japanese", text: "これはSubtitleVxの音声認識テストです。ブラウザの中で動く二つのモデルを比べています。一つ目のモデルは小さくて速いです。二つ目のモデルは大きくて正確かもしれません。どちらのモデルも英語と日本語と韓国語を聞き取ります。目標はサーバを使わないリアルタイム字幕です。このテスト音声を聞いてくださりありがとうございます。" },
};
const URLS: Record<string, string> = {
  "en-30s": "samples/en-30s.mp3",
  "en-60s": "samples/en-60s.mp3",
  "ja-30s": "samples/ja-30s.mp3",
};
const LANGS: Record<string, string> = { "en-30s": "en", "en-60s": "en", "ja-30s": "ja" };

// Definiciones PREVIAS (§12, no adaptadas a posteriori):
// - meaningful: primer evento no vacío con >=2 tokens (EN) o >=4 caracteres (JA).
// - stable: primer texto de línea completada por Moonshine (onLineCompleted) +
//   métrica independiente: primera línea cuyo texto final ya no cambia después.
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

async function main(): Promise<void> {
  const q = new URLSearchParams(location.search);
  if (q.get("auto") !== "1") return;
  const archName = q.get("arch") || "TinyStreaming"; // o "default" = catálogo por idioma
  const sampleKey = q.get("sample") || "en-30s";
  const chunkMs = Number(q.get("chunkMs") || 100);
  const noTps = q.get("notps") === "1"; // diagnóstico: omitir max_tokens_per_second
  const ref = REFS[sampleKey];
  const lang = q.get("lang") || LANGS[sampleKey];
  const arch = archName === "default" ? undefined : (ModelArch as any)[archName];
  if (!ref || (archName !== "default" && arch === undefined) || !(chunkMs > 0)) throw new Error("parámetros inválidos");
  try {
    // 1. WAV -> Float32 16k mono -> PCM16 (SvxAudio 1B-2) -> Float32 (medido, con hash).
    const dctx = new AudioContext({ sampleRate: 16000 });
    let decoded: Float32Array;
    try {
      if (dctx.state === "suspended") await dctx.resume();
      const res = await fetch(URLS[sampleKey]);
      if (!res.ok) throw new Error("fetch HTTP " + res.status);
      const ab = await dctx.decodeAudioData(await res.arrayBuffer());
      decoded = new Float32Array(ab.length);
      for (let c = 0; c < ab.numberOfChannels; c++) {
        const ch = ab.getChannelData(c);
        for (let i = 0; i < ab.length; i++) decoded[i] += ch[i] / ab.numberOfChannels;
      }
    } finally {
      try { await dctx.close(); } catch { /* noop */ }
    }
    const tConv0 = performance.now();
    const pcmBuf = SvxAudio.monoToPcm16Bytes(decoded);
    const floatIn = pcm16BytesToFloat32(new Uint8Array(pcmBuf).slice().buffer as ArrayBuffer);
    const convMs = Math.round((performance.now() - tConv0) * 100) / 100;
    const hashIn = await sha256Hex(floatIn);
    const audioMs = Math.round((floatIn.length / 16000) * 1000);
    log("AUDIO", "samples=" + floatIn.length + " audioMs=" + audioMs + " convMs=" + convMs + " sha=" + hashIn.slice(0, 16));

    // 2. Carga (CDN Moonshine, Cache API; bytes vía onProgress).
    const loadOpts: any = { language: lang, onProgress: undefined };
    if (arch !== undefined) loadOpts.modelArch = arch;
    if (lang === "ja" && !noTps) loadOpts.options = { max_tokens_per_second: "13.0" }; // condición 1B-5 §10
    let bytesTotal = 0;
    let lastProgFile = "";
    loadOpts.onProgress = (_loaded: number, total: number | undefined, _file: string) => {
      if (typeof total === "number") bytesTotal = Math.max(bytesTotal, total);
      lastProgFile = String(_file);
    };
    const tL0 = performance.now();
    log("LOAD", "arch=" + archName + " lang=" + lang + (loadOpts.options ? " max_tokens_per_second=13.0" : " tps=default"));
    let tr: any;
    try {
      tr = await Transcriber.load(loadOpts);
    } catch (eL: any) {
      throw new Error("load-phase after=" + lastProgFile + " err=" + String((eL && eL.message) || eL) + " name=" + String(eL && (eL as Error).name) + " code=" + String(eL && (eL as any).code));
    }
    const loadMs = Math.round(performance.now() - tL0);
    log("LOAD", "loaded in " + loadMs + "ms manifestBytes~" + bytesTotal);
    const mem0 = (performance as any).memory ? Math.round((performance as any).memory.usedJSHeapSize / 1048576) : null;

    // 3. Streaming real.
    const stream = tr.createStream(); // updateInterval default oficial
    const events: any[] = [];
    const passes: any[] = [];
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
    const chunkSamples = Math.floor((chunkMs / 1000) * 16000);
    let cumPassMs = 0, maxBacklog = 0;
    for (let off = 0; off < floatIn.length; off += chunkSamples) {
      const chunk = floatIn.slice(off, off + chunkSamples);
      stream.addAudio(chunk, 16000);
      fedMs = Math.round(((off + chunk.length) / 16000) * 1000);
      const p0 = performance.now();
      const snap: any = stream.transcribe();
      const passMs = performance.now() - p0;
      cumPassMs += passMs;
      const backlog = Math.max(0, cumPassMs - fedMs); // motor más lento que el audio
      if (backlog > maxBacklog) maxBacklog = backlog;
      passes.push({ i: passes.length, audioMsFed: fedMs, passMs: +passMs.toFixed(2), cumPassMs: +cumPassMs.toFixed(1), backlogMs: +backlog.toFixed(1), lines: (snap.lines || []).map((l: any) => ({ id: String(l.id), text: String(l.text).slice(0, 120), complete: !!l.isComplete })) });
    }
    stream.stop();
    const snapFinal: any = stream.transcribe();
    const wallMs = Math.round(performance.now() - tStart);
    const mem1 = (performance as any).memory ? Math.round((performance as any).memory.usedJSHeapSize / 1048576) : null;
    log("STREAM", "chunks=" + passes.length + " wall=" + wallMs + "ms audio=" + audioMs + "ms cumPass=" + Math.round(cumPassMs) + "ms maxBacklog=" + Math.round(maxBacklog) + "ms events=" + events.length);

    // 4. Métricas de latencia/estabilidad/calidad.
    const nonEmpty = events.filter((e) => e.text && e.text.trim().length > 0 && e.kind !== "error");
    const meaningful = events.find((e) => e.text && isMeaningful(ref.metric, e.text));
    const completed = events.filter((e) => e.kind === "completed");
    // Estabilidad independiente: primera línea completada cuyo texto == texto final de ese id.
    const byId = new Map<string, string>();
    for (const e of events) if (e.id) byId.set(e.id, e.text);
    const firstStable = completed.find((e) => byId.get(e.id) === e.text) || null;
    const finals = (snapFinal.lines || []).map((l: any) => String(l.text));
    const finalText = finals.join(" ");
    const refToks = toks(ref.metric, ref.text);
    const hypToks = toks(ref.metric, finalText);
    const intervals: number[] = [];
    for (let i = 1; i < events.length; i++) intervals.push(events[i].tWallMs - events[i - 1].tWallMs);
    const srt = [...intervals].sort((a, b) => a - b);
    // Revisiones: eventos changed/updated sobre un id ya visto con texto distinto.
    const seen = new Map<string, string>();
    let revisions = 0;
    for (const e of events) {
      if (!e.id || e.kind === "error") continue;
      if ((e.kind === "changed" || e.kind === "updated") && seen.has(e.id) && seen.get(e.id) !== e.text) revisions++;
      seen.set(e.id, e.text);
    }
    const out: any = {
      backend: "moonshine-wasm", pkg: "0.1.5", arch: archName, lang, sample: sampleKey,
      metric: ref.metric, chunkMs, updateIntervalS: DEFAULT_UPDATE_INTERVAL,
      audioMs, hashIn: hashIn.slice(0, 32), convMs,
      loadMs, modelManifestBytes: bytesTotal, jsHeapMB: { before: mem0, after: mem1 },
      maxTokensPerSecond: lang === "ja" ? "13.0" : null,
      wallMs, cumPassMs: Math.round(cumPassMs), maxBacklogMs: Math.round(maxBacklog),
      firstEventMs: events.length ? events[0].tWallMs : null,
      firstNonEmptyMs: nonEmpty.length ? nonEmpty[0].tWallMs : null,
      firstMeaningfulMs: meaningful ? meaningful.tWallMs : null,
      firstStableMs: firstStable ? firstStable.tWallMs : null,
      finalAtMs: wallMs,
      eventCount: events.length,
      partialCount: events.filter((e) => e.kind === "updated" || e.kind === "changed").length,
      completedLines: completed.length,
      revisions,
      updateCadenceAvgMs: intervals.length ? +(intervals.reduce((a, b) => a + b, 0) / intervals.length).toFixed(1) : null,
      updateP95Ms: srt.length ? srt[Math.min(srt.length - 1, Math.ceil(0.95 * srt.length) - 1)] : null,
      updateMaxMs: srt.length ? srt[srt.length - 1] : null,
      finalText,
      finalScore: editRate(refToks, hypToks),
      coverage: refToks.length ? +(lcsTable(refToks, hypToks) / refToks.length).toFixed(3) : null,
      omitted: omittedRefWords(refToks, hypToks).slice(0, 40),
      omittedCount: omittedRefWords(refToks, hypToks).length,
      events: events.slice(0, 400),
      passes: passes.map((p) => ({ ...p, lines: p.lines.slice(0, 6) })),
    };
    (window as any).__STT_DONE = out;
    document.title = "STT-DONE";
    el("stt-json").textContent = JSON.stringify(out);
    try { stream.close(); } catch { /* noop */ }
    try { tr.close(); } catch { /* noop */ }
    log("DONE", "score=" + out.finalScore + " cov=" + out.coverage);
  } catch (e: any) {
    const err = { error: String((e && e.message) || e), stack: String((e && e.stack) || "").slice(0, 3000) };
    (window as any).__STT_ERROR = err;
    document.title = "STT-ERROR";
    el("stt-json").textContent = JSON.stringify(err);
    log("ERROR", err.error);
  }
}

void main();
