// PoC-1B-2 — PCM16 LE mono -> Float32 [-1,1] (lado harness/PoC-1B).
//
// Inversa de SvxAudio.monoToPcm16Bytes (src/audio/pcm16.ts, PoC-1A):
//   v / 32768, sin resampleo, sin ganancia, sin clipping adicional.
// Supuesto documentado: plataforma little-endian (x86/ARM-LE; verificado en el
// test unitario scripts/pcm-convert-test.mjs). No modifica el formato para
// "hacer funcionar" Whisper: la señal llega tal cual la emitió el batcher.
export function pcm16BytesToFloat32(buf: ArrayBuffer): Float32Array {
  if (buf.byteLength % 2 !== 0) throw new Error("pcm16-odd-bytes:" + buf.byteLength);
  const v = new Int16Array(buf);
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / 32768;
  return out;
}

// Concatena bloques ArrayBuffer de 3200 B en un único buffer + cuenta samples.
export function concatPcm16Blocks(blocks: ArrayBuffer[]): { bytes: Uint8Array; samples: number } {
  let total = 0;
  for (const b of blocks) {
    if (b.byteLength % 2 !== 0) throw new Error("pcm16-block-odd:" + b.byteLength);
    total += b.byteLength;
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const b of blocks) {
    out.set(new Uint8Array(b), off);
    off += b.byteLength;
  }
  return { bytes: out, samples: total / 2 };
}
