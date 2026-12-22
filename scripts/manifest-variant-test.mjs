// SubtitleVx — test de regresión de la variante de manifest producto/laboratorio
// (scripts/lib/manifest-variant.mjs). Sin dependencias, sin IO.
// Uso: node scripts/manifest-variant-test.mjs (exit != 0 si falla).
import assert from "node:assert/strict";
import {
  LAB_HOST_PERMISSIONS,
  isLabHostPermission,
  findLabHostPermissions,
  withLabHostPermissions,
} from "./lib/manifest-variant.mjs";

let t = 0;
const check = (cond, msg) => { t++; assert.ok(cond, msg); console.log("ok " + t + " - " + msg); };

// Detección de hosts de laboratorio.
check(isLabHostPermission("http://127.0.0.1/*") === true, "127.0.0.1 sin puerto es host de laboratorio");
check(isLabHostPermission("http://127.0.0.1:8127/*") === true, "127.0.0.1 con puerto es host de laboratorio");
check(isLabHostPermission("http://localhost/*") === true, "localhost es host de laboratorio");
check(isLabHostPermission("https://example.com/*") === false, "host remoto NO es de laboratorio");
check(isLabHostPermission(undefined) === false, "undefined no es host de laboratorio");
check(isLabHostPermission("http://127.0.0.1.evil.com/*") === false, "prefijo 127.0.0.1 no exacto no cuenta");

// findLabHostPermissions sobre manifests.
check(findLabHostPermissions({}).length === 0, "manifest sin host_permissions -> 0 de laboratorio");
check(findLabHostPermissions({ host_permissions: ["https://example.com/*"] }).length === 0, "hosts remotos -> 0 de laboratorio");
check(
  findLabHostPermissions({ host_permissions: ["https://example.com/*", "http://127.0.0.1/*"] }).length === 1,
  "mezcla remoto+lab -> 1 de laboratorio",
);

// Inyección idempotente.
{
  const out = withLabHostPermissions({ name: "x" });
  check(Array.isArray(out.host_permissions) && out.host_permissions.length === LAB_HOST_PERMISSIONS.length, "inyecta host_permissions de laboratorio");
  check(out.host_permissions.includes("http://127.0.0.1/*"), "incluye 127.0.0.1/*");
  check(out.name === "x", "conserva el resto del manifest");
  const again = withLabHostPermissions(out);
  check(again.host_permissions.length === out.host_permissions.length, "inyección idempotente (no duplica)");
  const withRemote = withLabHostPermissions({ host_permissions: ["https://example.com/*"] });
  check(withRemote.host_permissions.length === 2, "conserva host_permissions previos y añade el de laboratorio");
}

console.log("# manifest-variant-test OK (" + t + " checks)");
