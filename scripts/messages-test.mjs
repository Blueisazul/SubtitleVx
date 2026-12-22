// SubtitleVx — test de regresión de los contratos de mensajes
// (Node 22, sin deps, sin Chrome). Compila src/shared/messages.ts a CJS
// temporal y ejercita las funciones reales de validación en los bordes
// (offscreen productor, páginas de consumo). Verifica resultado observable,
// no la implementación.
//
// Cubre: validos/invalidos, versión desconocida, campos ausentes, kind/state/
// status inválidos, seq/lastSeq/sourceSeq no enteros/negativos/NaN/Infinity,
// text >200, translatedText >512, tipos incorrectos, payloads no serializables
// o demasiado grandes, propiedades inesperadas y límites exactos.
// Uso: node scripts/messages-test.mjs (exit != 0 si falla).
import { execSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TMP = mkdtempSync(join(tmpdir(), "messages-test-"));
execSync(
  `npx tsc src/shared/messages.ts --outDir "${TMP}" --module commonjs --target es2020 --skipLibCheck`,
  { cwd: ROOT, stdio: "inherit" },
);
const M = await import(pathToFileURL(join(TMP, "messages.js")).href);
const { validateSttEvent, validateSttSnapshot, validateTranslationEvent, STT_TEXT_MAX_CHARS, TR_TEXT_MAX_CHARS } = M;

let t = 0;
const check = (cond, msg) => { t++; assert.ok(cond, msg); console.log("ok " + t + " - " + msg); };
const errFields = (r) => (r.ok ? [] : r.errors.map((e) => e.field));
const hasField = (r, f) => errFields(r).includes(f);

// Fixtures válidos (mínimos y bien formados).
function sttEvent(over = {}) {
  return {
    version: 1, type: "stt-event", sessionId: "s1", seq: 1, tSendMs: 1,
    tWallMs: 1, audioMsFed: 1, kind: "updated", id: "12345678901234567890123", text: "hello",
    ...over,
  };
}
function sttSnapshot(over = {}) {
  return { version: 1, type: "stt-snapshot", sessionId: "s1", lastSeq: 0, state: "IDLE", tSendMs: 1, ...over };
}
function trEvent(over = {}) {
  return {
    version: 1, type: "translation-event", sessionId: "s1", sourceSeq: 1,
    sourceId: "12345678901234567890123", sourceText: "hello", targetLanguage: "es",
    translatedText: "hola", status: "updated", ...over,
  };
}

// --- validateSttEvent ---
check(validateSttEvent(sttEvent()).ok === true, "SttEvent válido -> ok");
check(validateSttEvent(null).ok === false && validateSttEvent(null).errors[0].reason === "not-an-object", "SttEvent null -> not-an-object");
check(validateSttEvent("x").ok === false && validateSttEvent("x").errors[0].reason === "not-an-object", "SttEvent string -> not-an-object");
check(hasField(validateSttEvent(sttEvent({ version: 2 })), "version"), "SttEvent version desconocida -> error de version");
check(hasField(validateSttEvent(sttEvent({ type: "otra" })), "type"), "SttEvent type erróneo -> error de type");
check(hasField(validateSttEvent(sttEvent({ sessionId: "" })), "sessionId"), "SttEvent sessionId vacío -> error");
for (const bad of [0, -1, 1.5, NaN, Infinity, "1", null]) {
  check(hasField(validateSttEvent(sttEvent({ seq: bad })), "seq"), "SttEvent seq inválido (" + String(bad) + ") -> error");
}
check(validateSttEvent(sttEvent({ seq: 1 })).ok === true, "SttEvent seq=1 (límite inferior) -> ok");
for (const f of ["tSendMs", "tWallMs", "audioMsFed"]) {
  check(hasField(validateSttEvent(sttEvent({ [f]: -1 })), f), "SttEvent " + f + " negativo -> error");
  check(hasField(validateSttEvent(sttEvent({ [f]: NaN })), f), "SttEvent " + f + " NaN -> error");
  check(hasField(validateSttEvent(sttEvent({ [f]: Infinity })), f), "SttEvent " + f + " Infinity -> error");
}
check(hasField(validateSttEvent(sttEvent({ kind: "bogus" })), "kind"), "SttEvent kind inválido -> error");
for (const k of ["started", "updated", "changed", "completed"]) {
  check(validateSttEvent(sttEvent({ kind: k })).ok === true, "SttEvent kind '" + k + "' -> ok");
}
check(hasField(validateSttEvent(sttEvent({ id: 123 })), "id"), "SttEvent id numérico -> error (id es string opaco)");
check(hasField(validateSttEvent(sttEvent({ text: 5 })), "text"), "SttEvent text no-string -> error");
check(validateSttEvent(sttEvent({ text: "x".repeat(STT_TEXT_MAX_CHARS) })).ok === true, "SttEvent text=" + STT_TEXT_MAX_CHARS + " (límite) -> ok");
check(hasField(validateSttEvent(sttEvent({ text: "x".repeat(STT_TEXT_MAX_CHARS + 1) })), "text"), "SttEvent text=" + (STT_TEXT_MAX_CHARS + 1) + " -> exceeds-200-chars");
check(validateSttEvent({ version: 2, type: "mal" }).errors.length >= 2, "SttEvent acumula múltiples errores");
check(validateSttEvent(sttEvent({ extra: "permitido" })).ok === true, "SttEvent propiedad inesperada -> tolerada (contrato abierto)");
check(validateSttEvent(sttEvent({ pad: "x".repeat(70000) })).errors[0].reason === "payload-too-large", "SttEvent payload >64KiB -> payload-too-large");
{
  const c = sttEvent();
  c.self = c;
  check(validateSttEvent(c).errors[0].reason === "not-serializable", "SttEvent circular -> not-serializable");
}

// --- validateSttSnapshot ---
check(validateSttSnapshot(sttSnapshot()).ok === true, "SttSnapshot válido -> ok");
check(validateSttSnapshot(sttSnapshot({ state: "STT" })).ok === true, "SttSnapshot STT -> ok");
check(validateSttSnapshot(sttSnapshot({ state: "STOPPING" })).ok === true, "SttSnapshot STOPPING -> ok");
check(validateSttSnapshot(sttSnapshot({ lastError: "timeout" })).ok === true, "SttSnapshot lastError string -> ok");
check(hasField(validateSttSnapshot(sttSnapshot({ type: "stt-event" })), "type"), "SttSnapshot type erróneo -> error");
check(hasField(validateSttSnapshot(sttSnapshot({ version: 9 })), "version"), "SttSnapshot version desconocida -> error");
check(hasField(validateSttSnapshot(sttSnapshot({ sessionId: "" })), "sessionId"), "SttSnapshot sessionId vacío -> error");
check(hasField(validateSttSnapshot(sttSnapshot({ lastSeq: -1 })), "lastSeq"), "SttSnapshot lastSeq negativo -> error");
check(hasField(validateSttSnapshot(sttSnapshot({ lastSeq: 2.5 })), "lastSeq"), "SttSnapshot lastSeq no entero -> error");
check(validateSttSnapshot(sttSnapshot({ lastSeq: 0 })).ok === true, "SttSnapshot lastSeq=0 (límite) -> ok");
check(hasField(validateSttSnapshot(sttSnapshot({ state: "BAD" })), "state"), "SttSnapshot state inválido -> error");
check(hasField(validateSttSnapshot(sttSnapshot({ lastError: 5 })), "lastError"), "SttSnapshot lastError no-string -> error");
check(validateSttSnapshot(null).ok === false, "SttSnapshot null -> rechazado");

// --- validateTranslationEvent ---
check(validateTranslationEvent(trEvent()).ok === true, "TranslationEvent válido -> ok");
check(validateTranslationEvent(trEvent({ status: "completed" })).ok === true, "TranslationEvent completed -> ok");
check(validateTranslationEvent(trEvent({ status: "error", translatedText: "", error: "x" })).ok === true, "TranslationEvent error con texto vacío -> ok");
check(validateTranslationEvent(trEvent({ status: "error", translatedText: "", error: 5 })).ok === false && hasField(validateTranslationEvent(trEvent({ status: "error", translatedText: "", error: 5 })), "error"), "TranslationEvent error campo no-string -> error");
check(hasField(validateTranslationEvent(trEvent({ version: 2 })), "version"), "TranslationEvent version desconocida -> error");
check(hasField(validateTranslationEvent(trEvent({ type: "otra" })), "type"), "TranslationEvent type erróneo -> error");
check(hasField(validateTranslationEvent(trEvent({ sessionId: "" })), "sessionId"), "TranslationEvent sessionId vacío -> error");
for (const bad of [0, -1, 1.5, NaN, Infinity]) {
  check(hasField(validateTranslationEvent(trEvent({ sourceSeq: bad })), "sourceSeq"), "TranslationEvent sourceSeq inválido (" + String(bad) + ") -> error");
}
check(validateTranslationEvent(trEvent({ sourceSeq: 1 })).ok === true, "TranslationEvent sourceSeq=1 (límite) -> ok");
check(hasField(validateTranslationEvent(trEvent({ sourceId: "" })), "sourceId"), "TranslationEvent sourceId vacío -> error");
check(hasField(validateTranslationEvent(trEvent({ sourceId: 5 })), "sourceId"), "TranslationEvent sourceId numérico -> error");
check(hasField(validateTranslationEvent(trEvent({ sourceText: "x".repeat(STT_TEXT_MAX_CHARS + 1) })), "sourceText"), "TranslationEvent sourceText >200 -> error");
check(validateTranslationEvent(trEvent({ sourceText: "x".repeat(STT_TEXT_MAX_CHARS) })).ok === true, "TranslationEvent sourceText=200 (límite) -> ok");
check(hasField(validateTranslationEvent(trEvent({ targetLanguage: "" })), "targetLanguage"), "TranslationEvent targetLanguage vacío -> error");
check(validateTranslationEvent(trEvent({ translatedText: "y".repeat(TR_TEXT_MAX_CHARS) })).ok === true, "TranslationEvent translatedText=" + TR_TEXT_MAX_CHARS + " (límite) -> ok");
check(hasField(validateTranslationEvent(trEvent({ translatedText: "y".repeat(TR_TEXT_MAX_CHARS + 1) })), "translatedText"), "TranslationEvent translatedText=" + (TR_TEXT_MAX_CHARS + 1) + " -> exceeds-512-chars");
check(hasField(validateTranslationEvent(trEvent({ translatedText: 9 })), "translatedText"), "TranslationEvent translatedText no-string -> error");
check(hasField(validateTranslationEvent(trEvent({ status: "bogus" })), "status"), "TranslationEvent status inválido -> error");
check(validateTranslationEvent(null).ok === false, "TranslationEvent null -> rechazado");
check(validateTranslationEvent(trEvent({ pad: "x".repeat(70000) })).errors[0].reason === "payload-too-large", "TranslationEvent payload >64KiB -> payload-too-large");
{
  const c = trEvent();
  c.self = c;
  check(validateTranslationEvent(c).errors[0].reason === "not-serializable", "TranslationEvent circular -> not-serializable");
}

console.log("\nMESSAGES-TEST OK (" + t + " checks)");
