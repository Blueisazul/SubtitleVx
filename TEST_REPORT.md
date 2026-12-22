# TEST_REPORT

## 2026-12-19 — baseline reproducible en SubtitleVx-dev

### Herramienta y resolución del bloqueo

- `package.json` declara TypeScript `^5.6.3`; el lockfile/origen tiene TypeScript local disponible, versión instalada 5.9.3. La copia no tenía el compilador accesible y sus `npx tsc` intentaban consultar registry (ENOTCACHED en modo offline).
- Copié el paquete TypeScript 5.9.3 a `tools/typescript/` dentro de SubtitleVx-dev. No instalé ni alteré dependencias de los originales ni actualicé package manifests/lockfile.
- Las suites usan invocación explícita `node tools/typescript/bin/tsc` y `--typeRoots tools/empty-types`; esto evita npx/red y el `@types/node` incompleto accidentalmente presente en la copia. Las opciones no desactivan diagnostics relevantes para estos archivos ni cambian aserciones. Compilación va a TEMP.

### Suites ejecutadas

| Suite | Resultado | Qué comprueba |
|---|---:|---|
| `pcm-convert-test.mjs` | PASS, 28 checks | cuantización/clipping PCM16, endianness, decoding, error de bytes impares, batching/flush/cola/concanetación |
| `stream-sched-test.mjs` | PASS, 22 checks | ventanas, límites, solapamiento, deduplicación, revisión, LCS y p95 |
| `tr-sched-test.mjs` | PASS, 38 checks | latest-wins, stale, duplicates/final, STOP, errores, recuperación, aislamiento de fuentes/sesiones |
| `tr-integration-test.mjs` | PASS, 15 checks | scheduler real + adapter Translator real con host simulado; timeout, error, recuperación y post-STOP |
| `sw-session-test.mjs` | PASS, 56 checks | START concurrente, busy, documento huérfano, recuperación, STOP durante START, sesión ajena, STOP repetido, destroy, status y lifecycle |

**Total: 159 checks aprobados.** Todos ejecutaron assertions, no solo compilación. En `tr-integration` “adapter real” significa código adapter del proyecto; el host Translator está simulado, no es Chrome real.

### Limitaciones

Estas suites son unitarias/integración con mocks Node, sin permisos Chrome ni audio real. No validan `getMediaStreamId`, Offscreen API real, AudioWorklet en navegador, cierre de tracks físicos ni Moonshine con señal. No se ejecutó build porque modificaría `dist`; tampoco se descargaron modelos ni fixtures. Calidad/WER/latencia siguen sin medición.

## 2026-12-19 — revisión estática del manifest

PASS: `src/manifest.json` existe y se parsea; `manifest_version=3`; background apunta a `service-worker.js`; no declara content scripts estáticos. SW usa `chrome.scripting.executeScript` para montar el overlay a demanda; `tabCapture.getMediaStreamId` y `chrome.offscreen.createDocument` aparecen en la ruta real. Los cuatro permisos se justifican por esas APIs y el acceso temporal de usuario. No hay host permissions. CSP contiene `wasm-unsafe-eval` local, no `unsafe-eval`, `object-src 'none'`, `base-uri 'none'`. No se cambió el manifest. Esta comprobación fue estática, no Chrome install/runtime validation.

## 2026-12-19 — reconstrucción del artefacto unpacked

- Diagnóstico: `dist/` existía con directorios de salida, pero no contenía `manifest.json` ni entrypoints. Chrome no podía cargar la extensión porque el artefacto no se había construido.
- Se ejecutó `node scripts/build.mjs` en `SubtitleVx-dev` después de adaptar el build al TypeScript local (5.9.3) y acotar compilación runtime para excluir tres páginas de laboratorio que importan Transformers.js ausente en la copia (`pcm-whisper-test.ts`, `stream-test.ts`, `stt-test.ts`). Se configuró typeRoots vacío para no heredar tipos incompletos de la copia parcial de node_modules.
- Se recuperó el runtime Moonshine 0.1.5 y avisos NOTICE/ONNX Runtime/Moonshine hacia la copia de desarrollo. No se alteró el origen.
- Resultado build: PASS; generó manifest MV3, service worker, popup, prepare, offscreen, módulos audio/shared/translation/surface y WASM local. El overlay dynamic0 opcional no estaba disponible en la copia, así que el build conservó WASM stock del paquete. Verificación posterior: `node scripts/verify-dist.mjs` PASS, producto sin fugas de laboratorio. `verify-dist-test.mjs`: 34/34 checks PASS.
- Chrome aún no se ha lanzado para probar la carga real ni el camino de audio; el manifest y los archivos requeridos existen y pasan el verificador del proyecto.

## 2026-12-19 — BE-02, comprobación en Chrome estable

- **PASS observado:** Chrome estable abrió `chrome://extensions`; el selector de carga unpacked se abrió en `C:\Users\sant1\Downloads\ChatGPT\SubtitleVx\SubtitleVx-dev\dist`; el navegador confirmó “Extensión cargada”. SubtitleVx (ID `ooepckaaaelfgmohmdeaoheojaadkbnp`) figuró habilitada.
- **Comprobación previa:** `node scripts/verify-dist.mjs` PASS (realizada antes de esta sesión; dist tenía manifest y recursos). No repetida aquí.
- No se inspeccionó popup ni DevTools/service worker y no se observaron logs de consola. El éxito de carga no prueba la ejecución de WASM ni de Moonshine.
- No se ejecutó START/STOP ni se capturó audio; no se validó Offscreen, AudioContext, PCM, inferencia, parcial/final, localhost, liberación de tracks o sesiones repetidas. No se usó audio privado ni de pestañas personales.
- Entorno: Chrome estable disponible; Chrome Beta no fue objeto de esta prueba. El diálogo de Windows era visible en AX, pero la automatización no pudo enviar la confirmación directamente; Chrome terminó reportando carga correcta. Una prueba integral requiere una fuente aislada y observación del popup/DevTools o consola.

## 2026-12-19 — BE-02 Playwright/Chromium

Comando: `node tools/be02/run.mjs` (Playwright 1.57.0, Chromium 143.0.7499.4, contexto persistente aislado, extensión real `dist/`). Resultado completo: `tools/be02/results/latest.json`.

| Comprobación | Estado | Evidencia |
|---|---|---|
| Carga MV3 y popup | PASS REAL | Botones START/STOP y UI renderizada |
| Fuente sintética local | PASS REAL | HTTP loopback; generador Web Audio 440+660 Hz |
| Popup → Service Worker → Offscreen START | PASS REAL | Un documento Offscreen observado |
| Popup STOP y cierre Offscreen | PASS REAL | Estado IDLE; cero documentos Offscreen |
| `tabCapture.getMediaStreamId` | BLOCKED | Extensión no invocada en la pestaña actual; no hay concesión `activeTab` |
| MediaStream, AudioContext/Worklet, PCM | NOT TESTED | Obtención de stream denegada antes de iniciar audio |
| Moonshine WASM/pesos/inferencia y parcial/final | NOT TESTED | No hubo ruta de audio; no se declara inferencia |
| STOP durante inferencia y sesiones repetidas | NOT TESTED | Requiere captura e inferencia primero |

El primer recorrido del arnés quedó bloqueado por CSP al incluir script inline en una página auxiliar; se retiró ese auxiliar. `tabCapture` rechazó la solicitud antes de obtener ID: cargar `popup.html` como target Playwright no equivale a pulsar la acción de la extensión y no otorga `activeTab`. No se cambió el manifest ni se añadieron permisos. El log registra también una inyección best-effort sin permiso host en una pestaña de extensión.

Los tonos sirven para pruebas de transporte/procesamiento, no reconocimiento lingüístico. La inferencia con voz y WER/CER quedan pendientes. `tools/be02/README.md` describe reproducción. npm reportó una vulnerabilidad moderada; `npm audit` no completó por DNS (`ENOTFOUND registry.npmjs.org`); no se ejecutó `audit fix`.

## 2026-12-20 — BE-02B

**BLOCKED:** no se consiguió invocación real de toolbar. Computer Use devolvió `failed to start helper: El nombre del directorio no es válido. (os error 267)` antes de ejecutar una acción; retry tras reinicio igual. `where AutoHotkey.exe` no encontró el ejecutable. No se intentó emular el gesto ni se aceptaron prompts. Informe: `BE-02B_RESULTADO.md`. Los resultados de BE-02 se mantienen en su JSON y no se sobrescribieron.
