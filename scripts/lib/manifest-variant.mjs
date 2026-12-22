// SubtitleVx — variante de manifest producto vs. laboratorio (puro, sin IO).
//
// El permiso `host_permissions: ["http://127.0.0.1/*"]` SOLO lo usa el modo
// `buffer` del laboratorio: el documento offscreen hace `fetch(sampleUrl)` de
// una muestra servida por el lab (p. ej. http://127.0.0.1:8127/en-30s.mp3).
// El flujo de PRODUCTO (tabCapture, stage "full") NUNCA hace fetch a 127.0.0.1,
// por lo que el artefacto distribuido no debe declarar ese permiso.
//
// Este módulo centraliza la regla para que build (inyección explícita con
// `--lab`) y verify-dist (comprobación de postura) compartan la MISMA definición
// y no divergan. Sin dependencias.

export const LAB_HOST_PERMISSIONS = ["http://127.0.0.1/*"];

// Coincide con http(s)://127.0.0.1/... o http(s)://localhost/... (con puerto opt).
const LAB_HOST_RE = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//;

export function isLabHostPermission(host) {
  return typeof host === "string" && LAB_HOST_RE.test(host);
}

export function findLabHostPermissions(manifest) {
  const hosts = Array.isArray(manifest?.host_permissions) ? manifest.host_permissions : [];
  return hosts.filter(isLabHostPermission);
}

// Devuelve una copia con el/los host_permissions de laboratorio garantizados
// (idempotente: no duplica si ya están).
export function withLabHostPermissions(manifest) {
  const hosts = Array.isArray(manifest.host_permissions) ? manifest.host_permissions.slice() : [];
  for (const h of LAB_HOST_PERMISSIONS) if (!hosts.includes(h)) hosts.push(h);
  return { ...manifest, host_permissions: hosts };
}
