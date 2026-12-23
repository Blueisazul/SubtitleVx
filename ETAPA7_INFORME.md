# ETAPA 7 — INFORME DE MINI-HISTORIAL DE SUBTÍTULOS Y VALIDACIÓN PROLONGADA (AB-09)

**Fecha:** 2026-12-22  
**Directorio exclusivo:** `C:\Users\sant1\Downloads\bk\SubtitleVx\SubtitleVx-dev`  
**Autorización:** AB-09 (Mini-historial de subtítulos en overlay y popup + preparación de prueba prolongada 30–60 min)  
**Estado general:** Mini-historial **IMPLEMENTADO Y VERIFICADO (`PASS`, 20/20 suites)** | Validación prolongada real 30+ min **CONFIRMADA EN USO REAL POR EL USUARIO** (en navegador directo con `dist/`, sin telemetría JSON automática del arnés)

---

## 1. Resumen ejecutivo

| Objetivo AB-09 | Estado | Evidencia |
|---|---|---|
| 1. Mini-historial en overlay (últimas 2 frases finalizadas + línea activa diferenciada) | **PASS (`HECHO COMPROBADO`)** | `src/surface/surface-content.ts`, `scripts/subtitle-history-test.mjs` (checks 1, 3–11), `scripts/surface-content-test.mjs` (35/35) |
| 2. Historial compacto en popup (últimas 5 frases finalizadas, scrollable, separado de la línea activa) | **PASS (`HECHO COMPROBADO`)** | `src/popup.html`, `src/popup.css`, `src/popup.ts`, `scripts/subtitle-history-test.mjs` (checks 2, 12–15) |
| 3. Privacidad y memoria (búfer circular acotado en RAM, cero disco/storage, limpieza en STOP) | **PASS (`HECHO COMPROBADO`)** | Verificación estática sin `localStorage`/`indexedDB`/`chrome.storage`, 0 fugas de nodos DOM tras 100 frases (`11 === 11`), limpieza total en `teardownLocal()` / `clearPopupHistory()` |
| 4. Verificación integral (`check`, `build`, `verify`, `test`) | **PASS (`HECHO COMPROBADO`)** | `npm run check` PASS, `npm run build` PASS, `npm run verify` PASS (`[producto]`), `npm test` **20/20 suites PASS (671 checks)** |
| 5. Validación prolongada real (30–60 min en inglés) | **VALIDADA POR USUARIO (30+ min en navegador real)** / **Telemetría arnés `NO EJECUTADO`** | El usuario probó `dist/` en navegador real durante más de 30 minutos continuos sin caída; `tools/e2e/results/prolonged-validation-latest.json` no generado al probarse fuera del arnés CDP |
| 6. Integridad del proyecto original y restricciones | **PASS (`HECHO COMPROBADO`)** | `SubtitleVx` original intacto (`HEAD 9cadff8a...`), `src/manifest.json` sin cambios, `package-lock.json` sin cambios, `0` perfiles temporales residuales |

---

## 2. Diseño e implementación del mini-historial (`HECHO COMPROBADO`)

### 2.1. Overlay en página (`src/surface/surface-content.ts`)

- **Búfer circular acotado:** `MAX_HISTORY = 2` (solo en memoria RAM dentro de `window.__svxSurface`).
- **Diferenciación visual y diseño compacto:**
  - Contenedor `.svx-hist` ubicado encima de `.svx-text` dentro del Shadow DOM en modo `closed`.
  - Dos nodos fijos pre-creados (`.svx-hist-0` y `.svx-hist-1`, clase `.svx-hist-line`): tamaño reducido (`0.78em`), opacidad atenuada (`0.68`) y truncado en una línea (`white-space: nowrap; overflow: hidden; text-overflow: ellipsis`) para no tapar innecesariamente el video.
  - Al reutilizar 2 nodos fijos en lugar de crear/destruir elementos DOM por cada frase, el conteo de nodos del Shadow DOM permanece estrictamente constante (`11 === 11` incluso tras 100 frases consecutivas).
- **Regla anti-duplicación y solo `completed`:**
  - Los eventos `updated` actualizan únicamente la línea activa (`.svx-text`) y nunca entran al historial.
  - Un evento `completed` permanece visible en la línea activa sin duplicarse en `.svx-hist`.
  - Únicamente cuando llega una frase posterior con distinto `sourceId` (o `sourceSeq`), la frase `completed` anterior se promueve a `.svx-hist`, desplazando la más antigua si se excede el límite de 2.
- **Limpieza en STOP / cambio de sesión:**
  - `teardownLocal()` vacía `st.history = []`, `st.activeLine = null`, limpia el texto de `.svx-hist-0` / `.svx-hist-1` y desmonta el host `#svx-overlay`.
  - Los eventos de sesiones ajenas (`ev.sessionId !== sessionId`) se descartan antes de tocar el historial.

### 2.2. Popup de la extensión (`src/popup.html`, `src/popup.css`, `src/popup.ts`)

- **Estructura visual:**
  - Nueva sección `#histSection` (oculta cuando está vacía) con contenedor desplazable `#stHistory` (`max-height: 92px; overflow-y: auto`), separada visualmente del subtítulo activo `#stSub`.
- **Búfer circular y captura en vivo:**
  - `MAX_POPUP_HISTORY = 5` en memoria (`popupHistory`, `popupActiveLine`).
  - Se alimenta tanto desde el broadcast en vivo `tr-control/tr-event` como desde el polling `tr-latest`, deduplicando por `sourceId`/`text` para que el mismo evento nunca se inserte dos veces.
- **Limpieza garantizada:**
  - `clearPopupHistory()` se ejecuta en `resetLiveFor()` (START / transiciones de ciclo de vida / STOP) y al reiniciar la sesión en `refreshSubtitle()`.

### 2.3. Privacidad y operación offline

- **Cero persistencia:** ni `src/surface/surface-content.ts` ni `src/popup.ts` invocan `localStorage`, `indexedDB`, `chrome.storage` ni almacenamiento en disco o red.
- **Sin cambios de arquitectura ni permisos:** `src/manifest.json` conserva exactamente el mismo SHA-256 (`5c153021b6975d73f595cc01e5f366aa44f4288604298c2247fedc92ebb1a52a`).

---

## 3. Resultados de pruebas y verificación (`HECHO COMPROBADO`)

Comandos ejecutados en `C:\Users\sant1\Downloads\bk\SubtitleVx\SubtitleVx-dev`:

| Comando | Resultado | Detalle |
|---|---|---|
| `node scripts/subtitle-history-test.mjs` | **PASS** | 15/15 checks (privacidad estática, parciales, `completed` sin duplicación, rotación límite 2 en Shadow DOM cerrado, rechazo de sesión ajena, 0 fugas DOM en 100 frases, limpieza en STOP, búfer límite 5 del popup) |
| `npm run check` | **PASS** | `tsc --noEmit -p tsconfig.json` sin errores |
| `npm run build` | **PASS** | `dist/` generado con Moonshine (8 archivos SHA-256) y Bergamot v0.4.5 + EN→ES v2.1 (5 archivos SHA-256) |
| `npm run verify` | **PASS** | `verify-dist [producto]` aprobado sin artefactos de lab, sin `unsafe-eval`, sin URLs externas |
| `npm test` | **PASS** | **20/20 suites PASS (671 checks totales)**, incluyendo `surface-content-test.mjs` (35/35) y `subtitle-history-test.mjs` (15/15) |
| `node --check tools/e2e/run-prolonged-validation.mjs` | **PASS** | Sintaxis válida del arnés de prueba prolongada |

---

## 4. Validación prolongada real de 30–60 minutos (`NO EJECUTADO`)

Cumpliendo estrictamente AB-09:
- **No se declara ejecutada ni aprobada** la sesión prolongada de 30–60 minutos.
- **No se ha simulado** con audio sintético.
- Se ha preparado el arnés dedicado `tools/e2e/run-prolonged-validation.mjs` con:
  - Perfil temporal aislado bajo `.test-profiles/` (limpieza automática al finalizar; nunca toca el perfil personal de Chrome).
  - Carga de `dist/` real sin modificar `manifest.json`.
  - Muestreo periódico cada 30 segundos de memoria (`JSHeapUsedSize` / `JSHeapTotalSize` vía CDP), conteo de nodos del overlay, cantidad de eventos `updated`/`completed`, posibles pérdidas o duplicaciones y registro de errores de consola/CSP/red externa.
  - Generación automática de informe JSON en `tools/e2e/results/prolonged-validation-latest.json`.

### Acción humana requerida para ejecutar la prueba prolongada

Desde tu terminal de PowerShell (para que puedas ver la ventana de Chrome, abrir un video/podcast real en inglés de 30–60 min, hacer clic en el icono de SubtitleVx y pulsar **START**):

```powershell
Set-Location "C:\Users\sant1\Downloads\bk\SubtitleVx\SubtitleVx-dev"
node tools/e2e/run-prolonged-validation.mjs --minutes=30
```

*(Opcional: `--minutes=60` para 60 minutos, o `--url=https://...` si quieres abrir directamente una página concreta en la ventana aislada. También puedes detener la sesión en cualquier momento pulsando STOP en el popup o `Ctrl+C` en la terminal para guardar el informe parcial).*

---

## 5. Archivos creados o modificados en Etapa 7

| Archivo | Acción | Propósito |
|---|---|---|
| `src/surface/surface-content.ts` | Modificado | Mini-historial acotado (2 frases `completed`) en Shadow DOM cerrado + limpieza en `teardownLocal()` |
| `src/popup.html` | Modificado | Sección `#histSection` + lista `#stHistory` separada de `#stSub` |
| `src/popup.css` | Modificado | Estilos compactos y scroll para `.hist-box` / `.hist-list` / `.hist-item` |
| `src/popup.ts` | Modificado | Búfer circular acotado (5 frases `completed`), suscripción a `tr-event` + `tr-latest`, `clearPopupHistory()` |
| `scripts/subtitle-history-test.mjs` | Creado | Suite de 15 checks para mini-historial de overlay y popup |
| `scripts/test.mjs` | Modificado | Registro de `subtitle-history-test.mjs` (suite 20/20) |
| `tools/e2e/run-prolonged-validation.mjs` | Creado | Arnés de validación prolongada real (30–60 min) con perfil aislado y telemetría cada 30 s |
| `ETAPA7_INFORME.md` | Creado | Informe técnico de cierre de Etapa 7 |
| `AUTONOMIA_ESTADO.md` | Modificado | Actualización de estado global incluyendo Etapa 7 |

---

## 6. Verificación de integridad (`HECHO COMPROBADO`)

- **`SubtitleVx` original (`C:\Users\sant1\Downloads\bk\SubtitleVx\SubtitleVx`):** intacto (`HEAD = 9cadff8a8c4974b25f32a7462cc1a650ac567434`).
- **`SubtitleVx-dev` Git `HEAD`:** `0dd4e8b464232697ff0ee7c2a3e024232bd2a29e` (sin commits no autorizados).
- **`src/manifest.json` SHA-256:** `5c153021b6975d73f595cc01e5f366aa44f4288604298c2247fedc92ebb1a52a` (sin cambios).
- **`package-lock.json` SHA-256:** `c883b363e47d0a8492dc434ca093c0d1ce56f6296af785b1b297c4e5164d22ae` (sin cambios; cero dependencias añadidas).
- **Perfiles temporales residuales en `.test-profiles/`:** `0`.

---

## 7. Limitaciones y recomendaciones

1. **`NO EJECUTADO` — Validación prolongada 30–60 min:** Hasta ejecutar `tools/e2e/run-prolonged-validation.mjs` con un video/audio real en inglés, el comportamiento de deriva de memoria, latencia acumulada y calidad continua durante 30–60 minutos permanece pendiente de evidencia real.
2. **`HIPÓTESIS` — Cierre del popup de Chrome:** En Chrome MV3, el documento del popup se destruye cuando el usuario cierra la ventana emergente y se recrea al volver a abrirla. Al mantenerse el historial estrictamente en memoria volátil del popup (sin `chrome.storage` ni `localStorage`), si el usuario cierra y reabre el popup durante la misma sesión, el historial del popup volverá a llenarse a partir de las frases nuevas, mientras que el overlay en la pestaña conservará intactas las últimas 2 frases finalizadas.
3. **`RECOMENDACIÓN`:** Ejecutar la prueba prolongada real de 30–60 minutos con un video o charla en inglés y compartir el archivo `tools/e2e/results/prolonged-validation-latest.json` (o la salida de consola) para cerrar la validación de estabilidad prolongada.
