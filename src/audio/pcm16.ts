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

  // Etapa 3A — Remuestreador determinista en streaming (interpolación lineal de
  // fase continua entre bloques, memoria O(1), sin acumulación ilimitada).
  //
  // Contrato:
  //   - Acepta bloques Float32 mono de tamaño arbitrario (p. ej. 128 muestras del
  //     AudioWorklet) a `inputRate` Hz (16000, 44100, 48000, etc.) y produce
  //     muestras mono a `targetRate` Hz (por defecto 16000 Hz) acotadas a [-1, 1].
  //   - Si `inputRate === targetRate`, aplica copia/clamping directo sin deriva.
  //   - Limitación documentada: la interpolación lineal no incluye filtro paso-bajo
  //     FIR anti-aliasing; para voz humana (energía principal < 4 kHz, Nyquist de
  //     16 kHz = 8 kHz) el aliasing es despreciable, pero tonos puros > 8 kHz a
  //     44.1/48 kHz se plegarían al espectro base.
  export class StreamingResampler {
    readonly inputRate: number;
    readonly targetRate: number;
    private readonly ratio: number;
    private hasPrev = false;
    private prevSample = 0;
    private srcPos = 0;
    private samplesIn = 0;
    private samplesOut = 0;

    constructor(inputRate: number, targetRate: number = PCM_SAMPLE_RATE) {
      if (!(typeof inputRate === "number" && isFinite(inputRate) && inputRate > 0)) {
        throw new Error("resampler-invalid-inputRate:" + String(inputRate));
      }
      if (!(typeof targetRate === "number" && isFinite(targetRate) && targetRate > 0)) {
        throw new Error("resampler-invalid-targetRate:" + String(targetRate));
      }
      this.inputRate = inputRate;
      this.targetRate = targetRate;
      this.ratio = inputRate / targetRate;
    }

    push(mono: Float32Array): Float32Array {
      const len = mono.length;
      if (len === 0) return new Float32Array(0);
      this.samplesIn += len;

      if (this.inputRate === this.targetRate) {
        const out = new Float32Array(len);
        for (let i = 0; i < len; i++) out[i] = clamp1(mono[i]);
        this.prevSample = out[len - 1];
        this.hasPrev = true;
        this.samplesOut += len;
        return out;
      }

      const maxOut = Math.max(0, Math.ceil((len - 1 - this.srcPos) / this.ratio) + 1);
      const out = new Float32Array(maxOut);
      let written = 0;
      let pos = this.srcPos;

      while (pos < len - 1) {
        const idx = Math.floor(pos);
        const frac = pos - idx;
        const s0 = idx < 0 ? (this.hasPrev ? this.prevSample : mono[0]) : mono[idx];
        const s1 = mono[idx + 1];
        out[written++] = clamp1(s0 + (s1 - s0) * frac);
        pos += this.ratio;
      }

      this.prevSample = mono[len - 1];
      this.hasPrev = true;
      this.srcPos = pos - len;
      this.samplesOut += written;
      return written === out.length ? out : out.slice(0, written);
    }

    // Emite la última muestra de frontera si quedó pendiente al cerrar el stream.
    flush(): Float32Array {
      if (this.inputRate === this.targetRate || !this.hasPrev) {
        this.reset();
        return new Float32Array(0);
      }
      let res: Float32Array;
      if (this.srcPos < 0) {
        res = new Float32Array([clamp1(this.prevSample)]);
        this.samplesOut += 1;
      } else {
        res = new Float32Array(0);
      }
      this.reset();
      return res;
    }

    reset(): void {
      this.hasPrev = false;
      this.prevSample = 0;
      this.srcPos = 0;
    }

    getStats(): { inputRate: number; targetRate: number; samplesIn: number; samplesOut: number } {
      return {
        inputRate: this.inputRate,
        targetRate: this.targetRate,
        samplesIn: this.samplesIn,
        samplesOut: this.samplesOut,
      };
    }
  }

  // Etapa 3A — Acumulador Float32 directo (1600 muestras = 100 ms @ 16 kHz).
  // Evita la conversión redundante Float32 -> Int16 -> Float32 al alimentar
  // Moonshine localmente, preservando el mismo encuadre acotado que PcmBatcher.
  export class Float32Batcher {
    private readonly blockSize: number;
    private acc: Float32Array;
    private fill = 0;
    private seq = 0;

    constructor(blockSize: number = PCM_BLOCK_SAMPLES) {
      this.blockSize = blockSize;
      this.acc = new Float32Array(blockSize);
    }

    push(mono: Float32Array): Array<{ seq: number; samples: Float32Array }> {
      const blocks: Array<{ seq: number; samples: Float32Array }> = [];
      let off = 0;
      while (off < mono.length) {
        const room = this.blockSize - this.fill;
        const n = Math.min(room, mono.length - off);
        this.acc.set(mono.subarray(off, off + n), this.fill);
        this.fill += n;
        off += n;
        if (this.fill === this.blockSize) {
          blocks.push({ seq: this.seq++, samples: this.acc.slice() });
          this.fill = 0;
        }
      }
      return blocks;
    }

    flush(): { seq: number; samples: Float32Array } | null {
      if (this.fill === 0) return null;
      const out = { seq: this.seq++, samples: this.acc.slice(0, this.fill) };
      this.fill = 0;
      return out;
    }

    pending(): number {
      return this.fill;
    }

    reset(): void {
      this.fill = 0;
      this.seq = 0;
    }
  }
}
