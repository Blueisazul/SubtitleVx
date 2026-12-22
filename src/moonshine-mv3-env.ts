// FASE-4 cierre 1B-6 — sonda de entorno MV3 (fichero externo: CSP extension_pages
// prohíbe inline scripts). 1) Registra entorno (aislamiento, SAB, hilos, Cache API,
// workers). 2) Si ?auto=1, importa ./moonshine-test.js, que se autoejecuta con el
// query de ESTA página (misma instrumentación que 1B-5). Sin tabCapture/offscreen.
async function main(): Promise<void> {
  const logEl = document.getElementById("log");
  const say = (m: string): void => {
    if (logEl) logEl.textContent += m + "\n";
    console.log("[MV3-GATE] " + m);
  };
  const env = {
    url: location.href.slice(0, 60),
    crossOriginIsolated: window.crossOriginIsolated === true,
    sharedArrayBuffer: typeof SharedArrayBuffer,
    hardwareConcurrency: navigator.hardwareConcurrency || null,
    cacheApi: "caches" in window,
    workerOk: typeof Worker !== "undefined",
    userAgent: navigator.userAgent.slice(-40),
  };
  say("ENV " + JSON.stringify(env));
  (window as any).__MV3_ENV = env;
  const q = new URLSearchParams(location.search);
  if (q.get("auto") !== "1") {
    say("listo. Añade ?auto=1&arch=&lang=&sample=&chunkMs= para ejecutar.");
    return;
  }
  if (!env.crossOriginIsolated || env.sharedArrayBuffer === "undefined") {
    say("BLOQUEADO: sin aislamiento/SAB el build multihilo no puede correr (ver runbook).");
    document.title = "STT-ERROR";
    return;
  }
  say("entorno OK: delegando a moonshine-test.js …");
  await import("./moonshine-test.js");
}

void main();
