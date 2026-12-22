// Adapter Chrome Translator API detrás del contrato TranslationEngine.
//
// PoC-1G.3a: microfase de integración. Este es el ÚNICO archivo de producto
// de la fase. Implementa `translate(request): Promise<TranslationSuccess>`
// (contrato definido en `src/shared/translation-scheduler.ts`) sobre la
// Chrome Translator API real (`Translator.availability/create/translate`).
//
// NO incluye: scheduler, latest-wins, STOP/destroy lifecycle policy, multi-
// sesión, Bergamot, Transformers.js, NLLB, TranslateGemma ni servicios cloud.
// El `destroy()` expuesto es solo liberación del objeto subyacente para
// fases posteriores; PoC-1G.3a NO lo ejercita (ni STOP ni recreate).
//
// Política de descarga (requisito de fase): si `availability()` devuelve
// `downloadable`/`downloading` (o cualquier estado distinto de `available`),
// `create()` RECHAZA con error `translator-download-required:*` en lugar de
// iniciar una descarga silenciosa. Si devuelve `unavailable`, rechaza con
// `translator-unavailable:*`. Solo `available` procede a `Translator.create`.
//
// Sin dependencias runtime: solo `import type` (borrado en compilación), sin
// fetch, sin eval/new Function, sin acceso a chrome.*. El host de la API se
// inyecta (por defecto `globalThis.Translator`) para poder validar el
// contrato en pruebas sin mocks en la corrida real MV3.
import type {
  TranslationEngine,
  TranslationRequest,
  TranslationSuccess,
} from "../shared/translation-scheduler.js";

// Subconjunto de la Chrome Translator API usado por el adapter.
export interface ChromeTranslatorInstance {
  translate(text: string): Promise<string>;
  destroy?: () => void;
}

export interface ChromeTranslatorCreateOptions {
  sourceLanguage: string;
  targetLanguage: string;
  monitor?: (m: unknown) => void;
}

export interface ChromeTranslatorHost {
  availability(opts: { sourceLanguage: string; targetLanguage: string }): Promise<string>;
  create(opts: ChromeTranslatorCreateOptions): Promise<ChromeTranslatorInstance>;
}

export interface ChromeTranslatorEngineOptions {
  sourceLanguage: string;
  targetLanguage: string;
  host?: ChromeTranslatorHost;
  // G4-P2: topes opcionales (ms) para desacoplar STT de Translator. Ausentes =
  // comportamiento histórico (sin cota, compatibilidad). El llamador de producto
  // (offscreen trInit) siempre los fija; los tests fijan valores reducidos.
  // Un timeout NO cancela la promesa nativa subyacente (la API no lo permite);
  // solo deja de esperarla. Ver gestión de tardías en el offscreen.
  availabilityTimeoutMs?: number;
  createTimeoutMs?: number;
  translateTimeoutMs?: number;
}

function defaultHost(): ChromeTranslatorHost {
  const t = (globalThis as unknown as { Translator?: ChromeTranslatorHost }).Translator;
  if (!t || typeof t.availability !== "function" || typeof t.create !== "function") {
    throw new Error("translator-surface-missing");
  }
  return t;
}

function nowMs(): number {
  return Date.now();
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

// G4-P2: carrera con tope one-shot. Al resolver/cancelar se limpia el timer
// (sin timers persistentes). Si la promesa nativa resuelve tarde, su resultado
// se descarta aquí pero la promesa original sigue viva para el llamador, que
// debe gestionar la instancia tardía (ver offscreen trInit).
function withTimeout<T>(p: Promise<T>, ms: number | undefined, label: string): Promise<T> {
  if (typeof ms !== "number" || !(ms > 0)) return p;
  let t: ReturnType<typeof setTimeout> | null = null;
  const gate = new Promise<never>((_, rej) => {
    t = setTimeout(() => rej(new Error(label + ":" + ms + "ms")), ms);
  });
  return (Promise.race([p, gate]) as Promise<T>).finally(() => {
    if (t) clearTimeout(t);
  });
}

export class ChromeTranslatorEngine implements TranslationEngine {
  readonly sourceLanguage: string;
  readonly targetLanguage: string;
  availability: string | null = null;
  availabilityMs: number | null = null;
  createMs: number | null = null;

  private readonly host: ChromeTranslatorHost;
  private translator: ChromeTranslatorInstance | null = null;
  private readonly translateTimeoutMs: number | undefined;

  private constructor(sourceLanguage: string, targetLanguage: string, host: ChromeTranslatorHost, translateTimeoutMs?: number) {
    this.sourceLanguage = sourceLanguage;
    this.targetLanguage = targetLanguage;
    this.host = host;
    this.translateTimeoutMs = translateTimeoutMs;
  }

  get initialized(): boolean {
    return this.translator !== null;
  }

  // Crea el translator real tras comprobar availability. Solo `available`
  // continúa; cualquier otro estado rechaza SIN descargar (ver cabecera).
  static async create(opts: ChromeTranslatorEngineOptions): Promise<ChromeTranslatorEngine> {
    if (!opts || typeof opts.sourceLanguage !== "string" || opts.sourceLanguage.length === 0) {
      throw new Error("translator-bad-sourceLanguage");
    }
    if (!opts || typeof opts.targetLanguage !== "string" || opts.targetLanguage.length === 0) {
      throw new Error("translator-bad-targetLanguage");
    }
    const host = opts.host ?? defaultHost();
    const engine = new ChromeTranslatorEngine(opts.sourceLanguage, opts.targetLanguage, host, opts.translateTimeoutMs);
    const t0 = nowMs();
    let av: string;
    try {
      av = await withTimeout(host.availability({
        sourceLanguage: opts.sourceLanguage,
        targetLanguage: opts.targetLanguage,
      }), opts.availabilityTimeoutMs, "translator-timeout:availability");
    } catch (e) {
      throw new Error("translator-availability-failed:" + String((e as Error)?.message ?? e));
    }
    engine.availability = String(av);
    engine.availabilityMs = round1(nowMs() - t0);
    if (engine.availability === "unavailable") {
      throw new Error(
        "translator-unavailable:" + opts.sourceLanguage + "->" + opts.targetLanguage,
      );
    }
    if (engine.availability !== "available") {
      // Incluye `downloadable`/`downloading`/desconocidos: no descargar.
      throw new Error(
        "translator-download-required:" + engine.availability + ":" +
          opts.sourceLanguage + "->" + opts.targetLanguage,
      );
    }
    const t1 = nowMs();
    // La promesa de create no es cancelable: si el timeout gana, la instancia
    // puede resolver más tarde. Se conserva la promesa original para destruir
    // esa instancia tardía (antes se perdía la referencia y el Translator
    // nativo quedaba vivo sin dueño).
    let createP: Promise<ChromeTranslatorInstance> | null = null;
    try {
      createP = host.create({
        sourceLanguage: opts.sourceLanguage,
        targetLanguage: opts.targetLanguage,
      });
      engine.translator = await withTimeout(createP, opts.createTimeoutMs, "translator-timeout:create");
    } catch (e) {
      if (createP) {
        void Promise.resolve(createP).then(
          (late) => {
            try { if (late && typeof late.destroy === "function") late.destroy(); } catch { /* best-effort */ }
          },
          () => { /* rechazo tardío: nada que liberar */ },
        );
      }
      throw new Error("translator-create-failed:" + String((e as Error)?.message ?? e));
    }
    engine.createMs = round1(nowMs() - t1);
    if (!engine.translator || typeof engine.translator.translate !== "function") {
      engine.translator = null;
      throw new Error("translator-create-failed:bad-instance");
    }
    return engine;
  }

  // Contrato TranslationEngine. Reutiliza el mismo translator subyacente en
  // llamadas consecutivas; no crea ni destruye nada por llamada.
  // G4-P2: la llamada subyacente queda acotada por translateTimeoutMs cuando se
  // fija. El timeout no cancela el translate nativo (sin soporte en la API);
  // el scheduler lo registra como error y sigue (latest-wins); una resolución
  // tardía tras STOP cae en postStop y se descarta.
  async translate(req: TranslationRequest): Promise<TranslationSuccess> {
    const t = this.translator;
    if (!t) throw new Error("engine-not-initialized");
    if (!req || typeof req !== "object") throw new Error("translator-bad-request:not-an-object");
    if (typeof req.sourceText !== "string") throw new Error("translator-bad-request:sourceText");
    if (req.targetLanguage !== this.targetLanguage) {
      throw new Error(
        "translator-target-mismatch:expected=" + this.targetLanguage +
          ":got=" + String(req.targetLanguage),
      );
    }
    const out = await withTimeout(
      t.translate(req.sourceText),
      this.translateTimeoutMs,
      "translator-timeout:translate",
    );
    return { translatedText: String(out) };
  }

  // Liberación del objeto subyacente. NO ejercitado en PoC-1G.3a.
  destroy(): void {
    try {
      if (this.translator && typeof this.translator.destroy === "function") {
        this.translator.destroy();
      }
    } catch {
      // Liberación best-effort: nunca lanza.
    }
    this.translator = null;
  }
}
