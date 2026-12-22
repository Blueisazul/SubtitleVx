// SubtitleVx PoC-1A — Contrato Worklet <-> Offscreen y constantes PCM.
//
// Namespace clásico (sin import/export) para uso directo desde offscreen.ts
// (script clásico, sin bundler). El worklet (src/audio/pcm-worklet.ts) vive en
// otro realm y NO puede importar: duplica el literal PCM_MSG_FRAME (ver nota
// allí). Todo lo demás lo comparten ambos lados vía este contrato.
namespace SvxAudioProtocol {
  // Nombre registrado vía registerProcessor + módulo tal como queda en dist/.
  export const PCM_WORKLET_NAME = "svx-pcm-capture";
  export const PCM_WORKLET_MODULE = "audio/pcm-worklet.js";

  // Único tipo de mensaje worklet -> offscreen.
  export const PCM_MSG_FRAME = "svx-pcm-frame";

  // Formato pactado.
  export const PCM_SAMPLE_RATE = 16000;
  export const PCM_BLOCK_SAMPLES = 1600;
  export const PCM_BLOCK_BYTES = 3200;

  // Echo PCM dedicado (separado del Echo MediaRecorder :8765).
  export const PCM_ECHO_URL = "ws://127.0.0.1:8766";
}
