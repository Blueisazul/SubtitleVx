# INFORME DE CIERRE — ETAPA 2 (SUBTITLEVX-DEV)

**Fecha:** 2026-12-22  
**Directorio exclusivo de trabajo:** `C:\Users\sant1\Downloads\bk\SubtitleVx\SubtitleVx-dev`  
**Resultado global de ejecución de navegador:** **BLOCKED por prerrequisito obligatorio de memoria RAM (< 4.00 GB libres)**. El harness aislado Playwright + CDP (`tools/etapa2/run.mjs`) quedó implementado, verificado en sintaxis/ejecución y listo para correr T2.1–T2.6 en cuanto el equipo disponga de ≥ 4.00 GB de RAM libre.

---

## 1. Entorno y versiones

- **Sistema operativo:** Windows 11 Home Single Language (`win32 10.0.26300`, x64)
- **CPU:** Intel Core i9-14900HX (32 hilos lógicos)
- **Memoria RAM total:** 15.73 GB
- **Node.js:** `v24.22.2`
- **Playwright (local instalado):** `1.57.0`
- **Navegadores instalados en el equipo:** Chromium cacheado por Playwright (`chromium-1200`, `1234`, `1254`) y Google Chrome `159.0.8154.110`
- **Git `SubtitleVx-dev` HEAD:** `0dd4e8b464232697ff0ee7c2a3e024232bd2a29e` (sin commits adicionales en Etapa 2)
- **Artefacto bajo prueba:** `dist/` con `moonshine.wasm` `dynamic0` (SHA-256 `5975a22e5d237f915f5c733e44e701aef54a16af78195044f3ef7bb559c43c27`)

---

## 2. RAM disponible antes de cada prueba

Conforme a la Sección 3, se midió la memoria RAM libre antes de iniciar las pruebas de navegador (sin cerrar procesos del usuario ni alterar el entorno):

| Punto de medición | Timestamp (UTC) | RAM Total | RAM Libre | Umbral (≥ 4.00 GB) | Acción tomada |
|---|---|---:|---:|---|---|
| Pre-check PowerShell (`Win32_OperatingSystem`) | 2026-12-22T16:39Z | 15.73 GB | **1.21 GB** | **NO CUMPLE** | No lanzar navegador; construir harness con gate automático. |
| Gate `pre-launch` en `tools/etapa2/run.mjs` (`os.freemem()`) | `2026-12-22T16:41:09.597Z` | 15.73 GB | **1.48 GB** | **NO CUMPLE** | Detención inmediata; `T2.1`–`T2.6` marcadas **BLOCKED** sin abrir Chromium. |

---

## 3. Arquitectura del harness (`tools/etapa2/`)

Se implementó el harness mínimo aislado en [`tools/etapa2/run.mjs`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/tools/etapa2/run.mjs) y su guía en [`tools/etapa2/README.md`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/tools/etapa2/README.md):

1. **Gate de RAM automático (`MIN_FREE_RAM_GB = 4.0`):** mide `os.freemem()` antes de lanzar el navegador y antes de cada prueba (`T2.1`–`T2.6`). Si la memoria libre cae por debajo de 4.00 GB, bloquea las pruebas pendientes sin lanzar Chromium.
2. **Aislamiento de perfil:** genera un directorio temporal exclusivo bajo `.test-profiles/etapa2-<timestamp>-<rand>` (excluido en `.gitignore`) y verifica mediante `path.resolve` que reside estrictamente dentro de `.test-profiles/` antes de pasarlo a `chromium.launchPersistentContext`. Lo elimina al finalizar en el bloque `finally`.
3. **Inspección Playwright + CDP:**
   - Carga `dist/` con `--disable-extensions-except=<dist>` y `--load-extension=<dist>`.
   - Captura consola y excepciones de Service Worker, Popup y página de diagnóstico de extensión.
   - Filtra errores CSP/WASM (`Content Security Policy|CSP|wasm-unsafe-eval`) y peticiones fallidas (`requestfailed`).
   - Usa `context.newCDPSession(...)` con `Performance.enable` y `Performance.getMetrics` para recolectar snapshots de memoria JS (`Heap`, `Documents`, `Nodes`).
4. **Cobertura T2.1–T2.6:**
   - `T2.1`: Carga MV3, manifest, SW, recursos esperados (`manifest.json`, `service-worker.js`, `moonshine-e2e-offscreen.*`, `audio/pcm-worklet.js`, `vendor/moonshine/*`).
   - `T2.2`: Creación de Offscreen Document (`popup.html?stage=tr-only`), ping/pong SW ↔ Offscreen (`e2e-ping`), STOP y verificación de 0 documentos Offscreen.
   - `T2.3`: Carga real de `./vendor/moonshine/index.js` y `await loadMoonshineModule()` bajo CSP MV3 real, comprobando `HEAPU8.byteLength > 0` y ejecución de una función nativa exportada (`getVersion` / `diarizationDependencies` / `errorToString`).
   - `T2.4`: Señales locales deterministas (440 Hz) en `AudioContext` + `AudioWorklet` (`svx-pcm-capture`) + `SvxAudio.PcmBatcher` a **16 kHz**, **48 kHz** (para detectar falta de resampling cuando la entrada ≠ 16 kHz) y ciclo de cierre + reinicio a **16 kHz**.
   - `T2.5`: Prueba real de `chrome.tabCapture.getMediaStreamId` sobre pestaña HTTP local `127.0.0.1` sin modificar `manifest.json` ni permisos; registra `BLOCKED` si Chromium exige gesto `activeTab`.
   - `T2.6`: Verifica presencia local de pesos `.ort`/`.onnx`/`tokenizer.bin` en disco (sin descargar nada) antes de intentar inferencia; si faltan, registra `BLOCKED`.
5. **Evidencia reproducible:** escribe el informe JSON estructurado en [`tools/etapa2/results/latest.json`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/tools/etapa2/results/latest.json).

---

## 4. Comandos ejecutados

1. Medición inicial de RAM, hashes de integridad y búsqueda de pesos locales en disco (PowerShell solo lectura).
2. `node tools/etapa2/run.mjs` (en `C:\Users\sant1\Downloads\bk\SubtitleVx\SubtitleVx-dev`, exit code `0`, detenido limpiamente por gate de RAM).
3. Verificación post-ejecución de integridad de `SubtitleVx`, `package-lock.json`, `src/manifest.json` y `git status -sb`.

---

## 5. Resultados individuales T2.1–T2.6

| Prueba | Nombre | Estado | Motivo / Evidencia |
|---|---|---|---|
| **T2.1** | Carga MV3 | **BLOCKED** | RAM libre `1.48 GB` (< `4.00 GB` requeridos). Navegador no lanzado ([`tools/etapa2/results/latest.json`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/tools/etapa2/results/latest.json)). |
| **T2.2** | Offscreen Document | **BLOCKED** | RAM libre `1.48 GB` (< `4.00 GB` requeridos). Navegador no lanzado. |
| **T2.3** | WASM dynamic0 | **BLOCKED** | RAM libre `1.48 GB` (< `4.00 GB` requeridos). Navegador no lanzado. |
| **T2.4** | AudioContext y AudioWorklet | **BLOCKED** | RAM libre `1.48 GB` (< `4.00 GB` requeridos). Navegador no lanzado. |
| **T2.5** | tabCapture | **BLOCKED** | RAM libre `1.48 GB` (< `4.00 GB` requeridos). Navegador no lanzado. *(Además, en entorno desatendido sin gesto `activeTab`, Chromium exige invocación de toolbar).* |
| **T2.6** | Integración ASR | **BLOCKED** | Doble bloqueo: (1) RAM libre `1.48 GB` (< `4.00 GB`); (2) **0 archivos de pesos locales** (`.ort`/`.onnx`/`tokenizer.bin`) presentes en `SubtitleVx-dev` y descarga prohibida en Etapa 2. |

---

## 6. Logs y evidencias relevantes

- Evidencia JSON exacta de la ejecución: [`tools/etapa2/results/latest.json`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/tools/etapa2/results/latest.json).
- Extracto del gate:
  ```json
  "ramChecks": {
    "pre-launch": {
      "measuredAt": "2026-12-22T16:41:09.597Z",
      "totalGB": 15.73,
      "freeGB": 1.48,
      "meetsMin4GB": false
    }
  }
  ```
- Consola CDP, excepciones y errores CSP: `[]` (ningún navegador fue lanzado al no cumplirse el prerrequisito de 4 GB).

---

## 7. Métricas de memoria, audio y latencia disponibles

- **Memoria del sistema medida:** `15.73 GB` totales; `1.21 GB` libres al inicio de la etapa y `1.48 GB` libres al ejecutar el harness.
- **Métricas de navegador (JSHeap, audio frames, latencia WASM/ASR):** No recolectadas al quedar `T2.1`–`T2.6` en estado `BLOCKED` por el gate obligatorio de RAM.

---

## 8. Archivos creados o modificados

| Ruta (relativa a `SubtitleVx-dev`) | Acción | Motivo |
|---|---|---|
| `tools/etapa2/run.mjs` | Creado | Harness aislado Playwright + CDP con gate de RAM ≥ 4 GB y pruebas T2.1–T2.6. |
| `tools/etapa2/README.md` | Creado | Documentación de uso y controles del harness Etapa 2. |
| `tools/etapa2/results/latest.json` | Creado | Evidencia JSON reproducible de la ejecución con gate de RAM. |
| `ETAPA2_INFORME.md` | Creado | Informe de cierre obligatorio de Etapa 2. |

- **Archivos de producto modificados:** Ninguno (`src/`, `src/manifest.json`, `scripts/`, `package.json`, `package-lock.json` sin cambios).
- **Commits adicionales creados:** Ninguno (conforme a la Sección 6).

---

## 9. Problemas encontrados y diagnóstico

1. **[BLOQUEO OPERATIVO] RAM libre insuficiente (`1.21–1.48 GB` de `15.73 GB`):** Impide ejecutar cualquier prueba de navegador/WASM bajo el control obligatorio de ≥ 4.00 GB libres.
2. **[DEFECTO ARQUITECTÓNICO PARA OFFLINE-FIRST] Carga de pesos Moonshine desde CDN en `moonshine-e2e-offscreen.ts`:**
   - **Evidencia:** [`src/moonshine-e2e-offscreen.ts:795-797`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/src/moonshine-e2e-offscreen.ts#L795-L797) llama `Transcriber.load({ language: "en", modelArch: ModelArch.TinyStreaming })`.
   - En [`dist/vendor/moonshine/transcriber.js:63`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/dist/vendor/moonshine/transcriber.js#L63) se confirma que esa sobrecarga (`TranscriberFromCatalog`) intenta descargar los pesos del modelo desde el CDN de Moonshine, y actualmente no existen archivos `.ort`/`.onnx`/`tokenizer.bin` locales en `SubtitleVx-dev`.
   - **Corrección propuesta (para etapa futura):** Aprovisionar pesos locales verificados (licencia compatible) y cargar vía `TranscriberFromFiles` (`files: Map<string, Uint8Array>`) sin depender de CDN remoto.
3. **[DEFECTO POTENCIAL DETECTADO EN ANÁLISIS DE AUDIO] Falta de resampling cuando `AudioContext.sampleRate !== 16000`:**
   - `T2.4` quedó diseñada específicamente con casos 16 kHz y 48 kHz para demostrar empíricamente este comportamiento en cuanto haya ≥ 4 GB libres.

---

## 10. Limitaciones y pruebas bloqueadas

- **Todas las pruebas de navegador (`T2.1`–`T2.6`)** están en estado **BLOCKED** exclusivamente por memoria RAM libre insuficiente (`1.48 GB < 4.00 GB`).
- **T2.6** presenta además el bloqueo de ausencia de pesos locales del modelo Moonshine en disco (descarga prohibida en Etapa 2).
- **Traducción EN→ES:** Permanece como problema pendiente de motor **100% local/offline**; `ChromeTranslatorEngine` no se utilizó ni se aprovisionó.

---

## 11. Confirmación de aislamiento del perfil

- **Perfil personal del usuario:** **NO tocado** (`personalProfileTouched: false`).
- **Integrated Browser de Antigravity:** **NO utilizado** para pruebas MV3.
- **Directorio de perfiles del harness:** Configurado estrictamente bajo `SubtitleVx-dev/.test-profiles/` (ignorado en Git y con limpieza automática en `finally`).

---

## 12. Confirmación de integridad y restricciones

- **Proyecto original (`C:\Users\sant1\Downloads\bk\SubtitleVx\SubtitleVx`):** **Intacto** (`HEAD 9cadff8a...` y SHA-256 de `git status --porcelain` `62ec96cf...` sin cambios).
- **`src/manifest.json`:** **Sin cambios** (SHA-256 `5c153021b6975d73f595cc01e5f366aa44f4288604298c2247fedc92ebb1a52a`).
- **`package-lock.json`:** **Sin cambios** (SHA-256 `c883b363e47d0a8492dc434ca093c0d1ce56f6296af785b1b297c4e5164d22ae`).
- **Dependencias instaladas / actualizadas:** **0**.
- **Modelos o binarios descargados:** **0**.
- **Servicios externos contactados:** **0**.

---

## 13. Recomendaciones para desbloquear y continuar (Etapa 2B / Etapa 3)

1. **Desbloqueo inmediato de T2.1–T2.5 (sin cambios de código):** Cuando el usuario libere memoria hasta disponer de **≥ 4.00 GB de RAM libre**, bastará autorizar la re-ejecución de:
   ```powershell
   node tools/etapa2/run.mjs
   ```
   para obtener en segundos la evidencia real de `T2.1` (MV3), `T2.2` (Offscreen), `T2.3` (WASM `dynamic0` bajo CSP MV3), `T2.4` (AudioContext/AudioWorklet 16 kHz vs 48 kHz) y `T2.5` (`tabCapture`).
2. **Para desbloquear T2.6 (ASR 100% offline):** Autorizar la ubicación/copia local de los pesos de Moonshine (`encoder_model.ort`, `decoder_model_merged.ort`, `tokenizer.bin`, con licencia verificada) y adaptar el cargador para usar `TranscriberFromFiles` local en lugar del CDN.
3. **Para Etapa 3 (Traducción local/offline):** Evaluar e integrar un motor MT local en WASM/ONNX (p. ej. Bergamot / OPUS-MT EN→ES con licencia verificada) detrás de `TranslationEngine`, eliminando la dependencia de `ChromeTranslatorEngine`.
