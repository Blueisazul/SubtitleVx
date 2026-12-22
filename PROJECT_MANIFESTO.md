# PROJECT_MANIFESTO — SubtitleVx

> **Referencia superior de producto.** Este documento define qué problema resuelve SubtitleVx, para quién y con qué principios. No describe la implementación vigente ni implica que las funciones futuras ya estén disponibles. Para arquitectura, planificación, decisiones, pruebas y estado actual, consultar los documentos enlazados al final.

## 1. Visión y propósito

SubtitleVx busca facilitar que una persona comprenda conversaciones habladas en otro idioma mientras ocurren. No es solo un conversor de palabras: debe conservar el sentido, la continuidad y el contexto suficiente para que los subtítulos ayuden a seguir una conversación real.

La experiencia debe equilibrar fidelidad, latencia, estabilidad visual y privacidad. La velocidad por sí sola no es éxito si el texto cambia constantemente o induce a error.

## 2. Problema

El contenido hablado en vídeos y reuniones puede ser inaccesible para quien no domina el idioma, tiene dificultades auditivas o necesita leer para seguir el diálogo. Los subtítulos existentes pueden faltar, llegar tarde, no estar disponibles en el idioma deseado o no traducir terminología y nombres correctamente.

El producto pretende añadir transcripción y traducción local cuando sea posible, aprovechando captions existentes fiables cuando estén disponibles y ofreciendo captura de audio como alternativa. La extensión debe indicar con honestidad qué fuente está usando y qué partes son provisionales.

## 3. Usuarios y escenarios

Usuarios principales: personas multilingües, estudiantes, espectadores de contenido educativo y participantes de reuniones que necesitan apoyo de comprensión. Escenarios iniciales: ver un vídeo en YouTube o seguir audio de una reunión en Google Meet/Microsoft Teams, con inicio y detención explícitos y selección de idiomas.

No se diseña como herramienta de traducción certificada ni para decisiones clínicas, jurídicas o de seguridad donde un error automático pueda causar daño.

## 4. Experiencia deseada

- Inicio consciente y visible; el usuario sabe cuándo se procesa audio.
- Subtítulos con texto fuente y traducción claramente diferenciados cuando resulte útil.
- Parciales discretos y estables que no salten ni reescriban frases ya confirmadas.
- Segmentos legibles y coherentes, presentación accesible y controles de idioma, posición y tamaño.
- Errores explicables y recuperables: permiso, captura, modelo no disponible, idioma no soportado o falta de recursos.
- El STOP detiene captura e inferencia, cancela trabajo pendiente y limpia recursos de sesión.
- La interfaz no bloquea reproducción ni la conversación.

## 5. Alcance funcional

### MVP esencial

1. Extensión Chrome MV3 con inicio/detención explícitos y ciclo de sesión recuperable.
2. Captura de audio de pestaña con flujo de procesamiento PCM controlado.
3. ASR local incremental para el conjunto inicial de idiomas aprobado.
4. Estabilización de hipótesis, segmentación legible y manejo de resultados tardíos.
5. Motor de traducción local intercambiable para pares aprobados; mostrar estado y errores sin fingir éxito.
6. Overlay accesible y controles esenciales de idioma/estilo.
7. Operación offline después de preparar recursos compatibles, sin servicio comercial requerido.

### Futuro, sujeto a evaluación

- Adaptadores DOM de captions para plataformas, glosarios de usuario y vocabulario especializado.
- Más idiomas, detección de idioma, diarización evaluada y ajustes de latencia/calidad.
- Gestión verificable de modelos, opciones de privacidad y perfiles de rendimiento.
- Soporte de navegadores adicionales si las APIs y políticas lo permiten.

## 6. Privacidad y procesamiento local

El procesamiento principal debe ocurrir en el dispositivo. Audio y transcripciones no se envían a terceros ni se guardan de forma persistente por defecto. Las preferencias pueden almacenarse localmente. Diagnósticos predeterminados deben ser agregados y no contener audio, texto ni identificadores de conversación.

Captura de pestaña requiere acción clara. Captura de micrófono, si algún día se ofrece, será separada, opt-in y con explicación del alcance. STOP debe cancelar operaciones, detener tracks y borrar buffers temporales.

## 7. Independencia comercial

El funcionamiento esencial no dependerá de APIs comerciales, suscripciones, claves, cobro por uso, servidores remotos ni infraestructura de un proveedor. El usuario podrá usar recursos locales ya instalados/preparados sin conexión después de su provisión. Toda función que no cumpla este principio queda fuera del flujo principal y requiere una decisión de producto explícita.

## 8. Código abierto y licencias

Se prioriza software libre/OSS mantenido, pero cada componente se evalúa por su licencia concreta, seguridad, compatibilidad y adecuación técnica. Licencia del motor, licencia de pesos, datasets, tokenizer, cuantización y código auxiliar son elementos distintos. Ningún modelo se distribuye antes de registrar procedencia, versión/hash, restricciones de uso y avisos requeridos.

La selección busca minimizar dependencia de proveedor, dependencias transitivas y código remoto. Las licencias y avisos vigentes se registran en [`THIRD_PARTY_LICENSES.md`](THIRD_PARTY_LICENSES.md).

## 9. Arquitectura modular

La arquitectura separa control MV3, captura, DSP, ASR, estabilización/transcripción, traducción, plataforma y presentación. El Service Worker coordina permisos, mensajes y ciclo de vida; Offscreen aloja captura y Web Audio; AudioWorklet realiza DSP acotado; Web Workers ejecutan inferencia/procesamiento pesado; content scripts leen captions opcionales y renderizan overlay.

ASR y traducción se consumen detrás de adapters intercambiables. Contratos versionados incluyen sesión, época, secuencia y cancelación. Resultados tardíos se descartan; parcial y final son estados distintos. No se añaden abstracciones sin una necesidad comprobable.

## 10. Calidad del resultado

La calidad se evalúa como una combinación de:

- **Precisión:** medir WER/CER y exactitud de nombres, cifras y terminología en conjuntos reproducibles autorizados.
- **Latencia:** medir primer parcial, primer texto estable y traducción final, indicando hardware/modelo/idioma.
- **Estabilidad:** limitar revisiones visuales, duplicados, saltos y texto que reaparece tras STOP.
- **Coherencia:** traducir segmentos y contexto suficiente; no fragmentar palabra por palabra si degrada el sentido.
- **Legibilidad:** longitud, contraste, ubicación, accesibilidad y ritmo de actualización.
- **Robustez:** sesiones prolongadas, memoria acotada, cierre de pestaña, suspensión/reinicio MV3 y recuperación de errores.

No se publican cifras sin resultados reproducibles. “Interpretación” no implica equivalencia con una persona intérprete: el MVP ofrece traducción automática; cualquier resumen/paráfrasis se rotulará y evaluará por separado.

## 11. Plataformas

YouTube, Google Meet y Microsoft Teams son objetivos distintos. Cuando captions nativos estén activos y su extracción sea fiable, un adapter de DOM puede evitar ASR. La captura de audio de pestaña es la alternativa común para contenido hablado, con limitaciones de mezcla de hablantes, calidad y latencia. Los adaptadores DOM son sensibles a cambios de interfaz y no se consideran universales.

No se afirmará compatibilidad completa por el mero hecho de que la extensión cargue en el sitio. Cada plataforma requiere pruebas en captions activados/desactivados, navegación y escenarios representativos. El estado comprobado se registra en `TEST_REPORT.md` y `PROJECT_STATUS.md`.

## 12. Criterios de aceptación

Una capacidad se considera aceptada solo si:

1. Su comportamiento está cubierto por pruebas reproducibles y criterios observables.
2. Las pruebas ejecutan aserciones reales; mocks se identifican como tales.
3. La ruta de navegador se valida en Chrome para funciones de captura, permisos, Offscreen y UI.
4. La inferencia real usa pesos y versiones identificados; calidad y latencia se miden con datos permitidos.
5. STOP, errores y resultados tardíos no dejan recursos ni texto activo.
6. Se demuestra que no hay egreso de audio/transcripción en la ruta principal.
7. Se documentan límites por idioma, hardware, licencia y plataforma.

Estados permitidos: probado en navegador, probado en entorno simulado, implementado sin probar, parcial, pendiente o bloqueado. Compilar no equivale a aceptar funcionalidad.

## 13. Fuera del MVP

- Servicios de voz/traducción remotos como requisito o vía silenciosa de fallback.
- Conversión de voz a voz, clonación de voz o síntesis obligatoria.
- Garantía de traducción humana, asesoramiento profesional o exactitud perfecta.
- Diarización/atribución de hablante no evaluada.
- Soporte universal de todos los idiomas, sitios y dispositivos.
- Grabación, historial persistente o sincronización de transcripciones por defecto.
- Modelos grandes/LLM locales hasta demostrar necesidad, licencia, viabilidad de dispositivo y mejora medible.

## 14. Objetivos a largo plazo

Ampliar idiomas y plataformas mediante adapters; permitir glosarios y modelos locales documentados; mejorar estabilidad contextual y accesibilidad; mantener funcionamiento offline y datos bajo control del usuario; reducir carga de memoria/CPU/GPU; y ofrecer releases reproducibles con pruebas de compatibilidad y licencias verificadas.

## Documentación relacionada

- [`ARCHITECTURE.md`](ARCHITECTURE.md) — cómo está construido y límites objetivo.
- [`ROADMAP.md`](ROADMAP.md) — hitos, estado de aceptación y trabajo pendiente.
- [`DECISIONS.md`](DECISIONS.md) — decisiones técnicas y razones.
- [`TEST_REPORT.md`](TEST_REPORT.md) — pruebas ejecutadas y evidencia.
- [`PROJECT_STATUS.md`](PROJECT_STATUS.md) — estado real del producto.
- [`KNOWN_ISSUES.md`](KNOWN_ISSUES.md) — bloqueos y limitaciones vigentes.
- [`THIRD_PARTY_LICENSES.md`](THIRD_PARTY_LICENSES.md) — software, modelos y licencias identificadas.
