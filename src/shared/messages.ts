// Contratos de mensajes PoC-0. Solo tipos (sin runtime).
// Canales: popup <-> service-worker, service-worker <-> offscreen.
// Todo mensaje lleva `target` para filtrado.

import type { StatusSnapshot } from "./types.js";

export type PopupToSwMessage =
  | { target: "service-worker"; type: "start" }
  | { target: "service-worker"; type: "stop" }
  | { target: "service-worker"; type: "get-status" };

export type SwToPopupResponse =
  | { ok: true; status: StatusSnapshot }
  | { ok: false; status: StatusSnapshot; error: string };

export type SwToOffscreenMessage =
  | {
      target: "offscreen";
      type: "start-capture";
      streamId: string;
      tabId: number;
      wsUrl: string;
      timesliceMs: number;
      requestId: string;
    }
  | { target: "offscreen"; type: "stop-capture"; requestId: string };

export type OffscreenToSwMessage = {
  target: "service-worker";
  type: "offscreen-status" | "offscreen-error";
  status: StatusSnapshot;
};

// Contratos STT PoC-1E (tipos + validación runtime; ver abajo).
//
// Origen: el `rec()` del offscreen E2E (moonshine-e2e-offscreen.ts) genera
// `{tWallMs, audioMsFed, kind, id, text}` desde los 4 callbacks embind
// (started/updated/changed/completed) más un `kind:"error"` sintético.
// El contrato conserva esos 5 campos intactos y añade la envoltura de
// transporte (version/type/sessionId/seq/tSendMs). Los ficheros clásicos
// (service-worker/offscreen/popup, sin imports) no pueden importar este
// módulo: para ellos rige el patrón existente (tipos locales mínimos); la
// validación runtime vive en los bordes que sí son módulos ESM
// (offscreen-E2E productor, páginas de consumo/test).
export const STT_CONTRACT_VERSION = 1;
export const STT_TEXT_MAX_CHARS = 200;
export const STT_JSON_MAX_BYTES = 65536;

export type SttEventKind = "started" | "updated" | "changed" | "completed";

export interface SttEvent {
  version: typeof STT_CONTRACT_VERSION;
  type: "stt-event";
  sessionId: string;
  seq: number;
  tSendMs: number;
  tWallMs: number;
  audioMsFed: number;
  kind: SttEventKind;
  id: string;
  text: string;
}

export type SttSessionState = "STT" | "STOPPING" | "IDLE";

export interface SttSessionSnapshot {
  version: typeof STT_CONTRACT_VERSION;
  type: "stt-snapshot";
  sessionId: string;
  lastSeq: number;
  state: SttSessionState;
  tSendMs: number;
  lastError?: string;
}

export type SttChannelMessage = SttEvent | SttSessionSnapshot;

export interface SttValidationError {
  field: string;
  reason: string;
}

const STT_KINDS: ReadonlySet<string> = new Set(["started", "updated", "changed", "completed"]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function numOk(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0;
}

// Validación runtime mínima y explícita (sin librerías). Campos con límites
// heredados del `rec()` existente: text ≤ 200 chars; el JSON total queda muy
// por debajo del límite Chrome (64 MiB) y del tope propio de 64 KiB.
export function validateSttEvent(msg: unknown):
  | { ok: true; event: SttEvent }
  | { ok: false; errors: SttValidationError[] } {
  const errors: SttValidationError[] = [];
  if (!isRecord(msg)) return { ok: false, errors: [{ field: "", reason: "not-an-object" }] };
  if (msg.version !== STT_CONTRACT_VERSION) {
    errors.push({ field: "version", reason: "unknown-version:" + String(msg.version) });
  }
  if (msg.type !== "stt-event") errors.push({ field: "type", reason: "expected-stt-event" });
  if (typeof msg.sessionId !== "string" || msg.sessionId.length === 0) {
    errors.push({ field: "sessionId", reason: "missing-or-empty" });
  }
  if (typeof msg.seq !== "number" || !Number.isInteger(msg.seq) || (msg.seq as number) < 1) {
    errors.push({ field: "seq", reason: "must-be-integer>=1" });
  }
  if (!numOk(msg.tSendMs)) errors.push({ field: "tSendMs", reason: "must-be-finite>=0" });
  if (!numOk(msg.tWallMs)) errors.push({ field: "tWallMs", reason: "must-be-finite>=0" });
  if (!numOk(msg.audioMsFed)) errors.push({ field: "audioMsFed", reason: "must-be-finite>=0" });
  if (typeof msg.kind !== "string" || !STT_KINDS.has(msg.kind)) {
    errors.push({ field: "kind", reason: "invalid-kind:" + String(msg.kind) });
  }
  // `id` es string decimal opaco (> Number.MAX_SAFE_INTEGER): nunca Number.
  if (typeof msg.id !== "string") errors.push({ field: "id", reason: "must-be-string" });
  if (typeof msg.text !== "string") {
    errors.push({ field: "text", reason: "must-be-string" });
  } else if ((msg.text as string).length > STT_TEXT_MAX_CHARS) {
    errors.push({ field: "text", reason: "exceeds-200-chars" });
  }
  if (errors.length > 0) return { ok: false, errors };
  const ev = msg as unknown as SttEvent;
  try {
    if (JSON.stringify(ev).length > STT_JSON_MAX_BYTES) {
      return { ok: false, errors: [{ field: "", reason: "payload-too-large" }] };
    }
  } catch {
    return { ok: false, errors: [{ field: "", reason: "not-serializable" }] };
  }
  return { ok: true, event: ev };
}

export function validateSttSnapshot(msg: unknown):
  | { ok: true; snapshot: SttSessionSnapshot }
  | { ok: false; errors: SttValidationError[] } {
  const errors: SttValidationError[] = [];
  if (!isRecord(msg)) return { ok: false, errors: [{ field: "", reason: "not-an-object" }] };
  if (msg.version !== STT_CONTRACT_VERSION) {
    errors.push({ field: "version", reason: "unknown-version:" + String(msg.version) });
  }
  if (msg.type !== "stt-snapshot") errors.push({ field: "type", reason: "expected-stt-snapshot" });
  if (typeof msg.sessionId !== "string" || msg.sessionId.length === 0) {
    errors.push({ field: "sessionId", reason: "missing-or-empty" });
  }
  if (typeof msg.lastSeq !== "number" || !Number.isInteger(msg.lastSeq) || (msg.lastSeq as number) < 0) {
    errors.push({ field: "lastSeq", reason: "must-be-integer>=0" });
  }
  if (msg.state !== "STT" && msg.state !== "STOPPING" && msg.state !== "IDLE") {
    errors.push({ field: "state", reason: "invalid-state:" + String(msg.state) });
  }
  if (!numOk(msg.tSendMs)) errors.push({ field: "tSendMs", reason: "must-be-finite>=0" });
  if (typeof msg.lastError !== "undefined" && typeof msg.lastError !== "string") {
    errors.push({ field: "lastError", reason: "must-be-string-if-present" });
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, snapshot: msg as unknown as SttSessionSnapshot };
}

// Contrato de traducción PoC-1F.2 (tipos + validación runtime).
//
// Evento DERIVADO de SttEvent: el STT es inmutable como fuente; la
// traducción nunca modifica un SttEvent, solo lo referencia
// (sessionId/sourceSeq/sourceId/sourceText). Evidencia primaria: replay
// PoC-1F.1 (400 eventos reales, decisiones latest-wins + anti-stale).
//
// Clasificación interna del scheduler (NO es status público): APPLIED,
// STALE, DUPLICATE, SUPERSEDED, POST_STOP, ERROR. Máquina mínima soportada:
// ACTIVE --partial--> ACTIVE --newer-partial--> ACTIVE --completed--> FROZEN;
// STOP --> FROZEN SESSION (los tardíos se descartan y cuentan, no se
// aplican). Semántica de finalidad: un `completed` se intenta como final
// mientras la sesión esté activa; si termina tras STOP se descarta
// (post-stop); si el motor falla se registra `error` y NO se inventa un
// final; el retry acotado de finales queda abierto (deuda PoC-1F.1).
export const TR_CONTRACT_VERSION = 1;
// El texto traducido puede expandirse respecto al original (p. ej. EN→ES
// ~+15-25%): constante separada de STT_TEXT_MAX_CHARS con margen, muy por
// debajo del tope propio de 64 KiB y del límite Chrome (64 MiB).
export const TR_TEXT_MAX_CHARS = 512;

export type TranslationStatus = "updated" | "completed" | "error";

export interface TranslationEvent {
  version: typeof TR_CONTRACT_VERSION;
  type: "translation-event";
  sessionId: string;
  sourceSeq: number;
  sourceId: string;
  // Texto fuente COMPLETO usado para esta traducción (no delta/patch),
  // foto del SttEvent.text de origen (hereda su límite de 200).
  sourceText: string;
  targetLanguage: string;
  // Siempre string; "" con status "error" (forma estable para consumidores).
  translatedText: string;
  status: TranslationStatus;
  // Solo con status "error": causa libre, sin taxonomía en v1.
  error?: string;
}

const TR_STATUSES: ReadonlySet<string> = new Set(["updated", "completed", "error"]);

export function validateTranslationEvent(msg: unknown):
  | { ok: true; event: TranslationEvent }
  | { ok: false; errors: SttValidationError[] } {
  const errors: SttValidationError[] = [];
  if (!isRecord(msg)) return { ok: false, errors: [{ field: "", reason: "not-an-object" }] };
  if (msg.version !== TR_CONTRACT_VERSION) {
    errors.push({ field: "version", reason: "unknown-version:" + String(msg.version) });
  }
  if (msg.type !== "translation-event") errors.push({ field: "type", reason: "expected-translation-event" });
  if (typeof msg.sessionId !== "string" || msg.sessionId.length === 0) {
    errors.push({ field: "sessionId", reason: "missing-or-empty" });
  }
  if (typeof msg.sourceSeq !== "number" || !Number.isInteger(msg.sourceSeq) || (msg.sourceSeq as number) < 1) {
    errors.push({ field: "sourceSeq", reason: "must-be-integer>=1" });
  }
  // `sourceId` es el id STT opaco (string decimal > MAX_SAFE_INTEGER): nunca Number.
  if (typeof msg.sourceId !== "string" || (msg.sourceId as string).length === 0) {
    errors.push({ field: "sourceId", reason: "must-be-nonempty-string" });
  }
  if (typeof msg.sourceText !== "string") {
    errors.push({ field: "sourceText", reason: "must-be-string" });
  } else if ((msg.sourceText as string).length > STT_TEXT_MAX_CHARS) {
    errors.push({ field: "sourceText", reason: "exceeds-200-chars" });
  }
  if (typeof msg.targetLanguage !== "string" || (msg.targetLanguage as string).length === 0) {
    errors.push({ field: "targetLanguage", reason: "missing-or-empty" });
  }
  if (typeof msg.translatedText !== "string") {
    errors.push({ field: "translatedText", reason: "must-be-string" });
  } else if ((msg.translatedText as string).length > TR_TEXT_MAX_CHARS) {
    errors.push({ field: "translatedText", reason: "exceeds-512-chars" });
  }
  if (typeof msg.status !== "string" || !TR_STATUSES.has(msg.status)) {
    errors.push({ field: "status", reason: "invalid-status:" + String(msg.status) });
  }
  if (typeof msg.error !== "undefined" && typeof msg.error !== "string") {
    errors.push({ field: "error", reason: "must-be-string-if-present" });
  }
  if (errors.length > 0) return { ok: false, errors };
  const ev = msg as unknown as TranslationEvent;
  try {
    if (JSON.stringify(ev).length > STT_JSON_MAX_BYTES) {
      return { ok: false, errors: [{ field: "", reason: "payload-too-large" }] };
    }
  } catch {
    return { ok: false, errors: [{ field: "", reason: "not-serializable" }] };
  }
  return { ok: true, event: ev };
}
