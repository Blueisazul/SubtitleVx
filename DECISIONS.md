# DECISIONS

## D-001 — Copia aislada de desarrollo

Conservar sin cambios `SubtitleVx`, `SubtitleVxLab` e `InterpreterLab`; desarrollar en `SubtitleVx-dev`. Motivo: el producto tiene cambios locales staged/unstaged y la política exige preservar el estado real. La copia debe cotejarse con el origen antes de integrar cualquier avance.

## D-002 — No ejecutar suite agregada aún

Las suites existentes compilan con `npx tsc`; sin dependency local en la copia, npx intenta red. Pruebas solo se ejecutarán con compilador disponible localmente y salidas confinadas a copia/TEMP.

## D-003 — Inferencia local y providers sustituibles

Mantener contratos engine neutrales; no fijar Chrome Translator como única implementación de MT. No adoptar pesos sin verificar licencia de checkpoint.

## D-004 — Compilación de suites sin red

Las cinco suites dirigidas compilan con TypeScript 5.9.3 copiado a `tools/typescript/` desde el entorno existente. Sus invocaciones usan Node directo en lugar de npx para hacerlas reproducibles offline. `--typeRoots tools/empty-types` evita que la copia parcial de `node_modules/@types/node` se incorpore a compilaciones unitarias que no requieren tipos de Node. No se alteran aserciones.

## D-005 — Evidencia de lifecycle es simulada

`sw-session-test` demuestra las invariantes del coordinator con Chrome falso; no equivale a prueba real de Chrome/MediaStream/Offscreen. No declarar captura real verificada hasta un browser test reproducible.

## D-006 — Artefacto Chrome unpacked

El error de carga se debió a que `dist/` no tenía manifiesto ni entrypoints, no a un manifiesto MV3 inválido. Generar dist mediante el build verificado en la copia. Compilar runtime sin páginas lab que requieren Transformers.js evita introducir/descargar esa dependencia para una extensión que no las empaqueta. Mantener el manifiesto y permisos sin cambios.

## D-007 — Integración de tabCapture en automatización

El laboratorio Playwright carga la extensión real en un contexto persistente Chromium aislado y usa una fuente local sintética. Abrir el documento de popup por URL no equivale a invocar la acción de navegador; Chromium deniega `tabCapture.getMediaStreamId` sin el gesto que concede `activeTab`. No se amplía el manifest para sortear el requisito. Registrar este resultado como BLOCKED y dejar ASR/PCM real sin declarar hasta poder probar desde una invocación genuina de la acción.

## D-008 — No conceder hosts permanentes para corregir el overlay

El error de `chrome.scripting.executeScript` sobre la página HTTP local coincide con ausencia de concesión temporal `activeTab`, pues el acceso se obtiene al invocar la acción. Mantener `activeTab` + `scripting`; no añadir `host_permissions` generales sin evidencia de que falle después del gesto real. La prueba de gesto permanece bloqueada por indisponibilidad del helper de escritorio.
