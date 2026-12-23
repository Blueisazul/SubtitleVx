// SubtitleVx — comando unico de pruebas reproducibles (sin dependencias nuevas).
// Ejecuta las suites existentes y propaga el primer fallo (sin ocultar errores).
// Uso: npm test (cwd: producto). Exit 0 solo si todo esta en verde.
import { execSync } from "node:child_process";

const SUITES = [
  "scripts/pcm-convert-test.mjs",
  "scripts/resample-test.mjs",
  "scripts/local-moonshine-loader-test.mjs",
  "scripts/local-mt-engine-test.mjs",
  "scripts/subtitle-stabilizer-test.mjs",
  "scripts/subtitle-history-test.mjs",
  "scripts/stream-sched-test.mjs",
  "scripts/tr-sched-test.mjs",
  "scripts/tr-integration-test.mjs",
  "scripts/translation-ux-test.mjs",
  "scripts/prepare-test.mjs",
  "scripts/translation-recheck-test.mjs",
  "scripts/surface-content-test.mjs",
  "scripts/messages-test.mjs",
  "scripts/tr-engine-test.mjs",
  "scripts/sw-session-test.mjs",
  "scripts/verify-dist-test.mjs",
  "scripts/release-audit-test.mjs",
  "scripts/manifest-variant-test.mjs",
  "scripts/ci-test.mjs",
];
let failed = 0;
for (const s of SUITES) {
  try {
    execSync("node " + s, { stdio: "inherit" });
  } catch {
    failed++;
    console.log("TEST FAIL: " + s);
  }
}
if (failed > 0) {
  console.log("npm test FAIL (" + failed + "/" + SUITES.length + " suites)");
  process.exit(1);
}
console.log("npm test OK (" + SUITES.length + "/" + SUITES.length + " suites)");
