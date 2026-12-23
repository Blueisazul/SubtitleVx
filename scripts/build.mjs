// Build mínimo PoC-0: tsc + copia de estáticos + validación de manifest.
// Sin bundler ni frameworks.
import { execSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, statSync, existsSync, writeFileSync, unlinkSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { withLabHostPermissions } from "./lib/manifest-variant.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SRC = join(ROOT, "src");
const DIST = join(ROOT, "dist");
// Iter13: el artefacto de PRODUCTO no declara host_permissions de laboratorio.
// Con `--lab` se inyectan explícitamente para el modo `buffer` del lab (fetch
// del sample en 127.0.0.1). Producto = sin permiso extra; lab = opt-in explícito.
const LAB_MANIFEST = process.argv.includes("--lab");
// Iter18: `--clean` elimina dist/ antes de compilar para demostrar que el
// artefacto limpio es idéntico al incremental (audit de release). Solo afecta
// a dist/, nunca a src/ ni a vendor/.
const CLEAN_DIST = process.argv.includes("--clean");

function sh(cmd) {
  console.log(" > " + cmd);
  execSync(cmd, { stdio: "inherit", cwd: ROOT });
}

function copyStatic() {
  mkdirSync(DIST, { recursive: true });
  // PoC-1G.8: offscreen.html de PoC-0 retirado (único documento: sesión MVP).
  // PoC-1H.1: páginas *-test fuera del bundle MVP (siguen en src/ para el
  // laboratorio; ningún harness vigente las carga desde dist — solo
  // moonshine-e2e-test.html era usada por scripts 1G.4, era cerrada).
  for (const f of ["manifest.json", "popup.html", "popup.css", "prepare.html", "prepare.css", "moonshine-e2e-offscreen.html"]) {
    const s = join(SRC, f);
    if (existsSync(s)) copyFileSync(s, join(DIST, f));
  }
  const assetsSrc = join(ROOT, "assets");
  const assetsDst = join(DIST, "assets");
  if (existsSync(assetsSrc)) {
    mkdirSync(assetsDst, { recursive: true });
    for (const icon of ["icon-16.png", "icon-32.png", "icon-48.png", "icon-128.png"]) {
      const p = join(assetsSrc, icon);
      if (existsSync(p)) copyFileSync(p, join(assetsDst, icon));
    }
  }
  // PoC-1H.1: dist/samples no se empaqueta (ningún flujo de producto ni
  // harness vigente lo consume desde dist; el laboratorio sirve su propio
  // medio en :8127). Muestras STT (untracked, solo laboratorio; .gitignore
  // excluye audio): se conservan en samples/ sin copiar.
}

function copyDir(src, dst) {
  mkdirSync(dst, { recursive: true });
  for (const e of readdirSync(src)) {
    const s = join(src, e);
    const d = join(dst, e);
    if (statSync(s).isDirectory()) copyDir(s, d);
    else copyFileSync(s, d);
  }
}

// Iter10: el vendor web de laboratorio (@huggingface/transformers +
// onnxruntime-web/-common) NO se empaqueta. Análisis de dependencias: solo lo
// referenciaban las páginas *-test (stt-test / pcm-whisper-test / stream-test),
// que NUNCA entran en dist (ni copyStatic las copia ni un harness vigente las
// carga desde dist). Ningún fichero de RUNTIME lo importa: el MVP usa Moonshine
// vía importmap a ./vendor/moonshine/index.js (ver copyMoonshine). Omitir la
// copia evita inflar el artefacto con código muerto (~87 MB; ort era ~86 MB de
// los 100 MB del dist). La página lab sigue disponible en src/ para el lab.


// PoC-1B-5: vendor Moonshine WASM (dist completo: binding ESM + moonshine.mjs/.wasm).
// Sin bundler: importmap "@moonshine-ai/moonshine-wasm" -> ./vendor/moonshine/index.js
// resuelve los imports relativos y el .wasm adyacente. Se omite si no instalado.
function copyMoonshine() {
  const pkg = join(ROOT, "node_modules", "@moonshine-ai", "moonshine-wasm", "dist", "index.js");
  if (!existsSync(pkg)) {
    console.log(" vendor SKIP: @moonshine-ai/moonshine-wasm no instalado");
    return;
  }
  copyDir(join(ROOT, "node_modules", "@moonshine-ai", "moonshine-wasm", "dist"), join(DIST, "vendor", "moonshine"));
  console.log(" vendor OK: moonshine-wasm");
}

// PoC-1C FULL+dynamic0 (solo E2E): solapa los 2 artefactos del build validado
// MV3-PASS (moonshine-ai/moonshine@v0.1.5 + "-sDYNAMIC_EXECUTION=0", FASE C) sobre
// el vendor stock copiado arriba. El resto del árbol es idéntico (94/94 ficheros;
// solo mjs/wasm difieren). Reversible: si el dir no existe, se conserva stock.
// SHAs verificados contra FASE-1-MV3-DYNAMIC-EXECUTION-BUILD.md.
const DYN0_MJS_SHA256 = "4e05fee2ecfda16bd272409ddcce990529803894469c6338974ce5d225da185d";
const DYN0_WASM_SHA256 = "5975a22e5d237f915f5c733e44e701aef54a16af78195044f3ef7bb559c43c27";
function copyMoonshineDynamic0() {
  const srcDir = join(ROOT, "vendor", "moonshine-dynamic0");
  const mjs = join(srcDir, "moonshine.mjs");
  const wasm = join(srcDir, "moonshine.wasm");
  if (!existsSync(mjs) || !existsSync(wasm)) {
    console.log(" dynamic0 SKIP: vendor/moonshine-dynamic0 ausente (stock intacto)");
    return;
  }
  for (const [src, want] of [[mjs, DYN0_MJS_SHA256], [wasm, DYN0_WASM_SHA256]]) {
    const got = createHash("sha256").update(readFileSync(src)).digest("hex");
    if (got !== want) throw new Error("dynamic0 corrupto: " + src);
  }
  const dstDir = join(DIST, "vendor", "moonshine");
  if (!existsSync(join(dstDir, "index.js"))) {
    throw new Error("dynamic0 sin base stock: falta dist/vendor/moonshine");
  }
  copyFileSync(mjs, join(dstDir, "moonshine.mjs"));
  copyFileSync(wasm, join(dstDir, "moonshine.wasm"));
  console.log(" dynamic0 OK: moonshine.mjs/.wasm validados por sha256 y solapados");
}
// Iter11: atribución obligatoria del binding distribuido. `@moonshine-ai/
// moonshine-wasm` es MIT y su paquete npm NO incluye fichero LICENSE; el NOTICE
// del overlay dynamic0 (ya versionado en el repo) documenta licencia, copyright
// y los SHA-256 de los artefactos realmente distribuidos. Se copia junto al
// vendor para que cualquier redistribución de dist/ conserve el aviso (sin
// crear texto legal nuevo: se reutiliza el NOTICE existente). verify-dist lo
// exige si hay vendor/moonshine.
function copyAttribution() {
  const dstDir = join(DIST, "vendor", "moonshine");
  if (!existsSync(dstDir)) return;
  const src = join(ROOT, "vendor", "moonshine-dynamic0", "NOTICE");
  if (!existsSync(src)) {
    console.log(" notice SKIP: vendor/moonshine-dynamic0/NOTICE ausente");
    return;
  }
  copyFileSync(src, join(dstDir, "NOTICE"));
  console.log(" notice OK: NOTICE de atribucion junto a vendor/moonshine");
  // Iter13: el binding linka ONNX Runtime (MIT, Microsoft) dentro de
  // moonshine.wasm. Se empaqueta su aviso verificado (texto oficial MIT, ver
  // vendor/moonshine-dynamic0/ONNX-RUNTIME-LICENSE.txt) para que la
  // redistribucion de dist/ conserve la atribucion del tercero embebido.
  const ort = join(ROOT, "vendor", "moonshine-dynamic0", "ONNX-RUNTIME-LICENSE.txt");
  if (existsSync(ort)) {
    copyFileSync(ort, join(dstDir, "ONNX-RUNTIME-LICENSE.txt"));
    console.log(" notice OK: ONNX-RUNTIME-LICENSE.txt junto a vendor/moonshine");
  } else {
    console.log(" notice SKIP: ONNX-RUNTIME-LICENSE.txt ausente");
  }
  const mit = join(ROOT, "vendor", "moonshine-dynamic0", "MOONSHINE-LICENSE.txt");
  if (existsSync(mit)) {
    copyFileSync(mit, join(dstDir, "MOONSHINE-LICENSE.txt"));
    console.log(" notice OK: MOONSHINE-LICENSE.txt junto a vendor/moonshine");
  } else {
    console.log(" notice SKIP: MOONSHINE-LICENSE.txt ausente");
  }
}

// Iter17: poda de artefactos de BUILD del vendor Moonshine. El árbol npm de
// @moonshine-ai/moonshine-wasm incluye declaraciones TS (.d.ts), mapas de
// declaración (.d.ts.map) y source maps JS (.js.map) que NO se ejecutan: el
// binding se consume como ESM (index.js -> ./*.js) y el wasm; ningún fichero de
// runtime importa un .d.ts ni requiere un .map (los `sourceMappingURL` solo
// enlazan a trazas de depuración: Chrome las ignora si faltan). Se excluyen
// SOLO esos sufijos prescindibles; se conservan .js/.mjs/.wasm y los avisos
// legales (NOTICE, ONNX-RUNTIME-LICENSE.txt). dist reproducible y mínimo.
function pruneVendorBuildArtifacts() {
  const dir = join(DIST, "vendor", "moonshine");
  if (!existsSync(dir)) return;
  let n = 0;
  let bytes = 0;
  const walk = (d) => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (/\.d\.ts(\.map)?$|\.js\.map$/.test(e)) {
        bytes += statSync(p).size;
        unlinkSync(p);
        n++;
      }
    }
  };
  walk(dir);
  console.log(" prune vendor build: " + n + " artefactos (" + Math.round(bytes / 1024) + " KB) fuera de dist");
}

function rewriteE2EBareSpecifiers() {
  const BARE = '"@moonshine-ai/moonshine-wasm"';
  const REL = '"./vendor/moonshine/index.js"';
  for (const f of ["moonshine-e2e-offscreen.js", "moonshine-e2e-test.js"]) {
    const p = join(DIST, f);
    if (!existsSync(p)) continue;
    const s = readFileSync(p, "utf8");
    const n = s.split(BARE).length - 1;
    if (n === 0) {
      console.log(" rewrite SKIP (sin bare): " + f);
      continue;
    }
    const out = s.split(BARE).join(REL);
    if (out.includes("@moonshine-ai/moonshine-wasm")) {
      throw new Error(f + ": queda bare specifier tras reescribir");
    }
    writeFileSync(p, out);
    console.log(" rewrite OK: " + f + " (" + n + " bare -> relativo)");
  }
}

// PoC-1H.1: poda de artefactos de laboratorio emitidos por tsc a dist/.
// Páginas *-test (ningún harness vigente las carga) + mv3-env (ayuda de test)
// + huérfanos sin importador en runtime (verificado: el cierre de imports del
// runtime es offscreen.js -> audio/pcm-decode.js, shared/translation-
// scheduler.js, translation/chrome-translator-engine.js; popup.js y
// service-worker.js son clásicos sin imports). Todo sigue en src/ para el lab.
function pruneLabArtifacts() {
  // Iter10: retirar el vendor web de laboratorio si un build previo lo dejó en
  // dist (build idempotente sin borrar todo el árbol: el artefacto refleja
  // siempre el contenido previsto). verify-dist prohíbe estas rutas.
  for (const d of [join("vendor", "transformers"), join("vendor", "ort"), join("vendor", "ort-common")]) {
    const p = join(DIST, d);
    if (existsSync(p)) { rmSync(p, { recursive: true, force: true }); console.log(" prune vendor lab: " + d); }
  }
  const dead = [
    "stt-test.js", "pcm-whisper-test.js", "stream-test.js", "moonshine-test.js",
    "pcm-moonshine-test.js", "moonshine-mv3-test.js", "moonshine-mv3-env.js",
    "moonshine-e2e-test.js",
    join("audio", "stream-sched.js"),
    join("shared", "audio-protocol.js"),
    join("shared", "types.js"),
  ];
  let n = 0;
  for (const f of dead) {
    const p = join(DIST, f);
    if (existsSync(p)) { unlinkSync(p); n++; }
  }
  console.log(" prune OK: " + n + " artefactos lab fuera de dist (src intacto)");
}

// Iter13: post-proceso del manifest copiado. Solo en modo `--lab` se añaden los
// host_permissions de laboratorio (127.0.0.1). El artefacto de producto queda
// con privilegio mínimo (sin acceso de red a hosts locales). La regla vive en
// scripts/lib/manifest-variant.mjs, compartida con verify-dist.
function applyManifestVariant() {
  const p = join(DIST, "manifest.json");
  const m = JSON.parse(readFileSync(p, "utf8"));
  if (!LAB_MANIFEST) {
    console.log(" manifest PRODUCTO: sin host_permissions de laboratorio");
    return;
  }
  const out = withLabHostPermissions(m);
  writeFileSync(p, JSON.stringify(out, null, 2) + "\n");
  console.log(" manifest LAB: host_permissions de laboratorio inyectados");
}

function validateManifest() {
  const raw = readFileSync(join(DIST, "manifest.json"), "utf8");
  const m = JSON.parse(raw);
  const need = ["manifest_version", "name", "version", "action", "background", "permissions"];
  for (const k of need) {
    if (!(k in m)) throw new Error("manifest invalido: falta " + k);
  }
  if (m.manifest_version !== 3) throw new Error("manifest debe ser MV3");
  // Chrome exige version numerica (1-4 enteros separados por puntos); un
  // sufijo tipo "-candidate" impide cargar la extension como unpacked.
  if (!/^\d+(\.\d+){0,3}$/.test(String(m.version))) {
    throw new Error("manifest version no numerica (Chrome la rechazaria): " + m.version);
  }
  for (const p of ["tabCapture", "offscreen"]) {
    if (!m.permissions.includes(p)) throw new Error("manifest falta permiso " + p);
  }
  console.log(" manifest OK: " + m.name + " v" + m.version);
}

function listDist() {
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      out.push(p);
      if (statSync(p).isDirectory()) walk(p);
    }
  };
  walk(DIST);
  console.log(" dist:\n - " + out.join("\n - "));
}

function assertClassic() {
  // El SW y los scripts cargados vía <script src> son clásicos (manifest sin
  // "type": "module"). Cualquier import/export a nivel superior rompería el
  // registro con `Unexpected token 'export'` (status 15).
  // PoC-1G.8: offscreen.js de PoC-0 retirado del assert.
  for (const f of ["service-worker.js", "popup.js", "prepare.js"]) {
    const src = readFileSync(join(DIST, f), "utf8");
    const bad = src.split("\n").find((l) => /^\s*(export|import)\b/.test(l));
    if (bad) throw new Error(f + " contiene sintaxis de modulo ES: " + bad.trim());
  }
  console.log(" classic OK: sin import/export en SW/offscreen/popup");
}

if (CLEAN_DIST) {
  rmSync(DIST, { recursive: true, force: true });
  console.log(" clean OK: dist/ eliminado antes del build");
}
sh("node tools/typescript/bin/tsc -p tsconfig.json");
copyStatic();
copyMoonshine();
copyMoonshineDynamic0();
// Etapa 3B: empaquetado verificado de pesos ASR locales (100% offline).
function copyLocalAsrModel() {
  const srcDir = join(ROOT, "vendor", "models", "moonshine-tiny-streaming-en");
  const manifestPath = join(srcDir, "manifest.sha256.json");
  if (!existsSync(manifestPath)) {
    console.log(" local-asr SKIP: sin pesos locales aprovisionados aún");
    return;
  }
  const licensePath = join(srcDir, "LICENSE.txt");
  if (!existsSync(licensePath)) {
    throw new Error("local-asr: falta LICENSE.txt junto a vendor/models/moonshine-tiny-streaming-en");
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    throw new Error("local-asr: manifest.sha256.json sin lista de archivos válida");
  }
  const dstDir = join(DIST, "vendor", "models", "moonshine-tiny-streaming-en");
  mkdirSync(dstDir, { recursive: true });
  for (const f of manifest.files) {
    const src = join(srcDir, f.name);
    if (!existsSync(src)) throw new Error("local-asr: falta archivo " + f.name);
    const data = readFileSync(src);
    if (data.byteLength !== f.bytes) {
      throw new Error(`local-asr: tamaño incorrecto para ${f.name} (${data.byteLength} != ${f.bytes})`);
    }
    const got = createHash("sha256").update(data).digest("hex");
    if (got !== String(f.sha256).toLowerCase()) {
      throw new Error(`local-asr: SHA-256 corrupto para ${f.name}`);
    }
    copyFileSync(src, join(dstDir, f.name));
  }
  copyFileSync(manifestPath, join(dstDir, "manifest.sha256.json"));
  copyFileSync(licensePath, join(dstDir, "LICENSE.txt"));
  console.log(" local-asr OK: " + manifest.files.length + " archivos verificados por SHA-256 y copiados");
}

// Etapa 4: empaquetado verificado de Bergamot WASM + modelo EN->ES v2.1 (MPL-2.0).
function copyLocalMtModel() {
  const srcDir = join(ROOT, "vendor", "mt", "bergamot-enes-v21");
  const manifestPath = join(srcDir, "manifest.sha256.json");
  if (!existsSync(manifestPath)) {
    console.log(" local-mt SKIP: sin modelo MT local aprovisionado aún");
    return;
  }
  for (const lic of ["BERGAMOT-LICENSE.txt", "MODELS-LICENSE.txt"]) {
    if (!existsSync(join(srcDir, lic))) throw new Error("local-mt: falta " + lic);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const dstDir = join(DIST, "vendor", "mt", "bergamot-enes-v21");
  mkdirSync(dstDir, { recursive: true });
  for (const f of manifest.files || []) {
    const src = join(srcDir, f.name);
    if (!existsSync(src)) throw new Error("local-mt: falta archivo " + f.name);
    const data = readFileSync(src);
    if (data.byteLength !== f.bytes) {
      throw new Error(`local-mt: tamaño incorrecto para ${f.name} (${data.byteLength} != ${f.bytes})`);
    }
    const got = createHash("sha256").update(data).digest("hex");
    if (got !== String(f.sha256).toLowerCase()) {
      throw new Error(`local-mt: SHA-256 corrupto para ${f.name}`);
    }
    copyFileSync(src, join(dstDir, f.name));
  }
  copyFileSync(manifestPath, join(dstDir, "manifest.sha256.json"));
  copyFileSync(join(srcDir, "BERGAMOT-LICENSE.txt"), join(dstDir, "BERGAMOT-LICENSE.txt"));
  copyFileSync(join(srcDir, "MODELS-LICENSE.txt"), join(dstDir, "MODELS-LICENSE.txt"));
  console.log(" local-mt OK: Bergamot v0.4.5 + EN->ES v2.1 (" + manifest.files.length + " archivos verificados por SHA-256)");
}

copyAttribution();
copyLocalAsrModel();
copyLocalMtModel();
pruneVendorBuildArtifacts();
rewriteE2EBareSpecifiers();
pruneLabArtifacts();
applyManifestVariant();
validateManifest();
assertClassic();
listDist();
console.log(" build SubtitleVx OK");

