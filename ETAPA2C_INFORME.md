# INFORME DE CIERRE — ETAPA 2C (SUBTITLEVX-DEV)
## Validación controlada E2E y preparación de Etapa 3

**Fecha:** 2026-12-22  
**Directorio exclusivo autorizado:** `C:\Users\sant1\Downloads\bk\SubtitleVx\SubtitleVx-dev`  
**Evidencia primaria de ejecución:** [`tools/etapa2/results/latest.json`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/tools/etapa2/results/latest.json)

> **Convención de rigor:** Cada afirmación distingue explícitamente entre **HECHO COMPROBADO** (medición directa, ejecución real o lectura de código/ficha oficial), **HIPÓTESIS** (inferencia técnica pendiente de validación) y **RECOMENDACIÓN** (propuesta técnica pendiente de autorización).

---

## 1. Resumen ejecutivo

- **Ejecución E2E controlada en Chromium aislado (`143.0.7499.4`):** Se midieron **4.70 GB** de RAM libre (umbral ≥ 4.00 GB cumplido) y se ejecutó `node tools/etapa2/run.mjs` con perfil temporal bajo `.test-profiles/` (limpiado automáticamente al cierre, sin tocar tu perfil personal).
  - **T2.1 (Carga MV3):** **PASS**
  - **T2.2 (Offscreen Document + CDP):** **PASS** (`offscreenCdpAttached: true`, `e2e-ping` → `pong: true`, cierre a `0` documentos)
  - **T2.3 (WASM `dynamic0` bajo CSP MV3):** **PASS** (inicialización real en `128 ms`, heap lineal WASM `64 MiB`, `0` errores CSP/excepciones, llamada nativa real `diarizationDependencies()`)
  - **T2.4 (AudioContext y AudioWorklet 16 kHz / 48 kHz / reinicio):** **PASS** con **hallazgo confirmado**: Chromium respeta `{ sampleRate: 16000 }` en este entorno (`actualCtxRate = 16000`), pero a `48 kHz` se confirmó `resamplingGapDetected: true` (emite `46,473` muestras/s sin resampling).
  - **T2.5 (`tabCapture`):** **BLOCKED** por requerimiento real de gesto humano `activeTab` de Chromium (sin modificar `manifest.json`).
  - **T2.6 (Integración ASR):** **BLOCKED** por doble causa: RAM al llegar a T2.6 cayó a `3.97 GB` (< `4.00 GB`) y ausencia de pesos locales de Moonshine en disco.
- **Contrato verificado de `stream.addAudio()`:** En `@moonshine-ai/moonshine-wasm@0.1.5`, `Stream.addAudio(audio, sampleRate)` usa `sampleRate` para `this.pending += audio.length / sampleRate` y lo pasa a C++ `RawStream.addAudio`, **pero** la propia clase oficial `MicTranscriber` de Moonshine (`mic-transcriber.js:172-173`) **resamplea explícitamente a 16 kHz en JS (`resampleTo16k`) antes de llamar `stream.addAudio(resampled, 16000)`**. Por tanto, no debemos depender únicamente de pasar `effectiveRate`; la corrección segura propuesta combina validación de tasa + resampling determinista a 16 kHz cuando `workletRate !== 16000`.
- **Matriz de licencias corregida:** Actualizada con fuentes oficiales: **Bergamot / Firefox Translations** (`MPL-2.0` para código y modelos actuales de Mozilla), **OPUS-MT `Helsinki-NLP/opus-mt-en-es`** (`Apache-2.0` en ficha oficial; conversión ONNX debe auditarse por separado), y **Moonshine `TinyStreaming EN`** (`MIT` en `LICENSE` oficial; confirmar tag exacto de la versión al aprovisionar).
- **Integridad:** `SubtitleVx` (original), `src/`, `scripts/`, `src/manifest.json`, `package.json`, `package-lock.json` y `HEAD` de `SubtitleVx-dev` permanecen **100% intactos**.

---

## 2. Medición de RAM y decisión de ejecución

| Medición | Timestamp (UTC) | RAM Total | RAM Libre | Umbral | Decisión |
|---|---|---:|---:|---|---|
| Pre-check PowerShell | `2026-12-22T19:21:54.840Z` | 15.73 GB | **4.70 GB** | ≥ 4.00 GB | **EJECUTAR** `node tools/etapa2/run.mjs` |
| Harness `pre-launch` | `2026-12-22T19:22:23.492Z` | 15.73 GB | **4.70 GB** | ≥ 4.00 GB | Lanzar Chromium aislado |
| Antes de `T2.1` | `2026-12-22T19:22:23.497Z` | 15.73 GB | **4.70 GB** | ≥ 4.00 GB | Ejecutar `T2.1` |
| Antes de `T2.2` | `2026-12-22T19:22:24.621Z` | 15.73 GB | **4.24 GB** | ≥ 4.00 GB | Ejecutar `T2.2` |
| Antes de `T2.3` | `2026-12-22T19:22:28.048Z` | 15.73 GB | **4.25 GB** | ≥ 4.00 GB | Ejecutar `T2.3` |
| Antes de `T2.4` | `2026-12-22T19:22:28.230Z` | 15.73 GB | **4.04 GB** | ≥ 4.00 GB | Ejecutar `T2.4` |
| Antes de `T2.5` | `2026-12-22T19:22:31.897Z` | 15.73 GB | **4.00 GB** | ≥ 4.00 GB | Ejecutar `T2.5` |
| Antes de `T2.6` | `2026-12-22T19:22:31.982Z` | 15.73 GB | **3.97 GB** | ≥ 4.00 GB | **DETENER (`BLOCKED`)** |

---

## 3. Resultados T2.1–T2.5, con evidencias (HECHOS COMPROBADOS)

Entorno ejecutado: Playwright `1.57.0`, Chromium `143.0.7499.4`, perfil temporal `C:\Users\sant1\Downloads\bk\SubtitleVx\SubtitleVx-dev\.test-profiles\etapa2-1797967343492-ec51538b` (`isTemporary: true`, `insideTestProfiles: true`, `personalProfileTouched: false`, `cleanedUp: true`).

| Prueba | Estado | Evidencia exacta (`tools/etapa2/results/latest.json`) |
|---|---|---|
| **T2.1 — Carga MV3** | **PASS** | Extensión cargada (`hlchhnpfamojmjgibafbgepobmjnmghd`), Manifest V3 (`tabCapture`, `offscreen`, `activeTab`, `scripting`), Service Worker registrado (`service-worker.js`), 8/8 recursos esperados HTTP 200, `moonshine.wasm` SHA-256 `5975a22e...`, 0 excepciones, 0 errores CSP. `JSHeapUsedSize` popup = `2.22 MB` (`2,215,304 B`). |
| **T2.2 — Offscreen Document** | **PASS** | START (`tr-only`) creó `1` documento Offscreen (`moonshine-e2e-offscreen.html`). CDP adjuntado directamente al target Offscreen (`offscreenCdpAttached: true`, `targetId: 0E84410DCD76965037C0732A30DB7341`). `e2e-ping` respondió `pong: true` (`phase: "STT"`, `runId: sess-1797967345000-108766`). STOP devolvió `IDLE` y cerró a `0` documentos Offscreen sin excepciones. |
| **T2.3 — WASM `dynamic0`** | **PASS** | Bajo CSP MV3 real (`script-src 'self' 'wasm-unsafe-eval'`), `import(vendor/moonshine/index.js)` + `loadMoonshineModule()` inicializó en **`128 ms`**, `HEAPU8.byteLength = 67,108,864 B` (**64 MiB**), `0` errores CSP, `0` excepciones, y ejecutó `diarizationDependencies()` con retorno real (`string`). `JSHeapUsedSize` tras WASM = `5.07 MB` (`5,066,560 B`). |
| **T2.4 — AudioContext y AudioWorklet** | **PASS** | • **16 kHz:** `actualCtxRate: 16000`, `workletRate: 16000`, `148` frames, `0` outOfOrder, `11` bloques (`17,600` muestras en `1204 ms` → `14,618` muestras/s), `maxAbs: 0.25`, `closedState: "closed"`.<br>• **48 kHz:** `actualCtxRate: 48000`, `workletRate: 48000`, `448` frames, `0` outOfOrder, `35` bloques (`56,000` muestras en `1205 ms` → `46,473` muestras/s, **3×**), `resamplingGapDetected: true`.<br>• **Reinicio 16 kHz:** `152` frames, `12` bloques (`19,200` muestras en `1203 ms` → `15,960` muestras/s), `closedState: "closed"`. |
| **T2.5 — `tabCapture`** | **BLOCKED** | `chrome.tabCapture.getMediaStreamId({ targetTabId: 582183045 })` rechazado por Chromium: `"Extension has not been invoked for the current page (see activeTab permission). Chrome pages cannot be captured."` (`requiresHumanGesture: true`). |

*(Nota de observabilidad en `cdp.failedLoads`: se registraron 2 `net::ERR_ABORTED` en `moonshine.mjs`/`moonshine.wasm` procedentes de los `fetch()` de comprobación de existencia en T2.1 al cerrarse/navegar sin leer el cuerpo; en T2.3 ambos cargaron e inicializaron correctamente con 0 errores).*

---

## 4. Resultados BLOCKED y causas

| Prueba | Estado | Causa exacta comprobada |
|---|---|---|
| **T2.5 — `tabCapture`** | **BLOCKED** | El modelo de permisos MV3 de Chromium exige una invocación genuina de la acción del navegador (gesto humano en toolbar) sobre la pestaña objetivo para conceder `activeTab` temporal. Abrir `popup.html` por URL desde Playwright no concede `activeTab`. No se modificó `manifest.json` ni se simuló un PASS. |
| **T2.6 — Integración ASR** | **BLOCKED** | (1) Gate de RAM activado al caer la RAM libre a `3.97 GB` (< `4.00 GB`) tras T2.5; (2) no existen pesos locales del modelo Moonshine (`.ort`/`tokenizer.bin`) en `SubtitleVx-dev` y está prohibido descargar modelos en esta etapa. |

---

## 5. Diagnóstico definitivo de frecuencia de audio

Respuestas punto por punto con evidencia:

1. **Qué frecuencia devuelve realmente `AudioContext.sampleRate` (HECHO COMPROBADO en T2.4):**
   - Al pedir `new AudioContext({ sampleRate: 16000 })`, Chromium 143 en Windows 11 devolvió `actualCtxRate: 16000`.
   - Al pedir `new AudioContext({ sampleRate: 48000 })`, devolvió `actualCtxRate: 48000`.
2. **Qué frecuencia recibe y declara el AudioWorklet (HECHO COMPROBADO en T2.4):**
   - [`src/audio/pcm-worklet.ts:27`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/src/audio/pcm-worklet.ts#L27) lee `globalThis.sampleRate` y emitió `workletRate: 16000` en el caso 16 kHz y `workletRate: 48000` en el caso 48 kHz.
3. **Si Chrome respeta `{ sampleRate: 16000 }` en el entorno real (HECHO COMPROBADO en T2.4 / HIPÓTESIS para otros equipos):**
   - **Comprobado:** en este equipo (Windows 11 + Chromium 143) sí respetó `16000` Hz.
   - **Hipótesis / riesgo de portabilidad:** la especificación Web Audio permite al navegador ajustar o fallar/ignorar tasas no soportadas en ciertos backends de audio; además, cualquier ruta que pase un contexto a 44.1/48 kHz al worklet actual queda desprotegida.
4. **Si la conversión de canales y el procesamiento conservan correctamente la frecuencia (HECHO COMPROBADO):**
   - El downmix a mono (`sum / count` en `pcm-worklet.ts:39-43`) conserva la frecuencia de muestreo original sin alterarla.
   - `PcmBatcher` (`src/audio/pcm16.ts:47-72`) agrupa bloques fijos de `1600` muestras sin resampling. En T2.4 (48 kHz) y en [`tools/etapa2/audio-rate-diag-test.mjs`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/tools/etapa2/audio-rate-diag-test.mjs) (16 kHz, 44.1 kHz y 48 kHz), se confirmó que sin resampling las muestras a 48 kHz se emiten a `3×` velocidad (`46,473` muestras/s reales) y, al etiquetarse como `16000` en `moonshine-e2e-offscreen.ts:638-639`, producen estiramiento temporal `3×` y caída de tono (`440 Hz → 146.67 Hz`).
5. **Cuantización redundante (HECHO COMPROBADO):**
   - `moonshine-e2e-offscreen.ts` convierte `Float32 → Int16` en `PcmBatcher` y vuelve a convertir `Int16 → Float32` en `pcm16BytesToFloat32` (`SNR = 89.61 dB`, `maxAbsErr = 0.00003`). Aunque el SNR es alto, es trabajo innecesario para el motor Moonshine local (que consume `Float32Array` directamente).

---

## 6. Contrato verificado de `stream.addAudio()` (HECHO COMPROBADO)

Inspeccionado directamente en [`dist/vendor/moonshine/stream.js:73-77`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/dist/vendor/moonshine/stream.js#L73-L77), [`node_modules/@moonshine-ai/moonshine-wasm/dist/module.d.ts:39-45`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/node_modules/@moonshine-ai/moonshine-wasm/dist/module.d.ts#L39-L45) y [`dist/vendor/moonshine/mic-transcriber.js:22,169-175,304-319`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/dist/vendor/moonshine/mic-transcriber.js#L169-L175):

- **Firma exacta:** `addAudio(audio: Float32Array, sampleRate: number, flags?: TranscribeFlags): void`.
- **Comportamiento del wrapper JS (`stream.js:73-77`):**
  1. Invoca `this.raw.addAudio(audio, sampleRate, flags)` en el bridge C++/WASM.
  2. Acumula `this.pending += audio.length / sampleRate` para gobernar el gate de `stream.transcribe()` (`DEFAULT_UPDATE_INTERVAL = 0.5 s`).
- **Hallazgo crítico en `mic-transcriber.js:172-173`:** La propia clase oficial `MicTranscriber` del paquete `@moonshine-ai/moonshine-wasm@0.1.5` **NO confía en pasar `audioContext.sampleRate` crudo**; primero ejecuta `resampleTo16k(chunk, inputSampleRate)` en JS (interpolación lineal a `TARGET_SAMPLE_RATE = 16000`) y luego llama `this.stream.addAudio(resampled, 16000, this.flags)`.
- **Conclusión de contrato:** Aunque `RawStream.addAudio` acepta un parámetro `sampleRate`, el camino oficialmente soportado y probado por el propio autor del binding WASM en navegador es **entregar `Float32Array` mono ya remuestreado a `16000` Hz** y pasar `16000`.

---

## 7. Propuesta de parche de audio (SIN APLICAR)

**Objetivo:** Garantizar deterministamente entrada mono 16 kHz real a `PcmBatcher` y `stream.addAudio(f32, 16000)` incluso si `AudioContext.sampleRate !== 16000` (44.1 kHz o 48 kHz), sin romper los contratos existentes.

- **Archivos afectados (propuesta para Etapa 3):**
  1. `src/audio/pcm16.ts` (o nuevo helper clásico `src/audio/resample.ts`): añadir función pura y determinista `resampleMonoLinear(input: Float32Array, inputRate: number, targetRate = 16000): Float32Array` (con mantenimiento de fase/fracción entre chunks para evitar clics en bordes de quantum de 128 muestras; si `inputRate === targetRate`, retorno directo *zero-copy*).
  2. `src/moonshine-e2e-offscreen.ts` (`onFrame`, líneas 604–653):
     - Leer `const frameRate = (typeof m.sampleRate === "number" && m.sampleRate > 0) ? m.sampleRate : (pcm.ctxRate || 16000);`.
     - Si `frameRate !== 16000`, aplicar el resampler determinista antes de `batcher.push(...)` y registrar el evento en métricas (`pcm.resampledFrames++`).
     - Mantener `stream.addAudio(f32, 16000)` y `fedMs = Math.round((pcm.pcmSamples / 16000) * 1000)` ahora **matemáticamente garantizados** a 16 kHz.
- **Pruebas de regresión previstas:**
  - Extender `scripts/pcm-convert-test.mjs` o añadir `scripts/resample-test.mjs` con señales deterministas 440 Hz a **16 kHz**, **44.1 kHz** y **48 kHz**, exigiendo frecuencia estimada `440 ± 2 Hz`, `10` bloques/s y `1000 ms` percibidos en las tres tasas.
- **Plan de reversión:** `git checkout -- src/audio/pcm16.ts src/moonshine-e2e-offscreen.ts` (y borrar `scripts/resample-test.mjs` si se añadió).

---

## 8. Corrección de la matriz de licencias y traducción local

Matriz corregida conforme a las fichas oficiales verificadas (`mozilla/translations`, `mozilla/translations/issues/1434`, `Helsinki-NLP/opus-mt-en-es`, `moonshine-ai/moonshine/blob/main/LICENSE`):

| Componente | Código / Runtime | Pesos originales | Conversiones / Cuantizaciones | Licencia | Obligaciones de redistribución | Tamaño documentado | Requisitos de RAM *(etiquetados)* | Compatibilidad MV3 / CSP | Viabilidad 100% offline post-instalación |
|---|---|---|---|---|---|---|---|---|---|
| **Bergamot / Firefox Translations (EN→ES)** | `browsermt/bergamot-translator` / `mozilla/translations` (WASM) | Modelos Mozilla Firefox Translations EN→ES | Cuantización int8 + vocab + shortlist producidos por pipeline Mozilla | **MPL-2.0** (código y modelos actuales documentados por Mozilla; ver `mozilla/translations` e issue `#1434`) | Incluir texto MPL-2.0, avisos de copyright y publicar modificaciones a archivos cubiertos por MPL-2.0 | ~15–25 MB *(documentado en modelos Firefox Translations int8; confirmar bytes exactos al fijar release)* | **ESTIMADO:** ~100–250 MB *(pendiente de medición reproducible en navegador)* | **HIPÓTESIS:** WASM SIMD viable; **requiere auditar** ausencia de `new Function`/`eval` bajo CSP MV3 | **Sí** (empaquetado local en extensión o almacenamiento local sin red) |
| **OPUS-MT EN→ES (`Helsinki-NLP/opus-mt-en-es`)** | MarianMT (`MIT`) / `onnxruntime-web` (`MIT`) / `@huggingface/transformers` (`Apache-2.0`) | `Helsinki-NLP/opus-mt-en-es` (~77.5–79M params) | **Separada:** conversión ONNX + cuantización int8/q8 **debe auditarse por separado** (procedencia, commit/revisión y licencia de la conversión, o conversión propia reproducible desde el checkpoint Apache-2.0) | **Apache-2.0** (pesos originales según ficha oficial Hugging Face); runtime `MIT`/`Apache-2.0` | Incluir texto `Apache-2.0` + archivo `NOTICE` + atribución de `Helsinki-NLP` y runtime | ~300–350 MB PyTorch FP32 *(ficha oficial)*; conversión ONNX int8: **ESTIMADO** ~75–150 MB *(confirmar al auditar/convertir)* | **ESTIMADO:** ~300–500 MB *(pendiente de medición reproducible)* | **Alta (HECHO COMPROBADO en proyecto):** `onnxruntime-web` WASM es compatible con `wasm-unsafe-eval` | **Sí** (cargando archivos ONNX + tokenizer desde la extensión) |
| **Moonshine ASR (`TinyStreaming EN`)** | `@moonshine-ai/moonshine-wasm@0.1.5` (`dynamic0` build) + ORT 1.23 embebido | `moonshine-ai/moonshine-streaming-tiny` (~34M params) | Artefactos `.ort` + `tokenizer.bin` + `streaming_config.json` oficiales | **MIT** (código, runtime y modelos streaming/EN según `moonshine-ai/moonshine/blob/main/LICENSE`; **confirmar tag/revisión exacta** al aprovisionar pesos) | Conservar copyright y texto MIT (`MOONSHINE-LICENSE.txt`, `NOTICE`, `ONNX-RUNTIME-LICENSE.txt`) | Runtime `moonshine.wasm`: **13.19 MB (MEDIDO)**; pesos `TinyStreaming EN`: **49.1 MB (MEDIDO en `FASE-1-POC-1B-5.md:64`)** | **MEDIDO (parcial):** heap lineal WASM vacío **64 MiB** (T2.3); JSHeap con modelo EN-30 **57–63 MB** (`FASE-1-POC-1B-5.md:73`); RSS total proceso pendiente de medir en T2.6 | **HECHO COMPROBADO (T2.3 PASS):** `dynamic0` carga y ejecuta en `128 ms` con `0` errores CSP | **Sí**, mediante `TranscriberFromFiles` sin CDN |
| **NLLB-200** | `onnxruntime-web` / `transformers.js` | Meta NLLB-200 | Conversión ONNX | **CC-BY-NC-4.0 (NO COMERCIAL)** | Prohibido uso comercial | ~600 MB–1.2 GB | **ESTIMADO:** >1.5 GB | Limitada por RAM | **DESCARTADO por licencia** |

---

## 9. Estado de Bergamot y OPUS-MT (sin declarar ganador prematuro)

- **Bergamot / Firefox Translations:** Licencia `MPL-2.0` verificada para código y modelos actuales de Mozilla; tamaño compacto muy favorable para extensión MV3. **Incógnita abierta (HIPÓTESIS):** falta verificar empíricamente en un smoke test MV3 si el binario WASM oficial de Bergamot cumple CSP `script-src 'self' 'wasm-unsafe-eval'` sin `new Function`/`eval` y medir latencia/calidad EN→ES real en Chrome.
- **OPUS-MT (`Helsinki-NLP/opus-mt-en-es`):** Pesos originales verificados bajo `Apache-2.0` (ficha oficial Hugging Face); `onnxruntime-web` ya tiene compatibilidad probada con MV3. **Incógnita abierta:** requiere elegir o producir una conversión ONNX cuantizada con procedencia, hash y licencia verificados, y medir tamaño/RAM/latencia reales.
- **Conclusión honesta:** **No se declara ganador aún.** Ambos pasan a evaluación empírica controlada en Etapa 4 (CSP MV3 + benchmark reproducible EN→ES + medición real de RAM y latencia).

---

## 10. Diseño definitivo preparado para `TranscriberFromFiles` (Etapa 3, sin implementar)

1. **Verificación del manifiesto exacto del WASM:**
   - Al ejecutar `loadMoonshineModule()`, consultar `module.sttDependencies("en", String(ModelArch.TinyStreaming), false)` para confirmar la lista exacta de nombres canónicos y tamaños esperados por `moonshine.wasm@0.1.5` (`frontend.ort`, `encoder.ort`, `adapter.ort`, `cross_kv.ort`, `decoder_kv.ort`, `streaming_config.json`, `tokenizer.bin`).
2. **Manifiesto de integridad SHA-256 (`vendor/models/moonshine-tiny-streaming-en/manifest.sha256.json`):**
   ```json
   {
     "schemaVersion": 1,
     "modelId": "moonshine-tiny-streaming-en",
     "modelArch": "tiny_streaming",
     "modelArchCode": 2,
     "language": "en",
     "upstreamRef": "<tag-o-commit-exacto>",
     "license": "MIT",
     "files": [
       { "name": "frontend.ort", "bytes": 0, "sha256": "<hex-64>" },
       { "name": "encoder.ort", "bytes": 0, "sha256": "<hex-64>" },
       { "name": "adapter.ort", "bytes": 0, "sha256": "<hex-64>" },
       { "name": "cross_kv.ort", "bytes": 0, "sha256": "<hex-64>" },
       { "name": "decoder_kv.ort", "bytes": 0, "sha256": "<hex-64>" },
       { "name": "streaming_config.json", "bytes": 0, "sha256": "<hex-64>" },
       { "name": "tokenizer.bin", "bytes": 0, "sha256": "<hex-64>" }
     ]
   }
   ```
3. **Política de empaquetado en `dist/` y cambios mínimos requeridos:**
   - `scripts/build.mjs`: añadir `copyLocalAsrModel()` que copie `vendor/models/moonshine-tiny-streaming-en/*` a `dist/vendor/models/moonshine-tiny-streaming-en/`, **verificando cada archivo contra `manifest.sha256.json`** (fallo duro en build si falta un archivo o falla cualquier SHA-256) y copiando `LICENSE.txt`.
   - `scripts/verify-dist.mjs`: validar presencia y consistencia de `dist/vendor/models/moonshine-tiny-streaming-en/manifest.sha256.json` + `LICENSE.txt` y prohibir cualquier URL de `download.moonshine.ai` en código first-party.
   - Runtime (`src/asr/local-moonshine-loader.ts` + `src/moonshine-e2e-offscreen.ts`): cargar cada archivo con `fetch(chrome.runtime.getURL("vendor/models/moonshine-tiny-streaming-en/" + f.name))`, verificar `byteLength` (y SHA-256 con `crypto.subtle.digest` en modo verificación), construir `Map<string, Uint8Array>` y llamar `Transcriber.load({ files, modelArch: ModelArch.TinyStreaming, module })`.
4. **Bloqueo estricto anti-CDN / anti-descarga automática:**
   - **Nunca** invocar `Transcriber.load({ language, ... })` (Catalog path) ni `AssetDownloader`.
   - Pasar siempre `files` (entra por `isFromFiles` en `transcriber.js:79`) y NO activar `identify_speakers` (evita `addDiarizationModels` → `AssetDownloader`).
   - Reforzar en `verify-dist.mjs` que ningún archivo first-party invoque `downloadManifest` ni contenga URLs remotas (`https://download.moonshine.ai`), y validar en E2E que `cdp.requests` externos sean estrictamente `0`.

---

## 11. Integridad del repositorio original y del proyecto dev (HECHO COMPROBADO)

- **Proyecto original (`C:\Users\sant1\Downloads\bk\SubtitleVx\SubtitleVx`):**
  - `HEAD`: `9cadff8a8c4974b25f32a7462cc1a650ac567434` (**intacto**).
  - SHA-256 de `git status --porcelain`: `62ec96cf4abf8cdfd07fa326e8620e575ee33ba063e7e6f81442719bbbe2cd74` (**intacto**).
- **Proyecto dev (`SubtitleVx-dev`):**
  - `HEAD`: `0dd4e8b464232697ff0ee7c2a3e024232bd2a29e` (**sin commits nuevos**).
  - `src/manifest.json`: SHA-256 `5c153021b6975d73f595cc01e5f366aa44f4288604298c2247fedc92ebb1a52a` (**intacto**).
  - `package-lock.json`: SHA-256 `c883b363e47d0a8492dc434ca093c0d1ce56f6296af785b1b297c4e5164d22ae` (**intacto**).
  - `src/` y `scripts/`: **0 archivos modificados**.
  - Perfil temporal `.test-profiles/etapa2-1797967343492-ec51538b`: **eliminado limpiamente (`cleanedUp: true`)**; perfil personal **no tocado**.
  - **0 instalaciones, 0 descargas de modelos/paquetes, 0 procesos de usuario cerrados.**

---

## 12. Archivos creados o modificados en Etapa 2C

| Ruta (relativa a `SubtitleVx-dev`) | Acción | Motivo |
|---|---|---|
| `tools/etapa2/results/latest.json` | Actualizado | Evidencia JSON real de la ejecución de `T2.1`–`T2.5` en Chromium `143.0.7499.4`. |
| `ETAPA2C_INFORME.md` | Creado | Informe de cierre obligatorio de Etapa 2C. |

*(Ningún archivo de `src/`, `scripts/`, `package.json`, `package-lock.json` ni `SubtitleVx/` fue modificado).*

---

## 13. Riesgos y siguientes acciones (RECOMENDACIONES)

1. **Riesgo de RAM ajustada (~4.0–4.7 GB libres):** Durante la ejecución de `T2.1`–`T2.5`, la RAM libre bajó de `4.70 GB` a `3.97 GB` (~730 MB consumidos por Chromium + WASM `dynamic0`). Al cargar pesos ASR + MT locales en Etapa 3–4, el presupuesto de memoria será crítico → medir RSS y heap en cada hito.
2. **Siguiente acción recomendada (Etapa 3, previa autorización):**
   - Aplicar el parche mínimo de resampling determinista a 16 kHz (Sección 7) + pruebas unitarias 16 / 44.1 / 48 kHz.
   - Autorizar el aprovisionamiento local verificado (SHA-256 + licencia MIT exacta) de `Moonshine TinyStreaming EN`, implementar `TranscriberFromFiles` anti-CDN y ejecutar `T2.6` real con fixtures locales de voz en `samples/`.
3. **Acción posterior (Etapa 4):** Benchmark reproducible en navegador MV3 de **Bergamot (MPL-2.0)** vs **OPUS-MT ONNX (Apache-2.0)** para elegir el motor EN→ES local con datos medidos de CSP, RAM, latencia y calidad.
