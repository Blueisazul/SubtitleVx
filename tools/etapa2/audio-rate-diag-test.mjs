// SubtitleVx-dev — Etapa 2B: Prueba unitaria ligera de frecuencia de muestreo y resampling.
//
// Ejecuta exclusivamente en Node (sin navegador, sin ASR, <30 MB RAM) usando los
// módulos reales compilados en dist/audio/pcm16.js y dist/audio/pcm-decode.js.
// Demuestra empíricamente qué ocurre con señales deterministas de 440 Hz a 16 kHz
// frente a 48 kHz cuando pasan por PcmBatcher (1600 muestras) y se etiquetan
// como 16000 Hz en stream.addAudio(f32, 16000).
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { pcm16BytesToFloat32 } from "../../dist/audio/pcm-decode.js";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DIR, "../..");
const pcm16Code = fs.readFileSync(path.join(ROOT, "dist", "audio", "pcm16.js"), "utf8");

// Cargar SvxAudio (script clásico) en un contexto aislado
const sandbox = {};
vm.runInNewContext(pcm16Code, sandbox);
const SvxAudio = sandbox.SvxAudio;

function generateSine(sampleRate, durationSec, freqHz, amp = 0.5) {
  const n = Math.round(sampleRate * durationSec);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = amp * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
  }
  return out;
}

// Estima frecuencia dominante por cruces por cero positivos asumiendo sampleRate declarado
function estimateFreqZeroCrossing(samples, assumedRate) {
  let crossings = 0;
  for (let i = 1; i < samples.length; i++) {
    if (samples[i - 1] <= 0 && samples[i] > 0) crossings++;
  }
  const durationSec = samples.length / assumedRate;
  return Number((crossings / durationSec).toFixed(2));
}

function simulatePipeline(inputSampleRate, durationSec = 1.0, freqHz = 440) {
  const input = generateSine(inputSampleRate, durationSec, freqHz, 0.5);
  const batcher = new SvxAudio.PcmBatcher();
  const QUANTUM = 128; // AudioWorklet standard render quantum
  let workletFrames = 0;
  const decodedChunks = [];

  for (let off = 0; off < input.length; off += QUANTUM) {
    const slice = input.subarray(off, Math.min(off + QUANTUM, input.length));
    workletFrames++;
    const blocks = batcher.push(slice);
    for (const b of blocks) {
      decodedChunks.push(pcm16BytesToFloat32(b.buffer));
    }
  }

  const totalSamplesOut = decodedChunks.reduce((acc, c) => acc + c.length, 0);
  const merged = new Float32Array(totalSamplesOut);
  let cursor = 0;
  for (const c of decodedChunks) {
    merged.set(c, cursor);
    cursor += c.length;
  }

  // Error de cuantización Float32 -> Int16 -> Float32 sobre las muestras emitidas
  let maxAbsErr = 0;
  let sumSqErr = 0;
  let sumSqSig = 0;
  for (let i = 0; i < totalSamplesOut; i++) {
    const err = merged[i] - input[i];
    const absErr = Math.abs(err);
    if (absErr > maxAbsErr) maxAbsErr = absErr;
    sumSqErr += err * err;
    sumSqSig += input[i] * input[i];
  }
  const snrDb = sumSqErr > 0 ? Number((10 * Math.log10(sumSqSig / sumSqErr)).toFixed(2)) : Infinity;

  // moonshine-e2e-offscreen.ts:638-639 hardcodea 16000 Hz en addAudio y fedMs
  const perceivedDurationMsAt16k = Math.round((totalSamplesOut / 16000) * 1000);
  const perceivedFreqAt16k = estimateFreqZeroCrossing(merged, 16000);

  return {
    inputSampleRate,
    realDurationMs: Math.round(durationSec * 1000),
    inputFreqHz: freqHz,
    workletFrames,
    blocksEmitted: decodedChunks.length,
    pendingTailSamples: batcher.pending(),
    totalSamplesOut,
    perceivedDurationMsAt16k,
    perceivedFreqAt16k,
    rateDistortionFactor: Number((perceivedDurationMsAt16k / (durationSec * 1000)).toFixed(3)),
    quantizationMaxAbsErr: Number(maxAbsErr.toFixed(6)),
    quantizationSnrDb: snrDb,
  };
}

const res16 = simulatePipeline(16000, 1.0, 440);
const res48 = simulatePipeline(48000, 1.0, 440);
const res441 = simulatePipeline(44100, 1.0, 440);

const checks = [
  {
    name: "16kHz -> 10 bloques/s, 1000 ms percibidos, ~440 Hz",
    pass: res16.blocksEmitted === 10 && res16.perceivedDurationMsAt16k === 1000 && Math.abs(res16.perceivedFreqAt16k - 440) <= 2,
  },
  {
    name: "48kHz SIN resampler -> 30 bloques/s (3x), 3000 ms percibidos, tono cae a ~146.7 Hz (DEFECTO CONFIRMADO)",
    pass: res48.blocksEmitted === 30 && res48.perceivedDurationMsAt16k === 3000 && Math.abs(res48.perceivedFreqAt16k - 146.67) <= 2,
  },
  {
    name: "44.1kHz SIN resampler -> 27 bloques/s (2.7x), tono cae a ~159.6 Hz (DEFECTO CONFIRMADO)",
    pass: res441.blocksEmitted === 27 && Math.abs(res441.perceivedFreqAt16k - 159.6) <= 2,
  },
  {
    name: "Cuantización Float32->PCM16->Float32 introduce error acotado (SNR > 85 dB)",
    pass: res16.quantizationMaxAbsErr < 0.0001 && res16.quantizationSnrDb > 85,
  },
];

const report = {
  executedAt: new Date().toISOString(),
  cases: { res16, res48, res441 },
  checks,
  allPassed: checks.every((c) => c.pass),
};

console.log(JSON.stringify(report, null, 2));
if (!report.allPassed) process.exit(1);
