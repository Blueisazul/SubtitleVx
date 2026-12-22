# PoC-1B-1 — Comparación controlada Whisper Tiny vs Whisper Base

Rama: `experiment/stt-whisper-poc` (sin merge a `main`, sin push). Datos brutos: `forensics/poc-1b-1-matrix.json` (no versionado).
Fecha: 2026-09-21/22. Host: Windows, Chrome 153 headed (WebGPU, RTX 4060) + headless (WASM).
Modelos: `onnx-community/whisper-tiny` vs `onnx-community/whisper-base` (ambos multilingües). Runtime: `@huggingface/transformers` 3.8.1.

## 1. OBSERVACIÓN (punto de partida)

PoC-1B-0 probó que Tiny corre local por WebGPU con RTF <0.4, pero sin referencia objetiva (salvo EN/KO
cortos) y sin alternativa contra la que calibrar. Pregunta de este experimento: ¿el ~2× de parámetros
de Base (39 M → 74 M; repo ONNX 1.37 GB → 2.28 GB) compra suficiente calidad para SubtitleVx
(EN/JA/KO local, tiempo real, memoria/carga razonables, Chrome, futuro PCM16 16 kHz)?

## 2. Método

Mismo harness 1B-0 extendido (`?model=tiny|base`): `src/stt-test.ts` (+`modelKey`, `firstInferenceMs`,
campo `score` por muestra), `src/stt-test.html` (selector de modelo), `scripts/stt-matrix.mjs`
(6 celdas secuenciales en el mismo host: WebGPU en headed, WASM en headless).
Muestras (áudio no versionado en `samples/`; refs versionadas en `REFS` de `stt-test.ts`):
- `en` (11.00 s, nativo JFK, Xenova docs) y `ko` (4.92 s, TTS Google, texto pedido) — tramo ~5–10 s.
- `en-30s` (26.62 s), `ja-30s` (32.04 s), `ko-30s` (28.34 s), `es-30s` (30.72 s, control) — TTS Google
  por chunks ≤180 cars, textos de referencia de obra propia (= input del TTS).
- `en-60s` (53.23 s = `en-30s`×2 binario, mismo encoder; decodifica 2× en Chrome, verificado) — solo
  escalabilidad; ref = ref×2.
- Origen/licencia: JFK = discurso público (dominio público); TTS = sintético de laboratorio
  (obra propia como texto, sin redistribución problemática, excluido por `.gitignore`).
Normalización WER/CER (en código, documentada): `wer` (EN/ES: minúsculas, sin diacríticos NFD, sin
puntuación, espacios colapsados) y `cer` (JA/KO: sin puntuación/espacios). Tasa = Levenshtein/N ref.
Caveat: TTS limpio de un hablante ⇒ puntuaciones absolutas optimistas; la señal es el **delta**.

## 3. EVIDENCIA (matriz completa, 6/6 celdas, 0 fallos de runner)

Formato por muestra: `score / RTF` (score = WER en EN/ES, CER en JA/KO; menor = mejor).

| celda | loadMs | heap | firstInfMs | en 11s | ko 5s | en-30s | ja-30s | ko-30s | es-30s | en-60s |
|---|---|---|---|---|---|---|---|---|---|---|
| tiny/webgpu/fp32 | 17488 | 49MB | 3812 | 0 / .347 | 0 / .552 | .065 / .211 | .235 / .247 | .079 / .222 | .262 / .160 | .476 / .127 |
| tiny/webgpu/fp16 | 9568 | 47MB | 3685 | 0 / .335 | 0 / .550 | .065 / .184 | .359 / .252 | .103 / .217 | .328 / .165 | .476 / .109 |
| tiny/wasm/q8 | 7138 | 82MB | 6673 | 0 / .607 | 0 / 1.115 | .065 / .351 | .281 / .415 | .159 / .374 | .311 / .296 | .476 / .194 |
| base/webgpu/fp32 | 43073 | 56MB | 4001 | 0 / .364 | 0 / .556 | **.032** / .239 | **.170** / .311 | .087 / .283 | **.049** / .251 | .460 / .138 |
| base/webgpu/fp16 | 23308 | 65MB | 24472 | **1.0** / 2.225 | **1.0** / .328 | **1.0** / .071 | **.993** / .047 | **.992** / .054 | **1.0** / .763 | **.976** / .043 |
| base/wasm/q8 | 12898 | 107MB | 12510 | 0 / 1.137 | 0 / 2.273 | **.032** / .640 | **.203** / .711 | .087 / .765 | **.082** / .676 | .460 / .357 |

Hechos muestra a muestra (comparando fp32↔fp32 y q8↔q8, que sí son comparables):
- Cortos EN/KO: empate total (0/0 en las 5 celdas sanas). Ningún modelo gana nada aquí.
- `en-30s`: Base .032 vs Tiny .065 (ambos backends; Base corrige "may be" y la inserción de "and").
  Deltas: fp32 −0.033, q8 −0.033.
- `ja-30s`: Base .170 vs Tiny .235 en fp32 (−0.065; Base recupera 英語 donde Tiny oye ゲーム, y
  partículas); en q8 .203 vs .281 (−0.078). Mejora consistente, magnitud moderada.
- `ko-30s`: Base .087 vs Tiny .079 en fp32 (+0.008, ruido) y .087 vs .159 en q8 (−0.072; el q8 de Tiny
  degrada "모델→모드/서브업는", el de Base no). En WebGPU hay paridad; en WASM Base es más robusto.
- `es-30s` (control): Base .049 vs Tiny .262 en fp32 (−0.213) y .082 vs .311 en q8 (−0.229).
  Causa identificada: Tiny **trunca la última frase** (30.72 s > ventana nativa de 30 s); Base la cubre
  entera. Es el delta mayor del experimento y es de cobertura, no solo de precisión.
- `en-60s`: ambos truncan igual (~36 s cubiertos de 53 s; WER .46–.48 dominado por la mitad ausente).
  Límite del pipeline por defecto (sin chunking explícito), idéntico en Tiny y Base: no diferencia
  modelos, pero fija el techo de llamada única en ~30–36 s para la futura fase de streaming.
- Costes: carga Base ≈2.5× Tiny en webgpu/fp32 (43 s vs 17.5 s, perfil fresco con descarga) y ≈1.8×
  en wasm/q8 (12.9 s vs 7.1 s). Inferencia Base +10–60 % (RTF webgpu sigue <0.4; wasm base 0.64–0.77
  en 30 s pero 1.14–2.27 en cortos: 11–12.5 s de latencia para 5–11 s de audio). Heap JS apenas
  difiere en webgpu (49–56 MB; los pesos viven fuera del heap JS — cifra parcial, documentada como tal).

Hallazgo crítico: **base/webgpu/fp16 está roto en este stack** — salidas degeneradas (`>> >> >>`,
`[`, `I`, `て`; scores ≈1.0; primera inferencia 24 s). Los ficheros fp16 existen en el repo, la carga
no falla, pero la inferencia es basura rápida en el resto de muestras (RTF irrealmente bajo porque
emite 1 token). Tiny/fp16 en la misma GPU funciona (.065–.476, RTF .11–.55). Hipótesis: incompatibilidad
fp16 del `decoder_merged` de Base con ORT WebGPU 1.22-dev; **no reintentado con otras variantes por
alcance** (sería optimización de arquitectura, explícitamente excluida).

## 4. INTERPRETACIÓN (necesidades SubtitleVx)

- Tiempo real: ambos cumplen en WebGPU (RTF ≤0.56 incluso Tiny-fp32 en cortos). En WASM, Base no
  cumple en cortos (RTF >1, latencia 11 s) y Tiny apenas (1.115 en KO-5s): el fallback CPU es
  viable para Tiny-30s pero no para interacción de baja latencia con Base.
- Calidad EN/JA/KO: Base aporta poco en cortos (nada), poco-moderado en EN-30s/JA-30s, paridad en
  KO-WebGPU y una cobertura ES/+30s claramente mejor. Nada sugiere que Tiny sea "suficiente" si el
  producto debe tolerar frases de ~30 s sin cortar la cola.
- Memoria/carga: Base cuesta +25 s de primera carga (mitigable con caché) y ~0 MB extra de heap JS
  visible; el coste real está en descarga y VRAM (no instrumentada).
- PCM16 16 kHz: ambos se alimentan igual (Float32Array vía processor); sin diferencia.

## 5. CONCLUSIÓN y recomendación condicionada

Matriz Tiny vs Base (veredicto por criterio, no ganador genérico):

| criterio SubtitleVx | Tiny | Base | nota |
|---|---|---|---|
| cortos EN/KO (~5–11 s) | = | = | empate 0/0 |
| EN-30s (WER) | .065 | **.032** | mejora pequeña y consistente |
| JA-30s (CER) | .235 | **.170** | mejora moderada (nombres/partículas) |
| KO-30s (CER, webgpu) | .079 | .087 | paridad (ruido) |
| ES/+30 s cobertura | trunca | **completa** | mayor delta (.262→.049) |
| carga fría webgpu | **17.5 s** | 43 s | −25 s a favor Tiny |
| RTF webgpu (30 s) | **.16–.25** | .24–.31 | ambos <0.4 |
| fallback wasm cortos | límite (1.1) | **no apto** (1.1–2.3) | latencia 11 s |
| fp16 webgpu | OK | **roto** | solo fp32 viable para Base |

Recomendación condicionada (para auditoría, sin avanzar a streaming):
1. **Si el producto exige cubrir frases de ~30 s sin truncar y mejor JA/EN** → Base/webgpu/**fp32**
   (+wasm/q8 solo como degradado no-interactivo). Aceptar +25 s de primera carga.
2. **Si prima arranque rápido, latencia mínima y simplicidad** (frases cortas, tolerancia a colas
   cortadas) → Tiny/webgpu/fp32 (fp16 opcional, −30 % heap JS) con wasm/q8 de fallback.
3. **Si ninguna compensa** (p. ej. carga de 43 s inaceptable o CPU sin GPU) → investigar alternativa
   antes de integrar: `whisper-base` q8/int8 en WebGPU, `distil-whisper`, o chunking explícito de
   >30 s (que además beneficiaría a Tiny en ES-60s). Puerta abierta, no decidida aquí.
