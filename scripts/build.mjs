// Build mínimo PoC-0: tsc + copia de estáticos + validación de manifest.
// Sin bundler ni frameworks.
import { execSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SRC = join(ROOT, "src");
const DIST = join(ROOT, "dist");

function sh(cmd) {
  console.log(" > " + cmd);
  execSync(cmd, { stdio: "inherit", cwd: ROOT });
}

function copyStatic() {
  mkdirSync(DIST, { recursive: true });
  for (const f of ["manifest.json", "offscreen.html", "popup.html", "popup.css"]) {
    copyFileSync(join(SRC, f), join(DIST, f));
  }
}

function validateManifest() {
  const raw = readFileSync(join(DIST, "manifest.json"), "utf8");
  const m = JSON.parse(raw);
  const need = ["manifest_version", "name", "version", "action", "background", "permissions"];
  for (const k of need) {
    if (!(k in m)) throw new Error("manifest invalido: falta " + k);
  }
  if (m.manifest_version !== 3) throw new Error("manifest debe ser MV3");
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
  for (const f of ["service-worker.js", "offscreen.js", "popup.js"]) {
    const src = readFileSync(join(DIST, f), "utf8");
    const bad = src.split("\n").find((l) => /^\s*(export|import)\b/.test(l));
    if (bad) throw new Error(f + " contiene sintaxis de modulo ES: " + bad.trim());
  }
  console.log(" classic OK: sin import/export en SW/offscreen/popup");
}

sh("npx tsc -p tsconfig.json");
copyStatic();
validateManifest();
assertClassic();
listDist();
console.log(" build PoC-0 OK");
