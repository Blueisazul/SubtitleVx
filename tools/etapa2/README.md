# Harness de Diagnóstico Etapa 2 (`tools/etapa2/`)

Harness aislado Playwright + CDP para validar **SubtitleVx-dev** (`dist/`) en Chromium/Chrome sin tocar el perfil personal del usuario ni modificar `manifest.json`.

## Controles incorporados

- **Gate de RAM libre (≥ 4.00 GB):** mide `os.freemem()` antes de lanzar el navegador y antes de cada prueba (`T2.1`–`T2.6`). Si la RAM libre es inferior a 4 GB, detiene las pruebas afectadas y registra `BLOCKED` sin abrir el navegador.
- **Aislamiento de perfil:** crea un directorio temporal único bajo `.test-profiles/etapa2-*` (excluido en `.gitignore`) y lo elimina al finalizar.
- **Sin descargas ni servicios externos:** no descarga modelos, paquetes ni binarios; si faltan pesos locales para `T2.6`, marca `BLOCKED`.
- **Evidencia estructurada:** guarda el resultado completo en `tools/etapa2/results/latest.json`.

## Ejecución

```powershell
# Chromium de Playwright (por defecto)
node tools/etapa2/run.mjs

# Google Chrome instalado en el sistema (con perfil temporal aislado)
$env:SVX_BROWSER_CHANNEL="chrome"; node tools/etapa2/run.mjs
```
