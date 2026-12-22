// PoC-1B-3 — test unitario de stream-sched.ts (Node 22, sin deps, sin Chrome).
// Compila src/audio/stream-sched.ts a CJS temporal y verifica: longitudes de
// schedule A/B/C/D, clamp final, dedup (overlap/revisión/fresco), LCS y omisión.
// Uso: node scripts/stream-sched-test.mjs
import { execSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TMP = mkdtempSync(join(tmpdir(), "sched-test-"));
execSync(`"${process.execPath}" tools/typescript/bin/tsc src/audio/stream-sched.ts --outDir "${TMP}" --module commonjs --target es2020 --skipLibCheck --typeRoots tools/empty-types`, { cwd: ROOT, stdio: "inherit" });
const S = await import(pathToFileURL(join(TMP, "stream-sched.js")).href);

let t = 0;
const check = (cond, msg) => { t++; assert.ok(cond, msg); console.log("ok " + t + " - " + msg); };

// Schedules sobre 26620 ms (en-30s real).
{
  const A = S.buildSchedule("A", 26620);
  check(A.length === 6 && A[0].endMs === 5000 && A[5].startMs === 0 && A[5].endMs === 26620, "A: 6 ventanas acumulativas, última clamp 26620");
  const B = S.buildSchedule("B", 26620);
  check(B.length === 6 && B[1].startMs === 5000 && B[1].endMs === 15000 && B[5].startMs === 25000 && B[5].endMs === 26620, "B: 6 ventanas 10s/hop5, última corta 1620ms");
  const C = S.buildSchedule("C", 26620);
  check(C.length === 4 && C[1].startMs === 8000 && C[3].startMs === 24000 && C[3].endMs === 26620, "C: 4 ventanas 10s/hop8");
  const D = S.buildSchedule("D", 26620);
  check(D.length === 11 && D[0].endMs === 5000 && D[1].startMs === 2500 && D[10].startMs === 25000, "D: 11 ventanas 5s/hop2.5");
  const B60 = S.buildSchedule("B", 53230);
  check(B60.length === 11, "B sobre 60s: 11 ventanas");
}

// PoC-1B-4: custom WxH + p95 + norm JA/KO (A-D intactos: re-verificados arriba).
{
  const W = S.buildSchedule("5000x2500", 26620);
  check(W.length === 11 && W[0].endMs === 5000 && W[1].startMs === 2500 && W[10].startMs === 25000, "custom 5000x2500 = 11 ventanas como D");
  const W2 = S.buildSchedule("5000x3500", 26620);
  check(W2.length === 8 && W2[1].startMs === 3500, "custom 5000x3500 = 8 ventanas");
  const W3 = S.buildSchedule("4000x2000", 26620);
  check(W3.length === 14 && W3[0].endMs === 4000, "custom 4000x2000 = 14 ventanas");
  let threw = false;
  try { S.buildSchedule("0x0", 1000); } catch { threw = true; }
  check(threw, "custom inválido throw");
  check(S.p95([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]) === 11, "p95 nearest-rank");
  check(S.p95([]) === null, "p95 vacío null");
  check(S.normCharsJaKo("これは、テストです。").join("") === "これはテストです", "norm JA sin puntuación");
}

// Dedup: continuación limpia.
{
  const st = S.newDedup();
  let r = S.dedupAppend(st, ["the", "model", "is"]);
  check(r.kind === "fresh" && st.emitted.length === 3, "1ª ventana: fresh");
  r = S.dedupAppend(st, ["the", "model", "is", "running"]);
  check(r.kind === "overlap" && r.dropped === 3 && r.added.join(" ") === "running", "overlap: descarta 3, añade 1");
  check(st.discarded === 3 && st.revisions === 0, "contadores overlap");
}

// Dedup: revisión (el modelo cambia "is"->"was" y continúa).
{
  const st = S.newDedup();
  S.dedupAppend(st, ["the", "model", "is"]);
  const r = S.dedupAppend(st, ["the", "model", "was", "running"]);
  check(r.kind === "revision" && r.dropped === 2, "revisión detectada (the model), dropped=2");
  check(st.revisions === 1 && st.emitted.join(" ") === "the model was running", "emitido realineado, sin duplicar the model");
}

// Dedup: hueco (sin relación).
{
  const st = S.newDedup();
  S.dedupAppend(st, ["hello", "world"]);
  const r = S.dedupAppend(st, ["completely", "different", "words", "here"]);
  check(r.kind === "fresh" && st.fresh === 2, "hueco: fresh, no finge solapamiento");
}

// LCS / omisión / bigramas.
{
  check(S.lcsTable(["a", "b", "c"], ["a", "x", "b", "c"]) === 3, "LCS=3");
  const om = S.omittedRefWords(["a", "b", "c", "d"], ["a", "b", "d"]);
  check(om.join(",") === "c", "omisión: c nunca aparece");
  const rep = S.repeatedBigrams(["a", "b", "a", "b", "c"]);
  check(rep.length === 1 && rep[0].bigram === "a b" && rep[0].count === 2, "bigrama repetido a b x2");
  check(S.normWordsEn("Hello, WORLD!").join(" ") === "hello world", "norm EN");
}

console.log("\nSTREAM-SCHED-TEST OK (" + t + " checks)");


