// SubtitleVx — pipeline local equivalente a la CI (sin dependencias nuevas).
//
// Ejecuta en orden: check -> test -> build -> verify. Se detiene en el primer
// fallo, propaga un exit != 0 y señala la etapa fallida. NO sustituye a `npm ci`
// (instalación desde lockfile): este script asume dependencias ya instaladas.
//
// Uso:
//   npm run ci
//
// Variables de entorno (solo para la prueba de la ruta de error; no afectan al
// uso normal):
//   SUBTITLEVX_CI_FAKE_FAIL=<etapa>  fuerza el fallo controlado de esa etapa.
//   SUBTITLEVX_CI_TRACE=<ruta>       registra las etapas efectivamente lanzadas.
import { spawnSync } from "node:child_process";
import { appendFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const STAGES = [
  { name: "check", command: "npm run check" },
  { name: "test", command: "npm test" },
  { name: "build", command: "node scripts/build.mjs" },
  { name: "verify", command: "node scripts/verify-dist.mjs" },
];

const fakeFail = process.env.SUBTITLEVX_CI_FAKE_FAIL || "";
const tracePath = process.env.SUBTITLEVX_CI_TRACE || "";
if (tracePath) {
  try { rmSync(tracePath, { force: true }); } catch { /* best-effort */ }
}

for (const stage of STAGES) {
  if (tracePath) appendFileSync(tracePath, stage.name + "\n");
  const isFake = stage.name === fakeFail;
  const command = isFake ? 'node -e "process.exit(7)"' : stage.command;
  process.stdout.write("\n[ci] etapa: " + stage.name + (isFake ? " (fallo controlado)" : "") + " :: " + command + "\n");
  const r = spawnSync(command, { cwd: ROOT, stdio: "inherit", shell: true });
  if (r.status !== 0) {
    process.stderr.write("\n[ci] FALLÓ en la etapa '" + stage.name + "' (exit " + r.status + ")\n");
    process.exit(r.status || 1);
  }
}

console.log("\n[ci] OK: check + test + build + verify");
