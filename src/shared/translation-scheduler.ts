// Scheduler de traducción mínimo PoC-1F.3 (aislado, sin Chrome, sin I/O).
//
// Pipeline: SttEvent v1 -> accept() -> TranslationEngine.translate() ->
// regla maxApplied/frozen/STOP -> TranslationEvent v1 vía emit().
// Sin estado global, sin timers, sin dependencias. Testeable con promesas
// manuales. Política validada en replay PoC-1F.1; contrato en messages.ts.
import {
  TR_CONTRACT_VERSION,
  validateSttEvent,
  validateTranslationEvent,
  type SttEvent,
  type TranslationEvent,
  type TranslationStatus,
} from "./messages.js";

export interface TranslationRequest {
  sessionId: string;
  sourceId: string;
  sourceSeq: number;
  sourceText: string;
  targetLanguage: string;
}

export interface TranslationSuccess {
  translatedText: string;
}

export interface TranslationEngine {
  translate(req: TranslationRequest): Promise<TranslationSuccess>;
}

export interface SchedulerMetrics {
  accepted: number;
  translationRequests: number;
  applied: number;
  stale: number;
  duplicate: number;
  superseded: number;
  postStop: number;
  postStopApplied: number;
  errors: number;
  appliedUpdated: number;
  appliedCompleted: number;
  failedCompleted: number;
  duplicateFinals: number;
  missingFinals: number;
  // G4-P2/iter8: eventos descartados por fuente congelada (tras aplicar su
  // final). Materializa la garantía FROZEN documentada (ver cabecera).
  frozen: number;
}

interface SourceState {
  lastText: string | null;
  maxAppliedSeq: number;
  frozen: boolean;
  stopped: boolean;
  appliedFinal: boolean;
  completedRequested: boolean;
  pending: Set<number>;
}

export interface TranslationScheduler {
  accept(ev: SttEvent): void;
  stopSession(sessionId: string): void;
  getMetrics(): SchedulerMetrics;
}

export function createTranslationScheduler(
  targetLanguage: string,
  engine: TranslationEngine,
  emit: (ev: TranslationEvent) => void,
): TranslationScheduler {
  const sources = new Map<string, SourceState>();
  const stoppedSessions = new Set<string>();
  const m: SchedulerMetrics = {
    accepted: 0, translationRequests: 0, applied: 0, stale: 0,
    duplicate: 0, superseded: 0, postStop: 0, postStopApplied: 0,
    errors: 0, appliedUpdated: 0, appliedCompleted: 0, failedCompleted: 0,
    duplicateFinals: 0, missingFinals: 0, frozen: 0,
  };
  const keyOf = (sessionId: string, sourceId: string): string => sessionId + "|" + sourceId;
  const stateOf = (sessionId: string, sourceId: string): SourceState => {
    const k = keyOf(sessionId, sourceId);
    let st = sources.get(k);
    if (!st) {
      st = {
        lastText: null, maxAppliedSeq: 0, frozen: false, stopped: false,
        appliedFinal: false, completedRequested: false, pending: new Set<number>(),
      };
      sources.set(k, st);
    }
    return st;
  };
  function publish(ev: TranslationEvent): void {
    const v = validateTranslationEvent(ev);
    if (!v.ok) return; // contrato roto interno: nunca emitir inválido
    emit(v.event);
  }
  function accept(ev: SttEvent): void {
    if (!ev || typeof ev !== "object") return;
    if (validateSttEvent(ev).ok !== true) return;
    if (stoppedSessions.has(ev.sessionId)) return;
    const st = stateOf(ev.sessionId, ev.id);
    if (st.stopped) return;
    // FROZEN: tras aplicar el final de una fuente, todo evento no-final
    // posterior se descarta y se contabiliza (la máquina documentada
    // --completed--> FROZEN). Los `completed` duplicados se siguen admitiendo
    // para contabilizarse como duplicateFinals (finales duplicados).
    if (st.frozen && ev.kind !== "completed") {
      m.frozen++;
      return;
    }
    if (ev.kind === "started") return;
    if (ev.kind === "updated" && st.lastText !== null && ev.text === st.lastText) {
      m.duplicate++;
      return;
    }
    st.lastText = ev.text;
    if (ev.kind === "completed") st.completedRequested = true;
    // Supersede: solicitudes anteriores aún pendientes para la misma fuente
    // (se marcaron al emitirse; su suerte la decide maxApplied al completar).
    m.superseded += st.pending.size;
    st.pending.clear();
    st.pending.add(ev.seq);
    m.accepted++;
    m.translationRequests++;
    const req: TranslationRequest = {
      sessionId: ev.sessionId, sourceId: ev.id, sourceSeq: ev.seq,
      sourceText: ev.text, targetLanguage,
    };
    engine.translate(req).then(
      (res) => onSuccess(ev, res.translatedText),
      (err) => onError(ev, err),
    );
  }

  function onSuccess(src: SttEvent, translatedText: string): void {
    const st = stateOf(src.sessionId, src.id);
    st.pending.delete(src.seq);
    if (stoppedSessions.has(src.sessionId) || st.stopped) {
      m.postStop++;
      return;
    }
    // FROZEN: una resolución no-final que llega (o quedó en vuelo) tras el
    // final ya aplicado no se pinta; se descarta y cuenta.
    if (st.frozen && src.kind !== "completed") {
      m.frozen++;
      return;
    }
    if (src.seq < st.maxAppliedSeq) {
      m.stale++;
      return;
    }
    const status: TranslationStatus = src.kind === "completed" ? "completed" : "updated";
    if (status === "completed") {
      if (st.appliedFinal) {
        m.duplicateFinals++;
        return;
      }
      st.appliedFinal = true;
      st.frozen = true;
      m.appliedCompleted++;
    } else {
      m.appliedUpdated++;
    }
    m.applied++;
    st.maxAppliedSeq = src.seq;
    publish({
      version: TR_CONTRACT_VERSION, type: "translation-event",
      sessionId: src.sessionId, sourceSeq: src.seq, sourceId: src.id,
      sourceText: src.text, targetLanguage, translatedText, status,
    });
  }

  function onError(src: SttEvent, err: unknown): void {
    const st = stateOf(src.sessionId, src.id);
    st.pending.delete(src.seq);
    if (stoppedSessions.has(src.sessionId) || st.stopped) {
      m.postStop++;
      return;
    }
    // Anti-stale también para errores: una petición antigua que rechaza
    // DESPUÉS de que otra más nueva se aplicó no debe emitir status "error"
    // (el consumidor apagaría el último texto bueno / mostraría un fallo
    // obsoleto). Mismas puertas que onSuccess.
    if (st.frozen && src.kind !== "completed") {
      m.frozen++;
      return;
    }
    if (src.seq < st.maxAppliedSeq) {
      m.stale++;
      return;
    }
    m.errors++;
    if (src.kind === "completed") m.failedCompleted++;
    publish({
      version: TR_CONTRACT_VERSION, type: "translation-event",
      sessionId: src.sessionId, sourceSeq: src.seq, sourceId: src.id,
      sourceText: src.text, targetLanguage, translatedText: "",
      status: "error", error: String((err as Error)?.message ?? err ?? "unknown"),
    });
  }

  function stopSession(sessionId: string): void {
    stoppedSessions.add(sessionId);
    for (const [k, st] of sources) {
      if (k.startsWith(sessionId + "|")) st.stopped = true;
    }
  }

  function getMetrics(): SchedulerMetrics {
    let missing = 0;
    for (const st of sources.values()) {
      if (st.completedRequested && st.pending.size === 0 && !st.appliedFinal) missing++;
    }
    return { ...m, missingFinals: missing };
  }

  return { accept, stopSession, getMetrics };
}
