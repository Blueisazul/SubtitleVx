// PoC-1B-0/1B-1 — descarga reproducible de muestras STT (Node 22, sin deps).
// Destino: samples/ (sin versionar; .gitignore ya excluye audio).
// PoC-1B-0: EN jfk.wav (Xenova docs, nativo). JA japanese-audio.wav (Xenova, nativo).
// PoC-1B-1: TTS Google por chunks (sintético, laboratorio; refs exactas = texto pedido,
//   obra propia en stt-test.ts). 30s = concat de chunks ≤180 cars; 60s = 30s x2 (solo escalabilidad).
// Uso: node scripts/fetch-stt-samples.mjs
import { mkdirSync, existsSync, statSync, createWriteStream, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { finished } from "node:stream/promises";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DIR = join(ROOT, "samples");
const UA = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) SubtitleVx-PoC" };

// Textos de referencia PoC-1B-1 (obra propia; idénticos a SampleRef en src/stt-test.ts).
const TTS_TEXTS = {
  "en-30s": { tl: "en", text: "This is a speech recognition test for SubtitleVx. We are comparing two local models running entirely in the browser. The first model is small and fast. The second model is larger and may be more accurate. Both models listen to English, Japanese, and Korean voices. Our goal is real time subtitles without any server. Thank you for listening to this test recording." },
  "ja-30s": { tl: "ja", text: "これはSubtitleVxの音声認識テストです。ブラウザの中で動く二つのモデルを比べています。一つ目のモデルは小さくて速いです。二つ目のモデルは大きくて正確かもしれません。どちらのモデルも英語と日本語と韓国語を聞き取ります。目標はサーバを使わないリアルタイム字幕です。このテスト音声を聞いてくださりありがとうございます。" },
  "ko-30s": { tl: "ko", text: "이것은 SubtitleVx 음성 인식 테스트입니다. 브라우저에서 실행되는 두 모델을 비교하고 있습니다. 첫 번째 모델은 작고 빠릅니다. 두 번째 모델은 더 크고 정확할 수 있습니다. 두 모델 모두 영어와 일본어, 한국어를 인식합니다. 목표는 서버 없는 실시간 자막입니다. 이 테스트 음성을 들어주셔서 감사합니다." },
  "es-30s": { tl: "es", text: "Esta es una prueba de reconocimiento de voz para SubtitleVx. Estamos comparando dos modelos locales que funcionan en el navegador. El primer modelo es pequeño y rápido. El segundo modelo es más grande y puede ser más preciso. Ambos modelos escuchan voces en inglés, japonés y coreano. Nuestro objetivo son subtítulos en tiempo real sin servidor. Gracias por escuchar esta grabación." },
};
const FILES = {
  "en-jfk.wav": "https://huggingface.co/datasets/Xenova/transformers.js-docs/resolve/main/jfk.wav",
  "ja-native.wav": "https://huggingface.co/datasets/Xenova/transformers.js-docs/resolve/main/japanese-audio.wav",
  "ko-test.mp3":
    "https://translate.google.com/translate_tts?ie=UTF-8&tl=ko&client=tw-ob&q=" +
    encodeURIComponent("이것은 테스트입니다. 음성 인식을 테스트하고 있습니다."),
  "ja-test.mp3":
    "https://translate.google.com/translate_tts?ie=UTF-8&tl=ja&client=tw-ob&q=" +
    encodeURIComponent("これはテストです。音声認識のテストを行っています。"),
};

mkdirSync(DIR, { recursive: true });

function splitChunks(text, max = 180) {
  // Parte por frases (./。/.) sin superar max caracteres por chunk (límite TTS ~200).
  const parts = text.match(/[^.!?。]+[.!?。]+["”"]?\s*/g) || [text];
  const out = [];
  let cur = "";
  for (const p of parts) {
    if ((cur + p).length > max && cur) { out.push(cur.trim()); cur = p; }
    else cur += p;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

async function ttsChunk(tl, q) {
  const url = "https://translate.google.com/translate_tts?ie=UTF-8&tl=" + tl + "&client=tw-ob&q=" + encodeURIComponent(q);
  const res = await fetch(url, { headers: UA });
  if (!res.ok || !res.body) throw new Error("HTTP " + res.status);
  const chunks = [];
  for await (const c of res.body) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks);
}

async function fetchTTS(name, tl, text) {
  const dest = join(DIR, name + ".mp3");
  if (existsSync(dest) && statSync(dest).size > 20000) {
    console.log("SKIP " + name + ".mp3 (" + statSync(dest).size + "B ya existe)");
    return;
  }
  const parts = splitChunks(text);
  console.log(name + ": " + parts.length + " chunks (" + tl + ")");
  const bufs = [];
  for (const [i, p] of parts.entries()) {
    bufs.push(await ttsChunk(tl, p));
    await new Promise((r) => setTimeout(r, 400));
    process.stdout.write("  chunk " + (i + 1) + "/" + parts.length + " ok\n");
  }
  writeFileSync(dest, Buffer.concat(bufs));
  console.log("OK " + name + ".mp3 (" + statSync(dest).size + "B)");
}

let fail = 0;
for (const [name, url] of Object.entries(FILES)) {
  const dest = join(DIR, name);
  if (existsSync(dest) && statSync(dest).size > 10000) {
    console.log("SKIP " + name + " (" + statSync(dest).size + "B ya existe)");
    continue;
  }
  try {
    const res = await fetch(url, { headers: UA });
    if (!res.ok || !res.body) throw new Error("HTTP " + res.status);
    await finished(Readable.fromWeb(res.body).pipe(createWriteStream(dest)));
    console.log("OK " + name + " (" + statSync(dest).size + "B)");
  } catch (e) {
    fail++;
    console.log("FAIL " + name + " " + String((e && e.message) || e));
  }
}
// Muestras largas PoC-1B-1 (refs exactas = texto pedido).
for (const [name, t] of Object.entries(TTS_TEXTS)) {
  try { await fetchTTS(name, t.tl, t.text); }
  catch (e) { fail++; console.log("FAIL " + name + " " + String((e && e.message) || e)); }
}
// 60s escalabilidad: en-30s x2 (concat binario MP3 mismo encoder; ref = ref+ref).
try {
  const a = join(DIR, "en-30s.mp3"), b = join(DIR, "en-60s.mp3");
  if (!(existsSync(b) && statSync(b).size > 40000) && existsSync(a)) {
    writeFileSync(b, Buffer.concat([readFileSync(a), readFileSync(a)]));
    console.log("OK en-60s.mp3 (" + statSync(b).size + "B, 30s x2)");
  } else console.log("SKIP en-60s.mp3");
} catch (e) { fail++; console.log("FAIL en-60s " + String((e && e.message) || e)); }
process.exit(fail === 0 ? 0 : 1);
