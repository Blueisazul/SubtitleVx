# FASE-1 PoC-1B-6 — PCM16 real → Moonshine Native Streaming

Rama `experiment/stt-whisper-poc`, SIN commit/push/merge. 1B-0…1B-5 intactos.
Harness nuevo: `src/pcm-moonshine-test.{html,ts}`. Evidencia: `forensics/poc-1b-6-*.log`.
NO es E2E: fuente BufferSource (sin tabCapture; segmento validado aparte en 1A/1.5).

## Observación

1B-2 y 1B-5 funcionan aislados; componerlos puede romper (reloj real, backpressure por
MessagePort, lifecycle start/stop, deriva de cuantización). Ruta A (control =1B-5:
Float32→chunks 1600 síncronos) vs Ruta B (BufferSource→AudioContext 16 kHz realtime→
worklet REAL→PcmBatcher REAL→por bloque PCM16→Float32→addAudio+transcribe). Ciclos ×3
reutilizando el Transcriber (Stream nuevo por ciclo).

## Evidencia

| celda | bloques/samples/bytes | cola | ctx/wrk | maxBacklog | WER/CER (A/B) | cov | cross |
|---|---|---|---|---|---|---|---|
| EN-30 A×1 | 267/425856/851712 | 0 | 16k/— | 0 | .032 | .984 | — |
| EN-30 B×3 | 266/425600/851200 | 256 | 16k/16k | 0 | .032/.032/.032 | .984 | 0/0 |
| EN-60 A×1 | 533/851712/1703424 | 0 | 16k/— | 0 | .032 | .984 | — |
| EN-60 B×3 | 532/851200/1702400 | 512 | 16k/16k | 0 | .032/.032/.032 | .984 | 0/0 |
| JA-30 A×1 | 321/512640/1025280 | 0 | 16k/— | 0 | .078 | .922 | — |
| JA-30 B×3 | 320/512000/1024000 | 640 | 16k/16k | 0 | .105 ×3 | .908 | 0/0 |

Señal B: maxAbs 3.05e-5, meanAbs ~5e-8, energía 1.000 (cuantización, =1B-2).
Lifecycle ×3: `ctxClosed=true`, `streamOk=true`, `lateBlocks=0` siempre; textos
idénticos entre ciclos (cross 0). Primer bloque ~80 ms; wall B ≈ audio+2 s gracia
(EN-30 28.6 s; EN-60 c1 55.3 s): sin throttling (reloj de audio, no timers).
Latencias B (audio-tiempo): 1.er evento ~0.5–0.6 s, meaningful ~1.0–1.2 s,
1.ª estable ~4.5–5.5 s (EN) / 5.5–7.0 s (JA).

## Hipótesis (divergencia JA, aislada)

A: “…日本語と韓国語を聞き取ります。” B: “…日本語と” + “さあいえいえ…” + “…韓国語を…”
(una línea media; resto idéntico; +0.027 CER). Entradas A/B difieren solo en
cuantización LSB (3e-5) + cola final. Como los 3 ciclos B son idénticos, el motor es
determinista pero LSB-sensible cerca de un boundary de decode. EN: impacto 0.
Control propuesto (no ejecutado): alimentar A con el Float32 redondeado-por-PCM para
separar "sensibilidad a cuantización" de "pérdida de pipeline".

## Resultado (criterio §13)

1. B genera PCM16 mono 16 kHz correcto (conteos exactos, 3200 B/bloque) ✓
2. Moonshine lo recibe por streaming real (addAudio+transcribe por bloque) ✓
3. EN-30/60 backlog 0 sostenido ✓ 4. JA-30 funciona (Small streaming, tps=13) ✓
5. Calidad: EN idéntica (.032); JA +0.027 CER con causa aislada (no material) ✓
6. Lifecycle reproducible ×3 ✓ 7. Sin pérdida estructural (colas <0.1 s por diseño) ✓

## Anomalía: cumPass crece entre ciclos en audios largos

EN-60: 5.6→9.8→19.7 s; JA: 15.1→23.6→25.9 s (EN-30 plano: 2.6 s). Textos idénticos,
backlog 0 (funcional OK). Hipótesis: acumulación de estado entre start/stop en un mismo
Transcriber (o throttling térmico; wall acompaña, gracia solo 2 s). Requiere control con
Transcriber fresco antes de producción. No invalida el gate funcional.

## Limitación

Sin tabCapture/MediaStreamSource en el run (documentado, no E2E); n=1 muestra/idioma;
KO excluido (sin modelo streaming); JA usa Small (asimetría declarada desde 1B-5);
gracia de 2 s por timer (acotada, no métrica); varianza de descarga CDN en loads.

## Conclusión

El circuito PCM-real→Moonshine streaming queda validado funcionalmente con las dos
anomalías acotadas arriba (divergencia JA de una línea; cumPass creciente entre ciclos).
**Pasa a: MV3 compatibility gate + diseño de integración STT en offscreen**, con los dos
follow-ups (control PCM-redondeado; Transcriber fresco por sesión) como requisitos previos
a producción. Sin backend definitivo declarado (Whisper/Moonshine sigue abierto).
