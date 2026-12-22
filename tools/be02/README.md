# Laboratorio BE-02 con Playwright

El banco `run.mjs` inicia un contexto persistente Chromium aislado con la extensión real desde `dist/`, registra consola, excepciones, solicitudes y eventos del Service Worker, y sirve una página HTTP en loopback que genera un tono repetible de 440 Hz + 660 Hz mediante Web Audio. No usa micrófono, voz privada ni servicios remotos de transcripción.

## Reproducir

Desde la raíz de `SubtitleVx-dev`:

```sh
node tools/be02/run.mjs
```

Requiere Node.js, dependencias de desarrollo instaladas (Playwright 1.57.0 fijado en `package.json`/lockfile) y Chromium instalado con `npx playwright install chromium`. El script crea y elimina un perfil temporal bajo `tools/be02/`, inicia un servidor únicamente en `127.0.0.1` y guarda el informe detallado en `tools/be02/results/latest.json`.

## Alcance y clasificación

La prueba carga el artefacto MV3 real, abre el popup y prueba el mensaje del popup al Service Worker y la creación/cierre de Offscreen usando el flujo `tr-only`. La etapa completa invoca el manejador real del Service Worker para `tabCapture.getMediaStreamId`; Chromium rechazó la solicitud porque la extensión no había sido invocada mediante su acción de navegador para la pestaña actual. El arnés abre la página de extensión como target Playwright, lo cual no concede `activeTab`. Por ello, la etapa de captura, el AudioWorklet, PCM, Moonshine e inferencia no se marcan como PASS.

El laboratorio de tonos no es voz y no sirve para WER/CER ni para demostrar que Moonshine transcribe habla. El motor puede descargar pesos desde la fuente configurada al cargar; la prueba debe registrar esa red y no debe enviar audio fuera del dispositivo. La salida sintética no es evidencia de calidad lingüística.

Los estados del JSON son `PASS REAL`, `PASS SIMULADO`, `FAIL`, `BLOCKED` y `NOT TESTED`. El harness no usa mocks en las comprobaciones del navegador. Las suites unitarias existentes que usan mocks se reportan por separado.
