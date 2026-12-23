// SubtitleVx-dev — Etapa 3B: Benchmark 100% offline de Moonshine TinyStreaming EN
// usando TranscriberFromFiles + StreamingResampler + fixture en-jfk.wav (Dominio Público).
// Cero llamadas de red durante la carga o inferencia.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Transcriber } from "../../dist/vendor/moonshine/index.js";
import { loadLocalMoonshineTranscriber } from "../../dist/asr/local-moonshine-loader.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const MODEL_DIR = path.join(ROOT, "vendor", "models", "moonshine-tiny-streaming-en");
const SAMPLES_DIR = path.join(ROOT, "samples");
const RESULTS_DIR = path.join(ROOT, "tools", "asr", "results");
fs.mkdirSync(RESULTS_DIR, { recursive: true });

// Cargar SvxAudio (StreamingResampler + Float32Batcher) desde dist/audio/pcm16.js
const pcm16Code = fs.readFileSync(path.join(ROOT, "dist", "audio", "pcm16.js"), "utf8");
const sandbox = {};
vm.runInNewContext(pcm16Code, sandbox);
const { StreamingResampler, Float32Batcher } = sandbox.SvxAudio;

function parseWav(buf) {
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("Archivo no es WAV RIFF/WAVE");
  }
  let off = 12;
  let sampleRate = 16000, channels = 1, bitsPerSample = 16;
  let dataStart = -1, dataLen = 0;
  while (off + 8 <= buf.length) {
    const id = buf.toString("ascii", off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === "fmt ") {
      channels = buf.readUInt16LE(off + 10);
      sampleRate = buf.readUInt32LE(off + 12);
      bitsPerSample = buf.readUInt16LE(off + 22);
    } else if (id === "data") {
      dataStart = off + 8;
      dataLen = size;
      break;
    }
    off += 8 + size + (size % 2);
  }
  if (dataStart < 0 || bitsPerSample !== 16) {
    throw new Error(`WAV no soportado (bits=${bitsPerSample})`);
  }
  const totalFrames = Math.floor(dataLen / (channels * 2));
  const mono = new Float32Array(totalFrames);
  for (let i = 0; i < totalFrames; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) {
      const s = buf.readInt16LE(dataStart + (i * channels + c) * 2);
      sum += s / 32768;
    }
    mono[i] = sum / channels;
  }
  return { sampleRate, channels, totalFrames, durationSec: totalFrames / sampleRate, mono };
}

function normWords(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9'\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function computeWer(refText, hypText) {
  const ref = normWords(refText);
  const hyp = normWords(hypText);
  const m = ref.length, n = hyp.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = ref[i - 1] === hyp[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return {
    wer: m > 0 ? Number((dp[m][n] / m).toFixed(4)) : 0,
    edits: dp[m][n],
    refWords: m,
    hypWords: n,
  };
}

const memStart = process.memoryUsage();
const manifest = JSON.parse(fs.readFileSync(path.join(MODEL_DIR, "manifest.sha256.json"), "utf8"));
const diskReader = {
  async readBytes(name) {
    const p = path.join(MODEL_DIR, name);
    return fs.existsSync(p) ? new Uint8Array(fs.readFileSync(p)) : null;
  },
};

const tLoad0 = performance.now();
const loaded = await loadLocalMoonshineTranscriber({
  manifest,
  reader: diskReader,
  transcriberLoader: Transcriber,
  sha256Hex: async (u8) => createHash("sha256").update(u8).digest("hex"),
});
const loadMs = Math.round(performance.now() - tLoad0);
const tr = loaded.transcriber;

const samplesManifest = JSON.parse(fs.readFileSync(path.join(SAMPLES_DIR, "MANIFEST.json"), "utf8"));
const results = [];

for (const fx of samplesManifest.fixtures) {
  const wav = parseWav(fs.readFileSync(path.join(SAMPLES_DIR, fx.file)));
  const resampler = new StreamingResampler(wav.sampleRate, 16000);
  const batcher = new Float32Batcher(1600);
  const stream = tr.createStream();
  const events = [];
  const t0 = performance.now();
  let firstEventMs = null;

  stream.addListener({
    onLineStarted: (e) => { if (firstEventMs === null) firstEventMs = Math.round(performance.now() - t0); events.push({ kind: "started", id: String(e.line.id), text: e.line.text }); },
    onLineUpdated: (e) => { if (firstEventMs === null) firstEventMs = Math.round(performance.now() - t0); events.push({ kind: "updated", id: String(e.line.id), text: e.line.text }); },
    onLineTextChanged: (e) => { events.push({ kind: "changed", id: String(e.line.id), text: e.line.text }); },
    onLineCompleted: (e) => { events.push({ kind: "completed", id: String(e.line.id), text: e.line.text }); },
    onError: (e) => { events.push({ kind: "error", id: "", text: String(e.error) }); },
  });

  stream.start();
  let blocksFed = 0;
  for (let off = 0; off < wav.mono.length; off += 128) {
    const q = wav.mono.subarray(off, Math.min(off + 128, wav.mono.length));
    const y16 = resampler.push(q);
    for (const b of batcher.push(y16)) {
      stream.addAudio(b.samples, 16000);
      stream.transcribe();
      blocksFed++;
    }
  }
  const rem = batcher.flush();
  if (rem) {
    stream.addAudio(rem.samples, 16000);
    stream.transcribe();
  }
  stream.stop();
  const inferMs = Math.round(performance.now() - t0);
  stream.close();

  const order = [];
  const lastById = new Map();
  for (const ev of events) {
    if (!ev.id || ev.kind === "error") continue;
    if (!lastById.has(ev.id)) order.push(ev.id);
    lastById.set(ev.id, ev.text);
  }
  const finalText = order.map((id) => lastById.get(id)).join(" ").trim();
  const werStats = computeWer(fx.referenceEn, finalText);

  results.push({
    fixtureId: fx.id,
    wavRate: wav.sampleRate,
    durationSec: Number(wav.durationSec.toFixed(2)),
    blocksFed,
    firstEventMs,
    inferMs,
    rtf: Number((inferMs / (wav.durationSec * 1000)).toFixed(3)),
    eventCount: events.length,
    completedCount: events.filter((e) => e.kind === "completed").length,
    referenceEn: fx.referenceEn,
    recognizedEn: finalText,
    ...werStats,
  });
}

tr.close();
const memEnd = process.memoryUsage();
const report = {
  executedAt: new Date().toISOString(),
  offlineOnly: true,
  modelId: loaded.modelId,
  modelBytes: loaded.totalBytes,
  verifiedFiles: loaded.verifiedFiles.length,
  loadMs,
  memoryMB: {
    rssStart: Number((memStart.rss / 1048576).toFixed(1)),
    rssEnd: Number((memEnd.rss / 1048576).toFixed(1)),
    heapUsedEnd: Number((memEnd.heapUsed / 1048576).toFixed(1)),
  },
  results,
};

fs.writeFileSync(path.join(RESULTS_DIR, "offline-asr-latest.json"), JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report, null, 2));
