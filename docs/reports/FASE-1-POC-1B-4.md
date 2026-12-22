# FASE-1 PoC-1B-4 — Low-Latency STT Alternatives (Tiny vs Base, ventanas cortas)

Rama: `experiment/stt-whisper-poc` (sin merge/push; 1B-0…1B-3 intactos).
Backends: WebGPU/fp32, Chrome 153 headed (RTX 4060). Evidencia: `forensics/poc-1b-4-*.log`.

## 1. Objetivo

¿Abre Tiny/WebGPU/fp32 una región operativa de menor latencia que Base, sostenible y
estable (EN/JA/KO), con el mismo audio, scheduler y métricas? No se declara ganador.

## 2. Hipótesis

H1: Tiny reduce inferMs ~30–40 % (1B-1) → 5 s/2.5 s pasa a RTF<1 con e2t menor.
H2: la calidad en ventanas cortas se degrada parecido en ambos (el límite es el corte,
no el modelo). H3: JA/KO sufrirán más que EN en ventanas cortas.

## 3. Configuración

Harness 1B-3 extendido sin romperlo (A–D idénticos; test 22 checks verde): `?model=`,
`?custom=WxH` (`5000x2500`, `5000x3500`, `4000x2000`), p95, `steadyAvg` (sin win0),
`firstInferMs`, `firstOutputMs`, CER + tokens de carácter para JA/KO. Dedup INTACTO.
Celdas aisladas (un modelo/estrategia por carga). Batch sin timers ⇒ inmune al throttling
de 1B-3 (solo `performance.now()` + promesas); sin progresivo en esta fase.
Muestras 1B-1 sin cambios: en-30s, en-60s, ja-30s, ko-30s.

## 4. Baseline Base (control 5 s/2.5 s)

en-30s: 11 wins, total 22934 ms, **rtfGlobal 0.862** (1B-3 D dio 1.146 en identical ventanas:
varianza inter-run ~25 %, ver §13), avg 2085/p95 4016/first 4016/**steady 1892**,
WER **0.355**, cov .984, rev 0/fresh 4, firstOut 9016 ms. en-60s: 22 wins, rtfGlobal 0.885,
steady 2034, WER **0.258**, rev 2/fresh 6. JA-30s: **rtfGlobal 1.349** (no sostenible),
steady 3199, CER **0.294**, cov .804. KO-30s: **rtfGlobal 1.010**, steady 2262,
CER **0.373**, cov .659.

## 5. Tiny 5 s/2.5 s

en-30s: total 16785, **rtfGlobal 0.631**, avg 1526/p95 2588/first 2588/**steady 1420**,
WER **0.339** (≈ Base .355), cov .984, rev 2/fresh 5, firstOut 7588.
en-60s: rtfGlobal **0.622**, steady 1446, WER **0.258** (= Base), rev 4/fresh 7.
JA: rtfGlobal 0.903, steady 2048, CER **0.458** (vs .294), cov .758, rev 5/fresh 5.
KO: rtfGlobal 0.733, steady 1655, CER **0.587** (vs .373), cov .524, rev 2/fresh 6.
Artefactos propios: "smith", "knees", "compared" (corte), "Test Test Recording".

## 6. Tiny 5 s/3.5 s

en-30s: 8 wins, rtfGlobal **0.560**, steady 1730, WER **0.161** (mejor celda EN),
rev 1/fresh 3. en-60s: 16 wins, rtfGlobal **0.415**, steady 1322, WER **0.185**,
rev 1/fresh 6. Hop 3.5 evita los cortes patológicos de fase 2.5 (componente de suerte
de frontera declarado; no es prueba de superioridad del hop).

## 7. Tiny 4 s/2 s (exploratoria)

en-30s: 14 wins, rtfGlobal **0.915** (margen fino), steady 1620, WER 0.242, rev 3/fresh 3,
típica e2t **3740 ms** (mínima del estudio). Hallazgo: la cola de 0.6 s emite
`[BLANK_AUDIO]` → "blank audio" (fuga de tag en migajas; también en colas 5 s con
RTF 0.6–3.8). Ventanas de 4 s cortan palabras ("brows") con más frecuencia.

## 8. Resultados por audio

EN (30→60 s): ambos modelos estables (WER .34–.36→.26; rtfGlobal estable); tiny −25-30 %
coste. JA: base utilizable-límite (.294/.804, pero rtf 1.35 insostenible), tiny degradado
(.458/.758). KO: base límite (.373/.659, rtf 1.01), tiny no razonable (.587/.524).
Cargas frías: base 27–47 s, tiny 16–19 s (perfil fresco con descarga; no determina streaming).

## 9. Tabla comparativa (score = WER EN / CER JA-KO)

| cfg | en30 rtf/WER | en60 rtf/WER | ja30 rtf/CER/cov | ko30 rtf/CER/cov | steady 5s |
|---|---|---|---|---|---|
| base 5/2.5 | 0.86 / .355 | 0.89 / .258 | 1.35 / .294/.80 | 1.01 / .373/.66 | ~1.9–2.0 s |
| tiny 5/2.5 | 0.63 / .339 | 0.62 / .258 | 0.90 / .458/.76 | 0.73 / .587/.52 | ~1.4–1.5 s |
| tiny 5/3.5 | 0.56 / .161 | 0.42 / .185 | — | — | ~1.3–1.7 s |
| tiny 4/2 | 0.92 / .242 | — | — | — | 1.62 s |

## 10. Latencia (scheduling / e2t primera / típica)

5/2.5: base 2500/9016/4585 ms; tiny 2500/7588/4026. 5/3.5 tiny: 3500/7807/4365 (60 s: 3880).
4/2 tiny: 2000/7289/3740. Base 10 s/5–8 s (1B-3): típica ~8.4–8.6 s. Reducción material
(~1.5 s primera salida, ~0.6–4.7 s típica) pero lejos de subtítulo 1–2 s.

## 11. Calidad

EN ventana corta: empate técnico base≈tiny (.34/.34, .26/.26); el hop manda más que el
modelo (.161 con hop 3.5). JA/KO: base netamente mejor en 5 s (.294 vs .458; .373 vs .587)
pero ambos lejos del single-call (.170/.087): el corte, no el modelo, degrada.

## 12. Continuidad

Coverage EN .984 ambos; JA .76–.80; KO .52–.66 (un tercio del KO ausente en tiny).
Revisiones/fresh crecen al acortar (tiny 4/2: 3/3; base 5/2.5 60 s: 2/6). Duplicación
residual en fronteras en todas. `[BLANK_AUDIO]` en colas <2 s (ambos modelos).

## 13. Limitaciones

n=1 muestra/idioma; varianza inter-run ~25 % (base 5/2.5: rtfGlobal 1.146 vs 0.862);
suerte de frontera (hop 3.5); TTS limpio un hablante (absolutos optimistas, deltas válidos);
sin tabCapture/ mic real; sin progresivo temporizado (throttling 1B-3, batch usado a propósito).

## 14. Investigación de alternativas (sin implementar)

- **WhisperLiveKit** (Python+WS, MIT; backend SimulStreaming dual PolyForm Noncommercial/
  comercial): streaming real (AlignAtt/LocalAgreement) + VAD, EN/JA/KO vía modelos Whisper,
  pero **requiere servidor local** — choca con "todo en Chrome" y MV3; complejidad alta.
- **whisper.cpp WASM** (MIT; `stream.wasm`, wrappers `whisper.wasm` MIT con sesión streaming):
  **navegador SÍ**, x2–3 realtime tiny/base en CPU, multilingüe; pero WASM-CPU (más lento que
  nuestro WebGPU medido), Emscripten propio + SharedArrayBuffer/COOP-COEP (fricción MV3).
- **faster-whisper/CTranslate2** (MIT, 4×, VAD): **solo servidor** (CUDA/CPU), no navegador —
  descartado para el objetivo local-en-Chrome.
- **Moonshine** (código MIT; **modelos streaming MIT en todos los idiomas**, incl. JA/KO/ES
  streaming): streaming nativo (ventana deslizante, 50 Hz), `moonshine-js` en navegador con
  VAD + parciales, latencias publicadas de decenas de ms en laptop. **Candidata principal a
  evaluar**: única alternativa real browser-native con streaming diseñado (no ventanas).
  Incógnitas: calidad JA/KO streaming real, integración MV3, memoria en WebGPU/WASM.
- **browser-whisper** (MIT, mismo stack Transformers.js+WebGPU): referencia útil (workers,
  caché OPFS), pero ficheros, no streaming — no resuelve nada.

## 15. Interpretación (A–E)

A. Sostenibilidad (RTF<1): EN todas; JA/KO solo tiny (base >1) — pero tiny JA/KO sin calidad.
B. Latencia: tiny −1.5 s primera salida; insuficiente para 1–2 s.
C. Calidad: EN empate; JA/KO base mejor pero degradada; hop > modelo.
D. Continuidad: tiny más revisiones/fresh; `[BLANK_AUDIO]` en migajas ambos.
E. Robustez 30→60 s: sí en EN (rtf y WER estables); JA/KO 30 s ya fallan.
Pregunta final: **tiny abre región EN (5/3.5: rtf 0.42–0.56, e2t ~4 s, WER .16–.19) pero NO una
región EN/JA/KO** (KO tiny .587/.524 no es "razonable"). H1 parcial, H2 confirmada, H3 confirmada.

## 16. Decisión propuesta (siguiente PoC, sin tuning infinito de ventanas)

No más hops. Siguiente experimento: **Moonshine streaming en navegador** (tiny/base streaming,
EN+JA+KO, mismas muestras/refs y métricas) frente al baseline tiny-5/3.5 aquí medido; si JA/KO
streaming no existen o rinden peor, fallback: Base 10 s/hop 8 (1B-3) para calidad + tiny 5/3.5
para latencia, con rediseño de dedup (alineamiento por tiempo-audio) como requisito previo a
cualquier producción. Sin traducción hasta entonces.
