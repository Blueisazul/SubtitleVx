// SubtitleVx - audit reproducible de release (Iter19).
//
// Gate previo a release: instala desde lockfile, ejecuta el pipeline completo,
// separa laboratorio y producto, compara build limpio vs incremental y emite un
// informe estructurado con estados PASS / FAIL / BLOCKED / NOT_RUN.
//
// Uso:
//   node scripts/release-audit.mjs --out <ruta.json> [--log <ruta.log>] [--skip-install]
//
// Exit: 0 = PASS, 1 = FAIL, 3 = BLOCKED, 4 = NOT_RUN, 2 = error de uso.
// `--skip-install` deja la comprobacion de instalacion en NOT_RUN (nunca PASS).
import {
  existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  REQUIRED_PERMISSIONS, findUrls, findLabReferences, manifestProblems, isModelArtifact,
  isDevArtifact, inventory, inventoryDigest, inventoryDiff, makeGate,
  summarizeGates, classifyStep, versionCoherence, lockDevProblems,
  t1AcceptanceProblems,
} from "./lib/release-audit.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const LAB_ROOT = process.env.SVX_LAB_ROOT || join(dirname(ROOT), "SubtitleVxLab");
const DIST = join(ROOT, "dist");
const ARGS = process.argv.slice(2);

function argValue(name) {
  const eq = ARGS.find((a) => a.startsWith("--" + name + "="));
  if (eq) return eq.slice(name.length + 3);
  const i = ARGS.indexOf("--" + name);
  if (i >= 0 && ARGS[i + 1] && !ARGS[i + 1].startsWith("--")) return ARGS[i + 1];
  return null;
}
const positionalOut = ARGS.find((a) => !a.startsWith("--") && /\.json$/i.test(a));
const OUT = resolve(argValue("out") || positionalOut || join(ROOT, "release-audit.json"));
const LOG = resolve(argValue("log") || OUT.replace(/\.json$/i, ".log"));
const SKIP_INSTALL = ARGS.includes("--skip-install") || ARGS.includes("--no-install");
const TIMEOUT_MS = Number(argValue("timeout-ms") || 15 * 60 * 1000);

const REQUIRED_RUNTIME = [
  "manifest.json", "service-worker.js", "popup.js", "popup.html", "popup.css",
  "prepare.js", "prepare.html", "prepare.css",
  "moonshine-e2e-offscreen.js", "moonshine-e2e-offscreen.html",
  "audio/pcm-worklet.js", "audio/pcm16.js", "audio/pcm-decode.js",
  "shared/messages.js", "shared/translation-ux.js",
  "shared/translation-recheck.js", "shared/translation-scheduler.js",
  "translation/chrome-translator-engine.js",
  "surface/surface-content.js",
];

const TEST_ARTIFACT_RE = /(^|\/)(?:[^/]*-test(?:\.[^/]+)?|moonshine-mv3-env\.[^/]+|samples\/)/i;
const TEXT_EXT = new Set([".js", ".mjs", ".html", ".css", ".json", ".md", ".txt"]);
const LAB_VENDOR_PATHS = ["vendor/transformers", "vendor/ort", "vendor/ort-common"];

const warnings = [];
const failures = [];
const blockers = [];
const steps = [];
const gates = [];
const transcript = [];

const emit = (line = "") => {
  transcript.push(line);
  console.log(line);
};
const warn = (m) => { warnings.push(m); };
const fail = (m) => { failures.push(m); };
const block = (m) => { blockers.push(m); };

function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}
function sha256File(p) {
  try { return sha256(readFileSync(p)); } catch { return null; }
}
function readJson(p) {
  try { return JSON.parse(readFileSync(p, "utf8")); } catch { return null; }
}
function parseJsonOutput(text) {
  try { return JSON.parse(String(text || "").replace(/^\uFEFF/, "")); } catch { return null; }
}
function safeInventory(dir) {
  try { return inventory(dir); } catch { return null; }
}
function tail(s, n = 4000) {
  const text = String(s || "");
  return text.length > n ? text.slice(text.length - n) : text;
}
function fileInfo(p) {
  try {
    const st = statSync(p);
    return { path: p, bytes: st.size, sha256: sha256File(p) };
  } catch {
    return { path: p, bytes: null, sha256: null };
  }
}

let gitStatusBefore = null;
let stagedHashBefore = null;
let writeTreeBefore = null;
let stashBefore = null;
let statusSummaryBefore = null;
function git(args) {
  const r = spawnSync("git", args, { cwd: ROOT, encoding: "utf8", timeout: 20000 });
  return { status: r.status, stdout: r.stdout ? r.stdout.trim() : "", error: r.error ? String(r.error.message) : null };
}
function statusSummary(porcelain) {
  const lines = String(porcelain || "").split(/\r?\n/).filter(Boolean);
  const tracked = lines.filter((l) => !l.startsWith("??"));
  return {
    total: lines.length,
    staged: tracked.filter((l) => l[0] !== " ").length,
    unstaged: tracked.filter((l) => l[1] !== " ").length,
    untracked: lines.filter((l) => l.startsWith("??")).length,
  };
}
{
  const s = git(["status", "--porcelain=v1"]);
  gitStatusBefore = s.status === 0 ? s.stdout : null;
  statusSummaryBefore = statusSummary(gitStatusBefore);
  const d = git(["diff", "--cached", "--stat"]);
  stagedHashBefore = d.status === 0 ? sha256(d.stdout) : null;
  const w = git(["write-tree"]);
  writeTreeBefore = w.status === 0 ? w.stdout : null;
  const st = git(["stash", "list", "--format=%gd|%H|%gs"]);
  stashBefore = st.status === 0 ? st.stdout : null;
}
const forensicsDir = join(ROOT, "forensics");
const forensicsBefore = safeInventory(forensicsDir);

function runStep(id, title, cmd, args, opts = {}) {
  if (opts.skip) {
    const step = {
      id, title, command: [cmd, ...args].join(" "),
      status: "NOT_RUN", exitCode: null, signal: null, ms: 0,
      error: null, timedOut: false, reason: opts.skip,
      stdoutTail: "", stderrTail: "",
    };
    steps.push(step);
    emit("\n[audit] -- " + id + ": NOT_RUN (" + opts.skip + ")");
    return step;
  }
  const started = Date.now();
  emit("\n[audit] -> " + id + ": " + [cmd, ...args].join(" ") + (title ? " :: " + title : ""));
  const r = spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: opts.timeoutMs || TIMEOUT_MS,
    shell: process.platform === "win32" && cmd === "npm",
    env: process.env,
  });
  const stdout = r.stdout || "";
  const stderr = r.stderr || "";
  if (stdout.trim()) emit(stdout.trimEnd());
  if (stderr.trim()) emit(stderr.trimEnd());
  const timedOut = !!(r.error && /ETIMEDOUT/i.test(String(r.error.code || r.error.message || "")));
  const step = {
    id, title, command: [cmd, ...args].join(" "),
    status: classifyStep({ ...r, timedOut, stderr }, { required: opts.required !== false }),
    exitCode: r.status,
    signal: r.signal || null,
    ms: Date.now() - started,
    error: r.error ? String(r.error.message || r.error) : null,
    timedOut,
    reason: null,
    stdoutTail: tail(stdout),
    stderrTail: tail(stderr),
  };
  steps.push(step);
  if (step.status === "FAIL") fail(id + ": exit " + (step.exitCode === null ? "sin salida" : step.exitCode));
  if (step.status === "BLOCKED") block(id + ": " + (step.error || "timeout/entorno externo"));
  emit("[audit] <- " + id + ": " + step.status + " (exit " + step.exitCode + ", " + step.ms + " ms)");
  return step;
}

function addGate(id, title, status, opts = {}) {
  const g = makeGate(id, title, status, opts);
  gates.push(g);
  if (status === "FAIL" && g.required) fail(id + ": " + (g.details[0] || "gate fallido"));
  if (status === "BLOCKED" && g.required) block(id + ": " + (g.details[0] || "gate bloqueado"));
  emit("[gate] " + id + " = " + status + (g.details.length ? " :: " + g.details.join("; ") : ""));
  return g;
}

function skipReason(step, dependency) {
  return "dependencia no satisfecha: " + dependency + "=" + step.status;
}

// Instantanea previa: no se restaura nada automaticamente; se documenta.
const preDistInventory = safeInventory(DIST);
const preDistManifest = readJson(join(DIST, "manifest.json"));
const preDistVariant = preDistManifest
  ? (Array.isArray(preDistManifest.host_permissions) && preDistManifest.host_permissions.length
    ? "laboratorio" : "producto")
  : "ausente";
const preDistInfo = preDistInventory ? {
  files: preDistInventory.length,
  bytes: preDistInventory.reduce((a, f) => a + f.bytes, 0),
  digest: inventoryDigest(preDistInventory),
  variant: preDistVariant,
  inventory: preDistInventory,
} : { files: 0, bytes: 0, digest: null, variant: preDistVariant, inventory: null };

// 1. Instalacion reproducible.
let installStep;
if (SKIP_INSTALL) {
  installStep = runStep("install-reproducible", "npm ci", "npm", ["ci", "--no-audit", "--no-fund"], {
    skip: "solicitado --skip-install: la instalacion no se verifico",
  });
  warnings.push("npm ci no se ejecuto por --skip-install");
} else {
  installStep = runStep("install-reproducible", "npm ci desde lockfile", "npm", ["ci", "--no-audit", "--no-fund"]);
}
addGate("install-reproducible", "Instalacion reproducible con npm ci", installStep.status, {
  exitCode: installStep.exitCode,
  details: [installStep.reason || "npm ci --no-audit --no-fund"].filter(Boolean),
});

// 2. Contrato de scripts: check y test explicitos, luego el pipeline ci.
const checkStep = installStep.status === "PASS"
  ? runStep("check", "tsc --noEmit", "npm", ["run", "check"])
  : runStep("check", "tsc --noEmit", "npm", ["run", "check"], { skip: skipReason(installStep, "install-reproducible") });
addGate("check", "TypeScript sin errores (npm run check)", checkStep.status, {
  exitCode: checkStep.exitCode, details: [checkStep.reason].filter(Boolean),
});

const testStep = installStep.status === "PASS"
  ? runStep("test", "suites de regresion", "npm", ["test"])
  : runStep("test", "suites de regresion", "npm", ["test"], { skip: skipReason(installStep, "install-reproducible") });
addGate("test", "Suites de regresion (npm test)", testStep.status, {
  exitCode: testStep.exitCode, details: [testStep.reason].filter(Boolean),
});

const ciStep = checkStep.status === "PASS" && testStep.status === "PASS"
  ? runStep("ci", "check -> test -> build -> verify", "npm", ["run", "ci"])
  : runStep("ci", "check -> test -> build -> verify", "npm", ["run", "ci"], {
    skip: checkStep.status !== "PASS" ? skipReason(checkStep, "check") : skipReason(testStep, "test"),
  });
addGate("ci", "Pipeline local npm run ci", ciStep.status, {
  exitCode: ciStep.exitCode, details: [ciStep.reason].filter(Boolean),
});

// 3. Variante de laboratorio.
const labBuild = installStep.status === "PASS"
  ? runStep("build-lab", "build con host local", "npm", ["run", "build:lab"])
  : runStep("build-lab", "build con host local", "npm", ["run", "build:lab"], { skip: skipReason(installStep, "install-reproducible") });
addGate("build-lab", "Build de laboratorio", labBuild.status, {
  exitCode: labBuild.exitCode, details: [labBuild.reason].filter(Boolean),
});
const labVerify = labBuild.status === "PASS"
  ? runStep("verify-lab", "verify con host local", "npm", ["run", "verify:lab"])
  : runStep("verify-lab", "verify con host local", "npm", ["run", "verify:lab"], { skip: skipReason(labBuild, "build-lab") });
addGate("verify-lab", "Verificacion del artefacto de laboratorio", labVerify.status, {
  exitCode: labVerify.exitCode, details: [labVerify.reason].filter(Boolean),
});
const labInventory = labVerify.status === "PASS" ? safeInventory(DIST) : null;

// 4. Producto incremental y build limpio.
const prodBuild = installStep.status === "PASS"
  ? runStep("build-product", "build sin host permissions", "npm", ["run", "build"])
  : runStep("build-product", "build sin host permissions", "npm", ["run", "build"], { skip: skipReason(installStep, "install-reproducible") });
addGate("build-product", "Build de producto (sin host permissions)", prodBuild.status, {
  exitCode: prodBuild.exitCode, details: [prodBuild.reason].filter(Boolean),
});
const prodVerify = prodBuild.status === "PASS"
  ? runStep("verify-product", "verify de producto", "npm", ["run", "verify"])
  : runStep("verify-product", "verify de producto", "npm", ["run", "verify"], { skip: skipReason(prodBuild, "build-product") });
addGate("verify-product", "Verificacion del artefacto de producto", prodVerify.status, {
  exitCode: prodVerify.exitCode, details: [prodVerify.reason].filter(Boolean),
});
const incremental = prodVerify.status === "PASS" ? safeInventory(DIST) : null;

const cleanBuild = prodVerify.status === "PASS"
  ? runStep("build-clean", "build limpio", process.execPath, ["scripts/build.mjs", "--clean"])
  : runStep("build-clean", "build limpio", process.execPath, ["scripts/build.mjs", "--clean"], { skip: skipReason(prodVerify, "verify-product") });
addGate("build-clean", "Build limpio (dist/ eliminado)", cleanBuild.status, {
  exitCode: cleanBuild.exitCode, details: [cleanBuild.reason].filter(Boolean),
});
const cleanVerify = cleanBuild.status === "PASS"
  ? runStep("verify-clean", "verify del build limpio", process.execPath, ["scripts/verify-dist.mjs"])
  : runStep("verify-clean", "verify del build limpio", process.execPath, ["scripts/verify-dist.mjs"], { skip: skipReason(cleanBuild, "build-clean") });
addGate("verify-clean", "Verificacion del build limpio", cleanVerify.status, {
  exitCode: cleanVerify.exitCode, details: [cleanVerify.reason].filter(Boolean),
});
const clean = cleanVerify.status === "PASS" ? safeInventory(DIST) : null;

let diff = null;
if (incremental && clean) {
  diff = inventoryDiff(incremental, clean);
  const equal = diff.missing.length === 0 && diff.extra.length === 0 && diff.changed.length === 0;
  addGate("reproducible-clean-vs-incremental", "Build limpio == build incremental (SHA-256)", equal ? "PASS" : "FAIL", {
    details: equal ? ["inventarios identicos"] : [JSON.stringify(diff)],
    hash: inventoryDigest(clean),
  });
} else {
  addGate("reproducible-clean-vs-incremental", "Build limpio == build incremental (SHA-256)", "NOT_RUN", {
    details: ["faltan inventarios limpio o incremental"],
  });
}

const finalInventory = clean || incremental;
const finalTrusted = cleanVerify.status === "PASS" || prodVerify.status === "PASS";
const finalManifest = readJson(join(DIST, "manifest.json"));

// 5. Postura del artefacto final de producto.
const artifactDetails = [];
if (!finalTrusted || !finalInventory) {
  for (const [id, title] of [
    ["manifest-posture", "Manifiesto MV3 de producto"],
    ["runtime-complete", "Runtime first-party completo"],
    ["no-test-artifacts", "Sin paginas/artefactos de prueba"],
    ["no-model-artifacts", "Sin modelos/pesos empaquetados"],
    ["no-dev-artifacts", "Sin artefactos de desarrollo"],
    ["no-lab-vendor", "Sin vendor web de laboratorio"],
    ["no-lab-references", "Sin referencias al laboratorio ni rutas absolutas"],
    ["no-first-party-urls", "Sin URLs en codigo propio"],
  ]) {
    addGate(id, title, "NOT_RUN", { details: ["build de producto no verificado"] });
  }
} else {
  const issues = finalManifest ? manifestProblems(finalManifest, { lab: false }) : ["manifest ausente o ilegible"];
  const perms = finalManifest && Array.isArray(finalManifest.permissions) ? finalManifest.permissions : [];
  for (const p of REQUIRED_PERMISSIONS) if (!perms.includes(p)) issues.push("falta permiso: " + p);
  addGate("manifest-posture", "Manifiesto MV3 de producto", issues.length ? "FAIL" : "PASS", {
    details: issues,
    hash: sha256File(join(DIST, "manifest.json")),
  });

  const missing = REQUIRED_RUNTIME.filter((f) => !existsSync(join(DIST, ...f.split("/"))));
  addGate("runtime-complete", "Runtime first-party completo", missing.length ? "FAIL" : "PASS", {
    details: missing.map((f) => "falta " + f),
  });

  const testArtifacts = finalInventory.filter((f) => TEST_ARTIFACT_RE.test(f.path)).map((f) => f.path);
  addGate("no-test-artifacts", "Sin paginas/artefactos de prueba", testArtifacts.length ? "FAIL" : "PASS", {
    details: testArtifacts,
  });

  const models = finalInventory.filter((f) => isModelArtifact(f.path)).map((f) => f.path);
  addGate("no-model-artifacts", "Sin modelos/pesos empaquetados", models.length ? "FAIL" : "PASS", {
    details: models,
  });

  const devArtifacts = finalInventory.filter((f) => isDevArtifact(f.path)).map((f) => f.path);
  addGate("no-dev-artifacts", "Sin artefactos de desarrollo", devArtifacts.length ? "FAIL" : "PASS", {
    details: devArtifacts,
  });

  const labVendor = LAB_VENDOR_PATHS.filter((p) => existsSync(join(DIST, ...p.split("/"))));
  addGate("no-lab-vendor", "Sin vendor web de laboratorio", labVendor.length ? "FAIL" : "PASS", {
    details: labVendor,
  });

  const urls = [];
  const labRefs = [];
  for (const f of finalInventory) {
    if (f.path.startsWith("vendor/")) continue;
    const ext = f.path.slice(f.path.lastIndexOf(".")).toLowerCase();
    if (!TEXT_EXT.has(ext) || f.bytes > 2 * 1024 * 1024) continue;
    let text = "";
    try { text = readFileSync(join(DIST, ...f.path.split("/")), "utf8"); } catch { continue; }
    for (const u of findUrls(text)) urls.push({ path: f.path, url: u });
    for (const ref of findLabReferences(text)) labRefs.push({ path: f.path, ref });
  }
  addGate("no-lab-references", "Sin referencias al laboratorio ni rutas absolutas", labRefs.length ? "FAIL" : "PASS", {
    details: labRefs.slice(0, 10).map((r) => r.path + " -> " + r.ref),
  });
  addGate("no-first-party-urls", "Sin URLs en codigo propio", urls.length ? "FAIL" : "PASS", {
    details: urls.slice(0, 10).map((u) => u.path + " -> " + u.url),
  });
  artifactDetails.push(...urls, ...labRefs);
}

// 6. Avisos de terceros: fuente + vendor distribuido.
const noticesSource = join(ROOT, "THIRD-PARTY-NOTICES.md");
const noticeIssues = [];
let noticesText = "";
if (!existsSync(noticesSource)) noticeIssues.push("falta THIRD-PARTY-NOTICES.md");
else {
  noticesText = readFileSync(noticesSource, "utf8");
  if (!/Moonshine/i.test(noticesText)) noticeIssues.push("THIRD-PARTY-NOTICES.md no menciona Moonshine");
  if (!/ONNX Runtime/i.test(noticesText)) noticeIssues.push("THIRD-PARTY-NOTICES.md no menciona ONNX Runtime");
}
const vendorNotice = join(DIST, "vendor", "moonshine", "NOTICE");
const vendorOrt = join(DIST, "vendor", "moonshine", "ONNX-RUNTIME-LICENSE.txt");
const vendorMoonshineLicense = join(DIST, "vendor", "moonshine", "MOONSHINE-LICENSE.txt");
if (finalTrusted) {
  let vendorText = "";
  if (!existsSync(vendorNotice)) noticeIssues.push("falta dist/vendor/moonshine/NOTICE");
  else {
    vendorText = readFileSync(vendorNotice, "utf8");
    if (!/ONNX Runtime/i.test(vendorText)) {
      noticeIssues.push("NOTICE no menciona ONNX Runtime embebido");
    }
  }
  if (!existsSync(vendorOrt)) noticeIssues.push("falta ONNX-RUNTIME-LICENSE.txt");
  if (!existsSync(vendorMoonshineLicense)) {
    noticeIssues.push("falta MOONSHINE-LICENSE.txt");
  } else {
    const mit = vendorText + "\n" + readFileSync(vendorMoonshineLicense, "utf8");
    if (!/Permission is hereby granted/i.test(mit) || !/THE SOFTWARE IS PROVIDED/i.test(mit)) {
      noticeIssues.push("no se conserva el texto de permiso MIT de Moonshine");
    }
  }
}
addGate("third-party-notices", "Avisos de terceros presentes y coherentes", noticeIssues.length ? "FAIL" : "PASS", {
  details: noticeIssues,
  hash: sha256File(noticesSource),
});

// 7. Version declarada / lockfile / manifiesto.
const pkg = readJson(join(ROOT, "package.json"));
const lock = readJson(join(ROOT, "package-lock.json"));
const srcManifest = readJson(join(ROOT, "src", "manifest.json"));
const versionIssues = pkg && lock && srcManifest
  ? versionCoherence(pkg, lock, srcManifest)
  : ["package.json, package-lock.json o src/manifest.json ilegible"];
if (finalManifest && pkg && finalManifest.version !== pkg.version) {
  versionIssues.push("dist manifest (" + finalManifest.version + ") != package.json (" + pkg.version + ")");
}
addGate("version-coherence", "Version package.json = lockfile = manifiesto", versionIssues.length ? "FAIL" : "PASS", {
  details: versionIssues,
  hash: pkg ? sha256File(join(ROOT, "package.json")) : null,
});

// Dependencia de desarrollo fuera del paquete de produccion.
const depIssues = [];
if (pkg) {
  if (pkg.dependencies && Object.prototype.hasOwnProperty.call(pkg.dependencies, "@huggingface/transformers")) {
    depIssues.push("@huggingface/transformers esta en dependencies");
  }
  if (!pkg.devDependencies || !Object.prototype.hasOwnProperty.call(pkg.devDependencies, "@huggingface/transformers")) {
    depIssues.push("@huggingface/transformers no esta en devDependencies");
  }
  if (pkg.dependencies && Object.keys(pkg.dependencies).length === 0) depIssues.push("dependencies vacia");
}
depIssues.push(...lockDevProblems(lock));
addGate("dependency-separation", "@huggingface/transformers solo en devDependencies y lock coherente", depIssues.length ? "FAIL" : "PASS", {
  details: depIssues,
  hash: lock ? sha256File(join(ROOT, "package-lock.json")) : null,
});

// 8. Workflow de CI (local, sin credenciales).
const ciPath = join(ROOT, ".github", "workflows", "ci.yml");
const ciIssues = [];
if (!existsSync(ciPath)) ciIssues.push("falta .github/workflows/ci.yml");
else {
  const ci = readFileSync(ciPath, "utf8");
  if (!/node-version:\s*["']?22["']?/.test(ci)) ciIssues.push("CI no fija Node 22");
  if (!/run:\s*npm ci\b/.test(ci)) ciIssues.push("CI no instala con npm ci");
  if (!/run:\s*npm run ci\b/.test(ci)) ciIssues.push("CI no ejecuta npm run ci");
  if (!/timeout-minutes:/.test(ci)) ciIssues.push("CI sin timeout-minutes");
  if (!/permissions:\s*\n\s+contents:\s*read/.test(ci)) ciIssues.push("CI sin permissions contents:read");
  if (!/persist-credentials:\s*false/.test(ci)) ciIssues.push("checkout conserva credenciales");
  if (/pull_request_target\s*:/.test(ci)) ciIssues.push("CI usa pull_request_target");
}
addGate("ci-workflow", "Workflow de CI compatible con Node 22", ciIssues.length ? "FAIL" : "PASS", {
  details: ciIssues,
  hash: sha256File(ciPath),
});

// 9. npm audit: produccion (gate opcional) y desarrollo (informativo, separado).
function runNpmAudit(id, extraArgs) {
  try {
    const r = spawnSync("npm", ["audit", "--json", ...extraArgs], {
      cwd: ROOT,
      shell: process.platform === "win32",
      timeout: 120000,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      env: process.env,
    });
    const parsed = parseJsonOutput(r.stdout);
    const entry = {
      ran: true, status: r.status, signal: r.signal || null,
      error: r.error ? String(r.error.message || r.error) : null,
      stderrTail: tail(r.stderr, 1000),
      vulnerabilities: parsed && parsed.metadata ? parsed.metadata.vulnerabilities : null,
      dependencies: parsed && parsed.metadata ? parsed.metadata.dependencies : null,
    };
    if (!parsed) {
      warn("npm audit " + id + " no devolvio JSON; salida no interpretada");
      addGate(id, "npm audit " + (extraArgs.includes("--omit=dev") ? "de produccion" : "de desarrollo") + " (informativo)", "NOT_RUN", {
        required: false, exitCode: r.status, details: ["sin JSON interpretable"],
      });
      return entry;
    }
    const total = entry.vulnerabilities ? Number(entry.vulnerabilities.total || 0) : 0;
    const production = extraArgs.includes("--omit=dev");
    if (total > 0) {
      warn("npm audit (" + (production ? "produccion" : "desarrollo") + "): " +
        total + " avisos (sin auto-fix)");
    }
    addGate(id, "npm audit " + (production ? "de produccion" : "de desarrollo") + " (informativo)", total > 0 ? "FAIL" : "PASS", {
      required: false,
      exitCode: r.status,
      details: total > 0 ? ["vulnerabilidades " + (production ? "de produccion" : "de desarrollo") + ": " + total] : [],
    });
    return entry;
  } catch (e) {
    warn("npm audit " + id + " no disponible (red/entorno); no bloquea");
    addGate(id, "npm audit " + (extraArgs.includes("--omit=dev") ? "de produccion" : "de desarrollo") + " (informativo)", "NOT_RUN", {
      required: false, details: [String((e && e.message) || e)],
    });
    return { ran: true, error: String((e && e.message) || e) };
  }
}
const npmAudit = runNpmAudit("dependency-audit", ["--omit=dev"]);
const npmAuditDev = runNpmAudit("dependency-audit-dev", []);

// 10. Bloqueos humanos: licencia, T1 y CI remota.
const licensePath = join(ROOT, "LICENSE");
const licenseDeclared = pkg ? pkg.license : null;
let licenseStatus = "BLOCKED";
const licenseDetails = [];
if (!existsSync(licensePath)) {
  licenseDetails.push("no existe LICENSE: decision del titular pendiente");
} else if (!licenseDeclared || licenseDeclared === "ISC") {
  licenseDetails.push("LICENSE presente pero package.json sigue en ISC/provisional");
} else {
  licenseStatus = "PASS";
  licenseDetails.push("LICENSE presente y license declarada: " + licenseDeclared);
}
addGate("license-decision", "Decision de licencia de producto", licenseStatus, {
  details: licenseDetails,
  hash: sha256File(licensePath),
});

let t1Status = "BLOCKED";
const t1Details = [];
let t1Evidence = null;
const t1Archive = join(LAB_ROOT, "g4p4", "evidence-archive");
const t1Validator = join(LAB_ROOT, "tools", "acceptance", "validate-t1.mjs");
const expectedDistDigest = finalTrusted && finalInventory ? inventoryDigest(finalInventory) : null;
if (!existsSync(t1Archive)) {
  t1Details.push("sin archivo T1 en " + t1Archive);
} else {
  let entries = [];
  try {
    entries = readdirSync(t1Archive)
      .filter((f) => f.endsWith(".meta.json"))
      .map((f) => ({ f, meta: readJson(join(t1Archive, f)) }))
      .sort((a, b) => (Date.parse((b.meta && b.meta.archivedAt) || "") || 0) -
        (Date.parse((a.meta && a.meta.archivedAt) || "") || 0));
  } catch { entries = []; }
  for (const { f, meta } of entries) {
    const issues = t1AcceptanceProblems(meta, {
      distDigest: expectedDistDigest,
      archiveDir: t1Archive,
    });
    if (!expectedDistDigest) issues.push("dist de producto no verificado: T1 no evaluable");
    const archivedPath = meta && meta.archived ? resolve(meta.archived) : null;
    if (archivedPath && existsSync(archivedPath)) {
      const actual = sha256File(archivedPath);
      if (!meta.archivedSha256 || actual !== meta.archivedSha256) {
        issues.push("sha256 del archivo archivado no coincide");
      }
      if (existsSync(t1Validator)) {
        const vr = spawnSync(process.execPath, [t1Validator, archivedPath, "--json"], {
          encoding: "utf8", timeout: 60000, maxBuffer: 8 * 1024 * 1024,
        });
        const vj = parseJsonOutput(vr.stdout);
        if (!vj || vj.verdict !== "PASS") {
          issues.push("el validador T1 no confirma PASS sobre el archivo archivado");
        }
      } else {
        issues.push("falta validate-t1.mjs en el laboratorio");
      }
    } else {
      issues.push("archivo T1 archivado ausente o ilegible");
    }
    if (issues.length === 0) {
      t1Status = "PASS";
      t1Evidence = join(t1Archive, f);
      t1Details.push("PASS archivado, verificado y ligado al dist " + String(expectedDistDigest).slice(0, 12));
      break;
    }
    if (t1Details.length === 0) {
      t1Details.push("candidata " + f + " rechazada: " + issues.join("; "));
    }
  }
  if (t1Status !== "PASS") {
    t1Details.push("no hay evidencia T1 archivada con PASS + procedencia + integridad + dist vigente");
  }
}
addGate("t1-acceptance", "Aceptacion T1 con operador humano", t1Status, {
  details: t1Details,
  evidence: t1Evidence,
});
if (t1Status !== "PASS") block("T1 BLOCKED: requiere operador humano, gesto real y audio audible");

let remoteCi = { status: "NOT_RUN", details: [] };
const gh = spawnSync("gh", ["--version"], { encoding: "utf8", timeout: 10000 });
const remote = git(["remote", "-v"]);
if (!remote.stdout) remoteCi.details.push("sin remoto configurado");
if (gh.status === 0) remoteCi.details.push("gh disponible; no se consulto la API ni se hizo push");
else remoteCi.details.push("gh no disponible");
remoteCi.details.push("CI remota requiere push y credenciales: no ejecutada");
addGate("remote-ci", "CI remota verificada", "NOT_RUN", { details: remoteCi.details });
block("CI remota NOT_RUN: requiere push y credenciales");

// 11. Integridad del repositorio, indice, stash y forensics durante el audit.
const statusAfter = git(["status", "--porcelain=v1"]);
const stagedAfter = git(["diff", "--cached", "--stat"]);
const stagedHashAfter = stagedAfter.status === 0 ? sha256(stagedAfter.stdout) : null;
const statusSummaryAfter = statusSummary(statusAfter.status === 0 ? statusAfter.stdout : null);
const writeTreeAfterResult = git(["write-tree"]);
const writeTreeAfter = writeTreeAfterResult.status === 0 ? writeTreeAfterResult.stdout : null;
const stashAfterResult = git(["stash", "list", "--format=%gd|%H|%gs"]);
const stashAfter = stashAfterResult.status === 0 ? stashAfterResult.stdout : null;
const forensicsAfter = safeInventory(forensicsDir);
const forensicsDigestBefore = forensicsBefore ? inventoryDigest(forensicsBefore) : null;
const forensicsDigestAfter = forensicsAfter ? inventoryDigest(forensicsAfter) : null;
const repoIssues = [];
if (gitStatusBefore === null || statusAfter.status !== 0) repoIssues.push("git status no disponible");
else if (gitStatusBefore !== statusAfter.stdout) repoIssues.push("git status cambio durante la auditoria");
if (stagedHashBefore === null || stagedHashAfter === null) repoIssues.push("huella del indice no disponible");
else if (stagedHashBefore !== stagedHashAfter) repoIssues.push("el indice staged cambio durante la auditoria");
if (!writeTreeBefore || !writeTreeAfter) repoIssues.push("git write-tree no disponible");
else if (writeTreeBefore !== writeTreeAfter) repoIssues.push("git write-tree cambio durante la auditoria");
if (stashBefore === null || stashAfter === null) repoIssues.push("stash no disponible");
else if (stashBefore !== stashAfter) repoIssues.push("el stash cambio durante la auditoria");
if (forensicsDigestBefore === null || forensicsDigestAfter === null) {
  repoIssues.push("forensics no disponible para verificar preservacion");
} else if (forensicsDigestBefore !== forensicsDigestAfter) {
  repoIssues.push("forensics cambio durante la auditoria");
}
addGate("repo-integrity", "Repositorio, indice, stash y forensics sin cambios durante la auditoria", repoIssues.length ? "FAIL" : "PASS", {
  details: repoIssues,
  hash: stagedHashAfter,
});

const postDistInventory = safeInventory(DIST);
const postDistManifest = readJson(join(DIST, "manifest.json"));
const postDistVariant = postDistManifest
  ? (Array.isArray(postDistManifest.host_permissions) && postDistManifest.host_permissions.length
    ? "laboratorio" : "producto")
  : "ausente";
const finalInventorySafe = postDistInventory || finalInventory;

const hashes = {
  packageJson: fileInfo(join(ROOT, "package.json")),
  packageLock: fileInfo(join(ROOT, "package-lock.json")),
  srcManifest: fileInfo(join(ROOT, "src", "manifest.json")),
  thirdPartyNotices: fileInfo(noticesSource),
  releaseAudit: fileInfo(join(ROOT, "scripts", "release-audit.mjs")),
  releaseAuditLib: fileInfo(join(ROOT, "scripts", "lib", "release-audit.mjs")),
  ciWorkflow: fileInfo(ciPath),
  distManifest: fileInfo(join(DIST, "manifest.json")),
  vendorNotice: fileInfo(vendorNotice),
  vendorOrtLicense: fileInfo(vendorOrt),
  log: fileInfo(LOG),
};

const summary = summarizeGates(gates);
const report = {
  schema: "subtitlex-release-audit",
  schemaVersion: 3,
  generatedAt: new Date().toISOString(),
  product: {
    name: pkg && pkg.name,
    version: pkg && pkg.version,
    license: licenseDeclared,
    node: process.version,
    platform: process.platform,
  },
  globalStatus: summary.status,
  releaseApproved: summary.approved,
  summary,
  gates,
  steps,
  failures,
  warnings,
  blockers,
  hashes,
  evidence: {
    json: OUT,
    log: LOG,
    t1: t1Evidence,
  },
  t1Acceptance: {
    status: t1Status,
    details: t1Details,
    evidence: t1Evidence,
    expectedDistDigest: expectedDistDigest,
  },
  preAuditDist: {
    files: preDistInfo.files,
    bytes: preDistInfo.bytes,
    digest: preDistInfo.digest,
    variant: preDistInfo.variant,
  },
  postAuditDist: {
    files: postDistInventory ? postDistInventory.length : 0,
    bytes: postDistInventory ? postDistInventory.reduce((a, f) => a + f.bytes, 0) : 0,
    digest: postDistInventory ? inventoryDigest(postDistInventory) : null,
    variant: postDistVariant,
  },
  dist: {
    files: finalInventorySafe ? finalInventorySafe.length : 0,
    bytes: finalInventorySafe ? finalInventorySafe.reduce((a, f) => a + f.bytes, 0) : 0,
    digest: finalInventorySafe ? inventoryDigest(finalInventorySafe) : null,
    inventory: finalInventorySafe,
  },
  lab: {
    files: labInventory ? labInventory.length : 0,
    bytes: labInventory ? labInventory.reduce((a, f) => a + f.bytes, 0) : 0,
    digest: labInventory ? inventoryDigest(labInventory) : null,
    inventory: labInventory,
  },
  forensics: {
    files: forensicsAfter ? forensicsAfter.length : 0,
    bytes: forensicsAfter ? forensicsAfter.reduce((a, f) => a + f.bytes, 0) : 0,
    digestBefore: forensicsDigestBefore,
    digestAfter: forensicsDigestAfter,
    preserved: !!(forensicsDigestBefore && forensicsDigestBefore === forensicsDigestAfter),
  },
  cleanVsIncremental: {
    equal: !!(diff && diff.missing.length === 0 && diff.extra.length === 0 && diff.changed.length === 0),
    diff,
    incrementalDigest: incremental ? inventoryDigest(incremental) : null,
    cleanDigest: clean ? inventoryDigest(clean) : null,
  },
  urlsInFirstParty: artifactDetails,
  npmAudit,
  npmAuditDev,
  git: {
    head: git(["rev-parse", "HEAD"]).stdout || null,
    branch: git(["rev-parse", "--abbrev-ref", "HEAD"]).stdout || null,
    statusBefore: gitStatusBefore,
    statusAfter: statusAfter.status === 0 ? statusAfter.stdout : null,
    statusSummaryBefore,
    statusSummaryAfter,
    stagedHashBefore,
    stagedHashAfter,
    writeTreeBefore,
    writeTreeAfter,
    stashBefore,
    stashAfter,
    stash: stashAfter,
    remote: remote.stdout || null,
  },
  remoteCi,
};

mkdirSync(dirname(OUT), { recursive: true });
mkdirSync(dirname(LOG), { recursive: true });

emit("\n# release-audit " + report.globalStatus +
  " (releaseApproved=" + report.releaseApproved + ")");
if (finalInventorySafe) {
  emit("# dist: " + report.dist.files + " ficheros, " + report.dist.bytes +
    " bytes, digest " + report.dist.digest);
}
emit("# gates: PASS=" + summary.counts.PASS + " FAIL=" + summary.counts.FAIL +
  " BLOCKED=" + summary.counts.BLOCKED + " NOT_RUN=" + summary.counts.NOT_RUN);
for (const w of warnings) emit(" WARN " + w);
for (const f of failures) emit(" FAIL " + f);
for (const b of blockers) emit(" BLOCKED " + b);
emit("# informe: " + OUT);
emit("# log: " + LOG);
writeFileSync(LOG, transcript.join("\n") + "\n");
report.hashes.log = fileInfo(LOG);
writeFileSync(OUT, JSON.stringify(report, null, 2) + "\n");

if (summary.status === "PASS") process.exit(0);
if (summary.status === "FAIL") process.exit(1);
if (summary.status === "BLOCKED") process.exit(3);
process.exit(4);
