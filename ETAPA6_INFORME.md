# INFORME FINAL — ETAPA 6 (SUBTITLEVX-DEV)
## Estabilidad, auditoría offline/seguridad, paquete de distribución y estado de aceptación

**Fecha:** 2026-12-22  
**Directorio exclusivo:** `C:\Users\sant1\Downloads\bk\SubtitleVx\SubtitleVx-dev`  
**Autorización:** AB-08 (Cierre de Etapa 3C y ejecución autónoma de Etapa 6)

---

## 1. Matriz de criterios de aceptación (honesta y verificada)

| Criterio de aceptación (AB-08 §3) | Estado | Evidencia verificada |
|---|---|---|
| Captura real de pestaña (`tabCapture`, Etapa 3C / `T2.5`) | **PASS** | Validado con gesto humano real en `tools/e2e/run-headed-tabcapture.mjs` (`4.59 GB` RAM libre, perfil temporal limpiado): `captureStarted: true`, `offscreenCreated: true`, `overlayMounted: true`, **19 muestras traducidas EN→ES en vivo**, `0` peticiones externas, `0` errores CSP, `0` excepciones ([`tools/e2e/results/headed-tabcapture-latest.json`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/tools/e2e/results/headed-tabcapture-latest.json)). |
| Reconocimiento y traducción locales funcionando | **PASS** | Moonshine `TinyStreaming EN` (WER `4.55%`, RTF `0.129`) + Bergamot `v0.4.5` / Mozilla EN→ES `v2.1` (media `35.46 ms`) ejecutando en Chromium `143` MV3 ([`offline-e2e-latest.json`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/tools/e2e/results/offline-e2e-latest.json)). |
| Sin peticiones externas durante ejecución offline | **PASS** | **`0` peticiones externas** en `0/77` (E2E) y `0/137` (estabilidad Etapa 6). |
| Sin errores CSP | **PASS** | **`0` errores CSP** y **`0` excepciones** en todas las corridas Chromium MV3 (Moonshine `dynamic0` + Bergamot Dedicated Worker bajo `script-src 'self' 'wasm-unsafe-eval'`). |
| Sin pérdida de subtítulos finales | **PASS** | **4/4 finales traducidos** en todas las sesiones completas (`missingFinals: 0`, `failedCompleted: 0`, `stale: 0`). |
| Estabilidad prolongada, sesiones repetidas, interrupción/recuperación y memoria | **PASS** | 5 sesiones consecutivas (3 completas + 1 interrumpida abruptamente + 1 recuperada = 48.5 s audio real): `postStopEventsLeak: 0`, heap estable en meseta `~9.6 MB` (`+3.98 MB` neto, `domNodes: 17` constante), overlay Shadow DOM sin fugas ([`etapa6-stability-latest.json`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/tools/e2e/results/etapa6-stability-latest.json)). |
| Build, check, verify y tests aprobados | **PASS** | `npm run check` (0), `npm run build` (0), `npm run verify` (0, `[producto]`), `npm test` (**19/19 suites, 656 checks**). |
| Proyecto original intacto | **PASS** | `SubtitleVx` (`HEAD 9cadff8a...`, SHA-256 de status `62ec96cf...`), `src/manifest.json` (`5c153021...`) y `package-lock.json` (`c883b363...`) sin cambios. |

---

## 2. Resultados medidos de Etapa 6 (`HECHO COMPROBADO`)

Evidencia completa: [`tools/e2e/results/etapa6-stability-latest.json`](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/tools/e2e/results/etapa6-stability-latest.json)

### 2.1. Sesiones repetidas e interrupción/recuperación (Chromium `143.0.7499.4`, perfil temporal aislado)
- **RAM libre del sistema:** antes `4.75 GB` → después `4.88 GB` (perfil temporal eliminado, `cleanedUp: true`).
- **Sesión 1 (completa, 11 s):** `2529 ms`, `4/4` finales ES, `missingFinals: 0`, `failedCompleted: 0`.
- **Sesión 2 (completa, 11 s):** `2204 ms`, `4/4` finales ES, `missingFinals: 0`, `failedCompleted: 0`.
- **Sesión 3 (completa, 11 s):** `2186 ms`, `4/4` finales ES, `missingFinals: 0`, `failedCompleted: 0`.
- **Sesión 4 (interrupción abrupta en bloque 45 / ~4.5 s):** `843 ms`, **`postStopEventsLeak: 0`**, **`postStopApplied: 0`** (congelación inmediata confirmada).
- **Sesión 5 (recuperación completa tras interrupción):** `2169 ms`, `4/4` finales ES, `missingFinals: 0`, `failedCompleted: 0`.

### 2.2. Tendencia de memoria JSHeap y DOM (sin fugas)
| Punto de medición | `JSHeapUsed` | `JSHeapTotal` | `DOM Nodes` |
|---|---:|---:|---:|
| `baseline-before-sessions` | `0.86 MB` | `2.75 MB` | `23` |
| `after-session-1` | `5.66 MB` | `10.22 MB` | `17` |
| `after-session-2` | `9.62 MB` | `16.44 MB` | `17` |
| `after-session-3` | `9.61 MB` | `16.69 MB` | `17` |
| `after-interrupted-session` | `8.25 MB` | `20.44 MB` | `17` |
| `after-recovered-session` | `9.64 MB` | `21.44 MB` | `17` |

- **Veredicto memoria:** meseta plana de `9.61–9.64 MB` tras estabilización (`heapGrowthMB = +3.98 MB`, `stable: true`), `0` crecimiento de nodos DOM.

### 2.3. Estabilidad del overlay Shadow DOM (`dist/surface/surface-content.js`)
- Montaje: `mounted: true` (`#svx-overlay` con Shadow DOM cerrado).
- 50 actualizaciones consecutivas + inyección de evento de sesión ajena (`alien-sess`, ignorado): `nodesBefore: 5 === nodesDuring: 5` (`noDomLeak: true`).
- Desmontaje (`surface-unmount`): `unmounted: true`, `listenerCleaned: true`.

---

## 3. Auditoría de seguridad, CSP, permisos y paquete de distribución (`dist/`)

- **Inventario de `dist/` (`HECHO COMPROBADO`):**
  - **Archivos totales:** `70` archivos.
  - **Tamaño total:** `100,875,299 B` (**`96.20 MB`**) incluyendo ambos modelos verificados por SHA-256 (`Moonshine TinyStreaming EN` `43.14 MB` + `Moonshine WASM dynamic0` `13.19 MB` + `Bergamot v0.4.5 + Mozilla EN→ES v2.1` `39.90 MB`).
- **Permisos (`dist/manifest.json`):** `["tabCapture", "offscreen", "activeTab", "scripting"]`. **0 `host_permissions`**.
- **CSP (`dist/manifest.json`):** `script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none';` (sin `unsafe-eval`, sin scripts remotos).
- **Licencias y manifiestos empaquetados dentro de `dist/`:**
  - `vendor/moonshine/MOONSHINE-LICENSE.txt`, `NOTICE`, `ONNX-RUNTIME-LICENSE.txt` (MIT)
  - `vendor/models/moonshine-tiny-streaming-en/LICENSE.txt` (MIT) + `manifest.sha256.json`
  - `vendor/mt/bergamot-enes-v21/BERGAMOT-LICENSE.txt` (MPL-2.0) + `MODELS-LICENSE.txt` (MPL-2.0) + `manifest.sha256.json`
- **Verificador automático:** `npm run verify` → **PASS (`[producto]`, sin fugas de laboratorio ni URLs CDN)**.

---

## 4. Limitaciones conocidas

1. **Historial visual corto (mejora UX propuesta):** Actualmente el overlay muestra únicamente la línea activa; el usuario sugirió añadir un historial acotado (p. ej. últimas 3–4 líneas finalizadas) para seguir el hilo de la conversación sin guardar toda la sesión. Pendiente de aprobación para implementar como mejora puntual de UI.
2. **Duración de la prueba prolongada:** La suite automatizada cubrió 5 sesiones consecutivas (48.5 s de audio hablado real + interrupción/recuperación); una sesión continua de 30–60 minutos en video real queda recomendada como prueba manual de usuario tras cargar `dist/` en Chrome.
3. **Presupuesto de memoria:** Requiere ≥ 4 GB de RAM libre recomendados en equipos de 16 GB al ejecutar ASR + MT simultáneamente.

---

## 5. Documentación de instalación y uso

Se creó la guía completa para instalar `dist/` en Chrome (`Load unpacked`) y utilizar SubtitleVx 100% offline en:
**[GUIA_INSTALACION_USO.md](file:///c:/Users/sant1/Downloads/bk/SubtitleVx/SubtitleVx-dev/GUIA_INSTALACION_USO.md)**

Para repetir la prueba interactiva de `tabCapture` cuando estés frente a la pantalla:
```powershell
node tools/e2e/run-headed-tabcapture.mjs
```
