# INFORME CONSOLIDADO — ETAPAS 3B, 4 Y 5 (SUBTITLEVX-DEV)
## Aprovisionamiento offline, evaluación Bergamot e integración E2E en Chromium MV3

**Fecha:** 2026-12-22  
**Directorio exclusivo:** `C:\Users\sant1\Downloads\bk\SubtitleVx\SubtitleVx-dev`  
**Autorización:** AB-07 (Moonshine TinyStreaming EN MIT + fixtures EN dominio público + Bergamot MPL-2.0)

---

## 1. Resumen ejecutivo (`HECHO COMPROBADO`)

- **Etapa 3B COMPLETADA (Moonshine TinyStreaming EN 100% offline):**
  - Se descargaron y verificaron por tamaño y SHA-256 los **8 archivos canónicos** declarados por `moonshine.wasm@0.1.5` (`sttDependencies("en", "2", false)`): `frontend.model.ort`, `frontend.weights.ort`, `encoder.ort`, `adapter.ort`, `cross_kv.ort`, `decoder_kv.ort`, `streaming_config.json`, `tokenizer.bin` (`43.14 MB` totales) + `LICENSE.txt` (**MIT**, tag `v0.1.5`) en [`vendor/models/moonshine-tiny-streaming-en/`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/vendor/models/moonshine-tiny-streaming-en).
  - Fixture de dominio público `samples/en-jfk.wav` (JFK 1961, 44.1 kHz, 11.0 s) verificado en [`samples/MANIFEST.json`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/samples/MANIFEST.json).
  - Benchmark offline real ([`tools/asr/results/offline-asr-latest.json`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/tools/asr/results/offline-asr-latest.json)): carga en **`445 ms`**, primer evento en **`127 ms`**, inferencia `1419 ms` para 11 s (**RTF `0.129`**), **WER = `4.55%` (0.0455)** tras pasar por `SvxAudio.StreamingResampler` (44.1 kHz → 16 kHz).
- **Etapa 4 COMPLETADA (Bergamot v0.4.5 + Mozilla EN→ES v2.1, MPL-2.0):**
  - Auditoría estática CSP MV3 de `bergamot-translator-worker.js@v0.4.5`: **`0` `new Function`, `0` `eval(` (`mv3CspClean: true`)**.
  - Licencias verificadas: **MPL-2.0** tanto para `browsermt/bergamot-translator@v0.4.5` como para `mozilla/firefox-translations-models`.
  - Comparativa real `v1.0 (tiny, 16.35 MB)` vs `v2.1 (base, 34.88 MB)` sobre 6 frases de prueba:
    - `v1.0` presentó artefactos subpalabra (`"comunífamericanos"`, `"tiempo de intempe"`).
    - **`v2.1` produjo español natural y preciso** (`"Y así, mis compatriotas estadounidenses: no pregunten qué puede hacer su país por ustedes, pregunten qué pueden hacer por su país."`), carga en **`88 ms`**, latencia media **`35.46 ms`** (`p95 = 47.06 ms`), RAM delta **`+254.3 MB` RSS**.
  - **Decisión técnica:** Se promovió **Bergamot v0.4.5 + Mozilla EN→ES v2.1** a `vendor/mt/bergamot-enes-v21/` (con `manifest.sha256.json` y licencias MPL-2.0) y se implementó en Dedicated Worker ([`src/translation/bergamot-worker.ts`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/src/translation/bergamot-worker.ts) + [`src/translation/bergamot-worker-backend.ts`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/src/translation/bergamot-worker-backend.ts)). **OPUS-MT no es necesario** y no fue descargado.
- **Etapa 5 COMPLETADA (Integración completa y E2E 100% offline en Chromium MV3):**
  - Cableados `StreamingResampler` + `Float32Batcher` + `loadLocalMoonshineTranscriber` + `SubtitleStabilizer` + `LocalTranslationEngine` (`BergamotWorkerBackend`) dentro de [`src/moonshine-e2e-offscreen.ts`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/src/moonshine-e2e-offscreen.ts), eliminando la dependencia de `ChromeTranslatorEngine` en ejecución.
  - Durante la primera corrida E2E se detectó y corrigió un defecto real: el aborto global de `LocalTranslationEngine` cancelaba finales `completed` de líneas anteriores; se corrigió a **cancelación *single-flight* por `sessionId|sourceId`**.
  - Resultado E2E final en Chromium `143.0.7499.4` aislado ([`tools/e2e/results/offline-e2e-latest.json`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/tools/e2e/results/offline-e2e-latest.json)): **`status: "PASS"`**, **4/4 frases completadas traducidas a español**, `failedCompleted: 0`, `missingFinals: 0`, `stale: 0`, **`0` peticiones de red externas**, **`0` errores CSP**, **`0` excepciones**, perfil temporal limpiado.

---

## 2. Evidencia de benchmarks y E2E MV3 (`HECHO COMPROBADO`)

| Prueba | Entorno | Carga | Latencia / RTF | Calidad / Resultado | Red externa |
|---|---|---:|---:|---|---:|
| **ASR offline (`en-jfk.wav`, 44.1 kHz, 11 s)** | Node + Moonshine `TinyStreaming EN` | `445 ms` | `1419 ms` (`RTF 0.129`, 1.er evento `127 ms`) | **WER `0.0455`** (1 edición / 22 palabras) | `0` |
| **Bergamot `v1.0 (tiny)` EN→ES** | Node + Bergamot `v0.4.5` | `76 ms` | Media `19.36 ms` (`p95 26.74 ms`) | Glitches subpalabra en frases formales/técnicas | `0` |
| **Bergamot `v2.1 (base)` EN→ES** *(seleccionado)* | Node + Bergamot `v0.4.5` | `88 ms` | Media `35.46 ms` (`p95 47.06 ms`) | **Traducción natural y precisa en 6/6 frases** | `0` |
| **E2E completo MV3 (Audio 44.1k→16k→ASR→Stabilizer→Bergamot Worker→ES)** | Chromium `143` aislado (`4.87 GB` RAM libre) | ASR `895 ms` + MT `469 ms` | Pipeline completo `2729 ms` (11 s audio) | **PASS** — 4/4 `completed` traducidos, `0` `missingFinals`, `0` CSP errors | **`0`** (`0/77`) |

---

## 3. Regresión e integridad (`HECHO COMPROBADO`)

- `npm run check`: **PASS (0 errores)**
- `npm run build`: **PASS** (`dynamic0 OK`, `local-asr OK: 8 archivos`, `local-mt OK: 5 archivos`, `manifest OK`, `classic OK`)
- `npm run verify`: **PASS** (`manifiesto MV3 valido, runtime completo, sin fugas de laboratorio [producto]`)
- `npm test`: **PASS — 19/19 suites (656 checks)**
- `SubtitleVx` original, `src/manifest.json`, `package.json`, `package-lock.json` y `HEAD` de `SubtitleVx-dev`: **intactos**.
- Perfiles temporales remanentes en `.test-profiles/`: **0**.

---

## 4. Único bloqueo pendiente para cierre total de Etapa 3C / 6 (`BLOCKED`)

- **Validación `tabCapture` real (`T2.5` / Etapa 3C):** Requiere **1 gesto humano real** en el icono de SubtitleVx en la barra de herramientas de Chrome/Chromium para conceder `activeTab` sin ampliar `manifest.json`. El arnés aislado visible ya está listo en [`tools/e2e/run-headed-tabcapture.mjs`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/tools/e2e/run-headed-tabcapture.mjs).
