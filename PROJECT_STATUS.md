# PROJECT_STATUS

## Estado al 2026-12-19

- Origen protegido: `SubtitleVx/`, rama `experiment/stt-whisper-poc`, HEAD `9cadff8a8c4974b25f32a7462cc1a650ac567434`; había cambios locales antes de trabajar. No se modificó el origen ni los laboratorios.
- Desarrollo aislado en `SubtitleVx-dev/`.
- **Hito 1 — completado en copia:** documentación inicial, baseline reproducible y selección del toolchain offline. TypeScript 5.9.3 copiado del entorno existente; sin instalación/descarga ni cambios de manifest/lock.
- **Hito 2 — parcialmente validado por pruebas simuladas:** pruebas de PCM, coordinator de sesiones, STOP durante START, STOP repetido, sesión ajena, documento huérfano y destroy pasan. No hay todavía validación Chrome real de captura ni cambio funcional del pipeline de audio.
- Suites: 159 checks aprobados (28 PCM, 22 stream schedule, 38 translation schedule, 15 integración scheduler/adapter con host falso, 56 service worker con Chrome mock). Detalle en `TEST_REPORT.md`.
- No se afirma inferencia real nueva ni compatibilidad probada con plataformas. Hitos 3–9 pendientes.
- Manifiesto de producto `PROJECT_MANIFESTO.md` creado como referencia superior y enlazado a la documentación operativa.
- Manifest MV3 inspeccionado estáticamente: permisos tabCapture/offscreen/activeTab/scripting se corresponden con captura, Offscreen y overlay dinámico; no se observaron hosts/permisos extra. CSP permite WASM local y bloquea eval/objetos/base URI. Sin cambios de configuración y sin prueba de carga en Chrome real.
- **Artefacto unpacked reparado:** causa del mensaje de Chrome era un `dist/` incompleto sin `manifest.json`. Build ejecutado en dev, artefacto reconstruido y `verify-dist` pasó. `dist/manifest.json` ahora existe junto con runtime requerido. La carga real en Chrome todavía no se ha validado.

## BE-02 — Chrome estable: carga unpacked confirmada, runtime pendiente

- El `dist/` inspeccionado contenía `manifest.json` y los recursos del runtime; `node scripts/verify-dist.mjs` pasó antes de abrir Chrome.
- Chrome estable abrió `chrome://extensions`. Se habilitó Modo Desarrollador y se seleccionó `C:\Users\sant1\Downloads\ChatGPT\SubtitleVx\SubtitleVx-dev\dist`. Chrome mostró **“Extensión cargada”**; SubtitleVx apareció habilitada (ID `ooepckaaaelfgmohmdeaoheojaadkbnp`).
- **No validado aún:** consola/CSP/WASM en ejecución, popup, START/STOP, tabCapture, Offscreen/AudioContext/PCM, Moonshine con audio, traducción, cierre de tracks ni sesiones repetidas. No se atribuyen resultados sin evidencia de esas rutas.
- No se abrió una pestaña de audio de prueba ni se inició captura: el perfil visible contenía pestañas personales y no una fuente sintética/aislada. Para continuar de forma reproducible hace falta una pestaña de prueba pública o local y confirmar que puede usarse para captura.
- El selector nativo de carpetas apareció ya en la ruta correcta. La carga se confirmó por el estado de Chrome, aunque CUA no pudo inspeccionar el diálogo nativo ni recopilar consola/DevTools.
- Los originales permanecieron sin tocar; no se cambió código ni configuración durante BE-02.

## BE-02 — Playwright/Chromium aislado (2026-12-19)

- Banco reproducible añadido en `tools/be02/` con Playwright 1.57.0 y perfil temporal aislado. La fuente local genera tonos deterministas 440/660 Hz; no usa micrófono ni audio privado. Guía: `tools/be02/README.md`.
- **PASS REAL:** Chromium 143 cargó `dist/` como MV3, ejecutó popup y Service Worker, y el START de etapa `tr-only` creó un Offscreen real; STOP devolvió IDLE y cerró el Offscreen (0 documentos).
- **BLOCKED:** el camino de captura llegó al `tabCapture.getMediaStreamId` real y falló con `Extension has not been invoked for the current page (see activeTab permission). Chrome pages cannot be captured.` Abrir `popup.html` con Playwright no invoca la acción de navegador ni concede `activeTab`.
- **NOT TESTED:** MediaStream, AudioContext/AudioWorklet, PCM, WASM/modelo/pesos e inferencia Moonshine, resultados parciales/finales y ciclos repetidos después de inferencia. No se infiere éxito a partir de archivos existentes.
- Evidencia detallada: `tools/be02/results/latest.json`. No se añadieron host permissions ni se modificó el manifest.
- No hay evidencia suficiente para WER/CER ni benchmark de ASR. Pruebas de PCM sintético aisladas pueden avanzar, pero deben seguir separadas de la integración completa.

## BE-02B — gesto genuino de toolbar

- La automatización de escritorio quedó **BLOCKED**: el helper oficial Computer Use no inicia (`os error 267`, directorio inválido) y AutoHotkey no está instalado. No se generó ningún gesto falso ni se modificaron permisos.
- Diagnóstico: el rechazo previo de `tabCapture` y de `chrome.scripting.executeScript` es consistente con no haber recibido la invocación de toolbar que concede `activeTab`; overlay no requiere host permission permanente para esta vía.
- Informe de esta iteración: `BE-02B_RESULTADO.md`. Captura/PCM/Moonshine y estabilidad posterior siguen sin validar.
