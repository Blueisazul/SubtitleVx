// SubtitleVx — helpers puros del audit de release (Iter18).
// Sin Chrome, sin red y sin estado: el script de audit los usa sobre dist/ y
// las pruebas los validan con fixtures temporales.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { findLabHostPermissions } from "./manifest-variant.mjs";

export const REQUIRED_PERMISSIONS = ["tabCapture", "offscreen", "activeTab", "scripting"];

// URL con esquema y host: cualquier URL en código propio es una superficie que
// debe revisarse. El producto no necesita ninguna para funcionar offline.
const URL_RE = /\b(?:https?|wss?):\/\/[^\s"'<>)]+/gi;

export function findUrls(text) {
  return [...String(text).matchAll(URL_RE)].map((m) => m[0]);
}

// Iter19: referencias al laboratorio o a rutas de la máquina de build. El
// artefacto de producto no debe mencionar el arnés, sus evidencias ni rutas
// absolutas (misma política que verify-dist, comprobada también en el audit).
const LAB_REF_RE =
  /SubtitleVxLab|InterpreterLab|forensics[\\/]|evidence[\\/]|audit[\\/]|\b[A-Za-z]:[\\/](?![\\/])|\/(?:home|Users)\//g;

export function findLabReferences(text) {
  return [...String(text).matchAll(LAB_REF_RE)].map((m) => m[0]);
}

// Iter20: el lockfile debe clasificar como dev el arbol de transformers. Si se
// regenera con --omit=dev, npm puede perder la marca `dev:true` y `npm audit
// --omit=dev` audita paquetes de desarrollo como si fueran de produccion.
export const DEV_ONLY_PACKAGES = [
  "@huggingface/transformers", "onnxruntime-node", "sharp",
  "global-agent", "roarr", "sprintf-js",
];

export function lockDevProblems(lock, names = DEV_ONLY_PACKAGES) {
  const issues = [];
  if (!lock || typeof lock !== "object" || !lock.packages) {
    return ["package-lock sin packages"];
  }
  for (const name of names) {
    const entry = lock.packages["node_modules/" + name];
    if (!entry) continue;
    if (entry.dev !== true) {
      issues.push("lock: " + name + " no esta marcado dev:true");
    }
  }
  return issues;
}

// Iter20: validacion de un sidecar T1 archivado. No sustituye al colector ni
// convierte evidencia sintetica en aceptacion; comprueba que el archivo declara
// el mismo artefacto y que la cadena de custodia quedo completa.
export function t1AcceptanceProblems(meta, opts = {}) {
  const issues = [];
  if (!meta || typeof meta !== "object") return ["meta T1 ausente o ilegible"];
  if (meta.finalVerdict !== "PASS") issues.push("finalVerdict != PASS");
  if (meta.validator && meta.validator.verdict !== "PASS") {
    issues.push("validator.verdict != PASS");
  }
  if (meta.operatorConfirmed !== true) issues.push("sin confirmacion explicita del operador");
  if (meta.autoObserved !== true) issues.push("evidencia no auto-observada");
  if (meta.integrityOk !== true) issues.push("integridad del archivo archivado no verificada");
  if (!/^[0-9a-f]{64}$/.test(String(meta.sha256 || ""))) issues.push("sha256 de origen invalido");
  if (!/^[0-9a-f]{64}$/.test(String(meta.archivedSha256 || ""))) issues.push("sha256 archivado invalido");
  if (meta.sha256 && meta.archivedSha256 && meta.sha256 !== meta.archivedSha256) {
    issues.push("sha256 origen != sha256 archivado");
  }
  const prov = meta.provenance;
  if (!prov || prov.ok !== true) issues.push("procedencia no verificada");
  if (opts.distDigest) {
    if (!prov || prov.distDigest !== opts.distDigest) {
      issues.push("la evidencia no corresponde al dist verificado");
    }
  }
  if (opts.archiveDir && meta.archived) {
    const rel = relative(resolve(opts.archiveDir), resolve(meta.archived));
    if (rel.startsWith("..") || resolve(opts.archiveDir) === resolve(meta.archived)) {
      issues.push("archivo T1 fuera del directorio de evidencia");
    }
  }
  return issues;
}

export function manifestProblems(m, opts = {}) {
  const lab = opts.lab === true;
  const issues = [];
  if (!m || typeof m !== "object") return ["manifest ausente o no es objeto"];
  if (m.manifest_version !== 3) issues.push("manifest_version != 3");
  if (!/^\d+(\.\d+){0,3}$/.test(String(m.version ?? ""))) {
    issues.push("version no numerica: " + m.version);
  }
  if (!m.background || !m.background.service_worker) {
    issues.push("falta background.service_worker");
  }
  const perms = Array.isArray(m.permissions) ? m.permissions : [];
  for (const p of REQUIRED_PERMISSIONS) {
    if (!perms.includes(p)) issues.push("falta permiso requerido: " + p);
  }
  for (const p of perms) {
    if (!REQUIRED_PERMISSIONS.includes(p)) issues.push("permiso no revisado: " + p);
  }
  const hosts = [
    ...(Array.isArray(m.host_permissions) ? m.host_permissions : []),
    ...(Array.isArray(m.optional_host_permissions) ? m.optional_host_permissions : []),
  ];
  if (lab) {
    const expected = findLabHostPermissions(m);
    if (expected.length === 0) issues.push("modo lab sin host_permissions 127.0.0.1/localhost");
    for (const h of hosts) {
      if (!findLabHostPermissions({ host_permissions: [h] }).length) {
        issues.push("host permission ajeno al laboratorio: " + h);
      }
    }
  } else if (hosts.length > 0) {
    issues.push("producto con host_permissions: " + hosts.join(", "));
  }
  const csp = m.content_security_policy && m.content_security_policy.extension_pages;
  if (typeof csp !== "string") {
    issues.push("falta content_security_policy.extension_pages");
  } else {
    if (!/script-src\s+'self'/.test(csp) || !/'wasm-unsafe-eval'/.test(csp)) {
      issues.push("CSP sin script-src 'self' + wasm-unsafe-eval");
    }
    if (/(^|;|\s)'unsafe-eval'/.test(csp)) issues.push("CSP permite unsafe-eval");
    if (!/object-src\s+'none'/.test(csp)) issues.push("CSP sin object-src 'none'");
  }
  return issues;
}

export function isModelArtifact(rel) {
  // Pesos/modelos ejecutables. moonshine.wasm es código del runtime y se admite.
  return /\.(onnx|ort|gguf|safetensors|pt|pth|bin)$/i.test(rel.replace(/\\/g, "/"));
}

function walk(dir, out = []) {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

// Inventario determinista: orden por ruta, bytes y SHA-256 del contenido.
export function inventory(dir) {
  return walk(dir)
    .map((p) => {
      const data = readFileSync(p);
      return {
        path: relative(dir, p).replace(/\\/g, "/"),
        bytes: data.length,
        sha256: createHash("sha256").update(data).digest("hex"),
      };
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export function inventoryDigest(inv) {
  return createHash("sha256").update(JSON.stringify(inv)).digest("hex");
}

export function inventoryDiff(a, b) {
  const am = new Map(a.map((x) => [x.path, x]));
  const bm = new Map(b.map((x) => [x.path, x]));
  const missing = a.filter((x) => !bm.has(x.path)).map((x) => x.path);
  const extra = b.filter((x) => !am.has(x.path)).map((x) => x.path);
  const changed = a.filter((x) => {
    const y = bm.get(x.path);
    return y && (y.bytes !== x.bytes || y.sha256 !== x.sha256);
  }).map((x) => x.path);
  return { missing, extra, changed };
}

// ---------------------------------------------------------------------------
// Iter19: estados de gate y agregación (puro, sin IO).
// ---------------------------------------------------------------------------
export const GATE_STATUSES = ["PASS", "FAIL", "BLOCKED", "NOT_RUN"];

export function makeGate(id, title, status, opts = {}) {
  if (!GATE_STATUSES.includes(status)) {
    throw new Error("estado de gate inválido: " + status);
  }
  return {
    id,
    title,
    status,
    required: opts.required !== false,
    exitCode: Number.isInteger(opts.exitCode) ? opts.exitCode : null,
    details: opts.details || [],
    evidence: opts.evidence || null,
    hash: opts.hash || null,
  };
}

// Un gate obligatorio en FAIL/BLOCKED/NOT_RUN impide aprobar la release. El
// estado global conserva la causa más fuerte: FAIL > BLOCKED > NOT_RUN > PASS.
export function summarizeGates(gates) {
  const list = Array.isArray(gates) ? gates : [];
  const required = list.filter((g) => g.required !== false);
  const counts = { PASS: 0, FAIL: 0, BLOCKED: 0, NOT_RUN: 0 };
  for (const g of list) {
    if (!GATE_STATUSES.includes(g.status)) {
      throw new Error("estado de gate inválido: " + g.status);
    }
    counts[g.status]++;
  }
  const failingRequired = required.filter((g) => g.status === "FAIL");
  const blockedRequired = required.filter((g) => g.status === "BLOCKED");
  const notRunRequired = required.filter((g) => g.status === "NOT_RUN");
  let status = required.length === 0 ? "NOT_RUN" : "PASS";
  if (failingRequired.length > 0) status = "FAIL";
  else if (blockedRequired.length > 0) status = "BLOCKED";
  else if (notRunRequired.length > 0) status = "NOT_RUN";
  return {
    status,
    approved: status === "PASS",
    required: required.length,
    counts,
    failingRequired: failingRequired.map((g) => g.id),
    blockedRequired: blockedRequired.map((g) => g.id),
    notRunRequired: notRunRequired.map((g) => g.id),
  };
}

// Clasificación del resultado de un comando (puro): un comando no ejecutado,
// sin salida o con timeout NUNCA se convierte en PASS.
export function classifyStep(result, opts = {}) {
  const required = opts.required !== false;
  if (!result || result.skipped === true) return "NOT_RUN";
  if (result.timedOut === true) return "BLOCKED";
  const err = String(result.error || "");
  if (/ENOENT|not recognized|no se reconoce/i.test(err)) return required ? "FAIL" : "NOT_RUN";
  if (/ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONN|network|red/i.test(err + " " + String(result.stderr || ""))) {
    return "BLOCKED";
  }
  if (result.status === 0) return "PASS";
  return "FAIL";
}

// Coherencia versión declarada / lockfile / manifiesto. El manifiesto de Chrome
// exige una versión numérica; package.json y la raíz del lock deben coincidir.
export function versionCoherence(pkg, lock, manifest) {
  const issues = [];
  const pkgVersion = pkg && pkg.version;
  const lockVersion = lock && lock.packages && lock.packages[""] && lock.packages[""].version;
  const manifestVersion = manifest && manifest.version;
  if (!pkgVersion) issues.push("package.json sin version");
  if (!lockVersion) issues.push("package-lock sin version raíz");
  if (!manifestVersion) issues.push("manifest sin version");
  if (pkgVersion && !/^\d+(\.\d+){0,3}$/.test(String(pkgVersion))) {
    issues.push("package.json version no numérica: " + pkgVersion);
  }
  if (lockVersion && pkgVersion && lockVersion !== pkgVersion) {
    issues.push("package-lock (" + lockVersion + ") != package.json (" + pkgVersion + ")");
  }
  if (manifestVersion && pkgVersion && manifestVersion !== pkgVersion) {
    issues.push("manifest (" + manifestVersion + ") != package.json (" + pkgVersion + ")");
  }
  return issues;
}

// Artefactos que no forman parte del runtime distribuido.
export function isDevArtifact(rel) {
  const p = String(rel).replace(/\\/g, "/");
  return /(^|\/)(?:node_modules|\.git)(\/|$)/.test(p) ||
    /(^|\/)package\.json$/.test(p) ||
    /\.(?:ts|tsx|map|d\.ts)$/.test(p) ||
    /(^|\/)(?:\.DS_Store|Thumbs\.db)$/.test(p);
}
