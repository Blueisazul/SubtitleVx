# FASE-1 PoC-1B-5 — Native Streaming STT: Moonshine en navegador

Rama `experiment/stt-whisper-poc`, SIN commit/push/merge. PoCs 1B-0…1B-4 intactos.
Harness: `src/moonshine-test.{html,ts}` (nuevo). Evidencia: `forensics/poc-1b-5-*.log`.

## 1. Objetivo

¿Puede Moonshine ser backend STT streaming viable para SubtitleVx en Chrome/MV3, con
latencia muy inferior a las ventanas Whisper de 1B-3/1B-4? No se declara ganador.

## 2. Corrección de premisas (vs informe 1B-4)

1. El paquete a evaluar NO es `@moonshine-ai/moonshine-js` (archivado 15-ago-2026,
   deprecado) sino **`@moonshine-ai/moonshine-wasm@0.1.5`** (MIT, 0 deps, bridge embind
   + TS; `Transcriber`/`Stream`/`MicTranscriber`). 2. "Streaming JA/KO/ES" era inexacto:
   **KO no tiene modelo streaming** (ver §12). 3. Existe requisito COOP/COEP + fallback
   single-thread que 1B-4 no detectó.

## 3. Paquete / versión

`@moonshine-ai/moonshine-wasm@0.1.5` (npm, MIT). Runtime: `moonshine.wasm` 13 MB + binding
ESM, vendorizado en `dist/vendor/moonshine` (importmap off). Modelos NO incluidos: descarga
runtime desde CDN Moonshine con Cache API (medido por celda vía `onProgress`).

## 4. API real utilizada (0.1.5, de los `.d.ts`, sin inventar)

`Transcriber.load({language, modelArch?, onProgress?, options?})` → `createStream()`
(default `updateInterval` 0.5 s, registrado) → `stream.start()` → por chunk:
`stream.addAudio(Float32Array, 16000)` + `stream.transcribe()` (gobernado: pasa si hay
≥intervalo de audio nuevo; si no, devuelve snapshot) → listener
`onLineStarted/Updated/TextChanged/Completed/onError` → `stream.stop()` (flush) →
`close()`. Línea: `{id: string opaco (NO Number), text, startTime, duration,
isComplete, lastTranscriptionLatencyMs, words[]}`. Opciones nativas como
`Record<string,string>` (`max_tokens_per_second: "13.0"` en JA). `Stream` multifuente
no usado (una fuente). `SttWorkerHost` existe pero `Stream.transcribe` corre en el
hilo llamante (timings exactos, sin workers en este PoC).

## 5. Licencias (por modelo, sin generalizar)

Runtime 0.1.5: **MIT**. EN Tiny/Small Streaming: **MIT**. JA Small/Tiny Streaming:
**MIT** (streaming). JA legacy no-streaming: **Community** (no comercial). KO: solo
legacy Tiny 26M **Community** → excluido (§12). Transitives relevantes: ORT compilado
dentro (Apache-2.0), VAD Silero (MIT).

## 6. Arquitectura

WASM-CPU (ORT mínimo linkado, operadores restringidos, modelos `.ort`), hilos+SIMD
→ exige SharedArrayBuffer. **Sin WebGPU.** Ejecución medida en hilo principal;
`SttWorkerHost` (worker) disponible pero no usado aquí.

## 7. Formato de audio

SubtitleVx: PCM16 LE mono 16 kHz → `/32768` (código 1B-2 reutilizado, `convMs` ~9–33 ms,
hash SHA por celda). Moonshine requiere Float32 mono [-1,1], cualquier rate (convierte
dentro; alimentamos 16 kHz nativo). Sin conversión silenciosa: idéntica señal que 1B-1.

## 8. Chunking

100/200/500 ms (+ Small EN-500 como referencia). El chunk NO gobierna los updates: el
motor emite pass cuando acumula ≥0.5 s (passes reales ~0/≈1.2 s alternados). Cambiar el
chunk no crea pseudo-streaming: idéntico texto final y misma cadencia de eventos en
100/200/500 (WER .032 los tres).

## 9. Resultados EN-30 (TinyStreaming, 49.1 MB)

| chunk | load | 1.er evento | 1.er meaningful | 1.er stable | final | WER/cov | ev/partials/líneas/rev |
|---|---|---|---|---|---|---|---|
| 100 | 7.3 s | 1648 | 3705 | 6420 | 26.3 s wall | .032/.984 | 52/38/7/19 |
| 200 | 9.0 s | 725 | 725 | 7561 | 25.1 s | .032/.984 | 50/36/7/17 |
| 500 | 12.5 s | 1087 | 2166 | 4879 | 22.4 s | .032/.984 | 45/31/7/15 |

Cadencia media ~484–498 ms, p95 ~1.4–2.1 s, máx ~1.6–2.7 s. Backlog máx ≤2.1 s transitorio,
0 sostenido. Heap 57→60 MB. Parciales tempranos basura autocorregida ("You", "Are you?").
EN SmallStreaming/500 (165 MB): WER .065 — tiny basta en EN.

## 10. Resultados EN-60 (TinyStreaming/200)

117 eventos, 89 parciales, 14 líneas, WER **.032**, cov .984, backlog 0 en 53 s de audio,
`chunk→update` sostenido sin degradación. Heap 63→15 MB (GC).

## 11. Resultados JA-30 (arch catálogo≈Small, 134–141 MB, `max_tokens_per_second=13.0`)

| chunk | 1.er/meaningful/stable | CER/cov | ev/rev |
|---|---|---|---|
| 500 | 422/614/4201 ms | **.078/.922** | 99/41 |
| 100 | 435/775/6354 ms | **.078/.922** | 92/37 |

Parciales con mezcla kana/kanji que convergen ("部員"→"V X", "精鋭"→"正確"). Revisions altas
pero monótonas hacia el texto correcto. **Asimetría declarada**: JA corre en Small, no Tiny.

## 12. KO bloqueado / no evaluado

`NOT EVALUATED — no streaming model` (solo legacy Community; no descargado ni ejecutado
a propósito). Bloqueador de producto para SubtitleVx si Moonshine fuese backend único.

## 13. Latencia (Moonshine vs Whisper-Tiny-5/3.5 de 1B-4)

| métrica EN | Moonshine Tiny | Whisper Tiny 5/3.5 |
|---|---|---|
| first meaningful | 0.2–3.7 s (mediana ~1 s) | — (primera salida 7.2–7.8 s) |
| first stable | 4.2–7.6 s | 7.2–7.8 s |
| cadencia updates | ~0.5 s | 3.5 s (hop) |
| final 30 s | ~22–26 s wall | ~15 s + carga |
| carga fría | 7–12 s + 49 MB | ~17 s + ~150 MB |
| JA CER | .078 (Small) | .458 (tiny 5/2.5) / .170 (base 1×) |

Latencia muy inferior confirmada en parciales; primera línea estable comparable o mejor.

## 14. Estabilidad

IDs opacos secuenciales por línea; revisiones intra-línea siempre convergen al texto final
(EN 15–19, JA 37–41); completions monótonos (7/7 EN-30, 14/14 EN-60, 7/7 JA); última línea
exige `stop()`/flush (semántica a diseñar en producto: commit por VAD o por flush).

## 15. Calidad

EN WER .032 (tiny, = whisper-base 1×); JA CER .078 (Small, mejor que whisper-base 1× .170);
coverage .922–.984; omisión residual: nombre propio + kana suelto. Sin [BLANK_AUDIO] en
ninguna celda (el VAD/segmentador no emite migajas).

## 16. Rendimiento

Pass real ~1.1–1.6 s (EN tiny) con gating a ~0.5 s de audio nuevo; cumPass < audio siempre
(backlog 0 sostenido; picos ≤2 s solo al inicio). JA Small: passes 0.1–2.5 s. Carga: 49 MB
tiny / 141–165 MB small + 13 MB wasm (una vez). Heap JS estable (57→60 MB EN; 144→147 JA).

## 17. MV3 smoke test (limitado, honesto)

**No se logró ejecución in-extension**: Chrome stable ignora `--load-extension`
(log: `extension_service.cc:423 ... ignoring`, aun con
`--enable-unsafe-extension-debugging`); Edge igual. Lo verificado: (a) aislamiento
cross-origin por cabeceras en lab: `crossOriginIsolated=true`, SAB disponible
→ build multihilo probado en todas las celdas; (b) la extensión de prueba (copia
temporal, `src/` intacto) solo necesitaría keys de manifest
`cross_origin_embedder_policy/cooper_policy` (documentación oficial Chrome, citadas) +
`host_permissions` al CDN + CSP `wasm-unsafe-eval` (ya presente desde 1B-0).
Pasos manuales: developer mode → load unpacked de `dist/` (+keys) → abrir
`chrome-extension://<id>/moonshine-test.html?auto=1&...`. Riesgo residual: workers del
wasm bajo COEP (mismo origen, esperado OK) y fallback single-thread si SAB fallase.

## 18. Comparación Whisper (sin score)

Moonshine gana en parciales (0.5 s vs hop 3.5 s), primera señal útil (~1 s vs ~7.5 s),
estabilidad con señal explícita (committed vs dedup) y memoria/carga; Whisper mantiene
ventaja en KO (inexistente en Moonshine streaming) y madurez del harness. Calidad EN
empatada (.032); JA mejor Moonshine-Small con la asimetría declarada.

## 19. Limitaciones

JA-TinyStreaming y JA-SmallStreaming **explícitos** fallan en carga (`12121208`, 5
intentos; solo el default de catálogo carga) — bug/límite del binding o del catálogo,
causa raíz no identificada; `max_tokens_per_second` descartado como causa (falla igual
sin la opción). n=1 muestra/idioma; micrófono real no probado; workers no usados;
MV3 solo a nivel de análisis + smoke bloqueado por tooling.

## 20. Interpretación

Streaming real demostrado (líneas comprometidas, backlog 0, 60 s sostenidos) con latencia
un orden de magnitud mejor en parciales. Clasificación: **Viable con restricciones**
(EN+JA-Small; KO bloquea backend único; MV3 pendiente de prueba manual; bug arch
explícito JA pendiente de reporte/upstream).

## 21. Decisión recomendada

**PoC-1B-6: PCM16 real de PoC-1A → Moonshine streaming** (Transcriber+add_audio desde el
batcher, EN+JA-default), con gate de fidelidad 1B-2 por ventana de audio alimentada. Si
1B-6 confirma, diseño de commits por VAD + flush; en paralelo, reportar el bug JA-arch a
upstream y verificar manualmente MV3. Sin traducción aún.
