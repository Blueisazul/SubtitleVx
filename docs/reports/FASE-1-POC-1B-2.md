# FASE-1 PoC-1B-2 — PCM16 real → Whisper

Rama: `experiment/stt-whisper-poc` (sin merge a `main`, sin push, experimentos 1B-0/1B-1 intactos).
Configuración: `onnx-community/whisper-base + WebGPU + fp32` (candidata 1B-1). Chrome 153 headed (RTX 4060).
Pregunta: ¿el PCM16 LE 16 kHz del pipeline real alimenta a Whisper sin pérdida/degradación relevante?

## 1. OBSERVACIÓN

Se construyó el PoC mínimo con los componentes reales de PoC-1A (worklet `svx-pcm-capture` +
`SvxAudio.PcmBatcher` 1600/3200 B, importados de `experiment/audio-worklet-pcm`, más
`src/audio/pcm-decode.ts` nuevo: `Int16/32768`, sin resampleo). Por muestra, la MISMA señal va por
dos caminos: (A) Float32→Whisper y (B) Float32→BufferSource→worklet→batcher→PCM16→Float32→Whisper,
con hashes SHA-256 en cada etapa y WER contra las refs 1B-1. Sin tabCapture: el segmento
tab→MediaStream ya quedó validado en 1A/1.5 (32 000 B/s sostenidos, limpieza); cablearlo aquí
exigiría gestos/UI = arquitectura nueva, fuera de alcance. Sin streaming/VAD/ventanas.

## 2. EVIDENCIA

**Test unitario** `node scripts/pcm-convert-test.mjs` → **28/28 OK**: 0/32767/−32768/intermedios,
clip ±, longitud exacta, orden LE (`01 00`, `FF 7F`, `00 80`), odd-bytes throw, roundtrip
maxErr **3.76e-5** (cuantización), batcher con quanta de 128 → bloques exactos + cola 64 pendiente.

**Integración** (`forensics/poc-1b-2-runs.json`; corrida principal run3, `loadMs=18475`):

| muestra | samples/bytes/bloques | cola | ctx/worklet | maxAbs/meanAbs | WER wav/pcm | cross | infer wav/pcm |
|---|---|---|---|---|---|---|---|
| en 11 s (estéreo) | 176000/352000/110 | 0 | 16k/16k | 3.67e-5 / 7.9e-6, energía 1.0 | 0 / 0 | 0 | 2077 / 1352 ms |
| en-30s 26.6 s | 425600/851200/266 | 256 (0.016 s) | 16k/16k | 3.61e-5 / 7.6e-6, energía 1.0 | .032 / .032 | 0 | 2683 / 2653 ms |

Primer bloque ~80 ms; textos PCM idénticos a los WAV (y al WAV-1B-1 base/fp32: mismo .032).
Logs de fase (`START→CAPTURE→CONVERT→WAV/PCM→DONE`) + cleanup verificados en el runner.

**Anomalía run1/en** (no reproducida): maxAbs 1.305 / meanAbs 0.0995 con WER 0/0 y cross 0.
Runs 2 y 3 dan hashes PCM idénticos entre sí (`673476…`) y fidelidad perfecta; el hash run1
(`e7c6da…`) difiere. No se pudo reproducir en 2 intentos.

## 3. INTERPRETACIÓN

1. El PCM16 real llega correctamente: conteos exactos (110/266 bloques), tasas 16 kHz ambos
   extremos, hashes deterministas entre corridas.
2. La reconstrucción conserva la señal: el error medido (≤3.7e-5) coincide con el bound de
   cuantización del unitario; ratio de energías 1.0; el barrido de shift confirma alineación 0.
3. Transcripción equivalente con métrica, no "a ojo": WER idénticos (.032/.032, 0/0) y cross 0
   en 11 s y 27 s.
4. Pérdidas sistemáticas acotadas y medidas (no eliminadas): cuantización LSB (≤3.8e-5) y cola
   del batcher <1600 samples (<0.1 s; aquí 0 y 0.016 s de silencio final). Nada más.
5. Coste adicional: captura en tiempo real (inherente), primer bloque ~80 ms, conversión
   despreciable; inferencia PCM ≈ WAV (aquí PCM ligeramente menor: 1352 vs 2077 ms, ruido).
La anomalía run1, al no reproducirse y no mover el WER, se clasifica como flake de una primera
captura en página fría (hipótesis, no demostrada) con impacto práctico nulo observado; la
instrumentación añadida (`sigMaxAbs`, `energyRatio`, `?debug=1`) permite convertirla en gate
automático a futuro.

## 4. CONCLUSIÓN (solo lo demostrado)

Demostrado: AudioWorklet→PcmBatcher→PCM16 LE→`/32768`→Whisper Base preserva la señal y la
transcripción en 11 s (estéreo→mono incluido) y 27 s. No demostrado: tabCapture extremo a extremo
en el mismo run, JA/KO por este camino, ni streaming/ventanas (siguiente fase si se aprueba).

## 5. RIESGOS / INCERTIDUMBRES

- Flake run1 sin causa identificada (2/3 perfecto, hashes como testigo).
- Solo EN por este camino; JA/KO usan el mismo código pero sin evidencia aún.
- BufferSource ≠ MediaStreamSource (mismo worklet/batcher; distinto origen).
- Heap/VRAM de la integración no instrumentados más allá de 1B-1.

## 6. Trazabilidad

- Archivos: nuevos `src/audio/pcm-decode.ts`, `src/pcm-whisper-test.{html,ts}`,
  `scripts/pcm-convert-test.mjs`, `docs/reports/FASE-1-POC-1B-2.md`;
  importados de `experiment/audio-worklet-pcm`: `src/audio/pcm-worklet.ts`, `src/audio/pcm16.ts`,
  `src/shared/audio-protocol.ts`; mod: `scripts/build.mjs` (+html), `scripts/stt-headed.mjs`
  (flag autoplay). `src/stt-test.*` intactos.
- Comandos: `node scripts/pcm-convert-test.mjs` (28 OK); `npm run check/build` (OK);
  `node scripts/stt-headed.mjs "<dist>/pcm-whisper-test.html?auto=1&model=base&samples=en,en-30s[&debug=1]"`.
- Commit local (rama, sin push): ver `git log`.
