# MOONSHINE-DYNAMIC0-REBUILD — cómo reconstruir el artefacto vendorizado

Documento permanente del baseline PoC-1C. Permite reconstruir
`vendor/moonshine-dynamic0/{moonshine.mjs,moonshine.wasm}` sin depender de
la memoria del investigador. No automatiza el provisioning WSL: documenta la
secuencia real utilizada en FASE B/C.

Decisión de baseline: `forensics/poc-1c-sustainability-dynamic0-20260923.md`.
Avisos de licencia: `vendor/moonshine-dynamic0/NOTICE`.

## Fuente

- Repositorio upstream: `https://github.com/moonshine-ai/moonshine.git`
- Tag: `v0.1.5`
- Commit documentado en FASE B: `234f60f` (si el tag se moviera, este commit
  es la referencia auditada; verificar con `git rev-parse v0.1.5`).
- Binding: `language-bindings/wasm` (módulo embind `moonshine-embind.cpp` +
  capa TypeScript en `language-bindings/wasm/src`).

## Patch

El cambio funcional es exactamente uno. No introducir otro parche.

En `language-bindings/wasm/CMakeLists.txt`, lista
`_MOONSHINE_WASM_LINK_FLAGS`, añadir:

```text
"-sDYNAMIC_EXECUTION=0"
```

En FASE B fueron +3 líneas de comentario +1 flag. Sin tocar pthreads, SIMD,
MODULARIZE/EXPORT_ES6/ENVIRONMENT, API, modelos ni C++.

Efecto: elimina los 2 sitios `new Function` generados por Emscripten
(`craftInvokerFunction` en `libembind.js`, `emval_addMethodCaller` en
`libemval.js`) y los sustituye por invokers genéricos closure, compatibles
con la CSP MV3 `script-src 'self' 'wasm-unsafe-eval'`.

## Toolchain

Versiones realmente verificadas en la investigación (no fijar otras):

- WSL2 + distro Ubuntu 24.04 importada manualmente (rootfs oficial con SHA
  verificado; `~/.wslconfig` reversible `memory=12GB`).
- emsdk `4.0.8` en `/root/emsdk` (`emsdk install 4.0.8 && emsdk activate
  4.0.8`). Es el pin de Moonshine y de ORT 1.23.
- ONNX Runtime `1.23` (fuentes; el archive vendored auténtico de 0.1.5 mide
  58951018 bytes, `!<arch>`).
- git 2.43, cmake 3.28, ninja 1.11, python 3.12, nodejs 18.19, git-lfs.
- Compilación FASE B con `taskset -c 0-15` (16 jobs; solo guardia RAM).

## Build

Secuencia real utilizada (FASE B):

```text
build-ort-wasm.sh
↓
aplicar flag dynamic0 (parche §Patch)
↓
build-wasm.sh
↓
test-wasm.sh
```

Comandos (desde la raíz del clon Moonshine):

```bash
git clone https://github.com/moonshine-ai/moonshine && cd moonshine
git checkout v0.1.5
# asegurarse de que el árbol está limpio salvo el parche §Patch
scripts/build-ort-wasm.sh            # una vez; produce el .a vendored
# aplicar el parche CMake de §Patch
scripts/build-wasm.sh skip-ort       # emite moonshine.mjs/.wasm en
                                     # language-bindings/wasm/build
scripts/test-wasm.sh                 # regresión upstream (ver §Validación)
```

Cuándo usar cada modo:

- `scripts/build-ort-wasm.sh` (sin args): reutiliza el archive si ya existe.
  Usarlo la primera vez o cuando cambie ORT / la config de operadores.
- `scripts/build-ort-wasm.sh force`: reconstruye el archive aunque exista.
  Usarlo si el archive predates el cambio de exception-handling, si cambia
  ORT, o si hay duda sobre su procedencia. Cuesta horas.
- `scripts/build-wasm.sh skip-ort`: asume el `.a` ya vendored. Es el modo
  FASE B (el archive LFS auténtico de 0.1.5 se reutilizó sin rebuild).
- `scripts/build-wasm.sh` (sin `skip-ort`): también asegura el `.a`.
- `skip-core`: reutiliza un `build/` existente (solo para iterar el glue).
- NO reutilizar artefactos anteriores cuando cambie: tag/commit Moonshine,
  versión Emscripten, versión ORT, op-config de modelos, o el propio flag.
  Ante cualquier duda, `force` + build limpio (`rm -rf` del `build/` wasm,
  como hace el propio script).

## Validación

Obligatoria para aceptar un artefacto reconstruido como baseline:

1. Tamaño aproximado: `moonshine.mjs` ~155473 bytes,
   `moonshine.wasm` ~13188661 bytes (pequeñas variaciones de toolchain son
   sospechosas; grandes, inaceptables sin explicación).
2. SHA-256 exactos (los fijados en `scripts/build.mjs` y `NOTICE`):
   - mjs: `4e05fee2ecfda16bd272409ddcce990529803894469c6338974ce5d225da185d`
   - wasm: `5975a22e5d237f915f5c733e44e701aef54a16af78195044f3ef7bb559c43c27`
   - Cualquier diferencia → baseline inválido, no continuar.
3. `new Function = 0` en `moonshine.mjs` (stock tiene 2); `eval( = 0`.
4. `craftInvokerFunction` presente (closures, ~4 menciones); pthreads/SIMD/
   SharedArrayBuffer/Atomics presentes como en stock.
5. Imports relativos resolubles; 0 bare specifiers en el E2E tras
   `npm run build`; manifest/pickers intactos.
6. Smoke HTTP `moonshine-test.html?auto=1` (COOP/COEP): STT-DONE sin
   errores, WER/coverage iguales al baseline (0.032/0.984 en humo corto).
7. Ante cualquier actualización: repetir FASE C (MV3-PASS bajo
   `chrome-extension://`, 0 errores de consola, `load` completo) y PoC-1C
   (`stage=full` + lifecycle) antes de continuar.

Nota de regresión: `scripts/test-wasm.sh` en FASE B dio 74 pass / 13 fail /
46 skipped, con los 13 fallos ambientales bajo Node 18 idénticos en el build
pristino (control ejecutado, tests sin modificar). Solo acepta un rebuild
cuyos fallos sean ese mismo conjunto ambiental.

## Regla de actualización

> Cualquier cambio de Moonshine, Emscripten, ORT o Embind invalida
> automáticamente el baseline y requiere repetir la validación MV3/PoC-1C
> antes de continuar.

No actualizar Moonshine, Emscripten, ORT, ni activar `EMBIND_AOT`, ni
cambiar de modelo, sin pasar por esta regla y sin actualizar `NOTICE`,
shas y este documento juntos.
