# AUTONOMIA_ESTADO — SUBTITLEVX-DEV

**Última actualización:** 2026-12-22  
**Directorio exclusivo:** `C:\Users\sant1\Downloads\bk\SubtitleVx\SubtitleVx-dev`  
**Proyecto original intacto:** `C:\Users\sant1\Downloads\bk\SubtitleVx\SubtitleVx` (`HEAD 9cadff8a...`)

---

## 1. Estado global del proyecto

- **Estado general:** Etapas 1–7 completadas. Mini-historial en overlay (2) y popup (5) implementado y verificado (`PASS`, 20/20 suites, 671 checks). **Prueba prolongada real de 30+ minutos confirmada por el usuario en navegador real con `dist/`** (telemetría automática CDP en `tools/e2e/results/prolonged-validation-latest.json` opcional / no ejecutada).
- **Línea base actual (`HECHO COMPROBADO`):**
  - `npm run check`: **PASS**
  - `npm run build`: **PASS**
  - `npm run verify`: **PASS (`[producto]`)**
  - `npm test`: **20/20 suites PASS (671 checks)** — incluye `scripts/subtitle-history-test.mjs` (15/15) y `scripts/surface-content-test.mjs` (35/35)
  - `tools/e2e/run-headed-tabcapture.mjs`: **PASS** (`tabCapture` real + Offscreen + Overlay + 19 subtítulos ES en vivo, `0` red externa)
  - `tools/e2e/run-offline-e2e.mjs`: **PASS** (`4/4` finales ES, `0` red externa, `0` CSP errors)
  - `tools/e2e/run-etapa6-stability.mjs`: **PASS** (5 sesiones consecutivas + interrupción abrupta + recuperación + memoria estable `~9.6 MB` + overlay Shadow DOM sin fugas + `0/137` peticiones externas)
  - `tools/e2e/run-prolonged-validation.mjs`: **PREPARADA / `NO EJECUTADO`** (sintaxis verificada; requiere sesión real de 30–60 min con gesto humano)

## 2. Mapa de etapas

| Etapa | Estado | Informe |
|---|---|---|
| Etapa 1 — Higiene Git + WASM `dynamic0` + línea base | **COMPLETADA** | `ETAPA1_INFORME.md` |
| Etapa 2 / 2B / 2C — Harness CDP + E2E T2.1–T2.4 + Licencias | **COMPLETADA** | `ETAPA2_INFORME.md`, `ETAPA2B_INFORME.md`, `ETAPA2C_INFORME.md` |
| Etapa 3A — Audio robusto (remuestreo 16 kHz) | **COMPLETADA** | `ETAPA3A_INFORME.md` |
| Etapa 3B — Moonshine 100% offline + WER (`4.55%`) | **COMPLETADA** | `ETAPA3B_INFORME.md`, `ETAPA4_5_INFORME.md` |
| Etapa 3C — `tabCapture` real con gesto humano | **COMPLETADA (`PASS`)** | `tools/e2e/results/headed-tabcapture-latest.json` |
| Etapa 4 — Traducción local EN→ES (Bergamot `v0.4.5` + `v2.1`) | **COMPLETADA** | `ETAPA4_5_INFORME.md` |
| Etapa 5 — Integración completa + E2E offline MV3 | **COMPLETADA** | `ETAPA4_5_INFORME.md` |
| Etapa 6 — Estabilidad, seguridad, paquete `dist/` y guía de uso | **COMPLETADA** | `ETAPA6_INFORME.md`, `GUIA_INSTALACION_USO.md` |
| Etapa 7 (AB-09) — Mini-historial overlay/popup + validación prolongada 30+ min | **COMPLETADA (uso real 30+ min confirmado por usuario)** | `ETAPA7_INFORME.md` |

## 3. Intervención humana pendiente

- Ejecutar en PowerShell `node tools/e2e/run-prolonged-validation.mjs --minutes=30` (o `--minutes=60`) sobre un video/audio real en inglés para recopilar evidencia real de uso prolongado (`tools/e2e/results/prolonged-validation-latest.json`).
