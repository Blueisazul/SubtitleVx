# ROADMAP

- [x] Hito 1: preservar origen y trabajar aislado.
- [x] Hito 1: pruebas reproducibles offline (159 assertions pasan).
- [x] Hito 2 parcial: regresión de coordinator lifecycle y PCM sintético pasa.
- [ ] Hito 2: prueba Chrome real de tabCapture, Offscreen, AudioWorklet, cierre de tracks y tab closure.
- [ ] Hito 2: revisar buffers/resampling con audio sintético dentro de browser harness y perfilar sesión.
- [ ] Hito 3: verificar Moonshine cargado e inferencia real; benchmark WER/latencia/memoria con datos autorizados.
- [ ] Hito 4: pruebas de replay de parciales/revisiones y estabilidad.
- [ ] Hito 5: evaluar adapter de MT local (Bergamot/OPUS-MT) y licencia de checkpoint; no sustituir Translator sin evaluación.
- [ ] Hito 6: adapters por plataforma y pruebas manuales YouTube/Meet/Teams.
- [ ] Hito 7: UI y accesibilidad.
- [ ] Hito 8: sesión prolongada, consumo y offline.
- [ ] Hito 9: release candidate reproducible/licencias.
- [x] Manifiesto de producto: objetivos y alcance definidos.
- [x] Manifest MV3 inspeccionado estáticamente; permisos justificados sin modificarlos.
- [x] Build de extensión unpacked generado y `verify-dist` PASS.
- [ ] Cargar artefacto en Chrome y validar instalación real; después probar tabCapture, Offscreen, AudioWorklet y teardown.
- [ ] Validar Moonshine WASM en CSP de MV3; el build actual usa el artefacto stock porque overlay dynamic0 no quedó copiado.

## BE-02 — Chrome estable
- [x] Confirmar que `dist/manifest.json` existe y `verify-dist` pasa (registro previo).
- [x] Cargar `SubtitleVx-dev/dist` en Chrome estable; Chrome mostró “Extensión cargada” y la extensión habilitada.
- [ ] Inspeccionar runtime, CSP/WASM, service worker, popup y errores de consola.
- [ ] START/STOP, tabCapture, Offscreen, AudioContext, PCM, Moonshine e inferencia real.
- [ ] Teardown y sesiones repetidas.
- [ ] Probar fuente de audio aislada/autorizada y revisar localhost si aplica.
- Bloqueo actual: no hay una pestaña de audio de prueba aislada disponible; el selector/DevTools nativo no quedó controlable por la automatización. No usar pestañas del perfil personal como fuente sin delimitar un caso de prueba.

## BE-02 — Playwright/Chromium aislado
- [x] Harness Playwright fijado, contexto persistente aislado y página de audio sintético local reproducible.
- [x] Carga MV3, popup, Service Worker y Offscreen START/STOP verificados en Chromium.
- [ ] Conseguir invocación real de la acción del navegador sobre la página de laboratorio para conceder `activeTab`; el target popup abierto directamente por Playwright no la concede.
- [ ] Validar captura, AudioContext/Worklet, PCM, Moonshine/modelo e inferencia; luego repetir sesiones y verificar teardown completo.
- [ ] Con voz pública licenciada, medir WER/CER y latencia; el tono sintético no es fixture ASR.
- [x] Registrar límite de automatización, eventos/logs y clasificación por evidencia en `TEST_REPORT.md` y `tools/be02/results/latest.json`.

## BE-02B — invocación de toolbar
- [ ] Reintentar clic genuino cuando Computer Use pueda iniciar su helper en un directorio válido, o haya un controlador de escritorio aprobado.
- [ ] Tras popup/START real, validar tabCapture, MediaStream, Offscreen, AudioWorklet, PCM y STOP.
- [ ] Solo entonces validar Moonshine e inferencia; no usar audio sintético tonal para WER/CER.
- Diagnóstico y bloqueo de esta iteración: `BE-02B_RESULTADO.md`.
