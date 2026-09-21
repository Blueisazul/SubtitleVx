# SubtitleVx — PoC-0

Proof of Concept mínimo: captura de audio de pestaña Chrome (MV3) + loopback audible + WebSocket a localhost Echo.

Fuera de alcance: STT, traducción, cloud, diarización, overlay de subtítulos.

## Estructura

- `src/` — extensión MV3 (TypeScript fuente + `manifest.json` + HTML/CSS)
- `dist/` — salida compilada (artefacto local para `chrome://extensions` → Load unpacked, ignorado en git)
- `server/echo_server.py` — servidor WebSocket Echo local (solo métricas, no almacena audio)
- `scripts/build.mjs` — build mínimo (`tsc` + copia + validación manifest)
- `docs/reports/FASE-1-POC-0.md` — reporte obligatorio de la fase

## Uso rápido

```bash
npm install
npm run check
npm run build
```

Cargar `dist/` como unpacked en `chrome://extensions` (Developer Mode activado manualmente).

```bash
python -m venv .venv
.venv/Scripts/activate
pip install -r server/requirements.txt
python server/echo_server.py
```

Protocolo WebSocket: provisional. Extensión envía chunks binarios (`audio/webm;codecs=opus`);
servidor responde `{"type":"ack","bytes":N}`. Sin `partial/final/translation`.
