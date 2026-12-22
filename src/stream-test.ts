// PoC-1B-3 — runner de ventanas repetidas (pseudo-streaming, NO streaming nativo).
// PoC-1B-4 — añade ?model=tiny|base, ?custom=WxH, métricas (p95, steady-state,
// first/last output, end-to-text por ventana) y JA/KO por CER con tokens de
// carácter. Dedup INTACTO (comparar modelos, no algoritmos). A-D intactos.
import { pipeline, env } from "@huggingface/transformers";
import {
  buildSchedule, normWordsEn, normCharsJaKo, p95, newDedup, dedupAppend, lcsTable,
  omittedRefWords, repeatedBigrams,
} from "./audio/stream-sched.js";

declare const SvxAudio: any;

const MODELS: Record<string, string> = {
  tiny: "onnx-community/whisper-tiny",
  base: "onnx-community/whisper-base",
};
const REFS: Record<string, { text: string; metric: "wer" | "cer" }> = {
  "en-30s": { metric: "wer", text: "This is a speech recognition test for SubtitleVx. We are comparing two local models running entirely in the browser. The first model is small and fast. The second model is larger and may be more accurate. Both models listen to English, Japanese, and Korean voices. Our goal is real time subtitles without any server. Thank you for listening to this test recording." },
  "en-60s": { metric: "wer", text: "This is a speech recognition test for SubtitleVx. We are comparing two local models running entirely in the browser. The first model is small and fast. The second model is larger and may be more accurate. Both models listen to English, Japanese, and Korean voices. Our goal is real time subtitles without any server. Thank you for listening to this test recording. This is a speech recognition test for SubtitleVx. We are comparing two local models running entirely in the browser. The first model is small and fast. The second model is larger and may be more accurate. Both models listen to English, Japanese, and Korean voices. Our goal is real time subtitles without any server. Thank you for listening to this test recording." },
  "ja-30s": { metric: "cer", text: "これはSubtitleVxの音声認識テストです。ブラウザの中で動く二つのモデルを比べています。一つ目のモデルは小さくて速いです。二つ目のモデルは大きくて正確かもしれません。どちらのモデルも英語と日本語と韓国語を聞き取ります。目標はサーバを使わないリアルタイム字幕です。このテスト音声を聞いてくださりありがとうございます。" },
  "ko-30s": { metric: "cer", text: "이것은 SubtitleVx 음성 인식 테스트입니다. 브라우저에서 실행되는 두 모델을 비교하고 있습니다. 첫 번째 모델은 작고 빠릅니다. 두 번째 모델은 더 크고 정확할 수 있습니다. 두 모델 모두 영어와 일본어, 한국어를 인식합니다. 목표는 서버 없는 실시간 자막입니다. 이 테스트 음성을 들어주셔서 감사합니다." },
};
const URLS: Record<string, { url: string; language: string }> = {
  "en-30s": { url: "samples/en-30s.mp3", language: "english" },
  "en-60s": { url: "samples/en-60s.mp3", language: "english" },
  "ja-30s": { url: "samples/ja-30s.mp3", language: "japanese" },
  "ko-30s": { url: "samples/ko-30s.mp3", language: "korean" },
};

function el(id: string): HTMLElement {
  const e = document.getElementById(id);
  if (!e) throw new Error("sin #" + id);
  return e;
}
const T0 = performance.now();
function log(phase: string, msg: string): void {
  el("log").textContent += "[+" + Math.round(performance.now() - T0) + "ms][" + phase + "] " + msg + "\n";
}
function wer(a: string[], b: string[]): number {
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

async function decodeMono16k(url: string): Promise<{ f: Float32Array; durMs: number; channels: number }> {
  const ctx = new AudioContext({ sampleRate: 16000 });
  try {
    if (ctx.state === "suspended") await ctx.resume();
    const res = await fetch(url);
    if (!res.ok) throw new Error("fetch HTTP " + res.status);
    const buf = await ctx.decodeAudioData(await res.arrayBuffer());
    const out = new Float32Array(buf.length);
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const ch = buf.getChannelData(c);
      for (let i = 0; i < buf.length; i++) out[i] += ch[i] / buf.numberOfChannels;
    }
    return { f: out, durMs: Math.round((buf.length / 16000) * 1000), channels: buf.numberOfChannels };
  } finally {
    try { await ctx.close(); } catch { /* noop */ }
  }
}

interface WinRec { index: number; startMs: number; endMs: number; inferMs: number; rtf: number; endToTextMs: number; raw: string; added: string; dropped: number; kind: string }

// tokenize según métrica (EN/ES palabras, JA/KO caracteres); idéntico para ref e hipótesis.
function toks(metric: string, s: string): string[] {
  return metric === "cer" ? normCharsJaKo(s) : normWordsEn(s);
}
function winDims(kind: string): { winMs: number; hopMs: number } {
  const m = /^(\d+)x(\d+)$/.exec(kind);
  if (m) return { winMs: Number(m[1]), hopMs: Number(m[2]) };
  return kind === "D" ? { winMs: 5000, hopMs: 2500 }
    : kind === "C" ? { winMs: 10000, hopMs: 8000 }
    : { winMs: 10000, hopMs: 5000 }; // B (A usa acumulativas; scheduling = fin)
}

async function runStrategyBatch(kind: string, full: Float32Array, durMs: number, language: string, tr: any, refToks: string[], metric: string): Promise<any> {
  const sched = buildSchedule(kind as any, durMs);
  const st = newDedup();
  const wins: WinRec[] = [];
  const infers: number[] = [];
  let totalInfer = 0, totalRawToks = 0, maxInfer = 0;
  const tStrat0 = performance.now();
  for (const w of sched) {
    const a = Math.floor((w.startMs / 1000) * 16000), b = Math.min(full.length, Math.floor((w.endMs / 1000) * 16000));
    const slice = full.slice(a, b);
    document.title = "STT-RUN " + kind + " " + (w.index + 1) + "/" + sched.length;
    const i0 = performance.now();
    const r: any = await tr(slice, { language, task: "transcribe" });
    const inferMs = Math.round(performance.now() - i0);
    const raw = String(r.text);
    const words = toks(metric, raw);
    const d = dedupAppend(st, words);
    totalInfer += inferMs;
    infers.push(inferMs);
    if (inferMs > maxInfer) maxInfer = inferMs;
    totalRawToks += words.length;
    const winLenS = (b - a) / 16000;
    const e2t = w.endMs + inferMs; // fin de ventana + proceso (audio ya disponible en batch)
    wins.push({ index: w.index, startMs: w.startMs, endMs: w.endMs, inferMs, rtf: +(inferMs / 1000 / winLenS).toFixed(3), endToTextMs: e2t, raw: raw.slice(0, 200), added: d.added.join(" ").slice(0, 200), dropped: d.dropped, kind: d.kind });
    log(kind, "win" + w.index + " [" + w.startMs + "-" + w.endMs + "] infer=" + inferMs + "ms e2t=" + e2t + "ms " + d.kind + " +" + d.added.length + "t");
  }
  const wallStratMs = Math.round(performance.now() - tStrat0);
  const emitted = st.emitted;
  const lcs = lcsTable(refToks, emitted);
  const { winMs, hopMs } = winDims(kind);
  const steady = infers.slice(1);
  const e2ts = wins.map((w) => w.endToTextMs);
  return {
    kind, windows: sched.length, windowMs: winMs, hopMs, audioMs: durMs, metric,
    totalInferMs: totalInfer,
    rtfGlobal: +(totalInfer / durMs).toFixed(3),
    avgInferMs: Math.round(totalInfer / sched.length), maxInferMs: maxInfer,
    p95InferMs: p95(infers),
    firstInferMs: infers[0], steadyAvgInferMs: steady.length ? Math.round(steady.reduce((x, y) => x + y, 0) / steady.length) : null,
    steadyRtf: steady.length ? +((steady.reduce((x, y) => x + y, 0) / steady.length) / winMs).toFixed(3) : null,
    schedulingMs: kind === "A" ? sched[sched.length - 1].endMs : hopMs,
    endToTextWorstMs: winMs + maxInfer,
    endToTextTypicalMs: Math.round(winMs / 2 + totalInfer / sched.length),
    endToTextAvgMs: Math.round(e2ts.reduce((x, y) => x + y, 0) / e2ts.length),
    endToTextMaxMs: Math.max(...e2ts),
    firstOutputMs: wins[0].endToTextMs, lastOutputWallMs: wallStratMs,
    totalRawToks, emittedToks: emitted.length, discardedToks: st.discarded,
    revisions: st.revisions, freshStarts: st.fresh,
    finalText: emitted.join(metric === "cer" ? "" : " "),
    finalScore: wer(refToks, emitted), // WER o CER según tokens (misma fórmula)
    coverage: +(lcs / refToks.length).toFixed(3),
    omitted: omittedRefWords(refToks, emitted),
    repeatedBigrams: repeatedBigrams(emitted),
    perWindow: wins,
  };
}

// §10 (1B-3; en 1B-4 no se usa: batch sin timers es inmune al throttling).
async function runProgressive(kind: string, full: Float32Array, durMs: number, language: string, tr: any, refToks: string[], metric: string): Promise<any> {
  const sched = buildSchedule(kind as any, durMs);
  const batcher = new SvxAudio.PcmBatcher();
  let accum: Float32Array = new Float32Array(0);
  let feedingDone = false;
  const tFeed0 = performance.now();
  const grow = (acc: Float32Array, more: Float32Array): Float32Array => {
    const o = new Float32Array(acc.length + more.length);
    o.set(acc, 0); o.set(more, acc.length);
    return o;
  };
  // Feeder independiente del scheduler (no bloquea inferencias). Cualquier
  // excepción se registra en feedError para fallar rápido en vez de colgar.
  let feedError: string | null = null;
  (async () => {
    try {
      for (let off = 0; off < full.length; off += 128) {
        const q = full.slice(off, off + 128);
        for (const blk of batcher.push(q)) {
          const v = new Int16Array(blk.buffer);
          const f = new Float32Array(v.length);
          for (let i = 0; i < v.length; i++) f[i] = v[i] / 32768;
          accum = grow(accum, f);
        }
        await new Promise((r) => setTimeout(r, 8)); // 128 samples @16kHz en tiempo real
      }
    } catch (e: any) {
      feedError = String((e && e.message) || e);
    }
    feedingDone = true;
  })();
  const st = newDedup();
  const wins: WinRec[] = [];
  let totalInfer = 0, totalRawWords = 0, maxBacklog = 0;
  const waitFor = async (needSamples: number): Promise<void> => {
    while (!feedingDone && accum.length < needSamples) {
      if (feedError) throw new Error("feeder: " + feedError);
      await new Promise((r) => setTimeout(r, 50));
    }
    if (feedError && accum.length < needSamples) throw new Error("feeder: " + feedError);
  };
  for (const w of sched) {
    const need = Math.min(full.length, Math.floor((w.endMs / 1000) * 16000));
    document.title = "STT-RUN PROG-" + kind + " " + (w.index + 1) + "/" + sched.length;
    await waitFor(need);
    const backlogMs = Math.round(((accum.length - need) / 16000) * 1000);
    if (backlogMs > maxBacklog) maxBacklog = backlogMs;
    const a = Math.floor((w.startMs / 1000) * 16000);
    const slice = accum.slice(a, need);
    const i0 = performance.now();
    const r: any = await tr(slice, { language, task: "transcribe" });
    const inferMs = Math.round(performance.now() - i0);
    const words = toks(metric, String(r.text));
    const d = dedupAppend(st, words);
    totalInfer += inferMs;
    totalRawWords += words.length;
    wins.push({ index: w.index, startMs: w.startMs, endMs: w.endMs, inferMs, rtf: 0, endToTextMs: 0, raw: String(r.text).slice(0, 200), added: d.added.join(" ").slice(0, 200), dropped: d.dropped, kind: d.kind });
    log("PROG-" + kind, "win" + w.index + " backlog=" + backlogMs + "ms infer=" + inferMs + "ms");
  }
  while (!feedingDone) await new Promise((r) => setTimeout(r, 50));
  const wallMs = Math.round(performance.now() - tFeed0);
  const emitted = st.emitted;
  const lcs = lcsTable(refToks, emitted);
  return {
    kind: "PROG-" + kind, windows: sched.length, wallMs, audioMs: durMs, metric, totalInferMs: totalInfer,
    maxBacklogMs: maxBacklog, backlogOk: maxBacklog < 2000,
    totalRawWords, emittedWords: emitted.length, discardedWords: st.discarded,
    revisions: st.revisions, freshStarts: st.fresh,
    finalText: emitted.join(metric === "cer" ? "" : " "),
    finalWER: wer(refToks, emitted),
    coverage: +(lcs / refToks.length).toFixed(3),
    omitted: omittedRefWords(refToks, emitted),
    repeatedBigrams: repeatedBigrams(emitted),
    perWindow: wins,
  };
}

async function main(): Promise<void> {
  const q = new URLSearchParams(location.search);
  if (q.get("auto") !== "1") return;
  const sampleKey = q.get("sample") || "en-30s";
  const modelKey = q.get("model") || "base";
  const MODEL = MODELS[modelKey] || MODELS.base;
  const strategies = (q.get("strategies") || "A,B,C,D").split(",").map((s) => s.trim()).filter(Boolean);
  const prog = (q.get("progressive") || "").trim();
  const meta = URLS[sampleKey];
  const ref = REFS[sampleKey];
  if (!meta || !ref) throw new Error("muestra desconocida");
  try {
    const t0 = performance.now();
    log("LOAD", MODEL + " webgpu/fp32");
    const tr: any = await pipeline("automatic-speech-recognition", MODEL, { device: "webgpu" as any, dtype: "fp32" as any });
    const loadMs = Math.round(performance.now() - t0);
    log("LOAD", "loaded in " + loadMs + "ms");
    const { f, durMs, channels } = await decodeMono16k(meta.url);
    log("DECODE", meta.url + " " + durMs + "ms ch=" + channels + " samples=" + f.length);
    const refToks = toks(ref.metric, ref.text);
    const out: any = { model: MODEL, modelKey, device: "webgpu", dtype: "fp32", transformers: env.version, sample: sampleKey, metric: ref.metric, audioMs: durMs, refToks: refToks.length, loadMs, strategies: [] };
    for (const k of strategies) {
      log("RUN", "estrategia " + k + " batch [" + modelKey + "]");
      out.strategies.push(await runStrategyBatch(k, f, durMs, meta.language, tr, refToks, ref.metric));
    }
    if (prog) {
      log("RUN", "progresivo " + prog + " (batcher real, llegada 8ms/quantum)");
      out.strategies.push(await runProgressive(prog, f, durMs, meta.language, tr, refToks, ref.metric));
    }
    (window as any).__STT_DONE = out;
    document.title = "STT-DONE";
    el("stt-json").textContent = JSON.stringify(out);
    log("DONE", "estrategias=" + out.strategies.length);
  } catch (e: any) {
    const err = { error: String((e && e.message) || e), stack: String((e && e.stack) || "").slice(0, 2000) };
    (window as any).__STT_ERROR = err;
    document.title = "STT-ERROR";
    log("ERROR", err.error);
  }
}

void main();
