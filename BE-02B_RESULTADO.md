# BE-02B — resultado de automatización del gesto

Fecha de ejecución: 2026-12-20. Iteración limitada a investigar y preparar la invocación genuina de la acción de SubtitleVx en Chromium. El informe BE-02 anterior y `tools/be02/results/latest.json` se conservaron.

## Resultado

**BLOCKED** antes de conseguir el gesto de toolbar. No se simuló la invocación, no se modificó `manifest.json` y no se afirmaron resultados de captura.

El helper oficial de Computer Use se inicializó conforme a la skill instalada, pero la llamada a `mcp__node_repl__js` no llegó a ejecutar código y devolvió: `failed to start helper: El nombre del directorio no es válido. (os error 267)`. La segunda invocación tras reiniciar el kernel falló igual. La skill requiere `@oai/sky` a través de ese helper para control de escritorio; no se recurrió a automatización alternativa casera. `where AutoHotkey.exe` no encontró un ejecutable. No se accedió al perfil personal para suplir la falta del controlador.

## Evidencia del intento previo de integración

El harness de BE-02 inicia audio en la pestaña HTTP local, toma su `tabId` mientras esa pestaña está activa, y después abre la página de control de la extensión. El Service Worker real llama a `chrome.tabCapture.getMediaStreamId({targetTabId})`. Chromium devuelve `Extension has not been invoked for the current page (see activeTab permission). Chrome pages cannot be captured.`; por tanto no entrega stream ID. El log de `surface-mount` muestra que `chrome.scripting.executeScript` también falla con “Extension manifest must request permission to access the respective host.” El manifest incluye `activeTab` y `scripting`, pero abrir el popup por URL desde Playwright no realiza la invocación de toolbar necesaria para otorgar `activeTab` temporal.

Diagnóstico del overlay: el fallo observado es consistente con la falta de concesión temporal de `activeTab` para la pestaña HTTP. La URL es loopback HTTP, un esquema apto para content scripts cuando hay permiso temporal. El error ocurrió al ejecutar `chrome.scripting.executeScript`, antes de inyectar el overlay; no se observó evidencia de restricción por CSP ni de fallo interno del script. No se añadieron `host_permissions`, pues eso sería innecesario para la autorización temporal esperada tras la acción del usuario y ampliaría el acceso permanente.

## Clasificación

| Ruta | Estado | Evidencia/limitación |
|---|---|---|
| Inspección de icono y clic de toolbar | BLOCKED | Computer Use helper no inicia; AutoHotkey no está disponible |
| Aparición de popup tras clic real | NOT TESTED | No hubo clic real |
| Concesión `activeTab` | BLOCKED | Chromium rechazó la llamada; no se falsificó el gesto |
| `tabCapture` → stream ID | NOT TESTED | No se obtuvo stream ID |
| MediaStream, tracks, Offscreen, AudioWorklet, PCM | NOT TESTED en esta iteración | No se alcanzó captura; permanecen los PASS de lifecycle `tr-only` previos, que no prueban audio |
| Moonshine WASM/pesos/inferencia/resultados | NOT TESTED | No hubo PCM ni entrada de inferencia |
| STOP de una captura e inferencia, cierre de pestaña y ciclos | NOT TESTED | Dependen de la ruta anterior |

## Requisito concreto para desbloquear

Se necesita que el helper oficial de Computer Use pueda arrancar con un directorio de trabajo válido (o que el entorno proporcione otra herramienta aprobada de control de escritorio). Entonces el flujo será: seleccionar la ventana Chromium aislada del harness, observar la toolbar, pulsar el icono de SubtitleVx, confirmar el popup y pulsar START sobre la pestaña local de tonos. Playwright conservará la observación del Service Worker, mensajes y recursos; cualquier permiso de navegador quedará visible para el usuario y no se aceptará automáticamente.
