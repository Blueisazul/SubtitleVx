// SubtitleVx-dev — Etapa 3A: Suite determinista de remuestreo y Float32Batcher.
//
// Cubre: 16 kHz -> 16 kHz, 44.1 kHz -> 16 kHz, 48 kHz -> 16 kHz; 440 Hz;
// multifrecuencia (300 + 1000 + 2500 Hz); duraciones 100 ms, 1 s y 10 s;
// bloques consecutivos de 128 muestras; últimos bloques incompletos; estéreo;
// silencio; valores extremos y clipping; continuidad entre bloques; latencia y memoria.
// Sin navegador, sin dependencias externas.
import { execSync } from "node:child_process";
import { mkdtempSync, appendFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TMP = mkdtempSync(join(tmpdir(), "resample-test-"));

let t = 0;
const metrics = [];
const check = (cond, msg) => {
  t++;
  assert.ok(cond, msg);
  console.log("ok " + t + " - " + msg);
};

try {
  execSync(
    `"${process.execPath}" tools/typescript/bin/tsc src/audio/pcm16.ts --outDir "${TMP}" --module commonjs --target es2020 --skipLibCheck --typeRoots tools/empty-types`,
    { cwd: ROOT, stdio: "inherit" },
  );
  appendFileSync(join(TMP, "pcm16.js"), "\nmodule.exports.SvxAudio = SvxAudio;\n");
  const mod = await import(pathToFileURL(join(TMP, "pcm16.js")).href);
  const { StreamingResampler, Float32Batcher, downmixToMono } = mod.SvxAudio;

  function genSine(rate, durationSec, freqHz, amp = 0.5) {
    const n = Math.round(rate * durationSec);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = amp * Math.sin((2 * Math.PI * freqHz * i) / rate);
    return out;
  }

  function genMultiTone(rate, durationSec, freqs, amp = 0.25) {
    const n = Math.round(rate * durationSec);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (const f of freqs) s += Math.sin((2 * Math.PI * f * i) / rate);
      out[i] = (amp * s) / freqs.length;
    }
    return out;
  }

  function estimateFreqZC(samples, rate) {
    let zc = 0;
    for (let i = 1; i < samples.length; i++) {
      if (samples[i - 1] <= 0 && samples[i] > 0) zc++;
    }
    return zc / (samples.length / rate);
  }

  function goertzelMag(samples, rate, targetFreq) {
    const k = Math.round((samples.length * targetFreq) / rate);
    const w = (2 * Math.PI * k) / samples.length;
    const coeff = 2 * Math.cos(w);
    let q0 = 0, q1 = 0, q2 = 0;
    for (let i = 0; i < samples.length; i++) {
      q0 = coeff * q1 - q2 + samples[i];
      q2 = q1;
      q1 = q0;
    }
    return Math.sqrt(q1 * q1 + q2 * q2 - q1 * q2 * coeff) / samples.length;
  }

  function computeSnrDb(actual, expected) {
    const n = Math.min(actual.length, expected.length);
    let sig = 0, err = 0;
    for (let i = 0; i < n; i++) {
      sig += expected[i] * expected[i];
      const d = actual[i] - expected[i];
      err += d * d;
    }
    if (err === 0) return 120;
    return 10 * Math.log10(sig / err);
  }

  function runStreamed(input, inputRate, chunkSize = 128) {
    const r = new StreamingResampler(inputRate, 16000);
    const chunks = [];
    const boundaryJumps = [];
    let prevTail = null;
    const t0 = performance.now();
    for (let off = 0; off < input.length; off += chunkSize) {
      const slice = input.subarray(off, Math.min(off + chunkSize, input.length));
      const y = r.push(slice);
      if (y.length > 0) {
        if (prevTail !== null) boundaryJumps.push(Math.abs(y[0] - prevTail));
        prevTail = y[y.length - 1];
        chunks.push(y);
      }
    }
    const tail = r.flush();
    if (tail.length > 0) {
      if (prevTail !== null) boundaryJumps.push(Math.abs(tail[0] - prevTail));
      chunks.push(tail);
    }
    const elapsedMs = performance.now() - t0;
    const total = chunks.reduce((a, c) => a + c.length, 0);
    const merged = new Float32Array(total);
    let pos = 0;
    for (const c of chunks) { merged.set(c, pos); pos += c.length; }
    const maxBoundaryJump = boundaryJumps.length ? Math.max(...boundaryJumps) : 0;
    return { merged, elapsedMs, maxBoundaryJump, stats: r.getStats() };
  }

  // 1. 16 kHz / 44.1 kHz / 48 kHz -> 16 kHz @ 440 Hz across 100 ms, 1 s, 10 s
  for (const rate of [16000, 44100, 48000]) {
    for (const dur of [0.1, 1.0, 10.0]) {
      const inp = genSine(rate, dur, 440, 0.5);
      const ref16 = genSine(16000, dur, 440, 0.5);
      const { merged, elapsedMs, maxBoundaryJump } = runStreamed(inp, rate, 128);
      const expectedSamples = Math.round(16000 * dur);
      const sampleDiff = Math.abs(merged.length - expectedSamples);
      const outDurMs = (merged.length / 16000) * 1000;
      const freqOut = estimateFreqZC(merged, 16000);
      const freqErr = Math.abs(freqOut - 440);
      const snrDb = computeSnrDb(merged, ref16);
      // Max analytical slope of 0.5*sin(2*pi*440*t) at 16 kHz: 0.5 * 2*pi*440/16000 = 0.0864
      const maxJumpAllowed = 0.12;
      metrics.push({
        case: `${rate}Hz_${Math.round(dur * 1000)}ms_440Hz`,
        samplesOut: merged.length,
        expectedSamples,
        outDurMs: Number(outDurMs.toFixed(2)),
        freqOut: Number(freqOut.toFixed(2)),
        freqErrHz: Number(freqErr.toFixed(2)),
        snrDb: Number(snrDb.toFixed(2)),
        maxBoundaryJump: Number(maxBoundaryJump.toFixed(4)),
        elapsedMs: Number(elapsedMs.toFixed(3)),
      });
      check(sampleDiff <= 2, `${rate}Hz ${dur}s: muestras=${merged.length} (~${expectedSamples}, diff=${sampleDiff})`);
      check(freqErr <= (dur < 0.5 ? 10 : 1.5), `${rate}Hz ${dur}s: freq=${freqOut.toFixed(2)}Hz (err=${freqErr.toFixed(2)}Hz)`);
      check(snrDb >= (rate === 16000 ? 100 : 40), `${rate}Hz ${dur}s: SNR=${snrDb.toFixed(2)} dB`);
      check(maxBoundaryJump <= maxJumpAllowed, `${rate}Hz ${dur}s: continuidad maxJump=${maxBoundaryJump.toFixed(4)} <= ${maxJumpAllowed}`);
    }
  }

  // 2. Señal multifrecuencia (300 Hz + 1000 Hz + 2500 Hz) a 48 kHz y 44.1 kHz
  for (const rate of [44100, 48000]) {
    const inp = genMultiTone(rate, 1.0, [300, 1000, 2500], 0.6);
    const ref16 = genMultiTone(16000, 1.0, [300, 1000, 2500], 0.6);
    const { merged } = runStreamed(inp, rate, 128);
    const m300 = goertzelMag(merged, 16000, 300);
    const m1000 = goertzelMag(merged, 16000, 1000);
    const m2500 = goertzelMag(merged, 16000, 2500);
    const mNoise = goertzelMag(merged, 16000, 1750);
    const snr = computeSnrDb(merged, ref16);
    check(m300 > mNoise * 10 && m1000 > mNoise * 10 && m2500 > mNoise * 10, `${rate}Hz multifrecuencia: picos 300/1000/2500 Hz preservados`);
    check(snr >= 25, `${rate}Hz multifrecuencia: SNR=${snr.toFixed(2)} dB >= 25 dB`);
  }

  // 3. Entrada estéreo -> downmixToMono -> StreamingResampler (48 kHz -> 16 kHz)
  {
    const left = genSine(48000, 1.0, 440, 0.8);
    const right = new Float32Array(48000); // silencio en canal R (caso headset USB)
    const mono = downmixToMono([left, right], 48000);
    const { merged } = runStreamed(mono, 48000, 128);
    const freq = estimateFreqZC(merged, 16000);
    let maxAbs = 0;
    for (let i = 0; i < merged.length; i++) if (Math.abs(merged[i]) > maxAbs) maxAbs = Math.abs(merged[i]);
    check(Math.abs(freq - 440) <= 1.5 && Math.abs(maxAbs - 0.4) < 0.02, `estéreo 48kHz -> mono 16kHz: freq=${freq.toFixed(2)}Hz, amp=${maxAbs.toFixed(3)}`);
  }

  // 4. Silencio
  {
    const zeros = new Float32Array(48000);
    const { merged } = runStreamed(zeros, 48000, 128);
    let maxAbs = 0;
    for (let i = 0; i < merged.length; i++) if (Math.abs(merged[i]) > maxAbs) maxAbs = Math.abs(merged[i]);
    check(merged.length === 16000 && maxAbs === 0, `silencio 48kHz -> 16000 ceros exactos`);
  }

  // 5. Valores extremos y clipping
  {
    const extreme = new Float32Array([2.5, -3.0, 1.0, -1.0, 5.0, -5.0, 0.5, -0.5, 1.2, -1.2]);
    const r = new StreamingResampler(48000, 16000);
    const out = r.push(extreme);
    let inRange = true;
    for (let i = 0; i < out.length; i++) if (out[i] > 1 || out[i] < -1 || !Number.isFinite(out[i])) inRange = false;
    check(inRange && out.length > 0, `extremos/clipping acotados estrictamente a [-1, 1]`);
  }

  // 6. Último bloque incompleto + Float32Batcher (sin acumulación ilimitada)
  {
    const r = new StreamingResampler(44100, 16000);
    const b = new Float32Batcher(1600);
    const inp = genSine(44100, 0.35, 440, 0.5); // 5600 muestras @16k -> 3 bloques + 800 pendientes
    let blocks = [];
    for (let off = 0; off < inp.length; off += 128) {
      const y = r.push(inp.subarray(off, Math.min(off + 128, inp.length)));
      blocks = blocks.concat(b.push(y));
    }
    const tail = r.flush();
    blocks = blocks.concat(b.push(tail));
    const rem = b.flush();
    check(blocks.length === 3 && rem !== null && rem.samples.length >= 798 && rem.samples.length <= 802, `último bloque incompleto drenado limpio (blocks=3, tail=${rem?.samples.length})`);
    check(b.pending() === 0, `Float32Batcher pending=0 tras flush`);
  }

  // 7. Parámetros inválidos rechazados
  assert.throws(() => new StreamingResampler(0, 16000), /resampler-invalid-inputRate/);
  assert.throws(() => new StreamingResampler(48000, -1), /resampler-invalid-targetRate/);
  t += 2;
  console.log("ok " + (t - 1) + " - inputRate inválido lanza error");
  console.log("ok " + t + " - targetRate inválido lanza error");

  // 8. Memoria y latencia sobre 10 s @ 48 kHz
  const memBefore = process.memoryUsage().heapUsed;
  const bench10s = runStreamed(genSine(48000, 10.0, 440, 0.5), 48000, 128);
  const memAfter = process.memoryUsage().heapUsed;
  const heapDeltaKB = Math.round((memAfter - memBefore) / 1024);
  check(bench10s.elapsedMs < 200, `latencia 10s @48kHz = ${bench10s.elapsedMs.toFixed(2)} ms (< 200 ms)`);

  console.log("\nRESAMPLE_METRICS=" + JSON.stringify({ metrics, bench10sMs: Number(bench10s.elapsedMs.toFixed(2)), heapDeltaKB }));
  console.log("\nRESAMPLE-TEST OK (" + t + " checks)");
} finally {
  rmSync(TMP, { recursive: true, force: true });
}
