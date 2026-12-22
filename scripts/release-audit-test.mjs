// SubtitleVx — test de los helpers del audit de release (Iter18, sin red).
// Uso: node scripts/release-audit-test.mjs (exit != 0 si falla).
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import {
  REQUIRED_PERMISSIONS, findUrls, findLabReferences, manifestProblems, isModelArtifact,
  inventory, inventoryDigest, inventoryDiff, makeGate, summarizeGates,
  classifyStep, versionCoherence, isDevArtifact, lockDevProblems,
  t1AcceptanceProblems,
} from "./lib/release-audit.mjs";

let t = 0;
const check = (cond, msg) => { t++; assert.ok(cond, msg); console.log("ok " + t + " - " + msg); };

const GOOD = {
  manifest_version: 3,
  version: "1.0.0",
  background: { service_worker: "service-worker.js" },
  permissions: [...REQUIRED_PERMISSIONS],
  content_security_policy: {
    extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none';",
  },
};

// A. Postura del manifest de producto.
{
  check(manifestProblems(GOOD).length === 0, "A: manifiesto de producto valido");
  check(manifestProblems({ ...GOOD, host_permissions: ["https://example.com/*"] })
    .some((s) => /host_permissions/.test(s)), "A: host remoto rechazado");
  check(manifestProblems({ ...GOOD, optional_host_permissions: ["https://example.com/*"] })
    .some((s) => /host_permissions/.test(s)), "A: host opcional rechazado");
  check(manifestProblems({ ...GOOD, permissions: [...REQUIRED_PERMISSIONS, "cookies"] })
    .some((s) => /permiso no revisado/.test(s)), "A: permiso extra rechazado");
  check(manifestProblems({ ...GOOD, permissions: ["tabCapture"] })
    .some((s) => /falta permiso/.test(s)), "A: permiso requerido ausente rechazado");
  check(manifestProblems({
    ...GOOD,
    content_security_policy: { extension_pages: "script-src 'self' 'unsafe-eval'; object-src 'none';" },
  }).some((s) => /unsafe-eval/.test(s)), "A: CSP con unsafe-eval rechazada");
  check(manifestProblems({ ...GOOD, version: "1.0.0-candidate" })
    .some((s) => /version/.test(s)), "A: version no numerica rechazada");
}

// B. Postura del manifest de laboratorio.
{
  const lab = { ...GOOD, host_permissions: ["http://127.0.0.1/*"] };
  check(manifestProblems(lab, { lab: true }).length === 0, "B: lab con host local valido");
  check(manifestProblems(GOOD, { lab: true }).some((s) => /sin host_permissions/.test(s)),
    "B: lab sin host local rechazado");
  check(manifestProblems({ ...lab, host_permissions: [...lab.host_permissions, "https://example.com/*"] },
    { lab: true }).some((s) => /ajeno/.test(s)), "B: lab con host ajeno rechazado");
}

// C. URLs: cualquier esquema+host se detecta; una mención sin URL no.
{
  check(findUrls("// Lab: http://127.0.0.1:8127/en-30s.mp3").length === 1, "C: detecta URL local");
  check(findUrls("https://download.moonshine.ai/tts").length === 1, "C: detecta URL externa");
  check(findUrls("// 127.0.0.1 y localhost fallan igual").length === 0, "C: mención sin URL no es endpoint");
  check(findUrls("ws://127.0.0.1:8765/x").length === 1, "C: detecta websocket local");
}

// C2. Referencias al laboratorio/rutas absolutas: se detectan; una URL normal
// (https://...) no se confunde con una ruta Windows.
{
  check(findLabReferences("C:\\Users\\alice\\dist").length > 0, "C2: ruta Windows detectada");
  check(findLabReferences("/home/alice/dist").length > 0, "C2: ruta Unix detectada");
  for (const s of ["forensics/log.txt", "evidence/x.json", "audit/report.md",
    "C:\\SubtitleFull\\SubtitleVxLab\\x", "C:\\InterpreterLab\\x"]) {
    check(findLabReferences(s).length > 0, "C2: referencia de laboratorio detectada: " + s);
  }
  check(findLabReferences("https://download.moonshine.ai/tts").length === 0,
    "C2: URL https no es ruta absoluta");
  check(findLabReferences("texto normal sin rutas").length === 0, "C2: texto limpio no dispara");
}

// D. Modelos: pesos ejecutables prohibidos; wasm del runtime admitido.
{
  for (const f of ["a.onnx", "m/model.gguf", "x.safetensors", "w.bin", "p.pt"]) {
    check(isModelArtifact(f), "D: modelo detectado " + f);
  }
  check(!isModelArtifact("vendor/moonshine/moonshine.wasm"), "D: wasm del runtime admitido");
  check(!isModelArtifact("vendor/moonshine/index.js"), "D: js del runtime admitido");
}

// E. Inventario determinista y diff.
{
  const root = mkdtempSync(join(tmpdir(), "release-audit-test-"));
  try {
    mkdirSync(join(root, "shared"));
    writeFileSync(join(root, "b.js"), "b\n");
    writeFileSync(join(root, "shared", "a.js"), "a\n");
    const inv1 = inventory(root);
    const inv2 = inventory(root);
    check(inv1.length === 2, "E: inventario incluye anidados");
    check(inv1[0].path === "b.js" && inv1[1].path === "shared/a.js", "E: inventario ordenado por ruta");
    check(inventoryDigest(inv1) === inventoryDigest(inv2), "E: digest estable");
    writeFileSync(join(root, "b.js"), "c\n");
    const inv3 = inventory(root);
    const d = inventoryDiff(inv1, inv3);
    check(d.changed.includes("b.js") && d.missing.length === 0 && d.extra.length === 0,
      "E: diff detecta contenido cambiado");
    writeFileSync(join(root, "nuevo.js"), "n\n");
    const d2 = inventoryDiff(inv1, inventory(root));
    check(d2.extra.includes("nuevo.js"), "E: diff detecta fichero nuevo");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// F. Gates: solo PASS en todos los obligatorios aprueba la release.
{
  const g = (id, status, required = true) => makeGate(id, id, status, { required });
  check(summarizeGates([g("a", "PASS"), g("b", "PASS")]).approved === true,
    "F: todos PASS -> aprobado");
  const f = summarizeGates([g("a", "PASS"), g("b", "FAIL")]);
  check(f.status === "FAIL" && f.approved === false, "F: FAIL -> no aprobado");
  const b = summarizeGates([g("a", "PASS"), g("b", "BLOCKED")]);
  check(b.status === "BLOCKED" && b.approved === false, "F: BLOCKED -> no aprobado");
  const n = summarizeGates([g("a", "PASS"), g("b", "NOT_RUN")]);
  check(n.status === "NOT_RUN" && n.approved === false, "F: NOT_RUN -> no aprobado");
  check(summarizeGates([]).approved === false, "F: sin gates -> no aprobado");
  check(summarizeGates([g("a", "PASS"), g("b", "FAIL", false)]).approved === true,
    "F: gate opcional FAIL no bloquea");
  check(summarizeGates([g("a", "FAIL"), g("b", "BLOCKED")]).status === "FAIL",
    "F: FAIL tiene prioridad sobre BLOCKED");
  let threw = false;
  try { makeGate("x", "x", "WARN"); } catch { threw = true; }
  check(threw, "F: estado de gate desconocido rechazado");
}

// G. Clasificacion de comandos: omitido/error nunca es PASS.
{
  check(classifyStep({ skipped: true }) === "NOT_RUN", "G: omitido -> NOT_RUN");
  check(classifyStep({ status: 0 }) === "PASS", "G: exit 0 -> PASS");
  check(classifyStep({ status: 1 }) === "FAIL", "G: exit 1 -> FAIL");
  check(classifyStep({ status: null, error: "spawnSync npm ENOENT" }) === "FAIL",
    "G: comando no disponible obligatorio -> FAIL");
  check(classifyStep({ status: null, error: "spawnSync npm ENOENT" }, { required: false }) === "NOT_RUN",
    "G: comando no disponible opcional -> NOT_RUN");
  check(classifyStep({ status: null, timedOut: true }) === "BLOCKED", "G: timeout -> BLOCKED");
  check(classifyStep({ status: 1, stderr: "request failed ENOTFOUND registry.npmjs.org" }) === "BLOCKED",
    "G: fallo de red -> BLOCKED");
}

// H. Version declarada / lockfile / manifiesto.
{
  const pkg = { version: "1.0.0" };
  const lock = { packages: { "": { version: "1.0.0" } } };
  const man = { version: "1.0.0" };
  check(versionCoherence(pkg, lock, man).length === 0, "H: versiones coherentes");
  check(versionCoherence({ version: "1.0.0-candidate" }, lock, man)
    .some((s) => /no numérica/.test(s)), "H: version candidata rechazada");
  check(versionCoherence(pkg, { packages: { "": { version: "0.9.0" } } }, man)
    .some((s) => /package-lock/.test(s)), "H: lock desalineado rechazado");
  check(versionCoherence(pkg, lock, { version: "1.0.1" })
    .some((s) => /manifest/.test(s)), "H: manifiesto desalineado rechazado");
}

// I. Artefactos de desarrollo.
{
  for (const f of ["node_modules/x.js", "src/a.ts", "a.d.ts", "a.js.map", "package.json", ".git/config"]) {
    check(isDevArtifact(f), "I: artefacto de desarrollo detectado " + f);
  }
  for (const f of ["popup.js", "manifest.json", "vendor/moonshine/index.js", "vendor/moonshine/NOTICE"]) {
    check(!isDevArtifact(f), "I: runtime permitido " + f);
  }
}

// J. Lockfile: el arbol de desarrollo debe conservar dev:true.
{
  const lock = { packages: {} };
  for (const n of ["@huggingface/transformers", "onnxruntime-node", "sharp",
    "global-agent", "roarr", "sprintf-js"]) {
    lock.packages["node_modules/" + n] = { dev: true };
  }
  check(lockDevProblems(lock).length === 0, "J: lock marca dev todo el arbol de transformers");
  delete lock.packages["node_modules/sharp"].dev;
  check(lockDevProblems(lock).some((s) => /sharp/.test(s)), "J: lock sin dev:true detectado");
  check(lockDevProblems(null).length > 0, "J: lock ausente rechazado");
}

// K. Sidecar T1: PASS exige confirmacion, integridad, procedencia y dist.
{
  const archiveDir = join(tmpdir(), "t1-archive-test");
  const digest = "a".repeat(64);
  const good = {
    finalVerdict: "PASS",
    validator: { verdict: "PASS" },
    operatorConfirmed: true,
    autoObserved: true,
    integrityOk: true,
    sha256: digest,
    archivedSha256: digest,
    archived: join(archiveDir, "x.json"),
    provenance: { ok: true, distDigest: digest },
  };
  check(t1AcceptanceProblems(good, { distDigest: digest, archiveDir }).length === 0,
    "K: sidecar T1 completo valido");
  check(t1AcceptanceProblems({ ...good, operatorConfirmed: false }, { distDigest: digest, archiveDir })
    .some((s) => /confirmacion/.test(s)), "K: sidecar sin confirmacion rechazado");
  check(t1AcceptanceProblems({ ...good, integrityOk: false }, { distDigest: digest, archiveDir })
    .some((s) => /integridad/.test(s)), "K: sidecar sin integridad rechazado");
  check(t1AcceptanceProblems({ ...good, provenance: { ok: true, distDigest: "b".repeat(64) } },
    { distDigest: digest, archiveDir }).some((s) => /dist/.test(s)),
    "K: sidecar de otro dist rechazado");
  check(t1AcceptanceProblems({ ...good, archived: join(archiveDir, "..", "fuera.json") },
    { distDigest: digest, archiveDir }).some((s) => /directorio/.test(s)),
    "K: sidecar fuera del archivo rechazado");
}

console.log("\nRELEASE-AUDIT-TEST OK (" + t + " checks)");
