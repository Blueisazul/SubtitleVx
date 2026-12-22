# SubtitleVx — MVP de subtitulado local inglés → español (sesión fresca)

Proyecto experimental (rama `experiment/stt-whisper-poc`): captura el audio de
una pestaña de Chrome (MV3), lo transcribe localmente con Moonshine y traduce
los subtítulos al español con la Chrome Translator API. El procesamiento es
local en el navegador: no hay servicios cloud, telemetría ni envío de audio. La
primera ejecución puede descargar el modelo STT y Chrome puede aprovisionar el
pack de traducción según su política; después el flujo funciona offline con lo
ya cacheado.

**Superficies visibles**: el popup de la extensión (estado, fase, audio, STT,
traducción, fuente EN, subtítulo ES y error; con aviso accesible y acción
`Recomprobar traducción`) y la superposición de subtítulos sobre la pestaña
capturada (`src/surface/surface-content.ts`, inyectada por el coordinador en
cada sesión y retirada con STOP/destroy).

## Estado actual

Pipeline completo implementado y validado en laboratorio:

`START → captura de pestaña → PCM16 → Moonshine STT → TranslationScheduler → Chrome Translator → popup`

Cada ciclo START produce una sesión fresca e independiente (`sessionId`
generado por el coordinador); STOP detiene, recoge el resultado y destruye el
documento de sesión. Un documento superviviente sin sesión jamás se reutiliza
en silencio: el siguiente START lo recupera de forma acotada
(cerrar + verificar desaparición) o falla con un error accionable.

## Arquitectura implementada

* `src/popup.ts` / `popup.html` — lifecycle START/STOP, polling de estado cada
  1 s y presentación (Estado, Fase, Audio, STT, Traducción, Subtítulo ES, Error).
  Solo pinta datos de la sesión vigente.
* `src/prepare.ts` / `prepare.html` — preparación explícita del par EN→ES con
  gesto en pestaña de extensión. Es el único camino que puede iniciar la
  descarga del componente de idioma de Chrome; nunca ocurre en silencio.
* `src/service-worker.ts` — coordinador de sesión (una sola sesión activa,
  disciplina de documento fresco por sesión, recuperación acotada de huérfanos).
* `src/moonshine-e2e-offscreen.ts` — runtime de sesión: captura, PCM16 16 kHz,
  Moonshine streaming, scheduler y Translator. Un documento por sesión.
* `src/shared/translation-scheduler.ts` — latest-wins por fuente, descarte de
  obsoletos, post-STOP y FROZEN (tras el final de una fuente, los eventos no
  finales posteriores se descartan y cuentan); aislamiento entre sesiones, sin
  red ni temporizadores.
* `src/translation/chrome-translator-engine.ts` — adaptador sobre la Chrome
  Translator API real (par `en → es`). Solo procede si el modelo está
  `available`; nunca inicia descargas silenciosas.
* `src/shared/messages.ts` — contratos versionados `SttEvent v1` y
  `TranslationEvent v1` (`updated` / `completed` / `error`).
* `src/shared/translation-ux.ts` — máquina pura de estados de traducción y
  mensajes de usuario, compartida por popup, preparación y pruebas (sin API de
  Chrome).

## Flujo de captura y transcripción

1. Con una pestaña audible activa, pulsa START en el popup (gesto de usuario).
2. El coordinador crea la sesión y el documento captura el audio de la pestaña.
3. El modelo Moonshine TinyStreaming (inglés, ~45 MB, caché por perfil la
   primera vez) transcribe en streaming con parciales (`[updated]`) y líneas
   finales (`[completed]`).
4. STOP detiene la captura, cierra el modelo, publica el resultado de sesión y
   destruye el documento. El popup vuelve a IDLE limpio, sin restos.

## Traducción

Cada evento STT traducible alimenta al scheduler, que publica `TranslationEvent`
con el texto fuente completo y su traducción. La fila Traducción distingue
`activa`, `descargable`, `no disponible`, `error` y `—` (aún sin comprobar);
`Fuente EN` muestra el texto STT y `Subtítulo ES` solo texto traducido de la
sesión vigente (`[updated]` / `[completed]`).

* `descargable` significa que el pack existe pero el idioma aún no está
  habilitado en el perfil; NO es lo mismo que `no disponible`. La transcripción
  continúa sin traducir y se muestra la fuente EN.
* Si el modelo de traducción no existe en el perfil (`unavailable`), la fila
  indica `no disponible`; también es degradación prevista, no un fallo.
* `Recomprobar traducción` solo aparece con sesión viva, estado degradado y sin
  otra comprobación en vuelo. Lee `availability` (nunca descarga) y publica el
  resultado en un aviso `aria-live`; si el pack ya está disponible, reactiva el
  motor sin reiniciar la sesión.
* Un `updated` vacío no borra el subtítulo visible; un error de traducción
  conserva el último subtítulo válido y marca `error`, sin latch permanente
  (un éxito posterior recupera `activa`). Un evento de fuente posterior no borra
  la insignia de error.

## Superficie disponible

El popup (`Estado · Fase · Audio · STT · Traducción · Fuente EN · Subtítulo ES ·
Error`, más el aviso de traducción) y la superposición sobre la pestaña capturada
(texto traducido de la sesión vigente; antes de la primera traducción muestra la
fuente EN; con error de traducción conserva el último texto válido con insignia
atenuada). Al destruir la sesión la superposición se retira sin residuos.

## Limitaciones conocidas

* Solo inglés → español (STT fijo en inglés, destino fijo `es`).
* Sin diarización (sin separación de hablantes).
* La primera ejecución descarga el modelo STT (~45 MB) y el pack de traducción lo
  gestiona Chrome por perfil; sin red solo funciona lo ya aprovisionado en caché.
  Ningún audio sale del dispositivo hacia servicios de terceros.
* La traducción depende del modelo Translator del perfil de Chrome; en un
  perfil sin el paquete verás `descargable` (existe, falta habilitarlo) o
  `no disponible` (no existe). `Recomprobar traducción` solo relee el estado.
* Proyecto experimental en rama de experimento: sin releases, sin garantías.

## Requisitos de ejecución

* Chrome de escritorio con MV3 (desarrollado contra Chrome for Testing 153.x).
* Permisos MV3 y su uso real en el código:
  * `tabCapture` — captura el audio de la pestaña (gesto de usuario).
  * `offscreen` — documento de sesión que ejecuta captura/STT/TR fuera del SW.
  * `activeTab` — acceso a la pestaña activa al pulsar START; `chrome.tabs.query/get`
    y `sendMessage` no requieren el permiso `tabs` para los campos usados.
  * `scripting` — inyecta y retira la superficie de subtítulos
    (`src/surface/surface-content.ts`) en la pestaña capturada; no se usa para
    ejecutar código remoto (la CSP de MV3 y `wasm-unsafe-eval` solo cubren el WASM local).
  No se declaran más permisos. El artefacto de **producto** no declara
  `host_permissions` (privilegio mínimo): el flujo de producto no hace `fetch` a
  ningún host local. El modo `buffer` de **laboratorio** (muestra servida en
  `127.0.0.1`) requiere el build de laboratorio explícito `npm run build:lab`,
  que inyecta `host_permissions: ["http://127.0.0.1/*"]` solo para ese artefacto.
* Construcción y comprobación (desde un clon limpio):

```bash
npm ci            # instalación reproducible desde package-lock.json
npm run check     # tsc --noEmit
npm test          # 14 suites: PCM, stream-sched, scheduler TR, integración TR, UX TR, recheck TR, superficie, contratos, motor TR, sesión SW, dist/, release audit, variante manifest, pipeline CI (exit != 0 si alguna falla)
npm run build     # genera dist/ de PRODUCTO (sin host_permissions)
npm run verify    # manifiesto MV3 + runtime + sin fugas + privilegio mínimo (producto)
npm run ci        # pipeline local check -> test -> build -> verify (se detiene al primer fallo)
npm run build:lab # dist/ de LABORATORIO (inyecta host_permissions 127.0.0.1 para el modo buffer)
npm run audit:release -- --out ..\SubtitleVxLab\audit\iteraciones\iter25-cierre-2026-10-21\release-audit.json
                  # npm ci + check + test + ci + lab + producto + build --clean + postura
                  # JSON con gates PASS/FAIL/BLOCKED/NOT_RUN; exit 0 solo si TODO pasa;
                  # exit 3 = BLOCKED por decisión humana/T1/CI remota (no es un falso PASS)
```

* Cargar `dist/` como unpacked en `chrome://extensions` (Developer Mode).
* `dist/` es un artefacto local ignorado en git.

## Estructura

* `src/` — extensión MV3 (TypeScript fuente + `manifest.json` + HTML/CSS).
* `dist/` — salida compilada (artefacto local, ignorado en git).
* `scripts/build.mjs` — build mínimo (`tsc` + copia + validación de manifest); `--clean` borra `dist/` antes de compilar.
* `scripts/test.mjs` — comando único de pruebas; ejecuta todas las suites y falla si alguna lo hace.
* `scripts/translation-ux-test.mjs` — máquina pura de estados de traducción, gate de re-comprobación y mensajes de resultado.
* `scripts/surface-content-test.mjs` — regresión de la superficie (fuente EN, traducción, error persistente, aislamiento y teardown) con DOM falso.
* `scripts/release-audit.mjs` — audit de release: pipeline, laboratorio, build limpio vs incremental, postura, URLs, modelos y avisos.
* `scripts/tr-sched-test.mjs` — regresión del scheduler de traducción (latest-wins, STOP, FROZEN, aislamiento).
* `scripts/tr-integration-test.mjs` — integración scheduler + adaptador Translator reales (fallo/timeout/STOP/aislamiento).
* `scripts/messages-test.mjs` — regresión de los contratos `SttEvent`/`SttSnapshot`/`TranslationEvent`.
* `scripts/tr-engine-test.mjs` — regresión del adaptador Chrome Translator (availability/timeout/destroy, sin Chrome).
* `scripts/sw-session-test.mjs` — integración del coordinador de sesión del service worker (START concurrente, huérfanos, destroy).
* `scripts/verify-dist.mjs` — verifica el artefacto `dist/` (MV3, runtime, scripts clásicos, sin fugas).
* `scripts/ci.mjs` — pipeline local equivalente a CI (`npm run ci`).
* `.github/workflows/ci.yml` — CI (Node 22): `npm ci` + `npm run ci` + build limpio.
* `docs/reports/` — reportes históricos de fases (era PoC-0/PoC-1B; solo lectura).
* `forensics/` — notas y capturas históricas de laboratorio (solo lectura).
* `server/echo_server.py` — **en desuso**: servidor WebSocket Echo de la fase
  PoC-0; ningún runtime actual lo utiliza (se conserva sin cambios).

## Validación

El laboratorio asociado conserva la evidencia por fase (lifecycle, popup,
traducción E2E, aislamiento entre sesiones, recuperación de huérfanos):
ciclos START → captura → STOP → destroy verificados con sesiones disjuntas,
sin contaminación entre sesiones y limpieza total tras STOP.

## Estado v1 candidata (inglés → español, local-first)

Candidata técnica, pendiente de validación gestual final y revisión humana.
No es una versión publicada ni validada de extremo a extremo.

* **Alcance:** solo inglés → español. STT fijo en inglés (`language: "en"`);
  japonés/coreano, diarización y WebGPU quedan fuera de v1.
* **Instalación:** Chrome de escritorio con MV3 + `npm run check`, `npm run build`
  y `npm test` en verde; cargar `dist/` como unpacked en `chrome://extensions`
  (Developer Mode). Versión en manifiesto, `package.json` y raíz del lock:
  `1.0.0` (el manifiesto de Chrome exige versión numérica; el estado candidata
  vive en estas notas y en el informe de release, no en la versión).
* **Provisioning:** la primera ejecución descarga el modelo STT (~45 MB, caché por
  perfil `moonshine-models-v1`); el pack de traducción lo gestiona Chrome por
  perfil (procedimiento D-9 con gesto si `availability` es `downloadable`).
* **Offline:** STT offline SÍ una vez aprovisionado (demostrado en laboratorio);
  traducción offline NO garantizada — depende del componente Translator del
  perfil. No confundir ambos resultados.
* **Sin traducción activa:** la transcripción continúa y se muestra `Fuente EN`;
  la fila Traducción distingue `descargable` (falta habilitar el idioma),
  `no disponible` (no existe el pack) o `error` (fallo real).
* **Métricas históricas (laboratorio, no re-ejecutadas aquí):** WER first-pass
  S1 EN-limpio ≈ 0,049 (solo-EN ≈ 0,196); TTFR-técnico caliente mediana ≈ 749 ms;
  incremento RSS ≈ +395 MB; soak 10 min sin deriva (`maxBacklogMs 0`).
  Ver `../SubtitleVxLab/evidence/` (serie G) para procedencia exacta.
* **Limitaciones:** captura exige gesto humano (`activeTab`); sin garantías sobre
  persistencia del pack TR entre sesiones; telemetría: ninguna en el producto.
* **Licencias:** código propio bajo MIT (ver `LICENSE`); avisos de terceros en
  `THIRD-PARTY-NOTICES.md`. Nada de este README concede derechos sobre los
  packs de traducción de Chrome.
