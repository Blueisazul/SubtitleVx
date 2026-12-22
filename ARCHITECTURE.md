# ARCHITECTURE

## Estado actual observado

Manifest MV3: `src/manifest.json`; SW de coordinación: `src/service-worker.ts`; offscreen con pipeline integrado: `src/moonshine-e2e-offscreen.ts`; PCM: `src/audio/pcm16.ts` y `pcm-decode.ts`; scheduler: `src/shared/translation-scheduler.ts`; adapter MT: `src/translation/chrome-translator-engine.ts`; overlay: `src/surface/surface-content.ts`; UI: `src/popup.ts` y `prepare.ts`.

```mermaid
flowchart LR
 Popup --> SW[Service Worker]
 SW --> Off[Offscreen document]
 Off --> Capture[tabCapture stream]
 Capture --> Worklet[AudioWorklet / PCM]
 Worklet --> ASR[Moonshine WASM]
 ASR --> Scheduler[Translation scheduler]
 Scheduler --> MT[Chrome Translator adapter]
 MT --> Scheduler
 Scheduler --> SW
 SW --> Overlay[Content script overlay]
```

## Límites objetivo

- Service Worker: permisos, lifecycle, session epoch y mensajería; nada de inferencia ni buffers largos.
- Offscreen: captura de stream y Web Audio; teardown determinista.
- AudioWorklet: downmix/resample/framing bounded y contadores de overflow; callback corto.
- Dedicated workers: adapters ASR/VAD/MT, estabilización y segmentación.
- Content scripts: adapter DOM opt-in y overlay Shadow DOM; nunca modelos/audio persistente.
- Config/storage: preferencias solamente; sesión limpia al STOP.

## Contrato propuesto

`{v,type,sessionId,epoch,requestId,seq,source,payload}` con validación por tipo, tamaño y destino. Respuestas aceptables solo para sesión/epoch/seq vigentes. START/STOP serializados; STOP invalida epoch sincrónicamente, cancela jobs, cierra workers y tracks, y ACK tras limpieza. Parciales latest-wins; finales inmutables. Audio con cola acotada y backpressure.

## Riesgos heredados que requieren trabajo

`moonshine-e2e-offscreen.ts` combina captura, ASR, MT, métricas y lifecycle. Chrome Translator ata MT a disponibilidad de navegador. El producto debe formalizar interfaces `ASREngine` y `TranslationEngine`, y pruebas contractuales para adapters. No se afirma que esta propuesta ya esté implementada.

## Manifiesto Chrome (2026-12-19)

Validación estática de `src/manifest.json`: existe, Manifest V3, service worker `service-worker.js`, sin content scripts estáticos. El overlay se inyecta bajo demanda mediante `chrome.scripting.executeScript` desde `src/service-worker.ts`; `tabCapture.getMediaStreamId` inicia la captura; `chrome.offscreen.createDocument` crea `moonshine-e2e-offscreen.html`. Permisos observados y justificación:

| Permiso | Uso comprobado |
|---|---|
| `tabCapture` | `getMediaStreamId` sobre tabId que el usuario selecciona desde la UI |
| `offscreen` | crear/cerrar documento fuera del ciclo corto del SW para MediaStream/Web Audio |
| `activeTab` | acceso temporal a pestaña para montaje de overlay tras acción del usuario |
| `scripting` | inyección explícita de `surface/surface-content.js` y bootstrap/configuración en tab |

No se observaron host permissions ni permisos extra. No se modificó el manifest. La CSP `script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'` permite WASM local sin `unsafe-eval` ni origen remoto. Esta es inspección estática; no equivale a validación del validador de Chrome ni prueba de instalación. La justificación de `activeTab` debe revisarse si el flujo de popup cambia o la inyección no requiere acceso adicional.
# PROJECT_MANIFESTO creado en raíz de SubtitleVx-dev. Es la referencia superior de producto y enlaza esta arquitectura sin duplicarla. Validación Manifest MV3/permiso/CSP quedó registrada abajo.
