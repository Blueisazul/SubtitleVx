# INFORME DE CIERRE — ETAPA 3A (SUBTITLEVX-DEV)
## Audio robusto (remuestreo determinista a 16 kHz) y preparación ASR offline

**Fecha:** 2026-12-22  
**Directorio exclusivo autorizado:** `C:\Users\sant1\Downloads\bk\SubtitleVx\SubtitleVx-dev`  
**Convención:** Cada hallazgo distingue explícitamente **HECHO COMPROBADO**, **HIPÓTESIS** y **RECOMENDACIÓN**.

---

## 1. Resumen ejecutivo

- **Remuestreador determinista implementado e integrado (`HECHO COMPROBADO`):** Se añadieron `SvxAudio.StreamingResampler` y `SvxAudio.Float32Batcher` en [`src/audio/pcm16.ts`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/src/audio/pcm16.ts) y se integraron en [`src/moonshine-e2e-offscreen.ts`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/src/moonshine-e2e-offscreen.ts). El pipeline ahora garantiza salida mono a **16 kHz** desde entradas a **16 kHz, 44.1 kHz y 48 kHz**, elimina la conversión redundante `Float32 → Int16 → Float32` en la ruta directa hacia Moonshine, y añade telemetría de `inputRate`, `outputRate`, `resampledFrames`, `resampledSamplesIn` y `resampledSamplesOut`.
- **Pruebas deterministas del remuestreador (`HECHO COMPROBADO`):** [`scripts/resample-test.mjs`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/scripts/resample-test.mjs) pasó **48/48 checks** (`EXIT 0`), validando 16 / 44.1 / 48 kHz, 440 Hz, multifrecuencia (300/1000/2500 Hz), duraciones 100 ms / 1 s / 10 s, bloques consecutivos de 128 muestras, último bloque incompleto, estéreo, silencio, clipping/extremos, continuidad entre bloques (`maxBoundaryJump <= 0.0863`), latencia (`3.35 ms` para 10 s @ 48 kHz) y memoria (`+869 KB` heap delta).
- **Cargador offline `TranscriberFromFiles` preparado (`HECHO COMPROBADO`):** Implementado [`src/asr/local-moonshine-loader.ts`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/src/asr/local-moonshine-loader.ts) con validación estricta de manifiesto, nombres canónicos de `ModelArch.TinyStreaming`, tamaños exactos, SHA-256 completo y política cerrada (*fail-closed*, cero fallback a CDN). Probado con buffers sintéticos y mocks en [`scripts/local-moonshine-loader-test.mjs`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/scripts/local-moonshine-loader-test.mjs) (**11/11 checks PASS**). No se incluyeron modelos falsos ni pesos en `dist/`.
- **Build, TypeScript, verificación y regresión (`HECHO COMPROBADO`):** `npm run check` (exit 0), `npm run build` (exit 0, `dynamic0 OK`), `npm run verify` (exit 0, `[producto]`) y `npm test` (**15/15 suites, 575 checks PASS**). Total verificado en Etapa 3A: **634 checks PASS**.
- **E2E controlado sobre el nuevo `dist/` (`HECHO COMPROBADO`):** `T2.1` **PASS** (`4.07 GB` libres, 8/8 recursos HTTP 200, 0 errores CSP/excepciones); `T2.2`–`T2.6` detenidas limpiamente en **BLOCKED** por el gate de RAM al bajar a `3.82 GB` (< `4.00 GB`), sin bucles y con perfil temporal eliminado.
- **Integridad (`HECHO COMPROBADO`):** `SubtitleVx` original, `src/manifest.json`, `package.json`, `package-lock.json` y `HEAD` de `SubtitleVx-dev` intactos. 0 instalaciones, 0 descargas, 0 commits.

---

## 2. Archivos inspeccionados

- `src/audio/pcm-worklet.ts`, `src/audio/pcm16.ts`, `src/audio/pcm-decode.ts`
- `src/moonshine-e2e-offscreen.ts`, `src/moonshine-e2e-offscreen.html`
- `scripts/pcm-convert-test.mjs`, `scripts/verify-dist.mjs`, `scripts/build.mjs`
- `dist/vendor/moonshine/stream.js`, `dist/vendor/moonshine/mic-transcriber.js`, `node_modules/@moonshine-ai/moonshine-wasm/dist/module.d.ts`

---

## 3. Diagnóstico del problema de frecuencia (`HECHO COMPROBADO`)

- `pcm-worklet.ts` emite frames mono de 128 muestras etiquetados con `globalThis.sampleRate` (`this.ctxRate`) sin remuestrear.
- Antes de Etapa 3A, `onFrame()` en `src/moonshine-e2e-offscreen.ts` guardaba `pcm.workletRate` solo como dato informativo, acumulaba bloques de 1600 muestras crudas en `PcmBatcher` (cuantizando `Float32 → Int16`), volvía a decodificar `Int16 → Float32` con `pcm16BytesToFloat32`, y llamaba `stream.addAudio(f32, 16000)` hardcodeando `16000`.
- Ante una entrada a 48 kHz o 44.1 kHz (comprobado en Etapa 2B/2C), esto producía un estiramiento temporal de `3.00×` / `2.70×` (`440 Hz → 146.67 Hz` / `160 Hz`).

---

## 4. Contrato verificado de Moonshine (`HECHO COMPROBADO`)

- En `@moonshine-ai/moonshine-wasm@0.1.5`:
  - `Stream.addAudio(audio: Float32Array, sampleRate: number, flags?)` pasa `(audio, sampleRate, flags)` a `RawStream.addAudio` y acumula `this.pending += audio.length / sampleRate` ([`stream.js:73-77`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/dist/vendor/moonshine/stream.js#L73-L77)).
  - La propia clase oficial `MicTranscriber` del paquete **resamplea explícitamente a `16000` Hz en JS (`resampleTo16k`) antes de llamar `stream.addAudio(resampled, 16000)`** ([`mic-transcriber.js:172-173`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/dist/vendor/moonshine/mic-transcriber.js#L172-L173)).
  - Por tanto, entregar `Float32Array` mono ya remuestreado deterministamente a `16000` Hz es la estrategia coherente con el contrato real verificado.

---

## 5. Algoritmo de remuestreo seleccionado y justificación

- **Algoritmo implementado (`SvxAudio.StreamingResampler` en [`src/audio/pcm16.ts`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/src/audio/pcm16.ts#L74-L178)):**
  - **Interpolación lineal de fase continua en streaming** con estado mínimo acotado O(1) (`prevSample`, `hasPrev`, `srcPos` en `[-1, ratio - 1)`), sin búferes crecientes.
  - **Fast-path 16 kHz → 16 kHz:** copia directa con `clamp1` a `[-1, 1]`, sin distorsión de fase ni deriva.
  - **Fronteras de bloque (quanta de 128 muestras):** `srcPos` avanza en `ratio = inputRate / targetRate` y traslada la fracción residual al siguiente bloque interpolando entre `prevSample` (última muestra del bloque anterior) y `chunk[0]` (primera del bloque actual), evitando saltos, pérdidas o duplicaciones.
  - **`flush()`:** emite la muestra final de frontera únicamente cuando `srcPos < 0` (corrigiendo el caso exacto de 48 kHz donde `pos === len` → `srcPos === 0`, evitando una muestra extra al final).
- **Acompañamiento (`SvxAudio.Float32Batcher`):** encuadra bloques exactos de `1600` muestras (`100 ms @ 16 kHz`) en `Float32Array` directo, eliminando la conversión redundante `Float32 → Int16 → Float32` hacia Moonshine.
- **Limitación documentada:** la interpolación lineal no aplica filtro FIR paso-bajo anti-aliasing; para voz humana (energía principal < 4 kHz frente a Nyquist 8 kHz a 16 kHz) el aliasing es despreciable, pero señales puras > 8 kHz a 44.1/48 kHz se plegarían al espectro base. Si en pruebas reales con música/ruido agudo se detectase degradación de WER (`HIPÓTESIS`), podrá añadirse un filtro IIR/FIR paso-bajo de orden bajo antes de diezmar.

---

## 6. Resultados detallados de las pruebas (`scripts/resample-test.mjs` — 48/48 PASS)

Tolerancias justificadas:
- **Conteo de muestras:** `±2` muestras respecto a `round(16000 * dur)` (margen por fase fraccional en tasas no enteras como `44100/16000 = 2.75625`).
- **Error de frecuencia (cruces por cero):** `<= 1.5 Hz` para `>= 1 s` (`<= 10 Hz` para `100 ms` por resolución finita de ventana de 0.1 s).
- **SNR frente a referencia analítica 16 kHz:** `>= 100 dB` (16 kHz), `>= 40 dB` (44.1/48 kHz tono 440 Hz), `>= 25 dB` (multifrecuencia hasta 2.5 kHz).
- **Continuidad entre bloques:** salto máximo entre frontera de bloques `<= 0.12` (pendiente analítica máxima de `0.5·sin(2π·440t)` a 16 kHz = `0.0864`).

| Caso (440 Hz, quanta 128) | Muestras salida | Esperadas | Duración (ms) | Freq salida (Hz) | Err freq (Hz) | SNR (dB) | Max jump frontera | Tiempo (ms) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `16000 Hz` · `100 ms` | 1,600 | 1,600 | 100.00 | 440.00 | 0.00 | 120.00 | 0.0862 | 0.202 |
| `16000 Hz` · `1 s` | 16,000 | 16,000 | 1000.00 | 440.00 | 0.00 | 120.00 | 0.0862 | 0.391 |
| `16000 Hz` · `10 s` | 160,000 | 160,000 | 10000.00 | 440.00 | 0.00 | 120.00 | 0.0862 | 0.830 |
| `44100 Hz` · `100 ms` | 1,601 | 1,600 | 100.06 | 439.73 | 0.27 | 68.90 | 0.0856 | 0.697 |
| `44100 Hz` · `1 s` | 16,001 | 16,000 | 1000.06 | 439.97 | 0.03 | 68.90 | 0.0863 | 0.289 |
| `44100 Hz` · `10 s` | 160,001 | 160,000 | 10000.06 | 440.00 | 0.00 | 68.90 | 0.0863 | 3.829 |
| `48000 Hz` · `100 ms` | 1,600 | 1,600 | 100.00 | 440.00 | 0.00 | 298.99 | 0.0863 | 0.034 |
| `48000 Hz` · `1 s` | 16,000 | 16,000 | 1000.00 | 440.00 | 0.00 | 278.71 | 0.0863 | 0.486 |
| `48000 Hz` · `10 s` | 160,000 | 160,000 | 10000.00 | 440.00 | 0.00 | 256.76 | 0.0863 | 3.792 |

Casos adicionales todos **PASS**:
- **Multifrecuencia (300 + 1000 + 2500 Hz):** picos Goertzel preservados (>10× piso de ruido); SNR `43.41 dB` (44.1 kHz) y `261.54 dB` (48 kHz).
- **Estéreo 48 kHz (L=0.8, R=0) → mono 16 kHz:** `440.00 Hz`, amplitud `0.400`.
- **Silencio 48 kHz:** `16,000` ceros exactos.
- **Extremos y clipping (`+2.5`, `-3.0`, `±5.0`):** estrictamente acotados a `[-1, 1]`, sin `NaN`/`Infinity`.
- **Último bloque incompleto + `Float32Batcher`:** `3` bloques completos + cola de `801` muestras drenada limpia (`pending() === 0`).
- **Validación defensiva:** `inputRate <= 0` y `targetRate <= 0` lanzan error explícito.

---

## 7. Latencia y memoria del remuestreador (`HECHO COMPROBADO`)

- **Latencia medida (10 s de audio a 48 kHz en quanta de 128):** **`3.35 ms`** totales (`0.000335×` tiempo real, < 0.01 ms por quantum de 2.67 ms).
- **Memoria:** estado interno O(1) (4 campos numéricos/booleanos); delta de heap JS medido durante la corrida completa de 10 s (incluyendo buffers temporales de prueba): **`+869 KB`**.

---

## 8. Cambios realizados (con mecanismo de reversión)

| Archivo (en `SubtitleVx-dev`) | Estado inicial (SHA-256) | Acción | Motivo | Reversión |
|---|---|---|---|---|
| `src/audio/pcm16.ts` | `1eef50e1...` | Modificado | Añadidos `SvxAudio.StreamingResampler` y `SvxAudio.Float32Batcher` (conservando 100% compatibilidad de `PcmBatcher` y funciones previas). | `git checkout -- src/audio/pcm16.ts` |
| `src/moonshine-e2e-offscreen.ts` | `6c51c6fe...` | Modificado | Integrado `StreamingResampler` + `Float32Batcher` en `onFrame()`, eliminada conversión redundante Float32→Int16→Float32 hacia Moonshine, añadida telemetría `inputRate`/`outputRate`/`resampled*` y limpieza en `cleanup()`. | `git checkout -- src/moonshine-e2e-offscreen.ts` |
| `src/asr/local-moonshine-loader.ts` | *(nuevo)* | Creado | Módulo cargador offline `TranscriberFromFiles` con validación de manifiesto, tamaños, SHA-256 y política cerrada anti-CDN. | Eliminar archivo |
| `scripts/resample-test.mjs` | *(nuevo)* | Creado | Suite determinista de 48 checks para remuestreo y `Float32Batcher`. | Eliminar archivo |
| `scripts/local-moonshine-loader-test.mjs` | *(nuevo)* | Creado | Suite unitaria de 11 checks con mocks/buffers sintéticos para el cargador offline. | Eliminar archivo |
| `ETAPA3A_INFORME.md` | *(nuevo)* | Creado | Informe de cierre obligatorio de Etapa 3A. | Eliminar archivo |

---

## 9. Resultados de build, check, verify y test (`HECHO COMPROBADO`)

| Comando | Exit Code | Resultado |
|---|---:|---|
| `node scripts/resample-test.mjs` | `0` | **PASS (48/48 checks)** |
| `node scripts/local-moonshine-loader-test.mjs` | `0` | **PASS (11/11 checks)** |
| `npm run check` (`tsc --noEmit -p tsconfig.json`) | `0` | **PASS (0 errores)** |
| `npm run build` (`node scripts/build.mjs`) | `0` | **PASS** (`dynamic0 OK`, `manifest OK`, `classic OK`) |
| `npm run verify` (`node scripts/verify-dist.mjs`) | `0` | **PASS** (`manifiesto MV3 valido, runtime completo, sin fugas de laboratorio [producto]`) |
| `npm test` (15 suites existentes) | `0` | **PASS (15/15 suites, 575 checks)** |

---

## 10. Estado de pruebas E2E (`tools/etapa2/run.mjs` sobre el nuevo `dist/`)

- **Pre-launch / `T2.1` (`4.07 GB` RAM libre):** **PASS** — el nuevo `dist/` cargó en Chromium `143.0.7499.4`, registró Service Worker, 8/8 recursos HTTP 200, 0 errores CSP, 0 excepciones (`JSHeapUsedSize = 2.22 MB`).
- **`T2.2`–`T2.6`:** **BLOCKED** — antes de `T2.2` la RAM libre bajó a `3.82 GB` (< `4.00 GB`), por lo que el gate de memoria detuvo limpiamente el resto de pruebas, cerró Chromium y eliminó el perfil temporal (`cleanedUp: true`, `personalProfileTouched: false`).
- `T2.5` sigue requiriendo gesto humano `activeTab` y `T2.6` sigue bloqueada sin pesos reales de Moonshine.

---

## 11. Preparación del cargador offline (`src/asr/local-moonshine-loader.ts`)

- **Contrato implementado:** `loadLocalMoonshineTranscriber({ manifest, reader, transcriberLoader, sha256Hex?, requiredFiles? })`.
- **Validaciones estrictas:** `schemaVersion === 1`, `modelArchCode === 2` (`TinyStreaming`), presencia obligatoria de los 7 archivos canónicos (`frontend.ort`, `encoder.ort`, `adapter.ort`, `cross_kv.ort`, `decoder_kv.ort`, `streaming_config.json`, `tokenizer.bin`), rechazo de *path traversal* (`..`), verificación exacta de `bytes` y `sha256` (hex-64) antes de invocar `transcriberLoader.load({ files: Map<string, Uint8Array>, modelArch: 2 })`.
- **Política cerrada (*fail-closed*):** cualquier fallo lanza `LocalModelError` tipado (`LOCAL_MODEL_MANIFEST_INVALID`, `LOCAL_MODEL_MISSING_FILE`, `LOCAL_MODEL_SIZE_MISMATCH`, `LOCAL_MODEL_HASH_MISMATCH`, `LOCAL_MODEL_ARCH_UNSUPPORTED`) sin invocar jamás el loader ni CDN.
- **Pruebas (`scripts/local-moonshine-loader-test.mjs`):** **11/11 checks PASS** (camino feliz sin `language`, archivo faltante, tamaño incorrecto, SHA-256 corrupto, manifiesto incompleto, arquitectura inválida y path traversal).
- **Empaquetado en `dist/`:** `dist/asr/local-moonshine-loader.js` se compila limpiamente y pasa `npm run verify`; **no contiene modelos falsos ni pesos sintéticos**.

---

## 12. Verificación de integridad del proyecto original (`HECHO COMPROBADO`)

- `C:\Users\sant1\Downloads\bk\SubtitleVx\SubtitleVx`: `HEAD` (`9cadff8a...`) y SHA-256 de `git status --porcelain` (`62ec96cf...`) **idénticos antes y después**.
- `SubtitleVx-dev`: `src/manifest.json` (`5c153021...`), `package.json`, `package-lock.json` (`c883b363...`) y `HEAD` (`0dd4e8b4...`) **sin cambios**.
- Perfiles temporales remanentes en `.test-profiles/`: **0**.
- 0 descargas, 0 instalaciones, 0 commits, 0 servicios externos contactados.

---

## 13. Riesgos y limitaciones

1. **Sin filtro anti-aliasing FIR en `StreamingResampler`:** aceptable para voz (< 4 kHz), pero frecuencias > 8 kHz en fuentes a 44.1/48 kHz sufrirían aliasing (`HIPÓTESIS` a vigilar en benchmarks reales de voz + música).
2. **`moonshine-e2e-offscreen.ts` aún no cablea `loadLocalMoonshineTranscriber` en `startStt()`:** se mantiene intencionadamente desacoplado hasta que en Etapa 3B existan pesos reales verificados en `vendor/models/` para no romper la sesión existente antes del aprovisionamiento.
3. **RAM libre en el límite (~3.8–4.4 GB):** dificulta correr toda la suite E2E `T2.1`–`T2.5` + futuros modelos ASR/MT en una sola pasada sin liberar más RAM.

---

## 14. Recomendación para Etapa 3B (`RECOMENDACIÓN`)

1. **Aprovisionamiento autorizado de pesos reales `Moonshine TinyStreaming EN` (MIT, ~49 MB):** fijar revisión upstream exacta, confirmar texto de licencia MIT de la card/tag, generar `vendor/models/moonshine-tiny-streaming-en/manifest.sha256.json` y actualizar `scripts/build.mjs` + `scripts/verify-dist.mjs` (bloqueando explícitamente cualquier URL de `download.moonshine.ai`).
2. **Conectar `loadLocalMoonshineTranscriber` en `src/moonshine-e2e-offscreen.ts`** eliminando `Transcriber.load({ language: "en" })` (cero CDN).
3. **Validar `T2.6` real (100% offline, 0 peticiones externas en CDP)** con 1–3 fixtures de voz inglesa de dominio público en `samples/` y medir WER, latencia y consumo real de RAM en Chrome/Chromium aislado.
