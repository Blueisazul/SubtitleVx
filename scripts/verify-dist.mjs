// SubtitleVx — verificador del artefacto dist/ (post-build, sin dependencias).
//
// Comprueba que el build produce un artefacto cargable y libre de fugas del
// laboratorio antes de distribuirlo o cargarlo como unpacked.
//
//   node scripts/verify-dist.mjs [distDir]     (por defecto: <root>/dist)
//
// Exit 0 solo si:
//   - dist/manifest.json es MV3, con version numerica y permisos minimos.
//   - existen los ficheros de runtime necesarios.
//   - ningun fichero de dist contiene rutas absolutas del laboratorio/maquina,
//     perfiles, evidencias ni referencias a forensics/audit/evidence.
//
// v1: artefacto de producto, sin rutas del laboratorio.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, relative, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findLabHostPermissions } from "./lib/manifest-variant.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const ARGS = process.argv.slice(2);
// Iter13: postura esperada del manifest. Por defecto PRODUCTO (sin permisos de
// laboratorio). Con `--lab` (o SVX_LAB_MANIFEST=1) se exige el host_permission
// de laboratorio, coherente con `node scripts/build.mjs --lab`.
const LAB_MANIFEST = ARGS.includes("--lab") || process.env.SVX_LAB_MANIFEST === "1";
const DIST = resolve(ARGS.find((a) => a !== "--lab") ?? join(ROOT, "dist"));

const REQUIRED_FILES = [
  "manifest.json",
  "service-worker.js",
  "popup.js",
  "popup.html",
  "popup.css",
  "prepare.js",
  "prepare.html",
  "prepare.css",
  "moonshine-e2e-offscreen.js",
  "moonshine-e2e-offscreen.html",
  join("audio", "pcm-worklet.js"),
  join("audio", "pcm16.js"),
  join("audio", "pcm-decode.js"),
  join("shared", "messages.js"),
  join("shared", "translation-ux.js"),
  join("shared", "translation-recheck.js"),
  join("shared", "translation-scheduler.js"),
  join("translation", "chrome-translator-engine.js"),
  join("surface", "surface-content.js"),
];

// Scripts cargados como clásicos por Chrome (SW registrado sin "type":"module"
// y scripts <script src>): cualquier import/export de nivel superior rompería
// el registro/ejecución. El build los genera clásicos; el verificador lo exige
// también sobre un dist producido por otras vías.
const CLASSIC_SCRIPTS = [
  "service-worker.js", "popup.js", "prepare.js", "surface/surface-content.js",
  "audio/pcm16.js", "shared/translation-ux.js",
];

const REQUIRED_PERMISSIONS = ["tabCapture", "offscreen", "activeTab", "scripting"];

// Patrones que nunca deben aparecer en NINGUN fichero de dist.
const FORBIDDEN_ANYWHERE = [/SubtitleVxLab/, /InterpreterLab/, /C:\\Users/, /C:\/Users/];
// Patrones prohibidos en el codigo propio (se excluye vendor/: los .map de
// terceros embeben rutas del entorno de build de sus autores).
const FORBIDDEN_FIRSTPARTY = [
  /forensics\//,
  /evidence\//,
  /audit\//,
  /[A-Za-z]:\\/, // ruta absoluta Windows
  /\/(home|Users)\//, // ruta absoluta Unix
  // Iter18: un endpoint local con esquema es una fuga del arnés, aunque esté en
  // un comentario. Se permite mencionar "127.0.0.1" sin URL (p. ej. la nota de
  // tabCapture), pero no una URL navegable/fetchable.
  /\b(?:https?|wss?):\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\//i,
  // Etapa 3B: prohibir URLs de descarga remota de modelos ASR en código propio.
  /download\.moonshine\.ai/i,
];

// Iter18: páginas/helpers de prueba no forman parte del runtime distribuido.
const FORBIDDEN_TEST_ARTIFACT = /(^|\/)(?:[^/]*-test(?:\.[^/]+)?|moonshine-mv3-env\.[^/]+|samples\/)/i;

// Iter19: artefactos de desarrollo (fuentes TS, mapas, metadatos de paquete o
// node_modules) no deben viajar en el artefacto distribuido.
const FORBIDDEN_DEV_ARTIFACT = /(^|\/)(?:node_modules|\.git)(\/|$)|(^|\/)package\.json$|\.(?:ts|tsx|map)$/i;

const SKIP_EXT = new Set([".wasm"]);
const MAX_SCAN_BYTES = 2 * 1024 * 1024;

const failures = [];
function fail(msg) {
  failures.push(msg);
}

function walk(dir, out = []) {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

function checkManifest() {
  const p = join(DIST, "manifest.json");
  if (!existsSync(p)) return fail("falta dist/manifest.json");
  let m;
  try {
    m = JSON.parse(readFileSync(p, "utf8"));
  } catch (e) {
    return fail("dist/manifest.json no es JSON valido: " + e.message);
  }
  if (m.manifest_version !== 3) fail("manifest_version != 3 (debe ser MV3)");
  if (!/^\d+(\.\d+){0,3}$/.test(String(m.version ?? ""))) {
    fail("manifest.version no numerica (Chrome la rechazaria): " + m.version);
  }
  if (!Array.isArray(m.permissions)) {
    fail("manifest.permissions ausente");
  } else {
    for (const perm of REQUIRED_PERMISSIONS) {
      if (!m.permissions.includes(perm)) fail("manifest sin permiso requerido: " + perm);
    }
  }
  if (!m.background || !m.background.service_worker) fail("manifest sin background.service_worker");
  const csp = m.content_security_policy && m.content_security_policy.extension_pages;
  if (typeof csp !== "string") {
    fail("manifest sin content_security_policy.extension_pages");
  } else {
    if (!/script-src\s+'self'/.test(csp) || !/'wasm-unsafe-eval'/.test(csp)) {
      fail("CSP sin script-src 'self' + wasm-unsafe-eval para el WASM local");
    }
    if (/(^|;|\s)'unsafe-eval'/.test(csp)) fail("CSP permite unsafe-eval (no permitido)");
    if (!/object-src\s+'none'/.test(csp)) fail("CSP sin object-src 'none'");
  }
}

// Iter13: separación de privilegios producto vs. laboratorio. El permiso de
// laboratorio (host_permissions a 127.0.0.1/localhost) solo lo usa el modo
// `buffer` del lab; el artefacto de PRODUCTO no debe declararlo (privilegio
// mínimo) y el artefacto de LABORATORIO (`--lab`) debe declararlo para servir
// el sample. La misma definición la usa build.mjs (lib/manifest-variant.mjs).
function checkHostPermissions() {
  const p = join(DIST, "manifest.json");
  if (!existsSync(p)) return;
  let m;
  try { m = JSON.parse(readFileSync(p, "utf8")); } catch { return; }
  const lab = findLabHostPermissions(m);
  const declaredHosts = [
    ...(Array.isArray(m.host_permissions) ? m.host_permissions : []),
    ...(Array.isArray(m.optional_host_permissions) ? m.optional_host_permissions : []),
  ];
  if (LAB_MANIFEST) {
    if (lab.length === 0) {
      fail("modo lab: falta host_permissions de laboratorio (127.0.0.1/localhost) para el modo buffer");
    }
    const unexpected = declaredHosts.filter((h) => !lab.includes(h));
    if (unexpected.length > 0) {
      fail("modo lab: host permissions ajenos al laboratorio: " + unexpected.join(", "));
    }
  } else if (declaredHosts.length > 0) {
    // Iter18: el producto no declara NINGÚN host permission (ni siquiera
    // opcional). Antes solo se detectaba una URL 127.0.0.1/localhost, por lo
    // que un host arbitrario pasaba la verificación.
    fail("host_permissions en artefacto de producto: " + declaredHosts.join(", ") +
      " (el producto no debe declarar hosts; usa el build --lab para el artefacto de laboratorio)");
  }
}

function checkRequiredFiles() {
  for (const f of REQUIRED_FILES) {
    if (!existsSync(join(DIST, f))) fail("falta fichero de runtime: " + f);
  }
}

// Los scripts clásicos no pueden contener import/export de nivel superior.
function checkClassicScripts() {
  for (const f of CLASSIC_SCRIPTS) {
    const p = join(DIST, f);
    if (!existsSync(p)) continue;
    let s;
    try { s = readFileSync(p, "utf8"); } catch { continue; }
    const bad = s.split("\n").find((l) => /^\s*(export|import)\b/.test(l));
    if (bad) fail("sintaxis de modulo ES en script clásico " + f + ": " + bad.trim().slice(0, 80));
  }
}

function checkNoTestArtifacts() {
  for (const p of walk(DIST)) {
    const rel = relative(DIST, p).replace(/\\/g, "/");
    if (FORBIDDEN_TEST_ARTIFACT.test(rel)) {
      fail("artefacto de prueba en dist: " + rel + " (no forma parte del runtime)");
    }
  }
}

function checkNoDevArtifacts() {
  for (const p of walk(DIST)) {
    const rel = relative(DIST, p).replace(/\\/g, "/");
    if (FORBIDDEN_DEV_ARTIFACT.test(rel)) {
      fail("artefacto de desarrollo en dist: " + rel);
    }
  }
}

function checkLeakage() {
  const files = walk(DIST);
  const scan = (patterns, firstPartyOnly) => {
    for (const p of files) {
      const rel = relative(DIST, p).replace(/\\/g, "/");
      if (firstPartyOnly && (rel === "vendor" || rel.startsWith("vendor/"))) continue;
      // El host de laboratorio del manifest (modo --lab) es legítimo y ya está
      // validado por checkHostPermissions; no se trata como fuga de código.
      if (firstPartyOnly && rel === "manifest.json") continue;
      const ext = extname(p).toLowerCase();
      if (SKIP_EXT.has(ext)) continue;
      let s;
      try {
        if (statSync(p).size > MAX_SCAN_BYTES) continue;
        s = readFileSync(p, "utf8");
      } catch {
        continue;
      }
      for (const re of patterns) {
        if (re.test(s)) fail("fuga de laboratorio en " + rel + ": " + re);
      }
    }
  };
  scan(FORBIDDEN_ANYWHERE, false);
  scan(FORBIDDEN_FIRSTPARTY, true);
}

// Iter10: el vendor web de laboratorio (@huggingface/transformers +
// onnxruntime-web/-common) NO debe estar en el artefacto. Ningún fichero de
// runtime lo importa (el MVP usa Moonshine vía ./vendor/moonshine); solo servía
// a páginas *-test que no se empaquetan (ver build.mjs). Prohibir su presencia
// evita reintroducir ~87 MB de código muerto en el dist.
const FORBIDDEN_DIST_PATHS = ["vendor/transformers", "vendor/ort", "vendor/ort-common"];

function checkNoLabVendor() {
  for (const rel of FORBIDDEN_DIST_PATHS) {
    if (existsSync(join(DIST, ...rel.split("/")))) {
      fail("vendor de laboratorio presente en dist: " + rel + " (no lo usa el runtime)");
    }
  }
}

// Iter11: el binding Moonshine distribuido es MIT y su paquete npm no trae
// LICENSE: el aviso de atribución (licencia+copyright+SHAs) debe viajar con el
// vendor. Si hay vendor/moonshine, se exige NOTICE junto a él.
function checkAttribution() {
  const vendor = join(DIST, "vendor", "moonshine");
  if (!existsSync(vendor)) return;
  const notice = join(vendor, "NOTICE");
  if (!existsSync(notice)) {
    fail("falta vendor/moonshine/NOTICE (atribución MIT del binding distribuido)");
    return;
  }
  // Iter13: el binding distribuido linka ONNX Runtime (MIT, Microsoft) dentro
  // de moonshine.wasm. El NOTICE empaquetado debe conservar la divulgación de
  // esa dependencia embebida (evita que se sustituya por un aviso solo-Moonshine
  // que borre el residual de terceros pendiente).
  let text = "";
  try { text = readFileSync(notice, "utf8"); } catch { return; }
  if (!/ONNX Runtime/i.test(text)) {
    fail("vendor/moonshine/NOTICE no menciona ONNX Runtime (dependencia embebida en el wasm)");
  }
  const moonshineLicense = join(vendor, "MOONSHINE-LICENSE.txt");
  if (!existsSync(moonshineLicense)) {
    fail("falta vendor/moonshine/MOONSHINE-LICENSE.txt (texto MIT completo del binding)");
  } else {
    const mit = text + "\n" + readFileSync(moonshineLicense, "utf8");
    if (!/Permission is hereby granted/i.test(mit) || !/THE SOFTWARE IS PROVIDED/i.test(mit)) {
      fail("el aviso distribuido no conserva el texto de permiso MIT de Moonshine");
    }
  }
  // Iter13: el aviso MIT de ONNX Runtime (tercero embebido) debe viajar con el
  // binding distribuido (texto oficial verificado, ver cabecera de procedencia).
  if (!existsSync(join(vendor, "ONNX-RUNTIME-LICENSE.txt"))) {
    fail("falta vendor/moonshine/ONNX-RUNTIME-LICENSE.txt (aviso MIT de ONNX Runtime embebido)");
  }
}

// Iter17: el vendor Moonshine no debe arrastrar artefactos de BUILD
// (declaraciones TS y source maps) que no se ejecutan. El runtime consume solo
// .js/.mjs/.wasm y los avisos legales; mantener .d.ts/.map infla el artefacto
// sin aportar funcionalidad. El build los poda (pruneVendorBuildArtifacts);
// su presencia delata un dist no reproducible o manipulado a mano.
function checkVendorNoBuildArtifacts() {
  const vendor = join(DIST, "vendor", "moonshine");
  if (!existsSync(vendor)) return;
  for (const p of walk(vendor)) {
    const rel = relative(DIST, p).replace(/\\/g, "/");
    if (/\.d\.ts(\.map)?$|\.js\.map$/.test(rel)) {
      fail("artefacto de build en vendor: " + rel + " (.d.ts/.map sin uso en runtime)");
    }
  }
}

if (!existsSync(DIST)) {
  console.error("verify-dist: no existe el directorio " + DIST);
  process.exit(2);
}

checkManifest();
checkRequiredFiles();
checkClassicScripts();
checkNoLabVendor();
checkAttribution();
checkVendorNoBuildArtifacts();
checkHostPermissions();
checkNoTestArtifacts();
checkNoDevArtifacts();
checkLeakage();

if (failures.length > 0) {
  console.error("# verify-dist FALLÓ (" + failures.length + " problemas):");
  for (const f of failures) console.error(" - " + f);
  process.exit(1);
}
console.log("# verify-dist OK: manifiesto MV3 valido, runtime completo, sin fugas de laboratorio" +
  (LAB_MANIFEST ? " [modo LAB]" : " [producto]"));
