// SubtitleVx — test unitario de la máquina de estados de la UX de traducción
// (Node 22, sin Chrome). Compila src/shared/translation-ux.ts (namespace clásico,
// sin import/export) a un fichero temporal CJS y verifica la derivación de estado
// de extremo a extremo: normalización de availability, transiciones, etiquetas
// de usuario (sin nombres internos de la API), fallback de texto fuente y gate de
// re-comprobación.
//
// Uso: node scripts/translation-ux-test.mjs (exit != 0 si falla).
import { execSync } from "node:child_process";
import { mkdtempSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TMP = mkdtempSync(join(tmpdir(), "translation-ux-test-"));
execSync(
  `npx tsc src/shared/translation-ux.ts --outDir "${TMP}" --module commonjs --target es2020 --skipLibCheck`,
  { cwd: ROOT, stdio: "inherit" },
);
appendFileSync(join(TMP, "translation-ux.js"), "\nmodule.exports.SvxTrUx = SvxTrUx;\n");
const UX = (await import(pathToFileURL(join(TMP, "translation-ux.js")).href)).SvxTrUx;

let t = 0;
const check = (cond, msg) => { t++; assert.ok(cond, msg); console.log("ok " + t + " - " + msg); };
const S = (o) => UX.deriveStatus({ active: null, availability: null, initFailed: false, errorSeen: false, ...o });

// A. Normalización de disponibilidad: conjunto cerrado; lo desconocido -> unknown.
{
  check(UX.normalizeAvailability("available") === "available", "A: available");
  check(UX.normalizeAvailability("downloadable") === "downloadable", "A: downloadable");
  check(UX.normalizeAvailability("downloading") === "downloading", "A: downloading");
  check(UX.normalizeAvailability("unavailable") === "unavailable", "A: unavailable");
  for (const raw of ["", "weird", undefined, null, 0, {}, "downloadable "]) {
    check(UX.normalizeAvailability(raw) === "unknown", "A: desconocido -> unknown (" + JSON.stringify(raw) + ")");
  }
}

// B. Máquina de estados: matriz completa de transiciones.
{
  check(S({ initFailed: true }) === "error", "B: init fallido -> error");
  check(S({ initFailed: true, active: true }) === "error", "B: error de init gana a active=true");
  check(S({ errorSeen: true }) === "error", "B: último evento con error -> error");
  check(S({ errorSeen: true, active: true }) === "error", "B: errorSeen gana a active=true");
  check(S({ active: true }) === "active", "B: active=true -> active");
  check(S({ active: true, availability: "unavailable" }) === "active", "B: active=true gana a availability=unavailable");
  check(S({ active: false, availability: "downloadable" }) === "downloadable", "B: downloadable separado de no-disponible");
  check(S({ active: false, availability: "downloading" }) === "downloadable", "B: downloading se agrupa con descargable");
  check(S({ active: false, availability: "unavailable" }) === "unavailable", "B: unavailable -> no disponible");
  check(S({ active: false, availability: "available" }) === "unknown", "B: active=false + available (transitorio) -> unknown");
  check(S({ active: false, availability: "unknown" }) === "unknown", "B: availability desconocida -> unknown");
  check(S({ active: false, availability: null }) === "unknown", "B: sin sonda -> unknown");
  check(S({ active: null, availability: "downloadable" }) === "unknown", "B: sin dato de active no se afirma nada");
}

// C. Todo estado derivado pertenece al conjunto cerrado y es estable.
{
  const seen = new Set();
  for (const active of [true, false, null]) {
    for (const availability of [null, "available", "downloadable", "downloading", "unavailable", "unknown"]) {
      for (const initFailed of [true, false]) {
        for (const errorSeen of [true, false]) {
          seen.add(S({ active, availability, initFailed, errorSeen }));
        }
      }
    }
  }
  const allowed = ["active", "downloadable", "unavailable", "error", "unknown"];
  check([...seen].every((s) => allowed.includes(s)), "C: solo estados del conjunto cerrado");
  check(allowed.every((s) => seen.has(s)), "C: todos los estados son alcanzables");
}

// D. Etiquetas de usuario: presentes, sin nombres internos de la API.
{
  check(UX.label("active") === "activa", "D: label activa");
  check(UX.label("downloadable") === "descargable", "D: label descargable");
  check(UX.label("unavailable") === "no disponible", "D: label no disponible");
  check(UX.label("error") === "error", "D: label error");
  check(UX.label("unknown") === "—", "D: label pendiente");
  for (const s of ["active", "downloadable", "unavailable", "error", "unknown"]) {
    const l = UX.label(s);
    check(typeof l === "string" && l.length > 0, "D: label no vacía (" + s + ")");
    check(!/available|downloadable|unavailable|downloading/.test(l), "D: label sin token interno de API (" + s + ")");
  }
}

// E. Fallback de texto fuente: visible salvo traducción activa.
{
  check(UX.sourceFallbackVisible("active") === false, "E: con traducción activa no se usa el fallback");
  for (const s of ["downloadable", "unavailable", "error", "unknown"]) {
    check(UX.sourceFallbackVisible(s) === true, "E: fallback visible en " + s);
  }
}

// F. Gate de re-comprobación y avisos.
{
  check(UX.canRecheck("active") === false, "F: no se re-comprueba mientras traduce");
  for (const s of ["downloadable", "unavailable", "error", "unknown"]) {
    check(UX.canRecheck(s) === true, "F: re-comprobación disponible en " + s);
  }
  check(UX.notice("active") === "", "F: sin aviso cuando traduce");
  for (const s of ["downloadable", "unavailable", "error", "unknown"]) {
    check(typeof UX.notice(s) === "string" && UX.notice(s).length > 0, "F: aviso presente en " + s);
  }
}

// G. Gate completo: sesión viva + estado degradado + sin petición en vuelo.
{
  check(UX.canRecheckNow(false, "unavailable", false) === false, "G: sin sesión no hay acción");
  check(UX.canRecheckNow(true, "unavailable", true) === false, "G: en vuelo no se duplica");
  check(UX.canRecheckNow(true, "active", false) === false, "G: traduciendo no hay acción");
  check(UX.canRecheckNow(true, "unknown", false) === true, "G: sesión viva + pendiente -> acción");
  check(UX.canRecheckNow(true, "error", false) === true, "G: sesión viva + error -> acción");
}

// H. Resultado de la re-comprobación: siempre comunica; downloadable no es fallo.
{
  const cases = [
    [{ ok: false, active: false, availability: null }, /no se pudo/],
    [{ ok: true, active: true, availability: "available" }, /reactivada/],
    [{ ok: true, active: false, availability: "available" }, /se activar/],
    [{ ok: true, active: false, availability: "downloadable" }, /descargable/],
    [{ ok: true, active: false, availability: "downloading" }, /descarga/],
    [{ ok: true, active: false, availability: "unavailable" }, /sin estar disponible/],
    [{ ok: true, active: false, availability: "unknown" }, /desconocido/],
    [{ ok: true, active: false, availability: null }, /desconocido/],
  ];
  for (const [outcome, re] of cases) {
    const note = UX.recheckResultNote(outcome);
    check(typeof note === "string" && note.length > 0, "H: resultado no vacío " + JSON.stringify(outcome));
    check(re.test(note), "H: mensaje correcto " + JSON.stringify(outcome));
  }
  check(!/^no disponible/.test(UX.recheckResultNote({ ok: true, active: false, availability: "downloadable" })),
    "H: downloadable no se anuncia como no disponible");
}

// I. Gate, etiqueta y progreso de la preparación explícita.
{
  check(UX.canPrepare("downloadable", false) === true, "I: descargable permite preparar");
  check(UX.canPrepare("downloadable", true) === false, "I: en vuelo no se duplica");
  for (const s of ["active", "unavailable", "error", "unknown"]) {
    check(UX.canPrepare(s, false) === false, "I: no se prepara en " + s);
  }
  check(UX.prepareLabel("downloadable") === "Preparar traducción ES", "I: etiqueta de preparación");
  check(UX.prepareLabel("active") === "", "I: sin etiqueta fuera de descargable");
  check(UX.prepareProgressLabel(0) === "descargando… 0%", "I: progreso 0%");
  check(UX.prepareProgressLabel(0.426) === "descargando… 43%", "I: progreso redondeado");
  check(UX.prepareProgressLabel(1) === "descargando… 100%", "I: progreso completo");
  for (const raw of [undefined, null, "0.5", NaN, Infinity, {}]) {
    check(UX.prepareProgressLabel(raw) === "descargando…", "I: progreso indeterminado (" + String(raw) + ")");
  }
}

// J. Errores accionables de preparación, sin tokens internos.
{
  const cases = [
    [{ name: "NotAllowedError", message: "x" }, /clic/],
    [{ name: "NetworkError", message: "x" }, /conexión/],
    [{ name: "NotSupportedError", message: "x" }, /no está disponible/],
    [new Error("translator-timeout:create:1000ms"), /tardó demasiado/],
    [new Error("OperationError"), /No se pudo preparar/],
    ["", /No se pudo preparar/],
  ];
  for (const [err, re] of cases) {
    const note = UX.prepareErrorNote(err);
    check(typeof note === "string" && note.length > 0, "J: error no vacío " + String(err && err.name || err));
    check(re.test(note), "J: mensaje correcto " + String(err && err.name || err));
    check(!/translator-|NotAllowedError|NetworkError|NotSupportedError|OperationError/.test(note),
      "J: sin token interno " + String(err && err.name || err));
  }
}

console.log("\nTRANSLATION-UX-TEST OK (" + t + " checks)");
