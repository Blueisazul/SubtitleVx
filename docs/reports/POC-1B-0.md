# PoC-1B-0 — STT local aislado (Whisper Tiny en Chrome)

Rama: `experiment/stt-whisper-poc` (no mezclar con `main` sin autorización; sin push).
Fecha: 2026-09-21. Chrome 153 (HeadlessChrome/153.0.0.0 en headless, Chrome 153 headed).
Host: Windows, Intel UHD + NVIDIA RTX 4060 Laptop.

## 1. Investigación previa (antes de codificar)

### 1.1 Versión de Transformers.js
- **Observación:** `package.json` del PoC fija `@huggingface/transformers: 3.8.1`.
- **Evidencia:** `npm` (2026-09-21) muestra latest `4.3.0` (publicado ~6 días antes); changelog v4.x
  (abr-2026) trae nuevo backend WebGPU e internos simplificados; guía WebGPU citada es `v3.8.1`.
  Instalado local verificado: `transformers 3.8.1 / Apache-2.0`, `onnxruntime-web 1.22.0-dev / MIT`.
- **Hipótesis:** v4 podría rendir mejor, pero migrar a mitad del PoC añade riesgo.
- **Conclusión:** PoC fijado en **3.8.1** por reproducibilidad y docs estables. Evaluar v4 en fase posterior.

### 1.2 Compatibilidad Whisper + WebGPU en Chrome
- **Docs:** Transformers.js v3: `device: 'webgpu'` + ejemplo `automatic-speech-recognition` con
  `onnx-community/whisper-tiny.en`; ORT Web: WebGPU requiere Chromium 113+ (fp16: Chrome 121+/Edge 122+).
- **Evidencia propia (este PoC):**
  - `headless=new` (Chrome 153): `navigator.gpu === false` con todas las combinaciones de flags
    probadas (`--enable-unsafe-swiftshader`, `--enable-unsafe-webgpu`, `--use-angle=swiftshader`,
    `--enable-features=Vulkan`). **WebGPU no testable en headless en este host.**
  - Chrome **headed**: `navigator.gpu` presente y `requestAdapter()` resuelve (RTX 4060).
- **Conclusión:** WebGPU/Whisper funciona en Chrome headed con GPU real. Headless queda como
  incertidumbre de entorno (no de arquitectura): el fallback WASM sí corre headless.

### 1.3 Licencias
- **Evidencia (API HF + paquetes):** `openai/whisper-tiny`: `license: apache-2.0`;
  `@huggingface/transformers`: `Apache-2.0`; `onnxruntime-web`: `MIT`.
  `onnx-community/whisper-tiny` declara `base_model: openai/whisper-tiny` (hereda Apache-2.0;
  sin campo license propio en la API).
- **Conclusión:** runtime + modelo compatibles con experimentación local. Revisión legal pendiente
  antes de distribuir (aviso habitual, no bloqueo del PoC).

### 1.4 Archivos del modelo y descarga
- **Evidencia (API HF `onnx-community/whisper-tiny`):** repo total `usedStorage ≈ 1.37 GB`, con
  variantes por fichero (`encoder_model_{fp16,q4,int8,...}.onnx`, `decoder_model_merged_{...}.onnx`,
  + `tokenizer.json`, `preprocessor_config.json`, etc.).
- **Hipótesis inicial:** "varios GB" solo si se descarga todo; el pipeline pide solo el dtype elegido.
- **Evidencia:** con `device=webgpu/dtype=fp32` y `wasm/q8` la carga tarda 7–18 s contra CDN (perfil
  fresco, sin caché) — coherente con decenas–pocos cientos de MB, no GB.
- **Conclusión:** prueba viable sin descargar gigabytes; el coste real es el primer fetch + caché.

### 1.5 Requisitos / problemas conocidos
- GPU real + Chrome 121+ para fp16; SwiftShader/headless no expone WebGPU aquí.
- `transformers.js` no soporta sesiones simultáneas WASM/WebGPU (carga/inferencia encadenada).
- Incidencia histórica ORT 1.20 vs transformers 3.0.2 por `wasmPaths` mezclados: mitigado aquí con
  vendor local de versiones emparejadas (`copyVendor()`), aunque el PoC deja el default CDN para WASM.
- Incertidumbres abiertas: rendimiento en iGPU/GPU débiles, memoria con audios de 30 s, y v4 sin evaluar.

## 2. Implementación mínima (aislada)

Prueba: `WAV/MP3 conocido → pipeline('automatic-speech-recognition', 'onnx-community/whisper-tiny') → texto`.
Sin tabCapture/offscreen/worklet/UI de producto, sin WS, sin servidor Python, sin streaming.

Archivos creados/modificados en la rama (vs `main`):
- `src/stt-test.html` (nuevo): página de test + importmap a `./vendor/` local.
- `src/stt-test.ts` (nuevo): `pipeline()` + métricas (modelo, backend, dtype, loadMs, inferMs,
  duración, RTF, texto, idioma, `webgpuPresent`, `crossOriginIsolated`, `jsHeap`, errores).
  Corrección durante el PoC: default `webgpu→fp32` (docs), `wasm→q8`, `?dtype=` sobreescribible
  (antes `fp16` fijo rompía en SwiftShader).
- `scripts/fetch-stt-samples.mjs` (nuevo): descarga reproducible de muestras a `samples/` (no versionado).
- `scripts/stt-headless.mjs` (nuevo): runner CDP headless; correcciones: flags SwiftShader y
  desempaquetado correcto de `Runtime.evaluate`.
- `scripts/stt-headed.mjs` (nuevo): runner CDP headed (necesario para WebGPU real en este host).
- `scripts/build.mjs` (mod): copia `stt-test.html`, `samples/` y `vendor/` (transformers+ort);
  no-op si la dep no está instalada (builds de `main` intactos).
- `src/manifest.json` (mod): añade CSP `script-src 'self' 'wasm-unsafe-eval'` (requisito WASM/ORT).
- `package.json` / `package-lock.json` (mod): añade `@huggingface/transformers: 3.8.1` (pin exacto).

Muestras (origen/licencia documentada):
- `en-jfk.wav` (1.9 MB): `Xenova/transformers.js-docs/jfk.wav` (nativo, JFK). Licencia del dataset: uso docs.
- `ja-native.wav` (0.67 MB): `Xenova/transformers.js-docs/japanese-audio.wav` (nativo). Sin transcript
  de referencia conocido → solo se evalúa "produce japonés sin error", no WER.
- `ko-test.mp3` (39 KB) + `ja-test.mp3` (backup, 42 KB): TTS Google `translate_tts` (sintético,
  solo laboratorio, sin licencia de redistribución; no versionados por `.gitignore`).
- Modelo multilingüe `onnx-community/whisper-tiny` (no `.en`), conforme al requisito EN/JA/KO.

Alimentación futura con PCM16 16 kHz: **sí, viable**. El pipeline de Transformers.js acepta
`Float32Array` 16 kHz (`read_audio`/processor interno remuestrea); nuestro bloque PoC-1A
(1600 samples PCM16 mono 16 kHz) es convertible 1:1 a `Float32Array` [-1,1]. No implementado aquí
por alcance (se valida en la fase de integración).

## 3. Resultados (evidencia)

Comando: servir `dist/` por HTTP y `node scripts/stt-{headless,headed}.mjs "<url>?auto=1&device=..&samples=en,ja,ko"`.
Cada corrida usa perfil Chrome fresco (la carga incluye descarga CDN).

### 3.1 WebGPU fp32 headed (backend principal) — `?device=webgpu&dtype=fp32&samples=en,ja,ko`
`loadMs=17939`, `jsHeap=176MB`, `transformers=3.8.1`, `webgpuPresent=true`
| muestra | dur(s) | infer(ms) | RTF | texto |
|---|---|---|---|---|
| EN jfk nativo (`english`) | 11.00 | 3306 | **0.301** | "And so my fellow Americans ask not what your country can do for you ask what you can do for your country." |
| JA nativo (`japanese`) | 6.98 | 2567 | **0.368** | "森長の美味しい牛乳は声を用意を逃げる日を明らったゼらいのパッコ牛乳である" (sin referencia; solo "no-crash") |
| KO tts (`korean`) | 4.92 | 1855 | **0.377** | "이것은 테스트입니다. 음성인식을 테스트하고 있습니다." (correcto) |

### 3.2 WASM q8 headless (control) — `?device=wasm&samples=en,ja,ko`
`loadMs=7019`, `jsHeap=68MB`
| muestra | dur(s) | infer(ms) | RTF | texto |
|---|---|---|---|---|
| EN | 11.00 | 6493 | 0.590 | JFK correcto (con coma) |
| JA | 6.98 | 6276 | 0.899 | japonés distinto al de WebGPU (modelo tiny, muestra sin referencia) |
| KO | 4.92 | 4979 | 1.012 | correcto |

### 3.3 Casos límite (evidencia de errores y variantes)
- `webgpu/fp16` headless+SwiftShader: `ERROR "The device (webgpu) does not support fp16."`
  (validación estática de transformers; GPU ausente en headless de todos modos).
- `webgpu/fp32` headless: `ERROR "no available backend found … Failed to get GPU adapter …
  --enable-unsafe-webgpu"` (headless 153 no expone `navigator.gpu` aquí).
- `webgpu/fp16` **headed** (GPU real): OK — `loadMs=17333`, `inferMs=4165`, `RTF=0.379`,
  `jsHeap=99MB`, texto EN correcto. fp16 viable en discreta y con menos heap que fp32 (99 vs 155 MB).
- `webgpu/fp32` headed solo-EN: `loadMs=16564`, `inferMs=7142`, `RTF=0.649` (primera inferencia =
  inferencia fría; en la corrida trilingüe el EN baja a 3306 ms con sesiones ya calientes).
- `wasm` solo-EN: `loadMs=6449`, `inferMs=6073`, `RTF=0.552`, `jsHeap=63MB`.

## 4. Respuestas a las 5 preguntas del PoC

1. **¿Funciona Whisper en nuestro Chrome vía WebGPU?** Sí (headed, RTX 4060, fp32 y fp16).
   Headless no expone WebGPU en este host — limitación de entorno, no de arquitectura.
2. **¿Inferencia suficientemente rápida?** Sí para continuar: RTF WebGPU 0.30–0.38 (fp32) y 0.38 (fp16
   EN); WASM q8 0.59–1.01. WebGPU ≈2× WASM. Carga fría 7–18 s (descarga incluida; con caché será menor).
3. **¿EN/JA/KO razonable?** EN y KO correctos en ambos backends. JA produce japonés fluente pero sin
   referencia no se puede puntuar (las salidas WebGPU y WASM difieren — esperable en tiny con muestra
   corta). Suficiente para el PoC; WER formal queda para Tiny-vs-Base.
4. **¿Coste carga/memoria?** WASM q8: ~7 s / ~68 MB heap. WebGPU fp32: ~17–18 s / ~176 MB heap.
   WebGPU fp16: ~17 s / ~99 MB heap. (Heap JS visible; VRAM no instrumentada — incertidumbre.)
5. **¿Alimentable con nuestro PCM16 16 kHz?** Sí por diseño (Float32Array 16 kHz mono); pendiente
   validación con bytes reales del pipeline en la fase de integración.

## 5. Conclusión y recomendación

- **Conclusión:** PoC-1B-0 **superado**. Whisper Tiny multilingüe corre localmente en nuestro Chrome
  por WebGPU con RTF <0.4 y sin servidor. **Tiny NO queda declarado modelo definitivo** (pendiente
  comparativa Tiny vs Base con las mismas métricas).
- **Recomendación (siguiente paso):** experimento Tiny-vs-Base con idéntico harness
  (`device=webgpu fp32/fp16 + wasm q8`, mismas 3 muestras + audios de 30 s y PCM16 real del PoC-1A),
  midiendo carga/inferencia/RTF/heap y calidad JA/KO antes de cualquier integración al pipeline PCM.
