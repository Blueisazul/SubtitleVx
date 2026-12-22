// SubtitleVx PoC-1A — Utilidades PCM16 mono 16 kHz (sin Chrome, sin WebSocket).
//
// Diseño clásico (namespace, sin import/export) para que tsc emita JS clásico
// cargable vía <script src> en offscreen.html (mismo patrón que los tipos
// duplicados de PoC-0: sin bundler). Testeado en scripts/pcm-convert-test.mjs.
//
// Convención PCM16 (little-endian, signed):
//   clipping a [-1, 1]; negativo -> round(s * 32768); positivo/0 -> round(s * 32767).
// Así +1 -> 32767 (0x7FFF) y -1 -> -32768 (0x8000).
namespace SvxAudio {
  export const PCM_SAMPLE_RATE = 16000;
  export const PCM_BLOCK_SAMPLES = 1600; // 16000 * 0.1 s
  export const PCM_BLOCK_BYTES = PCM_BLOCK_SAMPLES * 2; // 3200

  export function clamp1(s: number): number {
    return s > 1 ? 1 : s < -1 ? -1 : s;
  }

  export function floatToPcm16Sample(s: number): number {
    const c = clamp1(s);
    const v = c < 0 ? Math.round(c * 32768) : Math.round(c * 32767);
    return v < -32768 ? -32768 : v > 32767 ? 32767 : v;
  }

  // Promedio de canales (downmix a mono). channels[c][i], frames muestras.
  // L=1,R=1 -> 1 ; L=1,R=-1 -> 0.
  export function downmixToMono(channels: Float32Array[], frames: number): Float32Array {
    const out = new Float32Array(frames);
    const count = channels.length;
    if (count === 0) return out;
    for (let i = 0; i < frames; i++) {
      let s = 0;
      for (let c = 0; c < count; c++) s += channels[c][i];
      out[i] = s / count;
    }
    return out;
  }

  export function monoToPcm16Bytes(mono: Float32Array): ArrayBuffer {
    const out = new Int16Array(mono.length);
    for (let i = 0; i < mono.length; i++) out[i] = floatToPcm16Sample(mono[i]);
    return out.buffer;
  }

  // Acumulador: el worklet NO entrega bloques exactos de 100 ms; se acumula
  // hasta PCM_BLOCK_SAMPLES y se emite. push() devuelve 0..N bloques listos.
  export class PcmBatcher {
    private acc = new Float32Array(PCM_BLOCK_SAMPLES);
    private fill = 0;
    private seq = 0;

    push(mono: Float32Array): Array<{ seq: number; buffer: ArrayBuffer }> {
      const blocks: Array<{ seq: number; buffer: ArrayBuffer }> = [];
      let off = 0;
      while (off < mono.length) {
        const room = PCM_BLOCK_SAMPLES - this.fill;
        const n = Math.min(room, mono.length - off);
        this.acc.set(mono.subarray(off, off + n), this.fill);
        this.fill += n;
        off += n;
        if (this.fill === PCM_BLOCK_SAMPLES) {
          blocks.push({ seq: this.seq++, buffer: monoToPcm16Bytes(this.acc) });
          this.fill = 0;
        }
      }
      return blocks;
    }

    pending(): number {
      return this.fill;
    }
  }
}
