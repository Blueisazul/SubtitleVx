# AUDITORÍA FASE 1 — PoC-0 SubtitleVx

## Alcance

**OBSERVACIÓN:** Implementar exclusivamente PoC-0: captura de audio de pestaña Chrome (MV3) + loopback audible + WebSocket a localhost Echo, con ciclo START → CAPTURE → STOP → START. Sin STT, traducción, cloud, diarización, overlay de subtítulos, frameworks UI ni optimización.

**EVIDENCIA:** Especificación FASE 1 / PoC-0 §§3–4, 30. Archivos creados en `C:\SubtitleVx` (ver §Cambios realizados).

**CONCLUSIÓN:** Alcance respetado. No se introdujo Whisper, `getDisplayMedia`, `desktopCapture`, React ni APIs cloud.

## Estado inicial

**OBSERVACIÓN:** `C:\SubtitleVx` estaba vacío, sin `.git`.

**EVIDENCIA:**
- `Test-Path C:\SubtitleVx\.git` → False (pre-init).
- `Get-ChildItem -Force` → 0 entradas (FASE 0).
- `Test-NetConnection 127.0.0.1:8765` → `TcpTestSucceeded=False` (puerto libre).
- Entorno FASE 0: Windows 11 Home, Node v22.15.0, npm 10.9.2, Git 2.49.0, Python 3.13.3, Chrome 153.0.8010.50.
- `git init -b main` ejecutado explícitamente; rama `main` verificada con `git branch --show-current`.

**CONCLUSIÓN:** Punto de partida limpio. Puerto 8765 disponible. Rama `main` (no `master`).

## Cambios realizados

**OBSERVACIÓN:** Estructura mínima creada, sin capas futuras:

- `package.json` — solo `typescript@^5.6.3` como devDependency. Scripts `check` (`tsc --noEmit`) y `build` (`node scripts/build.mjs`).
- `tsconfig.json` — `strict:true`, `rootDir:src`, `outDir:dist`, `target/module ES2020`, `lib DOM+ES2020`.
- `src/chrome.d.ts` — `declare const chrome: any` (evita `@types/chrome` en PoC).
- `src/manifest.json` — MV3, permisos `tabCapture, offscreen, activeTab, tabs` (solo necesarios).
- `src/service-worker.ts` — máquina de estados + `getMediaStreamId` + orquestación offscreen.
- `src/offscreen.html` + `src/offscreen.ts` — `getUserMedia(tab)` + `AudioContext` loopback + `MediaRecorder` → WS.
- `src/popup.html/.css/.ts` — UI mínima START/STOP + Estado/Conexión/Captura/Bytes/Chunks/Error, polling 1s.
- `src/shared/types.ts` + `src/shared/messages.ts` — solo tipos (import `type`, borrados en compilación, sin bundler).
- `server/echo_server.py` + `server/requirements.txt` (`websockets>=14,<16`, BSD-3-Clause).
- `scripts/build.mjs` — `tsc` + copia estáticos + validación manifest + listado `dist`.
- `.gitignore` — `node_modules/`, `dist/`, `.venv/`, `__pycache__/`, `*.log`, `*.webm/wav/mp3/ogg`, `.env`.
- `README.md` — uso rápido + protocolo provisional.
- Este reporte.

**EVIDENCIA:** `Get-ChildItem -Recurse src/, server/, scripts/` lista los archivos; `git status` pre-commit los muestra como untracked (ver §Evidencia).

## Arquitectura implementada

```text
Popup (gesto START/STOP)
  ↓ chrome.runtime {target:'service-worker'}
Service Worker (IDLE/STARTING/CAPTURING/STOPPING/ERROR)
  ↓ ensureOffscreen(USER_MEDIA) + tabCapture.getMediaStreamId({targetTabId})
Offscreen Document
  ↓ navigator.mediaDevices.getUserMedia({audio:{mandatory:{chromeMediaSource:'tab',chromeMediaSourceId}}})
MediaStream
  ├→ AudioContext.createMediaStreamSource → destination (loopback, CRÍTICO)
  └→ MediaRecorder(audio/webm;codecs=opus, fallback webm/default, timeslice 1000ms)
       ↓ arrayBuffer binario
     WebSocket ws://127.0.0.1:8765 → Echo local (ack JSON)
  ↓ report {offscreen-status|offscreen-error} → SW espejo bytes/chunks/ws
Popup polling get-status 1s
```

**OBSERVACIÓN:** Patrón Chrome 116+ respetado: SW obtiene `streamId`, offscreen consume con `getUserMedia`. START nace solo de click en popup (gesto usuario). Sin auto-captura al instalar.

**EVIDENCIA:** Código `src/service-worker.ts:ensureOffscreen/handleStart`, `src/offscreen.ts:startCapture`, docs `developer.chrome.com/.../screen-capture` y `.../tabCapture` (FASE 0).

**HIPÓTESIS:** `video:false` + `audio mandatory tab` basta para audio-only sin pedir vídeo. Si algún sitio exige pista vídeo, el error será `getUserMedia-failed` visible y se documentará en TEST manual.

**CONCLUSIÓN:** Arquitectura mínima, estable y sin sobreingeniería. Sin STT/traducción.

## Dependencias

**OBSERVACIÓN:** Mínimas y justificadas:

| Dep | ¿Necesaria? | ¿Reduce complejidad? | ¿Mantenida? | ¿Licencia? | ¿Evitable? |
|---|---|---|---|---|---|
| `typescript@5.6.3` (dev) | Sí: `check`+`build` exigidos §20 | Sí vs JS sin tipos | Sí (Microsoft) | Apache-2.0 | No sin perder validación TS |
| `websockets@15.0.1` (server) | Sí: stdlib Python no trae servidor WS | Sí vs handshake manual | Sí (python-websockets) | BSD-3-Clause | No sin reimplementar WS |

**EVIDENCIA:** `package.json`, `package-lock.json`, `server/requirements.txt`, `.venv` con `websockets 15.0.1` verificado (`python -c "import websockets"`).

**CONCLUSIÓN:** Sin frameworks, sin React, sin Torch, sin cloud. `node_modules/.venv/dist` ignorados en git.

## Permisos Chrome

**OBSERVACIÓN:** Solo `["tabCapture","offscreen","activeTab","tabs"]`.

- `tabCapture`: obtener `streamId` del tab activo.
- `offscreen`: crear documento `USER_MEDIA` para `getUserMedia`+`AudioContext`+`MediaRecorder`.
- `activeTab`+`tabs`: resolver `tabs.query({active:true,currentWindow:true})` para `targetTabId` y detectar `tabs.onRemoved` (cierre de pestaña).
- Sin `desktopCapture`, sin `host_permissions`, sin `webRequest`, sin acceso a micrófono/cámara.

**EVIDENCIA:** `src/manifest.json` + `dist/manifest.json` validado por `scripts/build.mjs:validateManifest`.

## Protocolo WebSocket provisional

**OBSERVACIÓN:** Deliberadamente simple, documentado como provisional (§13):

- Extensión → servidor: chunks binarios (`Blob.arrayBuffer()` de `MediaRecorder`, típicamente `audio/webm;codecs=opus`).
- Servidor → extensión: `{"type":"ack","bytes":N}` (acumulado). Mensajes texto respondidos con `ack+note:text-ignored`.
- Servidor solo métricas en memoria (`connections, bytes_received, chunks_received, connection_time, last_chunk_time` impresas cada ≤10 chunks). Sin escritura a disco.

**EVIDENCIA:** `src/offscreen.ts:recorder.ondataavailable`, `server/echo_server.py:handler`.

**CONCLUSIÓN:** Sin `partial/final/translation/speaker/confidence`. Eso pertenece a FASE STT.

## Pruebas automáticas

**EVIDENCIA (comandos ejecutados en `C:\SubtitleVx`):**

1. `npm install` → `added 1 package, audited 2 packages, found 0 vulnerabilities` — PASS.
2. `npm run check` (`tsc --noEmit`) → tras corregir 9 errores iniciales (ver §Errores), salida vacía — PASS.
3. `npm run build` → `tsc + manifest OK: SubtitleVx PoC-0 v0.1.0 + dist list (manifest, offscreen.html/js, popup.html/css/js, service-worker.js)` — PASS.
4. Echo sintético: servidor `python server/echo_server.py` + cliente 3×1024 bytes → `chunk0 ack bytes=1024, chunk1=2048, chunk2=3072, ECHO_SYNTHETIC_PASS` — PASS.
5. `Select-String api[_-]?key|secret|token|password` en `src/**, server/*.py` → sin resultados — PASS (sin secretos).
6. Búsqueda `*.wav/mp3/webm/ogg` en `src/server/scripts/docs` → vacía — PASS (sin audio almacenado).

**CONCLUSIÓN:** CAP-08 (sin audio), CAP-09 (sin cloud), CAP-10 (compilación reproducible) verificados automáticamente.

## Pruebas manuales

> Estado honesto: NO ejecutadas en esta sesión automatizada. Requieren gesto humano en Chrome con audio real + Developer Mode activado manualmente (§21 prohíbe modificar Chrome automáticamente). Se dejan como PENDIENTES con procedimiento para no presentar hipótesis como hechos.

### TEST-01 — START básico
Procedimiento: `python server/echo_server.py` → `chrome://extensions` → Developer Mode ON → Load unpacked `C:\SubtitleVx\dist` → abrir YouTube con sonido → popup → START.
Esperado: audio continúa, estado CAPTURING, WS Connected. **Resultado: PENDIENTE (no ejecutado).**

### TEST-02 — STREAM CONTINUO 60s
Mantener YouTube 60s con DevTools offscreen abierto (sin errores), servidor mostrando `chunks/bytes` crecientes. **Resultado: PENDIENTE.**

### TEST-03 — STOP
START → CAPTURING → STOP. Esperado: WS Disconnected, tracks detenidos, AudioContext cerrado, estado IDLE. **Resultado: PENDIENTE.**

### TEST-04 — START→STOP→START (3 ciclos)
Repetir 3 ciclos completos sin recargar extensión. **Resultado: PENDIENTE.**

### TEST-05 — START duplicado
START en CAPTURING. Esperado: sin segunda captura/WS/crash (SW retorna snapshot actual). **Resultado: PENDIENTE (lógica implementada, sin evidencia runtime).**

### TEST-06 — STOP duplicado
STOP en IDLE repetido. Esperado: idempotente, sin crash. **Resultado: PENDIENTE (lógica implementada).**

### TEST-07 — Navegación
Durante CAPTURING navegar a otra página en el mismo tab. Documentar si tracks terminan (`track-ended`) y estado resultante. **Resultado: PENDIENTE.**

### TEST-08 — Cambio de pestaña
Tab A capturada → cambiar a Tab B. Documentar si el audio de A sigue capturándose en background (esperado: sí, offscreen persiste) y si overlay futuro debería seguir a tab activa. **Resultado: PENDIENTE.**

### TEST-09 — Cierre de pestaña
Cerrar tab capturada en CAPTURING. Esperado implementado: `track.onended` → auto-stop + `tab-closed` en SW vía `tabs.onRemoved`, estado ERROR reintentable sin reload. **Resultado: PENDIENTE de evidencia.**

### TEST-10 — Recarga de extensión
Tras lo anterior, Reload en `chrome://extensions` → START de nuevo. **Resultado: PENDIENTE.**

## Resultados

| Criterio | Estado | Base |
|---|---|---|
| CAP-01 inicio por gesto | IMPLEMENTADO, NO VERIFICADO runtime | Código + pendiente TEST-01 |
| CAP-02 audio continúa (loopback) | IMPLEMENTADO, NO VERIFICADO runtime | `AudioContext.connect(destination)` + pendiente TEST-01 |
| CAP-03 localhost recibe continuo | PARCIAL: Echo sintético PASS, tab-audio real PENDIENTE | `ECHO_SYNTHETIC_PASS` + pendiente TEST-02 |
| CAP-04 stream 60s | PENDIENTE | TEST-02 no ejecutado |
| CAP-05 STOP libera | IMPLEMENTADO (idempotente), NO VERIFICADO runtime | Código `cleanup()` + pendiente TEST-03 |
| CAP-06 3 ciclos | PENDIENTE | TEST-04 no ejecutado |
| CAP-07 sin crashes | SIN EVIDENCIA CONTRARIA en automático; runtime PENDIENTE | `check/build` OK |
| CAP-08 sin audio almacenado | PASS (automático) | Búsqueda vacía + servidor sin escritura |
| CAP-09 sin cloud | PASS | Sin deps cloud, WS solo 127.0.0.1 |
| CAP-10 compilación reproducible | PASS | `npm install/check/build` OK |

**CONCLUSIÓN PoC-0: BLOCKED (pendiente validación manual TEST-01–10).** No es FAIL (sin defecto demostrado) ni PASS (CAP-01–06 exigen evidencia runtime con audio real). No avanzar a STT hasta completar manual.

## Métricas

**OBSERVACIÓN (únicas medidas reales):**
- Echo sintético: `3072 bytes / 3 chunks / 0 desconexiones / 0 errores`, RTT local <1s por chunk.
- Build: `dist` 8 ficheros + `shared/` (~22KB JS total); `npm audit: 0 vulnerabilidades`; `websockets 15.0.1`.
- TS inicial: 9 errores (ver §Errores), 0 tras corrección.

**EVIDENCIA:** Salidas de consola capturadas en sesión (ver §Evidencia).

**HIPÓTESIS:** Con audio real `MediaRecorder 1000ms Opus` generará ~1 chunk/s de 2–8KB (voz) — a confirmar en TEST-02 con `bytes/chunks` del popup y logs del servidor.

CPU/RAM 5min (§23): NO MEDIDO (exige TEST manual). No optimizar.

## Errores encontrados

1. `TS2451 Cannot redeclare 'chrome'/'document'` — causa: `chrome.d.ts` global + `declare` locales en `popup/service-worker/offscreen`. **EVIDENCIA:** `npm run check` inicial. Corrección: conservar solo `src/chrome.d.ts`, eliminar declares locales, usar `document` del lib DOM. Resultado: PASS.
2. `TS2531 Object possibly null` + `TS2339 disabled` en `popup.ts` — causa: `getElementById` nullable + `HTMLElement` sin `disabled`. Corrección: helper `setText` con null-check + cast `HTMLButtonElement`. Resultado: PASS.
3. `build.mjs` con `new URL(..).pathname` rompía en Windows (`/C:/...`) + `shell:powershell.exe` innecesario — corrección a `fileURLToPath` + `execSync` por defecto. Resultado: `build PoC-0 OK`.
4. `python3` no existe en este Windows (alias Store) — usar `python`. Sin impacto en código.
5. `Test-NetConnection` inicial `connect_ex=10035` ambiguo — revalidado con `TcpTestSucceeded=False` → puerto libre. Sin impacto.

**CONCLUSIÓN:** Todos los errores automáticos diagnosticados con secuencia Observación→Hipótesis→Prueba→Resultado y corregidos. Sin `catch` genérico que oculte fallos en runtime (los `catch` de cleanup son idempotentes y reportan vía `offscreen-error`).

## Diagnóstico de errores

Sin errores runtime observados (sin TEST manual no hay stack que preservar). Infraestructura de diagnóstico implementada: `lastError` propagado (`getUserMedia-failed:<name>`, `audiocontext-failed`, `ws-timeout/error/closed`, `recorder-*`, `track-ended`, `tab-closed`, `start/stop-timeout`), `startedAt/updatedAt`, espejo `bytes/chunks/wsConnected`, timeouts START 12s / STOP 8s con paso a ERROR/IDLE reintentable, sin auto-reload ni retry infinito (§25 respetado).

## Riesgos descubiertos

- **ALTO — Validación manual pendiente es el riesgo principal.** Sin TEST-01 el loopback y `video:false` audio-only son HIPÓTESIS de código, no hechos.
- **MEDIO — `MediaRecorder` Opus no es PCM 16kHz Whisper.** Decisión consciente §11: no convertir aún. Riesgo documentado: FASE STT deberá añadir `AudioWorklet` resample o decodificación; si Opus resulta insuficiente, el cambio está acotado a `offscreen.ts`.
- **MEDIO — `tabs` permiso amplio.** `activeTab` solo no basta para `getMediaStreamId({targetTabId})` + `onRemoved`; se añadió `tabs` mínimo. Revisar en publicación Web Store futura.
- **MEDIO — SW dormido pierde `sendResponse` de offscreen.** Mitigado: popup hace polling `get-status`; offscreen reintenta heartbeat 2s. A validar en estabilidad 5min.
- **BAJO — `dist/shared/*.js` vacíos (tipos borrados).** Harmless; alternativa sería bundler (sobreingeniería rechazada).
- **BAJO — `websockets` pin `>=14,<16`.** Actual 15.0.1 OK; anclar mayor en FASE STT si API cambia.

## Decisiones técnicas

1. `MediaRecorder` primero (vs `AudioWorklet`) — **EVIDENCIA:** §11 preferencia + simplicidad (20 líneas vs worklet+resample). **CONCLUSIÓN:** suficiente para demostrar flujo continuo; documentada limitación futura PCM.
2. Sin `@types/chrome`, sin bundler, sin React — **EVIDENCIA:** 5 preguntas §18 (innecesarias para PoC). **CONCLUSIÓN:** `tsc` + `import type` basta.
3. `websockets` Python — justificada en §Dependencias (stdlib sin servidor WS, BSD-3 compatible).
4. `dist/` ignorado en git pero artefacto local — reproducible vía `npm run build`, cargable como unpacked.
5. Timeouts START/STOP con ERROR/IDLE reintentable, sin auto-reload — respeta §14–15, §25.

## Decisiones pendientes

Modelos STT, traducción, FAST/STABLE, overlay, multi-tab completo, empaquetado/instalador, Web Store, `AudioWorklet` PCM 16kHz, protocolo `partial/final`, puerto configurable, firma, monetización. Ninguna decidida (prohibido §30).

## Evidencia

- Comandos: `Test-Path .git / Get-ChildItem -Force / Test-NetConnection 8765 / git init -b main / npm install / npm run check / npm run build / .venv+pip install websockets@15.0.1 / echo sintético 3×1024 PASS / Select-String secretos (vacío) / búsqueda audio (vacía) / Get-Content dist/manifest.json`.
- Archivos: `src/*, server/*, scripts/build.mjs, package.json, tsconfig.json, .gitignore, README.md`, `dist/*` (ignorado), este reporte.
-eys: Chrome 153 ≥116 (patrón `getMediaStreamId→offscreen` aplicable); puerto 8765 libre pre-PoC.
- NO VERIFICADO: Developer Mode activo, TEST-01–10 runtime, CPU/RAM 5min, comportamiento Meet/Zoom/Teams.

## Limitaciones

- Sin validación con audio real: CAPTURA/PLAYBACK/WEBSOCKET tab-real/START-STOP/estabilidad = PENDIENTES.
- Sin prueba navegación/cambio/cierre de tab ni recarga extensión.
- Servidor Echo acepta solo `127.0.0.1:8765` fijo (configurable en FASE siguiente).
- Sin cifrado/auth WS (aceptable solo localhost PoC; no exponer).
- Sin métricas CPU/RAM.

## Conclusión

**OBSERVACIÓN:** Implementación PoC-0 completa, compila reproduciblemente, Echo sintético PASS, sin secretos ni audio almacenado, sin scope-creep.

**EVIDENCIA:** `npm run check/build` PASS + `ECHO_SYNTHETIC_PASS` + escaneos vacíos.

**CONCLUSIÓN:** **PoC-0 = BLOCKED pendiente validación manual.** Cumple CAP-08/09/10; CAP-01–06 requieren TEST-01–10 con YouTube + Developer Mode manual. No avanzar a STT/WhisperLiveKit/traducción hasta entonces (regla §30).

## Anexo — Corrección Service Worker clásico (`export {}`)

**OBSERVACIÓN:** Al cargar `dist/` como unpacked, Chrome reportó `Service worker registration failed. Status code: 15` con `Uncaught SyntaxError: Unexpected token 'export'` en `dist/service-worker.js:277`, cuya última línea era `export {};`. El `manifest.json` declara el SW como script clásico (sin `"type": "module"`). El mismo `export {};` existía en `dist/offscreen.js:291` (también cargado como clásico vía `<script src>`); `dist/popup.js` no lo tenía.

**EVIDENCIA:** `Get-Content dist/service-worker.js -Tail 5` → `export {};`; `Select-String ^\s*export` → coincidencias solo en `service-worker.js`, `offscreen.js` y `shared/*.js`; `src/popup.ts` (único entry sin imports) compilaba sin `export` — prueba de contraste.

**CAUSA CONFIRMADA:** `src/service-worker.ts` y `src/offscreen.ts` contenían `import type {...} from "./shared/..."`. Aunque los imports son solo de tipos y se borran en la emisión, TypeScript con `"module": "ES2020"` trata el fichero fuente como módulo y emite `export {};` para preservar el registro de módulo. Chrome parsea el SW como script clásico (manifest sin `"type": "module"`) y rechaza el token `export`. No se resolvió con `"type": "module"` porque no existen imports/exports reales en runtime que lo requieran.

**CAMBIO REALIZADO (mínimo, sin tocar lógica ni permisos):**
- `src/service-worker.ts` / `src/offscreen.ts`: eliminados los `import type`; tipos duplicados localmente (idéntica forma; canónicos siguen en `shared/*.ts` para una fase futura con bundler) + IIFE que envuelve cada fichero. La IIFE fue necesaria porque, al dejar de ser módulos, tsc compila todas las entradas en un mismo scope global y colisionaban (`CaptureState`, `tabId`, `snapshot`, etc.); la IIFE restaura el aislamiento sin cambiar semántica (cada entry corre en su propio contexto en Chrome igualmente).
- `scripts/build.mjs`: guardia `assertClassic()` que falla el build si `service-worker.js`/`offscreen.js`/`popup.js` contienen líneas `import`/`export` a nivel superior.
- Sin cambios en: permisos del manifest, `chrome.tabCapture`, offscreen, `AudioContext` loopback, `MediaRecorder`, WebSocket, servidor Echo, máquina de estados, lifecycle START/STOP, STT/traducción.

**VALIDACIÓN AUTOMÁTICA (EVIDENCIA):**
- `npm run check` → PASS (0 errores; en el proceso se detectaron y corrigieron colisiones de scope global TS2300/TS2451/TS2393 vía IIFE).
- `npm run build` → PASS (`manifest OK`, `classic OK: sin import/export en SW/offscreen/popup`).
- `node --check dist/service-worker.js|offscreen.js|popup.js` → exit 0 en los tres.
- `Select-String ^\s*(export|import)` en los tres entries → sin coincidencias; cola de `dist/service-worker.js` termina en `})();`.

**VALIDACIÓN MANUAL:** PENDIENTE por operador humano — recargar desde `chrome://extensions` y verificar registro del SW sin `status 15` ni `Unexpected token 'export'`, sin nuevos errores de inicialización. No ejecutar STT/traducción.

**NUEVOS ERRORES:** Ninguno runtime conocido. Compilación: solo las colisiones intermedias descritas, ya resueltas.

**RIESGOS O HIPÓTESIS todavía no verificadas:** que `video:false` + audio-only baste en todos los sitios (si falla, será `getUserMedia-failed` visible en TEST-01); que el SW dormido + heartbeat 2s sea suficiente en estabilidad 5min; `shared/*.js` en `dist/` siguen siendo módulos ES pero ningún entry los importa en runtime (inocuos; se eliminarán con bundler futuro si procede).

## Anexo — Corrección race condition en confirmación START

**OBSERVACIÓN:** Con la captura y el WebSocket funcionando (Echo recibió conexiones reales: `conexion #1 … chunks=56 bytes=918756`, `conexion #2 … chunks=69 bytes=1131644`), la UI permanecía en `STARTING` con `Disconnected / Bytes: 0 / Chunks: 0` y a los 12s pasaba a `start-timeout`.

**EVIDENCIA:** Logs del Echo Server citados en el enunciado + `START_TIMEOUT_MS = 12000` en `src/service-worker.ts` + espejo del popup en 0 (el SW nunca resolvió la Promise de START, por lo que nunca publicó el espejo del offscreen).

**CAUSA CONFIRMADA:** En `handleStart()`, `pendingStart = { requestId, timer }` se registraba sin `resolve/reject`, y estos se asignaban (`pendingStart.resolve = resolve`) DESPUÉS de `sendToOffscreen({type:'start-capture',...})`. Un `offscreen-status CAPTURING` (u `offscreen-error`) procesado antes de esa asignación encontraba `pendingStart.resolve === undefined`, perdía la resolución y el timeout disparaba `start-timeout` con la captura ya activa. Además el executor era `new Promise(async ...)` (anti-patrón: excepciones y orden menos predecibles).

**CORRECCIÓN (solo orden de lifecycle, sin cambios de arquitectura):**
- `pendingStart` tipado con `resolve/reject` (se eliminan los casts `as any`).
- Executor síncrono: registra `timer + {requestId, timer, resolve, reject}` ANTES de cualquier `await` (`getActiveTabId`, `ensureOffscreen`, `getMediaStreamId`) y del `sendToOffscreen`. Flujo resultante: crear Promise → registrar resolve/reject → tab → offscreen → streamId → enviar start-capture → esperar CAPTURING.
- El trabajo asíncrono vive en un `void (async () => {...})()` interno; el `catch` solo limpia `pendingStart` si sigue siendo de este `requestId`.
- Sin autoreload, sin reintentos, sin sleeps, sin cambios de timeout (12s intacto), permisos, WebSocket, STT ni dependencias.

**VALIDACIÓN:**
- Automática: `npm run check` PASS, `npm run build` PASS (`classic OK`), `node --check dist/service-worker.js` exit 0. Diff: solo `src/service-worker.ts` (+ este anexo).
- Manual (operador, pendiente): TEST-01 recargar y verificar registro SW; TEST-02 START → `CAPTURING/Connected/Bytes>0/Chunks>0` + chunks en Echo; TEST-03 60s de crecimiento; TEST-04 STOP → `IDLE/Disconnected` sin `start-timeout/stop-timeout`; TEST-05 3 ciclos sin recargar; TEST-06 datos reales en Echo durante CAPTURING.

## Recomendación para la siguiente fase

**RECOMENDACIÓN:** No iniciar FASE STT. Siguiente paso único: el operador humano ejecuta TEST-01–10 + 5min estabilidad siguiendo §Pruebas manuales (con `server/echo_server.py` corriendo y `dist/` cargado como unpacked), anota `bytes/chunks/errores/CPU-RAM` y devuelve log; solo con TEST-01–04 PASS se declara PoC-0 PASS y se autoriza FASE 2 (diseño `AudioWorklet` PCM 16kHz + conexión a STT real).
