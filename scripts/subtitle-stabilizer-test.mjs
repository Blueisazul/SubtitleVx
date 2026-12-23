// SubtitleVx-dev — Pruebas unitarias de SubtitleStabilizer (coherencia EN->ES).
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TMP = mkdtempSync(join(tmpdir(), "stabilizer-test-"));
let t = 0;
const check = (cond, msg) => { t++; assert.ok(cond, msg); console.log("ok " + t + " - " + msg); };

try {
  execSync(
    `"${process.execPath}" tools/typescript/bin/tsc src/shared/subtitle-stabilizer.ts --outDir "${TMP}" --module commonjs --target es2020 --skipLibCheck --typeRoots tools/empty-types`,
    { cwd: ROOT, stdio: "inherit" },
  );
  const { SubtitleStabilizer, trimSeamOverlap, fitActiveClause } = await import(
    pathToFileURL(join(TMP, "subtitle-stabilizer.js")).href,
  );

  // 1. Deduplicación de costuras (seam overlap)
  {
    const r = trimSeamOverlap("We need to deploy the service today", "the service today without any downtime");
    check(r.trimmedWords === 3 && r.text === "without any downtime", "recorta solape de 3 palabras en costura");
    const r2 = trimSeamOverlap("Hello world.", "Something completely different");
    check(r2.trimmedWords === 0 && r2.text === "Something completely different", "sin solape conserva texto intacto");
  }

  // 2. Corte por frontera de oración/cláusula (sin cortar a mitad de palabra)
  {
    const longText = "First sentence is quite old and should drop. Second sentence is still very relevant and keeps full meaning here.";
    const fitted = fitActiveClause(longText, 75);
    check(fitted.length <= 75 && fitted.startsWith("Second sentence"), "conserva cláusula reciente desde frontera de oración: " + fitted);
  }

  // 3. Coalescencia de parciales + final inmediato + ventana de contexto
  {
    const st = new SubtitleStabilizer({ minPartialIntervalMs: 300, minPartialCharDelta: 5, maxContextSentences: 2 });
    const e1 = st.accept({ sessionId: "s1", lineId: "L1", kind: "updated", text: "Hello", nowMs: 100 });
    check(e1 !== null && e1.text === "Hello", "primer parcial emitido");
    const e2 = st.accept({ sessionId: "s1", lineId: "L1", kind: "updated", text: "Hello w", nowMs: 200 });
    check(e2 === null, "micro-parcial rápido coalescido (sin tormenta de traducción)");
    const e3 = st.accept({ sessionId: "s1", lineId: "L1", kind: "updated", text: "Hello world from Chrome", nowMs: 250 });
    check(e3 !== null && e3.text === "Hello world from Chrome", "parcial con delta significativo emitido");
    const e4 = st.accept({ sessionId: "s1", lineId: "L1", kind: "completed", text: "Hello world from Chrome.", nowMs: 260 });
    check(e4 !== null && e4.kind === "completed" && e4.contextSentences.length === 0, "completed emitido inmediato");

    // Segunda línea recibe contexto de la primera y recorta solape
    const e5 = st.accept({ sessionId: "s1", lineId: "L2", kind: "completed", text: "from Chrome. Now we translate locally.", nowMs: 900 });
    check(e5 !== null && e5.seamTrimmedWords === 2 && e5.text === "Now we translate locally.", "línea 2 recorta solape 'from Chrome.'");
    check(e5.contextSentences.length === 1 && e5.contextSentences[0] === "Hello world from Chrome.", "línea 2 recibe contexto de línea 1");

    // Aislamiento de sesión ajena
    const alien = st.accept({ sessionId: "s2", lineId: "L9", kind: "completed", text: "Alien text", nowMs: 1000 });
    check(alien === null, "sesión ajena rechazada");

    // Reset en STOP
    st.reset("s2");
    const fresh = st.accept({ sessionId: "s2", lineId: "L1", kind: "completed", text: "Fresh session", nowMs: 1100 });
    check(fresh !== null && fresh.contextSentences.length === 0, "reset limpia contexto para sesión nueva");
  }

  console.log("\nSUBTITLE-STABILIZER-TEST OK (" + t + " checks)");
} finally {
  rmSync(TMP, { recursive: true, force: true });
}
