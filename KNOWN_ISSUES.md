# KNOWN_ISSUES

- La copia `SubtitleVx-dev` contiene carpetas heredadas voluminosas (`.git`, `.venv`, `dist`, `forensics`, `samples`, `node_modules`, `vendor`) por un error de exclusión en una pasada de copia. No se han borrado por la prohibición de eliminar archivos; no usarlas como evidencia ni ejecutar scripts dentro de ellas. El código activo y documentos de trabajo están en la raíz y `src/`.
- Suites ejecutadas en Node con simulaciones; faltan Chrome real, captura real, audio y modelo real.
- No se ha probado el evento de fin del MediaStream en un navegador real, pese a existir `track.onended` y `autoStopOnTrackEnded` en offscreen.
- Moonshine carga/recibe audio real y salida parcial/final aún no se ha vuelto a verificar.
- No hay WER/CER ni latencias actuales.
- MT depende del Chrome Translator API hasta una alternativa local que pase evaluación/licencias.
- Offscreen combina captura, ASR, scheduler/MT y diagnóstico; extracción modular pendiente y debe hacerse con regresiones.
- El build de dev conservó el WASM stock: el overlay alternativo `vendor/moonshine-dynamic0/moonshine.wasm` no está disponible en la copia. `verify-dist` pasa con stock, pero inferencia en MV3/CSP debe probarse en Chrome antes de afirmar funcionamiento real.
- Tres páginas de laboratorio que dependen de Transformers.js quedaron fuera de la compilación general de dev porque esa dependencia no está presente en la copia; no forman parte del runtime distribuido.

## BE-02 — pendientes de navegador

- La carga unpacked en Chrome estable está confirmada, pero falta validar arranque, CSP/WASM, service worker y popup.
- Captura real y ruta de inferencia Moonshine no se ejecutaron; parciales/finales y traducción no están validados en Chrome.
- Teardown (tracks, Offscreen, AudioContext, cancelación) y sesiones repetidas siguen pendientes.
- Se necesita una pestaña de prueba sin datos privados (audio sintético autorizado o contenido público seleccionado como fixture) para completar START/STOP. DevTools/consola no se inspeccionaron en esta interacción.

## BE-02 — automatización Playwright
- `tabCapture.getMediaStreamId` en Chromium requiere invocar la extensión en esa pestaña (concesión temporal `activeTab`). Abrir popup por URL desde Playwright no activa la acción; la solicitud real se deniega antes de MediaStream. No ampliar permisos como atajo.
- Pendiente validar MediaStream, AudioContext/Worklet, PCM, carga de WASM/pesos, inferencia y resultados parciales/finales. El tono local no demuestra calidad ASR.
- Playwright usa Chromium 143 aislado; no sustituye Chrome estable real ni demuestra compatibilidad con Chrome Beta.
- `npm audit` quedó sin resultado por fallo DNS; npm notificó un hallazgo moderado. Revisión actual de advisories pendiente de red disponible.

## BE-02B — bloqueo de UI
- El helper oficial de Computer Use no arranca por `os error 267` (directorio inválido); no hay AutoHotkey instalado. Requiere restaurar el helper en entorno válido o facilitar controlador de escritorio aprobado.
- El overlay falla junto con la ausencia de concesión temporal de `activeTab` sobre la pestaña HTTP; no hay evidencia de que requiera host permission persistente. No cambiar el manifest por ahora.
- Sin gesto de toolbar no se han probado stream, PCM, inferencia Moonshine ni limpieza de captura. Detalle en `BE-02B_RESULTADO.md`.
