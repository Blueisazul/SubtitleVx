// SubtitleVx PoC-1B-0/1B-1 — STT local aislado (página de test, módulo ES).
// Sin chrome.*, sin tabCapture, sin offscreen, sin UI de producto: corre igual
// como página de extensión (chrome-extension://) que servida por http.
// Uso manual: elegir device + RUN. Uso headless: ?auto=1&device=webgpu&model=tiny&samples=en,ja,ko
import { pipeline, env } from "@huggingface/transformers";

const MODELS: Record<string, string> = {
  tiny: "onnx-community/whisper-tiny",
  base: "onnx-community/whisper-base",
};
// Refs exactas PoC-1B-1 (obra propia salvo JFK, discurso público). metric: wer (EN/ES con
// espacios) o cer (JA/KO sin segmentación por palabras). ja-short no tiene ref conocida.
const REFS: Record<string, { text: string; metric: "wer" | "cer" }> = {
  en: { metric: "wer", text: "And so my fellow Americans ask not what your country can do for you, ask what you can do for your country." },
  ko: { metric: "cer", text: "이것은 테스트입니다. 음성 인식을 테스트하고 있습니다." },
  "en-30s": { metric: "wer", text: "This is a speech recognition test for SubtitleVx. We are comparing two local models running entirely in the browser. The first model is small and fast. The second model is larger and may be more accurate. Both models listen to English, Japanese, and Korean voices. Our goal is real time subtitles without any server. Thank you for listening to this test recording." },
  "ja-30s": { metric: "cer", text: "これはSubtitleVxの音声認識テストです。ブラウザの中で動く二つのモデルを比べています。一つ目のモデルは小さくて速いです。二つ目のモデルは大きくて正確かもしれません。どちらのモデルも英語と日本語と韓国語を聞き取ります。目標はサーバを使わないリアルタイム字幕です。このテスト音声を聞いてくださりありがとうございます。" },
  "ko-30s": { metric: "cer", text: "이것은 SubtitleVx 음성 인식 테스트입니다. 브라우저에서 실행되는 두 모델을 비교하고 있습니다. 첫 번째 모델은 작고 빠릅니다. 두 번째 모델은 더 크고 정확할 수 있습니다. 두 모델 모두 영어와 일본어, 한국어를 인식합니다. 목표는 서버 없는 실시간 자막입니다. 이 테스트 음성을 들어주셔서 감사합니다." },
  "es-30s": { metric: "wer", text: "Esta es una prueba de reconocimiento de voz para SubtitleVx. Estamos comparando dos modelos locales que funcionan en el navegador. El primer modelo es pequeño y rápido. El segundo modelo es más grande y puede ser más preciso. Ambos modelos escuchan voces en inglés, japonés y coreano. Nuestro objetivo son subtítulos en tiempo real sin servidor. Gracias por escuchar esta grabación." },
  "en-60s": { metric: "wer", text: "This is a speech recognition test for SubtitleVx. We are comparing two local models running entirely in the browser. The first model is small and fast. The second model is larger and may be more accurate. Both models listen to English, Japanese, and Korean voices. Our goal is real time subtitles without any server. Thank you for listening to this test recording. This is a speech recognition test for SubtitleVx. We are comparing two local models running entirely in the browser. The first model is small and fast. The second model is larger and may be more accurate. Both models listen to English, Japanese, and Korean voices. Our goal is real time subtitles without any server. Thank you for listening to this test recording." },
};
interface SampleDef { url: string; language: string; label: string }
const SAMPLES: Record<string, SampleDef> = {
  en: { url: "samples/en-jfk.wav", language: "english", label: "EN jfk nativo ~11s" },
  ja: { url: "samples/ja-native.wav", language: "japanese", label: "JA nativo ~7s (sin ref)" },
  ko: { url: "samples/ko-test.mp3", language: "korean", label: "KO tts corto ~5s" },
  "en-30s": { url: "samples/en-30s.mp3", language: "english", label: "EN tts ~30s" },
  "ja-30s": { url: "samples/ja-30s.mp3", language: "japanese", label: "JA tts ~30s" },
  "ko-30s": { url: "samples/ko-30s.mp3", language: "korean", label: "KO tts ~30s" },
  "es-30s": { url: "samples/es-30s.mp3", language: "spanish", label: "ES tts ~30s (control)" },
  "en-60s": { url: "samples/en-60s.mp3", language: "english", label: "EN tts 30s x2 (escalabilidad)" },
};

function el(id: string): HTMLElement {
  const e = document.getElementById(id);
  if (!e) throw new Error("sin #" + id);
  return e;
}
function log(msg: string): void {
  el("log").textContent += msg + "\n";
  console.log("[STT-POC] " + msg);
}
function memMB(): string | null {
  try {
    const m = (performance as any).memory;
    if (m && typeof m.usedJSHeapSize === "number") return Math.round(m.usedJSHeapSize / 1048576) + "MB";
  } catch { /* no disponible */ }
  return null;
}

async function audioDurationSec(url: string): Promise<number> {
  const res = await fetch(url);
  if (!res.ok) throw new Error("fetch audio HTTP " + res.status);
  const buf = await res.arrayBuffer();
  const AC = window.AudioContext || (window as any).webkitAudioContext;
  const ac = new AC();
  try {
    return (await ac.decodeAudioData(buf)).duration;
  } finally {
    try { await ac.close(); } catch { /* noop */ }
  }
}

// Normalización documentada PoC-1B-1:
// - wer (EN/ES): minúsculas, sin diacríticos (NFD), sin puntuación, espacios colapsados.
// - cer (JA/KO): sin puntuación ni espacios (conserva ー・ como carácter), sin case.
// Métrica: Levenshtein / N tokens de referencia.
function normWer(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9ñü\s]/g, " ").replace(/\s+/g, " ").trim();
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
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ref[i - 1] === hyp[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n] / m;
}
function scoreSample(key: string, hypText: string): { metric: string; score: number | null; ref: string | null } {
  const r = REFS[key];
  if (!r) return { metric: "none", score: null, ref: null };
  if (r.metric === "wer") {
    const rt = normWer(r.text).split(" ").filter(Boolean);
    const ht = normWer(hypText).split(" ").filter(Boolean);
    return { metric: "wer", score: +editRate(rt, ht).toFixed(3), ref: r.text };
  }
  const rc = [...normCer(r.text)], hc = [...normCer(hypText)];
  return { metric: "cer", score: +editRate(rc, hc).toFixed(3), ref: r.text };
}

async function runAll(device: string, keys: string[], dtypeOverride?: string | null, modelKey = "tiny"): Promise<any> {
  // Default según docs: fp32 para WebGPU, q8 para WASM. dtype sobreescribible vía ?dtype=.
  const dtype = dtypeOverride || (device === "webgpu" ? "fp32" : "q8");
  const MODEL = MODELS[modelKey] || MODELS.tiny;
  const out: any = {
    model: MODEL, modelKey, device, dtype, transformers: env.version,
    webgpuPresent: !!((navigator as any).gpu),
    crossOriginIsolated: (window as any).crossOriginIsolated === true,
  };
  const t0 = performance.now();
  log("loading " + MODEL + " device=" + device + " dtype=" + dtype);
  const transcriber: any = await pipeline("automatic-speech-recognition", MODEL, {
    device: device as any, dtype: dtype as any,
  });
  out.loadMs = Math.round(performance.now() - t0);
  log("loaded in " + out.loadMs + "ms");
  out.samples = [];
  let first = true;
  for (const k of keys) {
    const s = SAMPLES[k];
    if (!s) throw new Error("muestra desconocida: " + k);
    const dur = await audioDurationSec(s.url);
    const i0 = performance.now();
    const r: any = await transcriber(s.url, { language: s.language, task: "transcribe" });
    const iMs = performance.now() - i0;
    const sc = scoreSample(k, String(r.text));
    const rec = {
      key: k, label: s.label, language: s.language,
      durationS: +dur.toFixed(2), inferMs: Math.round(iMs),
      rtf: +(iMs / 1000 / dur).toFixed(3),
      text: String(r.text), firstInference: first,
      metric: sc.metric, score: sc.score,
    };
    if (first) { out.firstInferenceMs = Math.round(iMs); first = false; }
    out.samples.push(rec);
    log(k + " dur=" + rec.durationS + "s infer=" + rec.inferMs + "ms rtf=" + rec.rtf +
      " " + sc.metric + "=" + sc.score + " text=" + rec.text.slice(0, 120));
  }
  const mem = memMB();
  if (mem) out.jsHeap = mem;
  return out;
}

function renderTable(results: any): void {
  const t = el("results") as HTMLTableElement;
  let html = "<tr><th>muestra</th><th>dur(s)</th><th>infer(ms)</th><th>RTF</th><th>wer/cer</th><th>texto</th></tr>";
  for (const s of results.samples || []) {
    html += "<tr><td>" + s.key + "</td><td>" + s.durationS + "</td><td>" + s.inferMs + "</td><td>" + s.rtf + "</td><td>" + s.metric + "=" + s.score + "</td><td>" + (s.text || "").slice(0, 120) + "</td></tr>";
  }
  t.innerHTML = html;
  el("stt-json").textContent = JSON.stringify(results, null, 1);
}

async function main(): Promise<void> {
  const q = new URLSearchParams(location.search);
  if (q.get("auto") === "1") {
    const device = q.get("device") || "webgpu";
    const dtypeQ = q.get("dtype") || null;
    const modelKey = q.get("model") || "tiny";
    const keys = (q.get("samples") || "en,ja,ko").split(",").map((s) => s.trim()).filter(Boolean);
    try {
      const results = await runAll(device, keys, dtypeQ, modelKey);
      renderTable(results);
      document.title = "STT-DONE";
      (window as any).__STT_DONE = results;
    } catch (e: any) {
      const err = { error: String((e && e.message) || e), stack: String((e && e.stack) || "").slice(0, 2000) };
      el("stt-json").textContent = JSON.stringify(err);
      document.title = "STT-ERROR";
      (window as any).__STT_ERROR = err;
      log("ERROR " + err.error);
    }
    return;
  }
  el("run").addEventListener("click", async () => {
    const device = (el("device") as HTMLSelectElement).value;
    const modelKey = (el("model") as HTMLSelectElement).value;
    try {
      renderTable(await runAll(device, ["en", "ja", "ko"], null, modelKey));
    } catch (e: any) {
      log("ERROR " + String((e && e.message) || e));
    }
  });
  el("file").addEventListener("change", async () => {
    const input = el("file") as HTMLInputElement;
    const f = input.files && input.files[0];
    if (!f) return;
    const device = (el("device") as HTMLSelectElement).value;
    const modelKey = (el("model") as HTMLSelectElement).value;
    const MODEL = MODELS[modelKey] || MODELS.tiny;
    const dtype = device === "webgpu" ? "fp32" : "q8";
    const transcriber: any = await pipeline("automatic-speech-recognition", MODEL, { device: device as any, dtype: dtype as any });
    const url = URL.createObjectURL(f);
    const dur = await audioDurationSec(url);
    const i0 = performance.now();
    const r: any = await transcriber(url, { task: "transcribe" });
    log("file dur=" + dur.toFixed(2) + "s infer=" + Math.round(performance.now() - i0) + "ms text=" + String(r.text).slice(0, 200));
  });
}

void main();
