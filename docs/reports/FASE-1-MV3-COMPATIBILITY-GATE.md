# FASE-1 MV3 Compatibility Gate — Moonshine (`@moonshine-ai/moonshine-wasm@0.1.5`)

Rama `experiment/stt-whisper-poc`, SIN commit/push/merge. `src/manifest.json` intacto
(verificado: `git diff -- src/manifest.json` vacío). Sin tabCapture/SW/popup/producto.
**La prueba manual SÍ fue ejecutada** (2026-09-22, Chrome estable normal 153.0.8010.50,
ejecución real bajo `chrome-extension://`). Clasificación: **FAIL-MV3** (ver Resultado).

## Observación

1B-5 probó Moonshine bajo `http://` + COOP/COEP. Este gate pregunta si corre dentro de
`chrome-extension://` bajo MV3 (CSP, COOP/COEP por manifest, host_permissions, Cache API,
workers). El harness (`moonshine-mv3-test.html` + `moonshine-mv3-env.ts`, sin inline
scripts, delega a `moonshine-test.js`) está compilado en `dist/`.

## Evidencia

1. **Paquete**: origen único de descarga `https://download.moonshine.ai` (verificado por
   grep en `dist/`; manifest del C ABI; solo ese origen externo) → `host_permissions`
   mínimo suficiente. Recursos: `moonshine.mjs` + `moonshine.wasm` 13 MB + binding ESM
   (mismo origen). SAB+pthreads exigidos por el `.wasm` shipped (grep: SharedArrayBuffer,
   pthread presentes); **sin fallback single-thread en npm 0.1.5** (solo vía build propio
   `-DMOONSHINE_WASM_SINGLE_THREAD=ON`).
2. **Aislamiento por cabeceras**: probado en lab (`crossOriginIsolated=true`, SAB OK) —
   todas las celdas 1B-5 corrieron el build multihilo.
3. **Automatización (intento previo, superado)**: el primer intento con CLI
   `--load-extension` fue ignorado por stable
   (`extension_service.cc:423 ... ignoring`). La carga se consiguió después vía
   CDP `Extensions.loadUnpacked` (ver Resultado): este párrafo describe solo el
   intento inicial, no el estado final.
4. **Hallazgo estático (confirmado en runtime)**: nuestras páginas resuelven el
   bare specifier solo vía `<script type="importmap">` **inline**, bloqueado por
   `script-src 'self' 'wasm-unsafe-eval'` (sin `unsafe-inline`) en MV3. Fix aplicado
   sin tocar CSP ni producto: reescritura a relativo en build (aplicada SOLO a la copia
   temporal: 1 specifier + importmap eliminado en 2 html; la página cargó con título real).
5. **MV3-ENV/WASM/STT/LIFECYCLE en extensión: ejecutados el 2026-09-22**
   (ver Resultado y Tabla final). Ya no rige "no ejecutado".

## Hipótesis (resueltas por la ejecución 2026-09-22)

H1: **parcialmente refutada**. Las keys COOP/COEP por manifest sí aíslan la página
(`crossOriginIsolated=true`, SAB/Workers/Cache OK), pero el build multihilo NO corre:
cuelga en Embind/`new Function` por CSP, antes de descargar el modelo. H2: **confirmada**
(el importmap inline habría bloqueado; mitigado en el artefacto y la página cargó).
H3: **parcial**. Workers WASM mismo-origen + Cache API + fetch mismo-origen funcionan;
la descarga CDN con `host_permissions` no se alcanzó (el load cuelga antes).

## Resultado — clasificación: **FAIL-MV3** (ejecutado 2026-09-22, evidencia real)

Método de carga (auditable): Chrome normal + perfil fresco; CLI `--load-extension`
ignorado por stable (`extension_service.cc:423 ... ignoring`); carga ejecutada vía
CDP `Extensions.loadUnpacked(%TEMP%\opencode\mv3-smoke)` (equivalente programático de
"Load unpacked", sin clicks GUI humanos). ID real: `mgdifihnaleagefedeohbhdnnjcogfjj`.
PRIMER dato: `chrome-extension://mgdifihnaleagefedeohbhdnnjcogfjj/moonshine-mv3-test.html`
**sí carga** (título real, `protocol=chrome-extension:`).

ENV (evaluado en página): `crossOriginIsolated=true`, SAB=`function`,
Atomics=`object`, 32 hilos, Cache API=true, Worker=`function` → las keys
COOP/COEP por manifest **sí aíslan** la página.

STT Run 1 (`?auto=1&arch=TinyStreaming&lang=en&sample=en-30s&chunkMs=500`):
AUDIO OK (425856 samples, 26616 ms, sha 26b5dac13d84af05); LOAD cuelga 15 min sin
`onProgress`, sin fetch al CDN, Cache API vacía (`moonshine-models-v1` inexistente).
Sonda instrumentada: `import()` OK, `moonshine.wasm` 200 en 60 ms, luego 300 s sin
nada más. Causa raíz (consola Chrome ×3, una con stack): Embind `craftInvokerFunction`
usa `new Function` durante el registro de clases WASM
(`moonshine.mjs:7:97897` ← `__embind_register_class_constructor:7:98339` ←
`wasm-function[2249]`), bloqueado por CSP de `extension_pages` MV3:
`EvalError: ... 'unsafe-eval' is not an allowed source of script:
script-src 'self' 'wasm-unsafe-eval'`.
MV3 no admite `'unsafe-eval'` en `extension_pages`, luego no hay fix por manifest.
`Transcriber.load()` ni resuelve ni rechaza; ~64 workers pthread (32×2 intentos)
quedan vivos inactivos. Hallazgo secundario de harness (solo copia TEMP):
faltaba `./audio/pcm16.js` (global `SvxAudio`); parcheado solo en TEMP
(sin él: `SvxAudio is not defined` en +119 ms). No es fallo del modelo ni del
tooling. Vía de salida (no ejecutada): build propio con `-sDYNAMIC_EXECUTION=0`.
Run 2/Run 3 no ejecutados (procedimiento: solo si Run 1 funciona).
Evidencia: `forensics/poc-1b-mv3-manual-exec-20260922.log` (consolidado),
`forensics/poc-1b-mv3-manual-run1.log` (+`.sttjson`, `+.pagelog`, poll 904 s).

## Limitaciones / Riesgos

Gate ejecutado in-extension: COOP/COEP por keys, workers bajo COEP, Cache API y fetch
mismo-origen probados OK; descarga CDN y streaming/STT/lifecycle no alcanzados
(bloqueo previo en init WASM); fallback single-thread requeriría build propio;
bug JA-arch-explícito (1B-5) pendiente; KO sin modelo streaming (estructural).
Vía de salida en investigación: `docs/reports/FASE-1-MV3-DYNAMIC-EXECUTION.md`
(FASE A: BUILD-VIABLE, sin compilar todavía).

## Decisión

Gate cerrado como FAIL-MV3 (build distribuido actual). Estado final: MV3-ENV PASS;
MV3-WASM FAIL-MV3; MV3-STT BLOQUEADO por MV3-WASM; MV3-LIFECYCLE NO ALCANZADO.
Artefacto temporal conservado en `%TEMP%\opencode\mv3-smoke` para el futuro smoke
del build `DYNAMIC_EXECUTION=0` (copia separada `mv3-smoke-dynamic0`). No integrar
tabCapture/offscreen ni tocar producto hasta MV3-PASS.

## Tabla final

| Gate | Estado |
|---|---|
| MV3-ENV | PASS |
| MV3-WASM | FAIL-MV3 — build distribuido actual |
| MV3-STT | BLOQUEADO por MV3-WASM |
| MV3-LIFECYCLE | NO ALCANZADO |
