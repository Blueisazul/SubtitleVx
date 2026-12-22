// SubtitleVx — máquina de estados de la UX de traducción (pura).
//
// Sin Chrome, sin I/O, sin import/export: namespace clásico cargable vía
// <script src> por el popup (mismo patrón que SvxAudio) y testeable de forma
// aislada (scripts/translation-ux-test.mjs). Traduce el par
// (active, availability, fallos) al vocabulario de usuario y decide si el
// subtítulo FUENTE debe permanecer visible cuando la traducción no está activa.
// No descarga nada, no toca la Chrome Translator API: solo deriva estado.
namespace SvxTrUx {
  // Conjunto cerrado de estados de disponibilidad. `unknown` agrupa cualquier
  // valor no reconocido o ausente: nunca se afirma "no disponible" ni "activa"
  // a partir de un estado desconocido.
  export type Availability =
    | "available" | "downloadable" | "downloading" | "unavailable" | "unknown";

  // Estado de UX mostrado al usuario.
  export type Status = "active" | "downloadable" | "unavailable" | "error" | "unknown";

  export function normalizeAvailability(raw: unknown): Availability {
    if (raw === "available") return "available";
    if (raw === "downloadable") return "downloadable";
    if (raw === "downloading") return "downloading";
    if (raw === "unavailable") return "unavailable";
    return "unknown";
  }

  export interface Input {
    // `null` = sin medición todavía (no es false).
    active: boolean | null;
    // `null` = disponibilidad aún no sondeada.
    availability: Availability | null;
    // Fallo terminal de init (p. ej. e2e-error de stage "tr-init").
    initFailed: boolean;
    // Último evento de la sesión vigente con status "error" (sin latch:
    // un éxito posterior lo apaga solo).
    errorSeen: boolean;
  }

  // Máquina de estados (determinista, sin latch, sin efectos):
  //   · error gana (init fallido o último evento con error);
  //   · active=true -> active (está traduciendo);
  //   · active=false + availability conocida -> downloadable | unavailable;
  //   · cualquier otra combinación (sin dato, o active=false con availability
  //     "available": transitorio) -> unknown.
  // "downloadable" NO es "no disponible": es traducible si el componente de
  // idioma se habilita; se muestra distinto y NUNCA como activa. No provoca
  // ninguna descarga por sí mismo.
  export function deriveStatus(i: Input): Status {
    if (i.initFailed) return "error";
    if (i.errorSeen) return "error";
    if (i.active === true) return "active";
    if (i.active === false) {
      if (i.availability === "downloadable" || i.availability === "downloading") return "downloadable";
      if (i.availability === "unavailable") return "unavailable";
    }
    return "unknown";
  }

  // Etiqueta de usuario (nunca expone nombres internos de la API).
  export function label(status: Status): string {
    switch (status) {
      case "active": return "activa";
      case "downloadable": return "descargable";
      case "unavailable": return "no disponible";
      case "error": return "error";
      default: return "—";
    }
  }

  // El subtítulo FUENTE (texto STT) debe permanecer visible salvo cuando la
  // traducción está activa: en frío/degradado el usuario sigue viendo el texto
  // reconocido en vez de una superficie vacía.
  export function sourceFallbackVisible(status: Status): boolean {
    return status !== "active";
  }

  // El usuario puede re-comprobar (lectura de availability, SIN descargar)
  // cuando el estado es incierto o degradado; nunca mientras traduce con Ǹxito.
  export function canRecheck(status: Status): boolean {
    return status === "downloadable" || status === "unavailable" ||
      status === "error" || status === "unknown";
  }

  // Gate completo de la acción: además del estado, exige una sesión viva con
  // identificador (evita el botón visible pero inerte durante START) y una sola
  // comprobación en vuelo (evita carreras de doble clic).
  export function canRecheckNow(activeSession: boolean, status: Status, inFlight: boolean): boolean {
    return activeSession && !inFlight && canRecheck(status);
  }

  export interface RecheckOutcome {
    ok: boolean;
    active: boolean;
    availability: Availability | null;
    // Motivo opcional del fallo (p. ej. tr-recheck-busy o timeout).
    error?: string | null;
  }

  // Mensaje visible y accesible tras una re-comprobación. No interpreta
  // `downloadable` como fallo ni como éxito: informa de lo que sigue pasando.
  // Cadena no vacía siempre que hay un resultado que comunicar.
  export function recheckResultNote(o: RecheckOutcome): string {
    if (!o.ok) {
      return "no se pudo comprobar la traducción; se muestra el texto original";
    }
    if (o.active) return "traducción reactivada";
    switch (o.availability) {
      case "available": return "traducción disponible; se activará con el próximo texto";
      case "downloadable": return "sigue siendo descargable: el idioma aún no está habilitado";
      case "downloading": return "la descarga del idioma sigue en curso";
      case "unavailable": return "sigue sin estar disponible; se muestra el texto original";
      default: return "estado de traducción aún desconocido";
    }
  }

  // Aviso corto del estado para el usuario. Cadena vacía = sin aviso (activa).
  export function notice(status: Status): string {
    switch (status) {
      case "downloadable": return "traducción disponible si se habilita el idioma";
      case "unavailable": return "traducción no disponible; se muestra el texto original";
      case "error": return "error de traducción; se muestra el texto original";
      case "unknown": return "traducción aún sin comprobar";
      default: return "";
    }
  }

  // Gate de la acción explícita de preparación. Solo se ofrece cuando Chrome
  // reporta el par como descargable/descargando y no hay otra operación en
  // vuelo. Nunca convierte el estado en una descarga automática.
  export function canPrepare(status: Status, inFlight: boolean): boolean {
    return !inFlight && status === "downloadable";
  }

  // Etiqueta del botón de preparación. Cadena vacía = no aplica.
  export function prepareLabel(status: Status): string {
    return status === "downloadable" ? "Preparar traducción ES" : "";
  }

  // Progreso del monitor de Chrome. `loaded` es una fracción 0..1; un valor
  // ausente o no finito se comunica como descarga indeterminada, nunca como 0 %.
  export function prepareProgressLabel(loaded: unknown): string {
    if (typeof loaded !== "number" || !isFinite(loaded)) return "descargando…";
    const pct = Math.max(0, Math.min(100, Math.round(loaded * 100)));
    return "descargando… " + pct + "%";
  }

  // Mensaje accionable para los fallos documentados por Chrome/MDN. No expone
  // tokens internos ni afirma que el pack se haya descargado si falló.
  export function prepareErrorNote(err: unknown): string {
    const name = err && typeof err === "object" && "name" in err
      ? String((err as { name?: unknown }).name || "") : "";
    const message = typeof err === "string"
      ? err
      : String((err && typeof err === "object" && "message" in err)
        ? (err as { message?: unknown }).message || ""
        : err || "");
    const text = name + " " + message;
    if (/NotAllowedError/.test(text)) {
      return "El navegador requiere un clic para preparar la traducción.";
    }
    if (/NetworkError/.test(text)) {
      return "No hay conexión para descargar el idioma. Se muestra el texto original.";
    }
    if (/NotSupportedError/.test(text)) {
      return "Este idioma no está disponible en este Chrome.";
    }
    if (/timeout/i.test(text)) {
      return "La preparación tardó demasiado. Se muestra el texto original.";
    }
    return "No se pudo preparar la traducción. Se muestra el texto original.";
  }
}
