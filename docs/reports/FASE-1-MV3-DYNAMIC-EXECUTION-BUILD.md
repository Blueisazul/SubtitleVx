# FASE-1 MV3 DYNAMIC_EXECUTION — FASE B: build aislado (resultado)

Rama `experiment/stt-whisper-poc`, SIN commit/push/merge. `src/manifest.json` y
producto intactos (sin diff en `src/`). Sin tabCapture/offscreen/SW/popup/traducción.
Primer build con SOLO `-sDYNAMIC_EXECUTION=0` (`EMBIND_AOT` no activado).
Clasificación: **BUILD-VIABLE + BUILD-PASS** (ver Resultado). **FASE C EJECUTADA
2026-09-22: MV3-PASS** (ver addendum).

## Observación

FASE A declaró BUILD-VIABLE con ruta reproducible y soporte verificado en fuente
(Emscripten 4.0.8 + bridge sin `run_script/dlopen/EM_ASM/ccall/cwrap`). FASE B
ejecuta esa ruta en un clone aislado: toolchain, ORT oficial, build WASM con el
flag, validación del artefacto, regresión upstream sin tocar tests, smoke HTTP
contra baseline 1B-5/1B-6 y preparación del artefacto MV3 (sin ejecutar MV3).

## Toolchain

Windows 11 x64 (32 hilos, 16 GB RAM, 415 GB libres, usuario no-admin) + WSL2 con
distro importada manualmente (rootfs oficial Ubuntu 24.04, SHA256 verificado;
`~/.wslconfig` reversible `memory=12GB`; desregistro posible). Sin instalaciones
globales. WSL: git 2.43, cmake 3.28, ninja 1.11, python 3.12, nodejs 18.19,
git-lfs; emsdk 4.0.8 en `/root/emsdk`. Compilación con `taskset -c 0-15`
(16 jobs; solo guardia RAM, no altera el producto).

## Modificación exacta

Clone `moonshine-ai/moonshine` @ tag `v0.1.5` (`234f60f`), árbol limpio salvo:
`language-bindings/wasm/CMakeLists.txt` (+3 líneas de comentario +1 flag en la
lista existente `_MOONSHINE_WASM_LINK_FLAGS`):
`"-sDYNAMIC_EXECUTION=0"`. Sin reestructurar CMake; sin tocar pthreads, SIMD,
MODULARIZE/EXPORT_ES6/ENVIRONMENT, API, modelos ni C++.

## Build

ORT: `build-ort-wasm.sh` reutilizó el archive LFS auténtico de 0.1.5
(`libonnxruntime_webassembly.a`, 58 951 018 bytes, `!<arch>`; sin rebuild `force`).
`build-wasm.sh skip-ort` → `[build-wasm] done`, exit 0 (único warning benigno:
`-pthread + ALLOW_MEMORY_GROWTH`). Artefactos: `moonshine.mjs` 155 473 bytes
(sha `4e05fee2…`), `moonshine.wasm` 13 188 661 bytes (sha `5975a22e…`).

## Evidencia

`moonshine.mjs` NEW vs npm 0.1.5: `new Function` 2→**0**, `Function(` 2→0,
`eval(` 0→0; `craftInvokerFunction` presente (4, ahora closure);
`pthread` 71/71, `SharedArrayBuffer` 1/1, `Atomics` 3/3, `em-pthread` 8/8.
`.wasm`: SIMD (`0xFD`) y atomics (`0xFE`) presentes en ambos; superficie nativa
por strings idéntica (`Transcriber` 6/6, `Stream` 24/24, etc.). Delta honesto:
el tag expone además `EmbeddingModel` en el barrel TS (aditivo, irrelevante para
STT; el C++ es el mismo). Funcional con polyfill `navigator` (Node 18): 7/7
aserciones del smoke idénticas en ambos builds (`version`=30000, clases
registradas, manifest 1 grupo `encoder_model.ort`) — el path ex-`new Function`
funciona.

## Regresión

`scripts/test-wasm.sh`: 133 tests → 74 pass, 13 fail, 46 skipped ⇒
**UPSTREAM-TEST-FAIL (bruto)**. Los 13 son ambientales bajo Node 18
(`navigator is not defined` en `initMainThread`, parcheo de `performance.now`
prohibido, imports solo-navegador) y el build **pristino 0.1.5 falla
idénticamente** en las mismas líneas (control ejecutado). Tests no modificados.
La superficie embind relevante pasa 7/7 con polyfill.

## Smoke HTTP

`http://127.0.0.1:8125/moonshine-test.html?auto=1&arch=TinyStreaming&lang=en&
sample=en-30s&chunkMs=500` (harness existente, COOP/COEP, Chrome normal):
**STT-DONE en 19 s, sin errores**. Load 9442 ms (45 MB fríos), primer evento
329 ms, primer significativo 551 ms, estable 1923 ms, 102 eventos, 7 líneas,
41 revisiones, backlog 0, close limpio. **WER=0.032, coverage=0.984, texto final
idéntico al baseline 1B-6** (0.032/0.984). El build modificado funciona fuera
de MV3 sin degradación medible. Crudo:
`forensics/poc-1b-mv3-dynamic0-http-smoke.log` (+`.sttjson`).

## Hipótesis

H1 (FASE A): el flag elimina los `new Function` — **confirmada** (0 sitios,
C++ intacto). H2: se conserva todo — **confirmada** (pthreads/SIMD/SAB/API/
modelos; WER/coverage iguales). H3: overhead despreciable — **compatible**
(`cumPassMs` 9436 ms para 26.6 s de audio, backlog 0; la comparación fina de
latencia queda para FASE C). Pendiente: que el smoke MV3 confirme ausencia de
`EvalError` y `load()` completo bajo CSP.

## Resultado

**BUILD-VIABLE + BUILD-PASS**. Artefacto MV3 dejado preparado en
`%TEMP%\opencode\mv3-smoke-dynamic0` (manifest MV3 + CSP original sin
`'unsafe-eval'` + COOP/COEP + `host_permissions` mínimo + importmap eliminado +
runtime NEW verificado por hash).

## Addendum FASE C (ejecutada 2026-09-22) — clasificación: **MV3-PASS**

Carga por CDP en Chrome normal → ID `ndnlobifooimnbmjfihodhpmdoegodna`; CSP
intacta. ENV: `crossOriginIsolated=true`, SAB/Atomics/32 hilos/Worker/Cache OK.
Run 1 `en-30s`: STT-DONE en ~29 s — load 4811 ms (45 MB), primer evento 289 ms,
significativo 481 ms, estable 1625 ms, 102 eventos, 7 líneas, backlog 0,
**WER=0.032, coverage=0.984**, close limpio, 32 workers pthread, **0 errores de
consola** (sin `EvalError`/CSP). Run 2 `en-30s`: STT-DONE, load 641 ms (Cache
hit en extensión), mismos WER/coverage. Run 3 `en-60s`: STT-DONE, 107 chunks,
13 s para 53 s de audio, mismos WER/coverage. Lifecycle: 1 ciclo
load→stream→stop→close por run ×3 runs (el harness no soporta multi-Stream por
Transcriber en página; documentado). Comparación observada: idéntica calidad
que smoke HTTP y baseline 1B-6 (0.032/0.984, mismo texto); latencias del mismo
orden. Evidencia: `forensics/poc-1b-mv3-dynamic0-manual-exec-20260922.log`,
`…-run1/2/3.log` (+`.sttjson`), `…-env.log`. Primer fallo: ninguno.

## Limitaciones

Suite upstream bruta en rojo por entorno (Node 18; documentado con control);
`EMBIND_AOT` pendiente de evaluar (solo si el smoke MV3 muestra lentitud);
comparación fina de latencia vs baseline pendiente de FASE C; build ligado a
tag v0.1.5 + ORT LFS de esa revisión.

## Decisión

FASE C completada con MV3-PASS (ver addendum). Siguiente paso recomendado:
integrar el runtime `dynamic0` en el flujo offscreen/tabCapture y decidir
publicación como build propio vs propuesta upstream (el repo oficial no ofrece
el flag; `EMBIND_AOT` sigue sin activar). Hasta entonces, sin tocar producto,
sin commit/push/merge.
