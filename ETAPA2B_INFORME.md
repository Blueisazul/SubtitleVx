# INFORME DE CIERRE — ETAPA 2B (SUBTITLEVX-DEV)
## Preparación autónoma offline-first

**Fecha:** 2026-12-22  
**Directorio exclusivo de trabajo:** `C:\Users\sant1\Downloads\bk\SubtitleVx\SubtitleVx-dev`  
**Alcance:** Investigación local, diagnóstico estático y pruebas ligeras en Node sobre ASR offline (Moonshine), resampling de audio, comparativa de traducción local EN→ES, auditoría del harness de Etapa 2 y verificación controlada de RAM.

> **Convención de rigor aplicada:** Cada hallazgo distingue explícitamente entre **HECHO COMPROBADO** (evidencia directa de código, binarios o ejecución), **HIPÓTESIS** (inferencia técnica pendiente de prueba en navegador real) y **RECOMENDACIÓN** (propuesta sujeta a aprobación antes de modificar producto).

---

## 1. Resumen ejecutivo

- **Frente A (Moonshine 100% offline):** **HECHO COMPROBADO** que `@moonshine-ai/moonshine-wasm@0.1.5` soporta carga 100% en memoria sin CDN mediante `Transcriber.load({ files, modelArch })` (`TranscriberFromFiles`) o `Transcriber.loadFromUrls(map, { modelArch })` apuntando a `chrome.runtime.getURL(...)`. Sin embargo, **0 pesos de modelo** (`.ort`/`.onnx`/`tokenizer.bin`) existen actualmente en disco en `SubtitleVx-dev/` ni en `SubtitleVx/`. Se entrega el diseño completo de carga offline y la lista exacta de archivos canónicos extraídos de `moonshine.wasm`.
- **Frente B (Audio y resampling):** **HECHO COMPROBADO** mediante inspección estática y prueba unitaria sintética determinista ([`tools/etapa2/audio-rate-diag-test.mjs`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/tools/etapa2/audio-rate-diag-test.mjs), **4/4 checks PASS**): el pipeline `pcm-worklet.ts` → `PcmBatcher` → `moonshine-e2e-offscreen.ts` **no realiza resampling** si `AudioContext.sampleRate !== 16000` y **hardcodea `16000`** al llamar `stream.addAudio(f32, 16000)`. Con entrada a 48 kHz sin resampler, el audio sufre un estiramiento temporal 3× y caída de tono de `440 Hz → 146.67 Hz` (destruye ASR). Se entrega propuesta de corrección mínima (sin modificar `src/` todavía).
- **Frente C (Traducción local EN→ES):** Comparativa fundamentada de **Bergamot (Mozilla/Firefox Translations)**, **OPUS-MT / Marian ONNX**, **NLLB-200** y **SLMs cuantizados locales**. **RECOMENDACIÓN:** **Bergamot (WASM SIMD + pesos Marian int8 EN→ES)** como opción primaria para Chrome MV3 offline-first (~15–25 MB de pesos, ~100–200 MB RAM, latencia <100 ms/frase, licencia código MPL-2.0 y pesos verificables CC-BY-4.0/MIT), con **OPUS-MT Marian ONNX** (vía `onnxruntime-web` WASM) como alternativa secundaria. `NLLB-200` queda **descartado** por licencia `CC-BY-NC-4.0` (no comercial).
- **Frente D (Auditoría del harness y RAM):** Se detectó y corrigió un defecto real en [`tools/etapa2/run.mjs`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/tools/etapa2/run.mjs) (la función de adjunto CDP al Offscreen Document no se invocaba en `T2.2`). La RAM libre se mantuvo entre **1.20 GB y 1.86 GB** (< 4.00 GB), por lo que `T2.1`–`T2.5` permanecen correctamente en estado **BLOCKED** sin lanzar Chromium.

---

## 2. Inventario de modelos y recursos locales encontrados

Búsqueda de solo lectura en `SubtitleVx-dev/` (incluyendo `references/` y `vendor/`) y `SubtitleVx/`:

| Recurso | Ubicación | Tamaño | Estado |
|---|---|---:|---|
| `moonshine.wasm` (`dynamic0`, MV3-safe) | `vendor/moonshine-dynamic0/moonshine.wasm` y `dist/vendor/moonshine/moonshine.wasm` | 13,188,661 B | **Presente** (SHA-256 `5975a22e...`). Incluye ORT 1.23 + Silero VAD embebido. |
| `moonshine.mjs` (`dynamic0`) | `vendor/moonshine-dynamic0/moonshine.mjs` | 155,473 B | **Presente** (SHA-256 `4e05fee2...`). |
| Pesos STT Moonshine (`.ort`, `tokenizer.bin`, `streaming_config.json`) | `SubtitleVx-dev/` y `SubtitleVx/` | 0 B | **AUSENTES (0 archivos encontrados)**. |
| Pesos MT local (`.bin`, `.onnx`, `.spm`, `.vocab`) | `SubtitleVx-dev/` y `SubtitleVx/` | 0 B | **AUSENTES (0 archivos encontrados)**. |
| Audios de referencia en `samples/` | `SubtitleVx-dev/samples/` | 0 B | **Vacío (0 archivos)**. |

---

## 3. Compatibilidad y licencias de Moonshine (Frente A)

### 3.1. HECHOS COMPROBADOS (código fuente del binding y `NOTICE`)
1. **Versión y paquete:** `@moonshine-ai/moonshine-wasm@0.1.5` ([`dist/vendor/moonshine/transcriber.js`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/dist/vendor/moonshine/transcriber.js), [`vendor/moonshine-dynamic0/NOTICE`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/vendor/moonshine-dynamic0/NOTICE)).
2. **Arquitecturas soportadas (`ModelArch` en [`enums.js`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/dist/vendor/moonshine/enums.js#L7-L23)):**
   - No-streaming: `Tiny (0)`, `Base (1)` → esperan `encoder_model.ort`, `decoder_model_merged.ort`, `tokenizer.bin`.
   - Streaming: `TinyStreaming (2)`, `BaseStreaming (3)`, `SmallStreaming (4)`, `MediumStreaming (5)`.
3. **Archivos canónicos compilados en `moonshine.wasm` para streaming (extraídos del binario):**
   - `frontend.ort` (o split `frontend.model.ort` + `frontend.weights.ort`)
   - `encoder.ort`
   - `adapter.ort`
   - `cross_kv.ort`
   - `decoder_kv.ort` (o `decoder_kv_with_attention.ort`)
   - `streaming_config.json`
   - `tokenizer.bin`
   - *Mecanismo exacto de verificación:* el propio WASM expone `module.sttDependencies("en", String(ModelArch.TinyStreaming), false)` que devuelve el JSON exacto de nombres canónicos y tamaños esperados (`{ groups: [{ files: [{ name, size }] }] }`).
4. **Funcionamiento interno de `Transcriber.load()` ([`transcriber.js:67-122`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/dist/vendor/moonshine/transcriber.js#L67-L122)):**
   - Si `options` tiene `files` (`Map<string, Uint8Array>` o `Record<string, Uint8Array>`), entra por `isFromFiles(options)` y llama directamente a `Transcriber.construct(module, toFileMap(options.files), arch, options)` → `new module.Transcriber(keys, buffers, arch, optionNames, optionValues)` **sin invocar `AssetDownloader` ni hacer `fetch` externo ni usar Cache API**.
   - Si `options` solo tiene `{ language, modelArch }` (lo que hace actualmente `src/moonshine-e2e-offscreen.ts:795`), entra por el *Catalog path* y descarga desde `https://download.moonshine.ai`.
5. **Licencias comprobadas ([`NOTICE`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/vendor/moonshine-dynamic0/NOTICE#L8-L67), [`LICENSE-MATRIX.md`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/references/InterpreterLab-reference/evidence/licenses/LICENSE-MATRIX.md#L15-L56)):**
   - Runtime `@moonshine-ai/moonshine-wasm@0.1.5`: **MIT** (©2025 Useful Sensors, Inc.).
   - ONNX Runtime 1.23 embebido + Silero VAD: **MIT** (con `ONNX-RUNTIME-LICENSE.txt` incluido).
   - Modelos **EN streaming** (`TinyStreaming`, `SmallStreaming`) y todos los modelos de inglés: **MIT** según `LICENSE` de upstream auditado en tag `v0.1.5` (pendiente confirmar tag `license:` de la model card en el momento de aprovisionar los pesos y registrar SHA-256 por archivo).
   - **Prohibido usar por licencia:** modelos *legacy* no-streaming no-inglés (p. ej. `Spanish Base` / `KO Tiny`), que usan *Moonshine Community License* (no comercial).
6. **Memoria y requisitos comprobados en PoC previos ([`FASE-1-POC-1B-5.md:64-126`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/docs/reports/FASE-1-POC-1B-5.md#L64-L126)):**
   - `TinyStreaming` EN: ~49.1 MB de pesos + 13.2 MB `moonshine.wasm`; heap JS ~57–63 MB (más heap lineal WASM); WER medido `.032` en EN-30/EN-60, backlog 0 sostenido.
   - `SmallStreaming` EN: ~165 MB de pesos; mayor consumo de RAM sin mejora en EN-30 (`.065` vs `.032`).

---

## 4. Diseño propuesto de carga ASR completamente offline (`TranscriberFromFiles`)

*(Propuesta técnica — NO implementada todavía en `src/`)*

1. **Estructura de empaquetado local dentro de la extensión:**
   ```text
   vendor/models/moonshine-tiny-streaming-en/
     manifest.sha256.json        # lista exacta de archivos + bytes + SHA-256 + versión/licencia
     frontend.ort
     encoder.ort
     adapter.ort
     cross_kv.ort
     decoder_kv.ort
     streaming_config.json
     tokenizer.bin
     LICENSE.txt                 # copia MIT del checkpoint
   ```
   *(El manifiesto exacto de nombres se validará contra `module.sttDependencies("en", "2", false)` una vez el WASM ejecute en T2.3).*
2. **Cargador local verificable (nuevo módulo propuesto `src/asr/local-moonshine-loader.ts`):**
   - Carga `const mod = await loadMoonshineModule()`.
   - Lee el manifiesto local `chrome.runtime.getURL("vendor/models/moonshine-tiny-streaming-en/manifest.sha256.json")`.
   - Para cada archivo requerido: `fetch(chrome.runtime.getURL(...))` (100% local dentro del paquete de la extensión, sin red ni `host_permissions`), verifica `byteLength` y (opcionalmente en verificación/debug) SHA-256 vía `crypto.subtle.digest("SHA-256", buf)`.
   - Construye `files = new Map<string, Uint8Array>()` y llama:
     ```ts
     const tr = await Transcriber.load({
       files,
       modelArch: ModelArch.TinyStreaming,
       module: mod,
     });
     ```
3. **Cambios mínimos necesarios en producto (cuando se autorice):**
   - `scripts/build.mjs`: copiar `vendor/models/moonshine-tiny-streaming-en/` a `dist/vendor/models/...` verificando SHA-256 (mismo patrón que `copyMoonshineDynamic0()`).
   - `src/moonshine-e2e-offscreen.ts:795`: sustituir `Transcriber.load({ language: "en", ... })` por `loadLocalMoonshineTranscriber()` con `TranscriberFromFiles`.
   - `scripts/verify-dist.mjs`: actualizar política para permitir `.ort`/`.bin` declarados en `dist/vendor/models/` con su `LICENSE.txt` y `manifest.sha256.json` (actualmente `release-audit.mjs` detecta modelos sueltos).
4. **Plan de reversión:** `git checkout -- scripts/build.mjs src/moonshine-e2e-offscreen.ts` y eliminar `src/asr/local-moonshine-loader.ts`.

---

## 5. Diagnóstico del pipeline de audio y resampling (Frente B)

### 5.1. Análisis estático (HECHOS COMPROBADOS)
- [`src/moonshine-e2e-offscreen.ts:482`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/src/moonshine-e2e-offscreen.ts#L482): crea `pcmCtx = new AudioContext({ sampleRate: 16000 })`.
  - **HIPÓTESIS:** En Chrome/Windows moderno, `new AudioContext({ sampleRate: 16000 })` suele crear un contexto a 16 kHz y resamplear internamente el `MediaStreamSource`, **pero** la especificación Web Audio no garantiza que todos los dispositivos/entornos respeten el `sampleRate` solicitado ni que `workletRate === 16000`.
- [`src/audio/pcm-worklet.ts:22-45`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/src/audio/pcm-worklet.ts#L22-L45): lee `globalThis.sampleRate` (`this.ctxRate`), promedia canales a mono Float32 y emite `{ type: "svx-pcm-frame", seq, sampleRate: this.ctxRate, samples: mono }`. **No realiza resampling.**
- [`src/audio/pcm16.ts:47-72`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/src/audio/pcm16.ts#L47-L72): `PcmBatcher` acumula exactamente `1600` muestras crudas sin recibir ni comprobar `sampleRate`, y cuantiza Float32 → Int16 (`3200 B`).
- [`src/moonshine-e2e-offscreen.ts:607,627,638-639`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/src/moonshine-e2e-offscreen.ts#L607):
  - Guarda `pcm.workletRate = m.sampleRate` únicamente para telemetría.
  - Convierte Int16 → Float32 (`pcm16BytesToFloat32`, paso redundante respecto al Float32 ya disponible).
  - Llama **`stream.addAudio(f32, 16000)`** y calcula **`fedMs = Math.round((pcm.pcmSamples / 16000) * 1000)`** hardcodeando `16000` **sin comprobar `pcm.workletRate` ni `pcm.ctxRate`**.
  - Ejecuta `stream.transcribe()` síncronamente dentro de `onFrame` en el hilo principal del Offscreen Document.

### 5.2. Evidencia experimental ligera en Node (HECHO COMPROBADO)
Ejecutado [`tools/etapa2/audio-rate-diag-test.mjs`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/tools/etapa2/audio-rate-diag-test.mjs) contra los artefactos compilados reales `dist/audio/pcm16.js` y `dist/audio/pcm-decode.js` (señal senoidal 440 Hz, 1.0 s):

| Entrada | Frames Worklet (128) | Bloques (1600) | Duración percibida @16k | Tono percibido @16k | Factor distorsión | SNR cuantización |
|---|---:|---:|---:|---:|---:|---:|
| **16 kHz** | 125 | 10 | 1000 ms | **440.00 Hz** | **1.00× (OK)** | 89.61 dB |
| **48 kHz (sin resampler)** | 375 | 30 | **3000 ms** | **146.67 Hz** | **3.00× (DEFECTO)** | 89.60 dB |
| **44.1 kHz (sin resampler)** | 345 | 27 (+900 cola) | **2700 ms** | **160.00 Hz** | **2.70× (DEFECTO)** | 89.46 dB |

### 5.3. Propuesta de corrección mínima (sin modificar `src/` todavía)
1. **Corrección inmediata (bajo riesgo):** En `moonshine-e2e-offscreen.ts`:
   - Derivar `const effectiveRate = pcm.workletRate || pcm.ctxRate || 16000;`.
   - Pasar `stream.addAudio(f32, effectiveRate)` (Moonshine C++ soporta cualquier tasa y resamplea internamente según `FASE-1-POC-1B-5.md:54-55`) y calcular `fedMs = Math.round((pcm.pcmSamples / effectiveRate) * 1000)`.
   - Registrar alerta explícita si `effectiveRate !== 16000`.
2. **Mejora posterior (tras validar T2.4 en navegador real):** Añadir un resampler determinista en `src/audio/` si se requiere garantizar PCM 16 kHz exacto antes del batcher, y evitar la doble conversión Float32 → Int16 → Float32 en la ruta local a Moonshine.

---

## 6. Comparativa de motores de traducción local EN→ES (Frente C)

Evaluación técnica para ejecución **100% local, offline, redistribuible comercialmente y compatible con Chrome MV3**:

| Criterio | 1. **Bergamot** (`browsermt/bergamot-translator` / Firefox Translations) | 2. **OPUS-MT Marian ONNX** (`Helsinki-NLP/opus-mt-en-es` vía `onnxruntime-web`) | 3. **NLLB-200-distilled-600M** (Meta) | 4. **SLMs locales cuantizados** (Qwen2.5-0.5B / Gemma / Llama GGUF) |
|---|---|---|---|---|
| **Licencia código** | **MPL-2.0** (comercial y redistribuible; cambios a archivos MPL deben publicarse bajo MPL) | **MIT** (Marian / `onnxruntime-web`) / Apache-2.0 (`transformers.js`) | MIT / Apache-2.0 (runtimes) | MIT / Apache-2.0 |
| **Licencia pesos EN→ES** | **CC-BY-4.0 / MIT** (modelos Mozilla Firefox Translations EN→ES; auditar `metadata.json` exacto al fijar commit) | **CC-BY-4.0** (`Helsinki-NLP/opus-mt-en-es`, atribución requerida; verificar licencia de la conversión ONNX) | **CC-BY-NC-4.0 (NO COMERCIAL)** | Variable (Qwen2.5 Apache-2.0; Gemma términos propios) |
| **Uso comercial y redistribución** | **VIABLE** (con atribución MPL-2.0 + CC-BY-4.0) | **VIABLE** (con atribución CC-BY-4.0 + MIT) | **BLOQUEADO** (uso comercial prohibido) | Viable solo en Apache-2.0 (Qwen2.5), peso muy alto |
| **Calidad EN→ES** | **Muy buena** para subtítulos y frases cortas (diseñado para traducción web real en Firefox) | **Buena** (misma familia Marian que Bergamot; menor ajuste fino en modelos antiguos) | Muy buena | Alta en contexto largo, pero propenso a alucinación/verborrea en streaming |
| **Tamaño de pesos** | **~15–25 MB** (int8 cuantizado + vocab + shortlist) | **~70–150 MB** (int8/q8 ONNX encoder + decoder) | ~600 MB – 1.2 GB | ~350–900 MB (Q4/Q8) |
| **RAM estimada** | **~100–200 MB** | **~300–500 MB** | > 1.5 GB | > 1.0–2.0 GB |
| **Compatibilidad WASM / MV3** | **Alta:** WASM SIMD puro (sin WebGPU obligatorio; auditar `DYNAMIC_EXECUTION=0` para CSP MV3) | **Alta:** `onnxruntime-web` WASM (ya compatible con CSP `wasm-unsafe-eval`) | Baja en 15.7 GB RAM junto a ASR | Muy baja en extensión MV3 + 15.7 GB RAM |
| **Offline tras instalar** | **100% offline** | **100% offline** | 100% offline | 100% offline |
| **Latencia esperada por frase** | **~20–80 ms** (CPU WASM SIMD) | **~100–350 ms** (CPU WASM) | ~500–2000 ms | ~500–3000 ms |
| **Integración tras `TranslationEngine`** | **Directa** (Dedicated Worker + wrapper `BergamotTranslationEngine implements TranslationEngine`) | **Directa** (Dedicated Worker + wrapper `OpusMtOnnxEngine implements TranslationEngine`) | Descartado | Compleja (prompting + parada) |

---

## 7. Recomendación arquitectónica

1. **Motor ASR (100% offline):** Mantener **Moonshine WASM `dynamic0` + `TinyStreaming` EN** cargado localmente mediante `TranscriberFromFiles` desde el paquete de la extensión (pesos MIT verificados + SHA-256).
2. **Motor MT EN→ES (100% offline):** Adoptar **Bergamot (WASM SIMD + modelo EN→ES int8 de Mozilla Firefox Translations)** como **candidato primario** detrás de `TranslationEngine` en un Dedicated Worker, y **OPUS-MT Marian ONNX** como **plan B** si el build WASM de Bergamot presentase restricciones bajo CSP MV3 (`new Function` / `eval`) que requieran recompilación Emscripten `-sDYNAMIC_EXECUTION=0`.
3. **Coherencia de subtítulos EN→ES (mejora clave):** El problema de precisión EN→ES no es solo el motor MT, sino traducir fragmentos truncados a 200 caracteres sin contexto. Se recomienda añadir en Etapa 3–4 un **estabilizador/segmentador de frases** entre Moonshine y `TranslationScheduler` (coalescencia de parciales + ventana de contexto de la oración previa + eliminación del corte abrupto en 200 caracteres cuando la oración aún continúa).
4. **`ChromeTranslatorEngine`:** Mantener aislado como código legado no utilizado en producto hasta completar el reemplazo por el motor local, momento en que se retirará.

---

## 8. Auditoría del harness de Etapa 2 (`tools/etapa2/`)

Se inspeccionaron [`tools/etapa2/run.mjs`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/tools/etapa2/run.mjs) y [`tools/etapa2/README.md`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/tools/etapa2/README.md):

| Aspecto auditado | Resultado | Detalle / Corrección aplicada |
|---|---|---|
| Gate de memoria (`MIN_FREE_RAM_GB = 4.0`) | **PASS** | Se ejecuta en `pre-launch` y antes de cada prueba (`T2.1`–`T2.6`). No se redujo el umbral. |
| Imposibilidad de ejecución accidental sin RAM | **PASS** | Cuando `meetsMin4GB === false`, `run()` retorna de inmediato antes de `launchPersistentContext`. |
| Aislamiento del perfil temporal | **PASS** | Verifica `resolvedProfile.startsWith(resolvedBase + path.sep)` dentro de `.test-profiles/`. |
| Seguridad de limpieza (`finally`) | **PASS** | Solo elimina `resolvedProfile` tras validar el prefijo estricto de `.test-profiles/`. |
| Distinción `BLOCKED` / `FAIL` / `PASS` / `NOT RUN` | **PASS** | Cada estado se asigna explícitamente según causa (RAM, gesto `activeTab`, ausencia de pesos locales vs. fallo técnico). |
| Reproducibilidad del JSON | **PASS** | Esquema fijo escrito en `tools/etapa2/results/latest.json`. |
| **Defecto encontrado y corregido:** CDP del Offscreen Document | **CORREGIDO** | `attachCdpToTarget` estaba definida pero no invocada. Reemplazada por `attachCdpToOffscreen(context)` e invocada en `T2.2` para adjuntar CDP real al target `moonshine-e2e-offscreen.html` (consola, excepciones y métricas `Performance.getMetrics`) con `detach()` limpio tras STOP. |

---

## 9. Resultados de pruebas ligeras ejecutadas

- **Prueba sintética de frecuencia de muestreo y cuantización:**
  - Comando: `node tools/etapa2/audio-rate-diag-test.mjs`
  - Resultado: **PASS (4/4 checks)** — exit code `0`.
  - Confirmó empíricamente que 48 kHz sin resampler produce factor de distorsión `3.00×` (`440 Hz → 146.67 Hz`) y 44.1 kHz produce `2.70×` (`440 Hz → 160.00 Hz`), mientras 16 kHz preserva `440.00 Hz` con SNR `89.61 dB`.
- **Re-verificación del harness modificado (`tools/etapa2/run.mjs`):**
  - Comando: `node tools/etapa2/run.mjs`
  - Resultado: sintaxis válida, gate de RAM disparado limpiamente (`1.20 GB < 4.00 GB`), `T2.1`–`T2.6` = `BLOCKED`, exit code `0`, navegador no lanzado.

---

## 10. Estado de RAM y reintentos de T2.1–T2.5

| Medición en Etapa 2B | RAM libre | Umbral ≥ 4.00 GB | Estado T2.1–T2.5 |
|---|---:|---|---|
| Inicio de Etapa 2B | `1.56 GB` | No cumple | **BLOCKED** |
| Mitad de Etapa 2B (tras prueba audio) | `1.86 GB` | No cumple | **BLOCKED** |
| Re-verificación final del harness | `1.20 GB` | No cumple | **BLOCKED** |

No se realizaron bucles de espera ni se cerró ningún proceso del usuario.

---

## 11. Archivos creados o modificados

| Ruta (relativa a `SubtitleVx-dev`) | Acción | Motivo |
|---|---|---|
| `tools/etapa2/audio-rate-diag-test.mjs` | Creado | Prueba unitaria ligera en Node para diagnosticar resampling 16 kHz / 48 kHz / 44.1 kHz y cuantización PCM16. |
| `tools/etapa2/run.mjs` | Modificado | Corregido defecto de harness: conectada `attachCdpToOffscreen(context)` en `T2.2` para inspección CDP real del Offscreen Document. |
| `tools/etapa2/results/latest.json` | Actualizado | Evidencia JSON de la re-verificación del harness tras la corrección. |
| `ETAPA2B_INFORME.md` | Creado | Informe de cierre obligatorio de Etapa 2B. |

- **Sin cambios confirmados en:** `SubtitleVx/` (original), `src/`, `src/manifest.json`, `scripts/`, `package.json`, `package-lock.json`.
- **Commits creados:** 0. **Descargas / instalaciones:** 0.

---

## 12. Riesgos, bloqueos y decisiones pendientes

1. **[BLOQUEO ACTIVO] RAM libre < 4.00 GB:** Impide ejecutar `T2.1`–`T2.5` en navegador aislado hasta que el usuario libere memoria.
2. **[DECISIÓN PENDIENTE — ASR OFFLINE]:** Autorizar el aprovisionamiento local (en etapa futura dedicada) de los pesos MIT de `Moonshine TinyStreaming EN` (~49 MB) con verificación SHA-256 para implementar `TranscriberFromFiles` y desbloquear `T2.6`.
3. **[DECISIÓN PENDIENTE — MT LOCAL]:** Confirmar **Bergamot (WASM SIMD + modelo EN→ES int8)** como candidato primario a validar en un prototipo aislado de CSP MV3 (con **OPUS-MT Marian ONNX** como plan B).
4. **[RIESGO CSP MV3 EN BERGAMOT]:** Hipótesis pendiente de verificar si el build oficial de `bergamot-translator` WASM contiene `new Function`/`eval` (como ocurrió con stock Moonshine) o si ya es compatible con `script-src 'self' 'wasm-unsafe-eval'`.

---

## 13. Plan de ejecución de las siguientes etapas

1. **Etapa 2C — Ejecución real T2.1–T2.5 (cuando haya ≥ 4.00 GB libres):** Ejecutar `node tools/etapa2/run.mjs` para obtener evidencia real de MV3, Offscreen CDP, `moonshine.wasm` `dynamic0` bajo CSP, `AudioContext`/`AudioWorklet` (16 kHz vs 48 kHz) y `tabCapture`.
2. **Etapa 3 — Corrección de audio + ASR 100% offline:**
   - Aplicar corrección de `sampleRate` efectivo en `moonshine-e2e-offscreen.ts` y pruebas de regresión.
   - Aprovisionar pesos locales verificados de `Moonshine TinyStreaming EN` (MIT + SHA-256) e implementar `TranscriberFromFiles` sin CDN; ejecutar `T2.6` y línea base WER con fixtures locales en `samples/`.
3. **Etapa 4 — Motor de traducción EN→ES 100% local/offline:**
   - Validar compatibilidad CSP MV3 y licencias exactas de **Bergamot EN→ES** (y plan B OPUS-MT ONNX).
   - Implementar `LocalTranslationEngine` en Dedicated Worker detrás de `TranslationEngine` + estabilizador de frases con contexto, retirar dependencia de `ChromeTranslatorEngine` y medir calidad/latencia EN→ES con referencias reproducibles.
