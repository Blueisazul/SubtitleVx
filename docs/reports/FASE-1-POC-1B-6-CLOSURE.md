# FASE-1 PoC-1B-6-CLOSURE — Controles de anomalías + preparación MV3

Rama `experiment/stt-whisper-poc`, SIN commit/push/merge. Harness extendido de forma
compatible (`?freshTr`, `?quantA`; 1B-6 re-ejecutable). Logs: `forensics/poc-1b-6-closure-*.log`.

## Observación

1B-6 dejó dos anomalías: (a) `cumPass` 5.6→9.8→19.7 s (EN-60) y 15→24→26 s (JA) al
reutilizar un Transcriber entre ciclos; (b) divergencia JA CER .078(A)→.105(B) con señal
idéntica salvo LSB. Este cierre las somete a control. Hallazgo nuevo durante el cierre:
el motor corre 5–10× más lento que en la sesión 1B-6 en `pcm-moonshine-test` ruta B
(mientras el harness 1B-5 reproduce su baseline al ms), lo que condiciona la lectura de (a).

## Evidencia

FASE 1 (freshTr, Transcriber nuevo por ciclo): EN-60 cumPass 40.3/50.7/47.7 s (plano,
sin crecimiento); JA 51.5/53.2/45.0 s (plano). Calidad idéntica (WER .032, CER .105),
cross 0, backlog 0 salvo transitorios. PERO baseline 5–10× superior al de 1B-6.
FASE 2 (JA): A0 CER .078 (cov .922) / **A1 CER .105 (cov .908)** / B .105 ×3 (cov .908).
A1 = A0 + redondeo PCM16 (maxAbs 3.05e-5, sin AudioContext/worklet).
Sonda EN-30 B actual: cumPass 25.9 s (vs 2.6 s en 1B-6); recheck harness 1B-5 actual:
22.6 s vs 21.6 s baseline (idéntico). Aislamiento intacto (SAB, 32 hilos), CPU idle 1%.

## Hipótesis

H-reuse: el crecimiento 1B-6 era estado acumulado start/stop. H-quant: la divergencia JA
es sensibilidad del decoder a LSB. H-slow: la lentitud actual es del binomio
(harness-ruta-B × sesión), no del motor (1B-5 reproduce) ni del harness-código (mismo
dist-lógico que 1B-6 salvo ramas inactivas) ni del equipo en general (CPU idle, 1B-5 OK).

## Resultado

1. **¿Desaparece cumPass con Transcriber fresco? INCONCLUYENTE (confundido).** Con fresh:
   ciclos planos (sin crecimiento) en ambas muestras, pero sobre un baseline 5–10× más
   lento que 1B-6. Compatible con H-reuse (plano vs crecimiento), pero la comparación
   entre sesiones no es válida. NO se clasifica causa.
2. **¿A1 reproduce B? SÍ, decisivamente: A1=.105=B≠A0=.078.** Evidencia fuerte de
   sensibilidad LSB del decoder JA en una línea (determinista). Se retira "pipeline
   realtime" como sospechoso de la divergencia.
3. **¿Anomalía funcional abierta? NO.** Calidad estable en todas las celdas (WER/CER
   idénticos), backlog 0, lifecycle ×3 verificado. Las tres anomalías son de
   rendimiento/medición, no de corrección.
4. **Riesgos solo-MV3 pendientes:** ejecución in-extension no verificada (tooling
   bloqueado, ver 1B-5); keys COOP/COEP + host_permissions sin probar; workers WASM
   bajo COEP; bug JA-arch-explícito (12121208) sin reportar a upstream.

## Conclusión

Cierre parcial: FASE 2 cerrada (cuantización, con evidencia fuerte). FASE 1 no cerrada
por confusión inter-sesión (nuevo requisito: repetir fresh-vs-reused INTERCALADO en una
misma sesión con telemetría CPU antes del gate de producción; no bloquea MV3-compat,
que es ortogonal). 1B-6 funcional queda aprobado con las dos reservas documentadas.

## Limitaciones

n=1 muestra/idioma; sin telemetría térmica/CPU durante runs; causa de H-slow sin
identificar (candidatos: throttling térmico acumulado, EcoQoS tras sesiones largas,
estado del perfil; descartados: SAB, carga CPU, código del harness, servidor);
KO fuera (sin modelo streaming); MV3 sin ejecución.

## FASE 4 — Preparación MV3 Compatibility Gate (sin ejecutar)

Harness creado y compilado: `src/moonshine-mv3-test.html` + `src/moonshine-mv3-env.ts`
(sin inline scripts por CSP; sondas de entorno + delegación a `moonshine-test.js` con el
mismo query). Runbook manual: `dist/` + añadir temporalmente al manifest COOP/COEP keys
+ `host_permissions download.moonshine.ai` (SOLO copia de prueba, nunca `src/`) →
Developer Mode → Load unpacked → abrir
`chrome-extension://<id>/moonshine-mv3-test.html?auto=1&arch=TinyStreaming&lang=en&sample=en-30s&chunkMs=500`
→ verificar `crossOriginIsolated=true`, SAB, carga, stream, stop/close. Fallback
single-thread si SAB falla. `src/offscreen.ts` productivo intacto.
