# INFORME DE ETAPA 3B (Y BASES INDEPENDIENTES DE ETAPAS 4–5) — SUBTITLEVX-DEV

**Fecha:** 2026-12-22  
**Directorio exclusivo:** `C:\Users\sant1\Downloads\bk\SubtitleVx\SubtitleVx-dev`  
**Marco operativo:** AB-06 (Autonomía operativa y continuidad)

---

## 1. Resumen ejecutivo

- **Etapa 3B (parte autónoma completada — `HECHO COMPROBADO`):**
  - El runtime [`src/moonshine-e2e-offscreen.ts`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/src/moonshine-e2e-offscreen.ts#L834-L853) quedó cableado **exclusivamente en modo offline** mediante `loadLocalMoonshineTranscriber` (`TranscriberFromFiles`) y `createExtensionAssetReader` (que rechaza cualquier URL que no comience por `chrome-extension://`). **Se eliminó la llamada a `Transcriber.load({ language: "en" })` (ruta CDN).**
  - [`scripts/build.mjs`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/scripts/build.mjs#L288-L325) incorpora `copyLocalAsrModel()` para empaquetar `vendor/models/moonshine-tiny-streaming-en/` con validación obligatoria de `bytes`, `SHA-256` y `LICENSE.txt` en cuanto los pesos sean aprovisionados.
  - [`scripts/verify-dist.mjs`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/scripts/verify-dist.mjs#L75-L77) bloquea cualquier referencia a `download.moonshine.ai` en código first-party de `dist/`.
  - Se creó la herramienta de verificación offline [`tools/asr/verify-local-model.mjs`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/tools/asr/verify-local-model.mjs).
- **Avance autónomo en tareas independientes de Etapa 4 y Etapa 5 (`HECHO COMPROBADO`):**
  - **Etapa 4 (preparación):** implementado [`src/translation/local-translation-engine.ts`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/src/translation/local-translation-engine.ts) (`LocalTranslationEngine implements TranslationEngine`) con política *fail-closed* (`LOCAL_MT_MODEL_MISSING`), timeout acotado, cancelación *single-flight* vía `AbortController` y soporte para backends locales (`bergamot-wasm` / `opus-mt-onnx`), sin tocar `ChromeTranslatorEngine` ni APIs remotas. Probado en [`scripts/local-mt-engine-test.mjs`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/scripts/local-mt-engine-test.mjs) (**9/9 checks PASS**).
  - **Etapa 5 (coherencia EN→ES):** implementado [`src/shared/subtitle-stabilizer.ts`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/src/shared/subtitle-stabilizer.ts) (`SubtitleStabilizer`, `trimSeamOverlap`, `fitActiveClause`) para coalescer parciales rápidos, eliminar solapes en costuras, cortar por fronteras naturales de oración/cláusula y mantener ventana deslizante de contexto por sesión. Probado en [`scripts/subtitle-stabilizer-test.mjs`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/scripts/subtitle-stabilizer-test.mjs) (**11/11 checks PASS**).
- **Regresión completa (`HECHO COMPROBADO`):** Todas las nuevas suites quedaron registradas en [`scripts/test.mjs`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/scripts/test.mjs). `npm run check`, `npm run build`, `npm run verify` y `npm test` (**19/19 suites, 656 checks**) aprobaron con **exit 0**.
- **Elementos `BLOCKED` (requieren autorización humana explícita):**
  1. Incorporación/descarga de los pesos MIT `Moonshine TinyStreaming EN` (~49 MB) + 1–3 fixtures de voz inglesa de dominio público para desbloquear `T2.6` (reconocimiento real y WER).
  2. Incorporación/descarga de artefactos locales de traducción EN→ES (**Bergamot MPL-2.0** y/o **OPUS-MT ONNX Apache-2.0**) para benchmark real de Etapa 4.
  3. Gesto humano real en toolbar de Chrome para `T2.5` (`tabCapture` en Etapa 3C).

---

## 2. Cambios realizados en Etapa 3B + bases de Etapas 4–5 (`HECHO COMPROBADO`)

| Archivo (en `SubtitleVx-dev`) | Acción | Propósito |
|---|---|---|
| `src/asr/local-moonshine-loader.ts` | Modificado | Añadidos `createExtensionAssetReader` (guardia estricta `chrome-extension://`) y `readLocalManifestJson` (*fail-closed*). |
| `src/moonshine-e2e-offscreen.ts` | Modificado | Eliminada ruta CDN `Transcriber.load({ language: "en" })`; cableada carga estrictamente offline vía `loadLocalMoonshineTranscriber`. |
| `scripts/build.mjs` | Modificado | Añadido `copyLocalAsrModel()` con verificación obligatoria de `manifest.sha256.json`, `bytes`, `SHA-256` y `LICENSE.txt`. |
| `scripts/verify-dist.mjs` | Modificado | Añadida regla anti-CDN `/download\.moonshine\.ai/i` en `FORBIDDEN_FIRSTPARTY`. |
| `scripts/test.mjs` | Modificado | Registradas las 4 nuevas suites (`resample-test`, `local-moonshine-loader-test`, `local-mt-engine-test`, `subtitle-stabilizer-test`) → **19 suites** en `npm test`. |
| `scripts/local-moonshine-loader-test.mjs` | Modificado | Añadidas pruebas anti-CDN (`createExtensionAssetReader` rechaza `https://download.moonshine.ai/...` y manifiesto ausente falla cerrado). |
| `src/translation/local-translation-engine.ts` | Creado | Motor de traducción local/offline detrás de `TranslationEngine` con cancelación `AbortController`, timeout y política *fail-closed*. |
| `scripts/local-mt-engine-test.mjs` | Creado | 9 checks unitarios de `LocalTranslationEngine`. |
| `src/shared/subtitle-stabilizer.ts` | Creado | Estabilizador y segmentador de subtítulos consciente de contexto (`trimSeamOverlap`, `fitActiveClause`, coalescencia de parciales). |
| `scripts/subtitle-stabilizer-test.mjs` | Creado | 11 checks unitarios de `SubtitleStabilizer`. |
| `tools/asr/verify-local-model.mjs` | Creado | Verificador CLI offline para `vendor/models/moonshine-tiny-streaming-en/`. |

---

## 3. Resultados de validación (`HECHO COMPROBADO`)

| Comprobación | Comando | Exit Code | Resultado |
|---|---|---:|---|
| TypeScript | `npm run check` | `0` | **PASS** (0 errores) |
| Compilación | `npm run build` | `0` | **PASS** (`dynamic0 OK`, `local-asr SKIP`, `manifest OK`, `classic OK`) |
| Verificación `dist/` | `npm run verify` | `0` | **PASS** (`manifiesto MV3 valido, runtime completo, sin fugas de laboratorio [producto]`) |
| Suite completa de pruebas | `npm test` | `0` | **PASS — 19/19 suites (656 checks totales)** |
| Verificador de pesos locales | `node tools/asr/verify-local-model.mjs` | `1` | **Comportamiento fail-closed confirmado** (`present: false`, sin pesos descargados) |

### Desglose de las 19 suites (`npm test`)
1. `pcm-convert-test.mjs`: 28 checks · 2. `resample-test.mjs`: 48 checks · 3. `local-moonshine-loader-test.mjs`: 13 checks · 4. `local-mt-engine-test.mjs`: 9 checks · 5. `subtitle-stabilizer-test.mjs`: 11 checks · 6. `stream-sched-test.mjs`: 22 checks · 7. `tr-sched-test.mjs`: 38 checks · 8. `tr-integration-test.mjs`: 15 checks · 9. `translation-ux-test.mjs`: 113 checks · 10. `prepare-test.mjs`: 27 checks · 11. `translation-recheck-test.mjs`: 9 checks · 12. `surface-content-test.mjs`: 35 checks · 13. `messages-test.mjs`: 74 checks · 14. `tr-engine-test.mjs`: 34 checks · 15. `sw-session-test.mjs`: 56 checks · 16. `verify-dist-test.mjs`: 34 checks · 17. `release-audit-test.mjs`: 72 checks · 18. `manifest-variant-test.mjs`: 14 checks · 19. `ci-test.mjs`: 4 checks. **Total: 656 checks PASS.**

---

## 4. Clasificación de estados pendientes

- **`BLOCKED` (requieren autorización del usuario):**
  - `T2.6` (inferencia real Moonshine offline + WER): requiere autorización para aprovisionar pesos MIT `Moonshine TinyStreaming EN` (~49 MB) y fixtures de voz EN en `samples/`.
  - Benchmark real de Etapa 4 (Bergamot MPL-2.0 vs OPUS-MT ONNX Apache-2.0): requiere autorización para descargar/incorporar artefactos de evaluación en entorno aislado.
  - `T2.5` (`tabCapture` en Etapa 3C): requiere gesto humano real en toolbar de Chrome (sin modificar `manifest.json`).
- **`NO EJECUTADO`:** Pruebas prolongadas de estabilidad (Etapa 6) e integración final de `SubtitleStabilizer` + `LocalTranslationEngine` dentro del Offscreen (pendiente de elegir el backend MT en Etapa 4).
- **`HIPÓTESIS`:** La combinación de `StreamingResampler` (16 kHz garantizados) + `SubtitleStabilizer` (coalescencia + dedup de costuras + ventana de contexto) + motor MT local reducirá significativamente el parpadeo y los errores de contexto EN→ES; se validará con WER/BLEU/revisión reproducible tras aprovisionar pesos.

---

## 5. Integridad verificada (`HECHO COMPROBADO`)

- `SubtitleVx` original, `src/manifest.json`, `package.json`, `package-lock.json` y `HEAD` de `SubtitleVx-dev`: **sin cambios**.
- 0 descargas de modelos/paquetes, 0 instalaciones, 0 commits/push, 0 procesos cerrados, 0 perfiles personales tocados.
