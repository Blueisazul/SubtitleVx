// PoC-1B-2 — test unitario determinista PCM16 <-> Float32 (Node 22, sin deps).
// Cubre: 0, máximo positivo, mínimo negativo, intermedios, clipping, longitud
// exacta, orden LE, PcmBatcher (bloques 1600/3200B, seq, pending) y roundtrip.
// Compila src/audio/*.ts a CJS temporal y ejecuta asserts. Sin Chrome.
// Uso: node scripts/pcm-convert-test.mjs (exit != 0 si falla).
import { execSync } from "node:child_process";
import { mkdtempSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TMP = mkdtempSync(join(tmpdir(), "pcm-test-"));
execSync(`"${process.execPath}" tools/typescript/bin/tsc src/audio/pcm16.ts src/audio/pcm-decode.ts --outDir "${TMP}" --module commonjs --target es2020 --skipLibCheck --typeRoots tools/empty-types`, { cwd: ROOT, stdio: "inherit" });

// pcm16.ts es namespace clásico (ámbito de módulo CJS): exportarlo para el test.
appendFileSync(join(TMP, "pcm16.js"), "\nmodule.exports.SvxAudio = SvxAudio;\n");
import { pathToFileURL } from "node:url";
const enc = await import(pathToFileURL(join(TMP, "pcm16.js")).href);
const dec = await import(pathToFileURL(join(TMP, "pcm-decode.js")).href);
const Svx = enc.SvxAudio;
assert.ok(Svx, "SvxAudio ausente tras compilar pcm16.ts");
const { floatToPcm16Sample, monoToPcm16Bytes, PcmBatcher, PCM_BLOCK_SAMPLES, PCM_BLOCK_BYTES } = Svx;
const { pcm16BytesToFloat32, concatPcm16Blocks } = dec;

let t = 0;
const check = (cond, msg) => { t++; assert.ok(cond, msg); console.log("ok " + t + " - " + msg); };

// 1. Supuesto LE documentado.
check(Array.from(new Uint8Array(new Int16Array([1]).buffer)).join(",") === "1,0", "plataforma little-endian");
check(PCM_BLOCK_SAMPLES === 1600 && PCM_BLOCK_BYTES === 3200, "constantes 1600/3200");

// 2. Valores conocidos (convención PoC-1A: neg->*32768, pos->*32767).
check(floatToPcm16Sample(0) === 0, "0 -> 0");
check(floatToPcm16Sample(1) === 32767, "+1 -> 32767");
check(floatToPcm16Sample(-1) === -32768, "-1 -> -32768");
check(floatToPcm16Sample(0.5) === 16384, "0.5 -> 16384 (round .5*32767)");
check(floatToPcm16Sample(-0.5) === -16384, "-0.5 -> -16384");
check(floatToPcm16Sample(1.5) === 32767, "clip +1.5 -> 32767");
check(floatToPcm16Sample(-2) === -32768, "clip -2 -> -32768");
check(floatToPcm16Sample(1e-7) === 0, "1e-7 -> 0");
check(floatToPcm16Sample(32767 / 32768) === 32766, "max-f32-justo-bajo-1 -> 32766 (lado positivo x32767)");

// 3. Longitud exacta + orden de bytes LE.
{
  const b = monoToPcm16Bytes(new Float32Array([0, 1, -1, 0.5]));
  check(b.byteLength === 8, "4 samples -> 8 bytes");
  const u = new Uint8Array(b);
  check(u[0] === 0 && u[1] === 0, "sample 0 LE");
  check(u[2] === 255 && u[3] === 127, "sample 32767 -> FF 7F LE");
  check(u[4] === 0 && u[5] === 128, "sample -32768 -> 00 80 LE");
  check(u[6] === 0 && u[7] === 64, "sample 16384 -> 00 40 LE");
}

// 4. Decode: bordes + error impar.
check(pcm16BytesToFloat32(new Int16Array([0]).buffer)[0] === 0, "dec 0 -> 0");
check(pcm16BytesToFloat32(new Int16Array([32767]).buffer)[0] === 32767 / 32768, "dec 32767 -> 0.99996948");
check(pcm16BytesToFloat32(new Int16Array([-32768]).buffer)[0] === -1, "dec -32768 -> -1");
assert.throws(() => pcm16BytesToFloat32(new Uint8Array([1, 2, 3]).buffer), /odd-bytes/);
t++; console.log("ok " + t + " - odd bytes throw");

// 5. Roundtrip: error <= medio LSB (1/32768).
{
  const vals = [0, 1, -1, 0.5, -0.5, 0.1, -0.9, 0.999, -0.999, 1e-4, 1234 / 32768, -12345 / 32768];
  const back = pcm16BytesToFloat32(monoToPcm16Bytes(new Float32Array(vals)));
  let maxErr = 0;
  for (let i = 0; i < vals.length; i++) maxErr = Math.max(maxErr, Math.abs(vals[i] - back[i]));
  check(maxErr <= 1 / 16384, "roundtrip maxErr=" + maxErr.toExponential(2) + " <= 6.11e-5 (cuantización, sin pérdida sistemática)");
}

// 6. PcmBatcher con quanta de 128 (como el worklet real): 13x128=1664 -> 1 bloque + pending 64.
{
  const batcher = new PcmBatcher();
  const frame = new Float32Array(128).fill(0.25);
  let blocks = [];
  for (let i = 0; i < 13; i++) blocks = blocks.concat(batcher.push(frame));
  check(blocks.length === 1, "13 quanta -> 1 bloque");
  check(blocks[0].seq === 0 && blocks[0].buffer.byteLength === 3200, "bloque seq=0 3200B");
  check(batcher.pending() === 64, "pending 64 samples (cola <1600, pérdida documentada)");
  const b2 = batcher.push(new Float32Array(1536).fill(0.25));
  check(b2.length === 1 && b2[0].seq === 1, "flush parcial -> seq=1");
  check(batcher.pending() === 0, "pending 0 tras completar");
}

// 7. concatPcm16Blocks: suma exacta + samples.
{
  const a = monoToPcm16Bytes(new Float32Array(1600).fill(0.1));
  const b = monoToPcm16Bytes(new Float32Array(1600).fill(-0.1));
  const c = concatPcm16Blocks([a, b]);
  check(c.bytes.byteLength === 6400 && c.samples === 3200, "concat 2 bloques -> 6400B/3200 samples");
  const f = pcm16BytesToFloat32(c.bytes.buffer);
  check(Math.abs(f[0] - 0.1) < 1e-4 && Math.abs(f[1600] + 0.1) < 1e-4, "contenido concat preservado");
}

console.log("\nPCM-CONVERT-TEST OK (" + t + " checks)");


