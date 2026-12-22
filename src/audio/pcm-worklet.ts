// SubtitleVx PoC-1A — AudioWorklet de captura (worklet realm).
//
// Auto-contenido a propósito: se carga vía audioWorklet.addModule() y NO puede
// importar (sin bundler en PoC-1A). Responsabilidad única: promediar canales a
// mono Float32 por quantum y transferir el buffer al offscreen. Batching a
// 1600 muestras y conversión PCM16 viven en SvxAudio (src/audio/pcm16.ts,
// testeado) del lado offscreen.
//
// El literal "svx-pcm-frame" debe coincidir con PCM_MSG_FRAME en
// src/shared/audio-protocol.ts; el nombre con PCM_WORKLET_NAME.
// Declaraciones ambientales mínimas del worklet realm: no emiten código
// (verificado por assertClassic) y evitan depender del lib DOM.
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: any);
  process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean;
}
declare function registerProcessor(name: string, ctor: any): void;

class PcmCaptureProcessor extends AudioWorkletProcessor {
  private seq = 0;
  private ctxRate = 16000;

  constructor() {
    super();
    try {
      const r = (globalThis as any).sampleRate;
      if (typeof r === "number" && r > 0) this.ctxRate = r;
    } catch { /* valor por defecto */ }
  }

  process(inputs: Float32Array[][], _outputs: Float32Array[][], _parameters: Record<string, Float32Array>): boolean {
    const channels = inputs && inputs[0];
    if (!channels || channels.length === 0) return true;
    const frames = channels[0].length;
    if (frames === 0) return true;
    const count = channels.length;
    const mono = new Float32Array(frames);
    for (let i = 0; i < frames; i++) {
      let s = 0;
      for (let c = 0; c < count; c++) s += channels[c][i];
      mono[i] = s / count;
    }
    this.port.postMessage(
      { type: "svx-pcm-frame", seq: this.seq++, sampleRate: this.ctxRate, samples: mono },
      [mono.buffer as ArrayBuffer],
    );
    return true; // mantener vivo el procesador
  }
}

registerProcessor("svx-pcm-capture", PcmCaptureProcessor);
