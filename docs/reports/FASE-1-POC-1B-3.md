# FASE-1 PoC-1B-3 — Streaming STT controlado (ventanas repetidas)

Rama: `experiment/stt-whisper-poc` (sin merge a `main`, sin push; 1B-0/1B-1/1B-2 intactos).
Modelo: `onnx-community/whisper-base + WebGPU + fp32`. Chrome 153 headed (RTX 4060).
Evidencia bruta: `forensics/poc-1b-3-{A,B,C,DPROG,en60s-B}.log` (RESULT_JSON + polls).

## OBSERVACIÓN

Whisper no es un reconocedor streaming nativo; esta fase estudia **inferencia repetida sobre
ventanas** de PCM continuo: ¿qué ventana/hop da texto progresivo sin latencia divergente, huecos
ni duplicación inmanejable? Se esperan artefactos de frontera (cortes a mitad de frase) y se
documentan en vez de ocultarse. Ninguna configuración se declara definitiva.

## MÉTODO

Runner `src/stream-test.{html,ts}` + lógica pura `src/audio/stream-sched.ts` (ventanas, dedup por
solapamiento de palabras, LCS/cobertura). Señal: `en-30s` (26.62 s, 62 palabras ref) y `en-60s`
(53.23 s, 124) Float32 16 kHz mono. Estrategias: A acumulativa 0–5/10/…; B fija 10 s hop 5;
C fija 10 s hop 8; D corta 5 s hop 2.5. Dedup mínima: sufijo==prefijo (overlap), reaparición en
cola (revisión), si no arranque fresco. Métricas por ventana (inferMs, RTF, raw/added/dropped) y
por estrategia (WER, coverage=LCS/ref, omitted, duplication, revisions/fresh, latencias).
§10: feeder con quanta 128/8 ms por el **PcmBatcher real**, scheduler con espera y backlog.

## EVIDENCIA (tablas)

en-30s (loadMs 25–40 s según descarga del perfil fresco):

| est | wins | totalInfer | rtfGlobal | WER | coverage | omitted | raw→emit/descart | rev/fresh |
|---|---|---|---|---|---|---|---|---|
| A | 6 | 25558 ms | **0.96** | **1.000** | .984 | [subtitlevx] | 244→123/120 | 1/1 |
| B | 6 | 21443 ms | 0.806 | 0.468 | .984 | [subtitlevx] | 116→90/26 | 0/3 |
| C | 4 | 13402 ms | **0.504** | **0.032** | .984 | [subtitlevx] | 81→63/17 | 1/1 |
| D | 11 | 30498 ms | **1.146** | 0.355 | .984 | [subtitlevx] | 118→83/35 | 0/4 |
| PROG-B | 6 | 12221 ms | — (wall 566 s*) | 0.468 | .984 | [subtitlevx] | 116→90/26 | 0/3 |

*wall contaminado por throttling de timers en ventana oculta (ver Limitaciones); backlog 0/2000 ms.

en-60s/B: 11 wins, totalInfer 37145, rtfGlobal 0.698, WER 0.339, coverage .984, rev 1/fresh 4.

Casos nominativos (stability): A win1 "first model is **smooth**" → win2 "**small and fast**"
(revisión registrada y absorbida); B win0–2 sin solape ("smooth / **During**… / **all in fast**",
3 fresh → duplicación + basura de frontera); A win5 solape k=1 ("this") → reemite 60 palabras
(WER 1.0: fallo del dedup ingenuo, documentado); C win0→1 revisión limpia; D "wearing…",
"as larger…" (fresh en cortes); en-60s win9 corta la frase ("and voices…", fresh).

## COMPARACIÓN A vs B vs C vs D

Coste: D (30.5 s) > A (25.6 s) > B (21.4 s) > C (13.4 s). Calidad (WER): C (.032) ≫ D (.355) >
B (.468) ≫ A (1.0). Ninguna domina en todo: C gana coste+calidad aquí pero con scheduling 8 s;
D pierde en todo (más inferencias, RTF global >1, peor WER); A es la referencia negativa pedida
(costes 2283→6044 ms por ventana, texto inestable entre ventanas); B queda intermedia con 3
fronteras rotas. Advertencia de validez: los cortes caen en puntos distintos del texto según el
hop (C "tuvo suerte" de frontera); el rango viable, no el ganador, es la conclusión.

## LATENCIA (procesamiento / scheduling / end-to-text)

| est | avg/max infer | scheduling | end-to-text peor (ventana+max) | típico (½ventana+avg) |
|---|---|---|---|---|
| A | 4260/6044 | 26616 (todo) | 16044 | 9260 |
| B | 3574/6058 | 5000 | 16058 | 8574 |
| C | 3351/4722 | 8000 | 14722 | 8351 |
| D | 2773/5555 | 2500 | 10555 | 5273 |

RTF global <1 no basta: D tiene RTF por ventana ~0.5 pero rtfGlobal 1.146 (más inferencias que
audio) — insostenible en continuo. Coste fijo por inferencia ~1.3–2 s incluso en ventanas de
1.6 s (RTF 0.7–1.2 en colas): cota inferior al hop útil. Primera inferencia fría 4.7–6.1 s.

## CONTINUIDAD (coverage / duplication / omission / stability)

Coverage .984 en las 6 celdas (solo falta el nombre propio "subtitlevx", artefacto TTS).
Duplicación: A catastrófica (123 emitidas/62 ref, bigramas ×2–4); B/en-60s moderada (frases de
frontera ×2–3); C residual mínima ("model is" ×2); D moderada. Omisión: [subtitlevx] (+duplicado
en 60 s); resto del contenido, presente. Stability: revisiones "smooth"→"small and fast" (A, C) y
"During/all in fast/wearing" (B, D, 60 s): el mismo audio de frontera produce textos distintos
según el contexto de ventana — comportamiento normal de Whisper que el dedup solo puede absorber
a posteriori, nunca evitar.

## INTERPRETACIÓN (SubtitleVx)

1. Ventana viable: 10 s sí; 5 s también pero exige hop ≥5 s (D hop 2.5 diverge: rtfGlobal >1).
2. Hop/solapamiento razonable: 5–8 s con solape 2–5 s; el solape no evita artefactos, solo da
   material al dedup.
3. Latencia mínima observada: típica ~5.3 s (D) con mala calidad; con calidad (C) ~8.4 s típica.
   Ninguna llega a "subtítulo en 1–2 s" sin cambiar de enfoque (ventanas más cortas + modelo
   menor o parciales con revisión).
4. ¿Sostiene continuo? B/C sí (rtfGlobal 0.5–0.8), A/D no (0.96/1.15).
5/6/7. Duplicación: de catastrófica a mínima según estrategia; pérdida: ~0 salvo nombre propio;
   cambios entre ventanas: sí, sistemáticos en fronteras (ver casos).
8. ¿Dedup básica suficiente? No para continuar sin más: falla en k=1 (A win5) y no corrige
   fronteras rotas; sirve como base + revisiones, no como solución.
9. Límite práctico: coste fijo ~2 s/inferencia + inestabilidad de frontera + sin texto estable
   antes de ~5–8 s de scheduling.

## CONCLUSIÓN (demostrado)

Pseudo-streaming por ventanas repetidas con Base local es viable en continuo para B/C
(rtfGlobal <1, coverage .984) con latencia típica 8–9 s y WER .03–.47 según hop; el scheduler
funciona sobre llegada progresiva real (backlog 0). No hay configuración "definitiva": el hop
óptimo depende de dónde caigan las fronteras, y la dedup mínima es insuficiente como única
red de seguridad.

## LIMITACIONES (no probado)

JA/KO/ES por ventanas; tabCapture en el bucle; solape >5 s; ventanas <5 s distintas de D;
VRAM/GPU sostenida en horas; wall-clock progresivo limpio (throttling de timers con ventana
oculta: repetir en primer plano o con fuente realtime); n=1 muestra principal + 60 s solo en B.

## DECISIONES PROPUESTAS (condicionadas)

P1. Si se acepta latencia típica ~8 s: prototipo B/C (hop 5–8 s) + dedup actual + gate
   `sigMaxAbs` de 1B-2 por ventana. P2. Si se exige <5 s: investigar tiny-ventanas cortas o
   parciales con revisión explícita (nuevo experimento, no tuning aquí). P3. Antes de producción:
   rediseñar dedup (alineamiento por audio-tiempo, no solo palabras), chunking >30 s (techo 1B-1)
   y política de texto estable vs parcial. Nada de P1–P3 se implementa sin auditoría.
