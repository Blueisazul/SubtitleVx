// SubtitleVx-dev — Etapa 4 (preparación): Abstracción de motor de traducción
// 100% local/offline detrás de TranslationEngine (sin Chrome Translator API,
// sin APIs remotas, sin CDN).
//
// Soporta backends locales enchufables (p. ej. Bergamot WASM MPL-2.0 u
// OPUS-MT ONNX Apache-2.0 en Dedicated Worker), política fail-closed si faltan
// pesos locales, timeout acotado y cancelación single-flight (AbortController)
// de traducciones obsoletas en vuelo.
import type {
  TranslationEngine,
  TranslationRequest,
  TranslationSuccess,
} from "../shared/translation-scheduler.js";

export type LocalMtBackendKind = "bergamot-wasm" | "opus-mt-onnx";

export type LocalMtErrorCode =
  | "LOCAL_MT_MODEL_MISSING"
  | "LOCAL_MT_NOT_INITIALIZED"
  | "LOCAL_MT_ABORTED"
  | "LOCAL_MT_TIMEOUT"
  | "LOCAL_MT_TARGET_MISMATCH"
  | "LOCAL_MT_BACKEND_FAILED";

export class LocalMtError extends Error {
  readonly code: LocalMtErrorCode;

  constructor(code: LocalMtErrorCode, message: string) {
    super(message);
    this.name = "LocalMtError";
    this.code = code;
  }
}

export interface LocalMtTranslateOptions {
  sourceLanguage: string;
  targetLanguage: string;
  signal?: AbortSignal;
}

export interface LocalMtBackend {
  readonly kind: LocalMtBackendKind;
  isReady(): boolean;
  translate(text: string, opts: LocalMtTranslateOptions): Promise<string>;
  destroy(): void;
}

export interface LocalTranslationEngineOptions {
  sourceLanguage: string;
  targetLanguage: string;
  backend: LocalMtBackend;
  translateTimeoutMs?: number;
  abortPreviousInFlight?: boolean;
}

export interface LocalMtMetrics {
  requests: number;
  completed: number;
  aborted: number;
  timeouts: number;
  errors: number;
}

function raceWithTimeout<T>(
  promise: Promise<T>,
  ms: number | undefined,
  onTimeout: () => void,
): Promise<T> {
  if (typeof ms !== "number" || !(ms > 0)) return promise;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const gate = new Promise<never>((_, rej) => {
    timer = setTimeout(() => {
      onTimeout();
      rej(new LocalMtError("LOCAL_MT_TIMEOUT", `local-mt-timeout:${ms}ms`));
    }, ms);
  });
  return (Promise.race([promise, gate]) as Promise<T>).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export class LocalTranslationEngine implements TranslationEngine {
  readonly sourceLanguage: string;
  readonly targetLanguage: string;
  readonly backendKind: LocalMtBackendKind;

  private backend: LocalMtBackend | null;
  private readonly translateTimeoutMs: number | undefined;
  private readonly abortPreviousInFlight: boolean;
  // Cancelación single-flight por fuente (sessionId|sourceId): una revisión más
  // reciente de la MISMA línea cancela la anterior, pero nunca aborta el final
  // en vuelo de una línea distinta.
  private activeAbortBySource = new Map<string, AbortController>();
  private metrics: LocalMtMetrics = {
    requests: 0,
    completed: 0,
    aborted: 0,
    timeouts: 0,
    errors: 0,
  };

  constructor(opts: LocalTranslationEngineOptions) {
    if (!opts || !opts.backend) {
      throw new LocalMtError("LOCAL_MT_MODEL_MISSING", "Backend de traducción local ausente");
    }
    this.sourceLanguage = opts.sourceLanguage;
    this.targetLanguage = opts.targetLanguage;
    this.backendKind = opts.backend.kind;
    this.backend = opts.backend;
    this.translateTimeoutMs = opts.translateTimeoutMs;
    this.abortPreviousInFlight = opts.abortPreviousInFlight !== false;
  }

  get ready(): boolean {
    return this.backend !== null && this.backend.isReady();
  }

  getMetrics(): LocalMtMetrics {
    return { ...this.metrics };
  }

  async translate(req: TranslationRequest): Promise<TranslationSuccess> {
    if (!this.backend) {
      throw new LocalMtError("LOCAL_MT_NOT_INITIALIZED", "Motor local destruido o no inicializado");
    }
    if (!this.backend.isReady()) {
      throw new LocalMtError(
        "LOCAL_MT_MODEL_MISSING",
        `Pesos locales no disponibles para backend ${this.backendKind} (política offline, sin descarga)`,
      );
    }
    if (!req || typeof req.sourceText !== "string") {
      throw new LocalMtError("LOCAL_MT_BACKEND_FAILED", "sourceText inválido");
    }
    if (req.targetLanguage !== this.targetLanguage) {
      throw new LocalMtError(
        "LOCAL_MT_TARGET_MISMATCH",
        `targetLanguage esperado=${this.targetLanguage}, recibido=${String(req.targetLanguage)}`,
      );
    }

    const sourceKey = `${req.sessionId}|${req.sourceId}`;
    if (this.abortPreviousInFlight) {
      const prev = this.activeAbortBySource.get(sourceKey);
      if (prev) {
        this.metrics.aborted++;
        prev.abort();
        this.activeAbortBySource.delete(sourceKey);
      }
    }

    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    if (ctrl) this.activeAbortBySource.set(sourceKey, ctrl);
    this.metrics.requests++;

    try {
      const out = await raceWithTimeout(
        this.backend.translate(req.sourceText, {
          sourceLanguage: this.sourceLanguage,
          targetLanguage: this.targetLanguage,
          signal: ctrl ? ctrl.signal : undefined,
        }),
        this.translateTimeoutMs,
        () => {
          this.metrics.timeouts++;
          if (ctrl && !ctrl.signal.aborted) ctrl.abort();
        },
      );
      if (ctrl && ctrl.signal.aborted) {
        throw new LocalMtError("LOCAL_MT_ABORTED", "Traducción cancelada por solicitud más reciente");
      }
      this.metrics.completed++;
      return { translatedText: String(out) };
    } catch (e: any) {
      if (e instanceof LocalMtError && (e.code === "LOCAL_MT_ABORTED" || e.code === "LOCAL_MT_TIMEOUT")) {
        throw e;
      }
      if (ctrl && ctrl.signal.aborted) {
        throw new LocalMtError("LOCAL_MT_ABORTED", "Traducción abortada");
      }
      this.metrics.errors++;
      throw new LocalMtError("LOCAL_MT_BACKEND_FAILED", String((e && e.message) || e));
    } finally {
      if (ctrl && this.activeAbortBySource.get(sourceKey) === ctrl) {
        this.activeAbortBySource.delete(sourceKey);
      }
    }
  }

  destroy(): void {
    for (const ctrl of this.activeAbortBySource.values()) {
      try { ctrl.abort(); } catch { /* noop */ }
    }
    this.activeAbortBySource.clear();
    if (this.backend) {
      try { this.backend.destroy(); } catch { /* best-effort */ }
      this.backend = null;
    }
  }
}
