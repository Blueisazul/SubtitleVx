# FASE-1 MV3 DYNAMIC_EXECUTION — viabilidad de build Moonshine compatible con MV3

Rama `experiment/stt-whisper-poc`, SIN commit/push/merge. `src/manifest.json` intacto.
Sin tabCapture/SW/popup/producto. FASE A = investigación (solo lectura). Ningún
runtime copiado ni modificado. Clasificación FASE A: **BUILD-VIABLE** (ver Resultado).

## Observación

El gate anterior (FAIL-MV3, build npm 0.1.5) demostró ejecución real bajo
`chrome-extension://mgdifihnaleagefedeohbhdnnjcogfjj/…`: ENV PASS
(`crossOriginIsolated=true`, SAB/Atomics/32 hilos/Worker/Cache API), `.wasm` 200,
pero `Transcriber.load()` cuelga porque Embind genera invokers con `new Function`
(`craftInvokerFunction`, `moonshine.mjs:7:97897`), bloqueado por la CSP de
`extension_pages` (`script-src 'self' 'wasm-unsafe-eval'`, sin `'unsafe-eval'`).
MV3 no admite `'unsafe-eval'` en `extension_pages`: el fix debe venir del build
(`-sDYNAMIC_EXECUTION=0`), no del manifest. Esta fase determina si esa ruta existe
y es reproducible, sin asumir que funciona.

## Evidencia

1. **Paquete instalado** (`node_modules/@moonshine-ai/moonshine-wasm@0.1.5`, sin
   dependencias runtime): `dist/moonshine.mjs` contiene exactamente 2 sitios
   `new Function` (ambos Embind: `craftInvokerFunction` para constructores de
   clase y `emval_addMethodCaller` para method-callers), 0 `eval(`, 0
   `ccall/cwrap/run_script`. Los 22 `.js` del TS-layer (incluido `module.js`,
   leído completo, y `asset-downloader.js`): 0 `new Function`, 0 `eval(`.
   ONNX Runtime va vendored como `.a` dentro de `moonshine.wasm` (no es el
   `onnxruntime-web` npm, fuera del path).
2. **Build oficial reproducible**: `scripts/build-wasm.sh` (VERSION=0.1.5):
   emsdk **4.0.8** → `build-ort-wasm.sh` (variantes `simd-threaded` primaria y
   `simd`) → `emcmake cmake core` + target `moonshine_wasm` → `tsc` → `dist/`.
   `language-bindings/wasm/CMakeLists.txt`: flags de link listados (punto de
   parche exacto y aditivo: `_MOONSHINE_WASM_LINK_FLAGS`); flag `single-thread`
   oficial ya existe (`-DMOONSHINE_WASM_SINGLE_THREAD=ON`); hoy no hay flag
   `DYNAMIC_EXECUTION`.
3. **Soporte en fuente Emscripten 4.0.8** (la versión que Moonshine pinea,
   verificado en `src/settings.js`, `src/lib/libembind.js`, `src/lib/libemval.js`
   oficiales): `DYNAMIC_EXECUTION=0` sustituye el JIT por invokers genéricos
   closure ( Rama `#if DYNAMIC_EXECUTION == 0 && !EMBIND_AOT` en
   `craftInvokerFunction` y rama `#if !DYNAMIC_EXECUTION` en
   `emval_get_method_caller` con `Reflect.construct`/`func.apply`); `EMBIND_AOT`
   existe en 4.0.8 y pre-genera los invokers en compilación (rápidos, sin eval).
4. **Bridge Moonshine** (`language-bindings/wasm/moonshine-embind.cpp`, 867
   líneas): clases embind + `emscripten::val`; 0 `run_script/dlopen/EM_ASM/ccall/
   cwrap` → nada de lo que `DYNAMIC_EXECUTION=0` deshabilita es usado.
5. **Toolchain local**: git Windows presente; emcc/emcmake/cmake/ninja, WSL y
   emsdk ausentes → FASE B exige setup pesado (no iniciado).
   Detalle: `forensics/poc-1b-mv3-dynamic0-faseA.log`.

## Hipótesis

H1: añadir `-sDYNAMIC_EXECUTION=0` al link elimina ambos `new Function` y el
`load()` deja de colgar por CSP (sustituto: invokers genéricos; `EMBIND_AOT=1`
opcional para recuperar velocidad). H2: pthreads/SIMD/SAB/API `Transcriber`/
streaming/modelos se conservan (cambio limitado al glue JS generado; ORT y C++
intactos). H3: el overhead por llamada JS→C++ es despreciable frente al tiempo
de inferencia por chunk (a medir en FASE C contra baseline http). Ninguna se
declara probada: requieren FASE B/C.

## Build path

```bash
git clone https://github.com/moonshine-ai/moonshine && cd moonshine
git clone https://github.com/emscripten-core/emsdk ~/emsdk
~/emsdk/emsdk install 4.0.8 && ~/emsdk/emsdk activate 4.0.8
scripts/build-ort-wasm.sh
# parche (solo repo clonado): en language-bindings/wasm/CMakeLists.txt,
# _MOONSHINE_WASM_LINK_FLAGS += "-sDYNAMIC_EXECUTION=0" [+ "-sEMBIND_AOT=1"]
scripts/build-wasm.sh   # emite moonshine.mjs/.wasm en language-bindings/wasm/dist
scripts/test-wasm.sh    # regresión upstream antes del smoke MV3
```

PoC aislado (FASE B): `Moonshine source → Emscripten DYNAMIC_EXECUTION=0 →
runtime ESM/WASM → %TEMP%\opencode\mv3-smoke-dynamic0` (copia temporal, mismo
harness, `script-src 'self' 'wasm-unsafe-eval'`, sin `'unsafe-eval'`, sin tocar
`src/manifest.json` ni producto). Smoke (FASE C): ENV + ausencia de
`new Function`/eval en init + `Transcriber.load` + descarga + `createStream`/
`start`/`en-30s`/`stop`/`close`.

## Resultado — clasificación: **BUILD-VIABLE**

Existe ruta reproducible (script oficial + 1 flag de link) y la fuente de la
versión pineada la soporta con sustitutos funcionales verificados. Build
compilado en FASE B (BUILD-PASS) y **FASE C ejecutada: MV3-PASS** (ver
`FASE-1-MV3-DYNAMIC-EXECUTION-BUILD.md`, addendum). El éxito se demostró
ejecutando el runtime bajo `chrome-extension://`, no por `grep`.

## Limitaciones / Riesgos

Sin compilar: compatibilidad `DYNAMIC_EXECUTION=0` × `MODULARIZE/EXPORT_ES6/
ENVIRONMENT=web,worker/pthreads` no tiene conflicto documentado pero tampoco
prueba; `EMBIND_AOT` × pthreads igualmente por verificar en smoke; invokers
genéricos más lentos (medir `cumPassMs` vs baseline); setup toolchain pesado en
este entorno (sin WSL/CMake/emsdk); modelos `.ort` y op-config sin cambios.

## Decisión

No compilar todavía en este turno (requiere toolchain + horas de build ORT);
siguiente paso = FASE B en entorno con WSL/Linux (emsdk 4.0.8, cmake, build ORT,
parche CMake, `test-wasm.sh`), luego FASE C en `%TEMP%\opencode\
mv3-smoke-dynamic0`. Sin tabCapture/offscreen/traducción hasta MV3-PASS.
