// SubtitleVx-dev — Etapa 3C / T2.5: Harness headed aislado con telemetría completa
// para validación de tabCapture mediante gesto humano real (sin simular clics).
//
// Uso (requiere >= 4.00 GB RAM libre):
//   node tools/e2e/run-headed-tabcapture.mjs
//
// Registra evidencia estructurada en tools/e2e/results/headed-tabcapture-latest.json:
// - Estado de perfil temporal aislado (.test-profiles/) y limpieza automática.
// - Carga de dist/, ID de extensión y Service Worker.
// - Activación real de tabCapture (Offscreen creado, overlay montado, subtítulos ES).
// - Cierre limpio tras STOP (0 documentos Offscreen, overlay desmontado).
// - Auditoría de red (0 peticiones externas), CSP y excepciones.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const MIN_FREE_RAM_GB = 4.0;
const MAX_WAIT_MS = 180000;
const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DIR, "../..");
const DIST = path.join(ROOT, "dist");
const PROFILES_BASE = path.join(ROOT, ".test-profiles");
const RESULTS_DIR = path.join(DIR, "results");
fs.mkdirSync(RESULTS_DIR, { recursive: true });

const freeGB = Number((os.freemem() / (1024 ** 3)).toFixed(2));
const totalGB = Number((os.totalmem() / (1024 ** 3)).toFixed(2));

const report = {
  stage: "Etapa 3C / T2.5 (tabCapture con gesto humano real)",
  startedAt: new Date().toISOString(),
  finishedAt: null,
  ramBefore: { totalGB, freeGB, meetsMin4GB: freeGB >= MIN_FREE_RAM_GB },
  profileIsolation: { profileDir: null, insideTestProfiles: false, personalProfileTouched: false, cleanedUp: false },
  extension: { dist: DIST, extensionId: null, serviceWorkerUrl: null },
  networkAudit: { totalRequests: 0, externalRequests: [] },
  cspErrors: [],
  exceptions: [],
  observed: {
    captureStarted: false,
    offscreenCreated: false,
    overlayMounted: false,
    translatedSamples: [],
    cleanStopObserved: false,
    timeline: [],
  },
  status: "BLOCKED",
};

if (freeGB < MIN_FREE_RAM_GB) {
  report.reason = `RAM libre ${freeGB} GB < 4.00 GB`;
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(RESULTS_DIR, "headed-tabcapture-latest.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

fs.mkdirSync(PROFILES_BASE, { recursive: true });
const profileDir = path.join(PROFILES_BASE, `headed-tabcapture-${Date.now()}-${randomBytes(4).toString("hex")}`);
fs.mkdirSync(profileDir, { recursive: true });
const resolvedProfile = path.resolve(profileDir);
const resolvedBase = path.resolve(PROFILES_BASE);
if (!resolvedProfile.startsWith(resolvedBase + path.sep)) throw new Error("Perfil fuera de .test-profiles");
report.profileIsolation.profileDir = resolvedProfile;
report.profileIsolation.insideTestProfiles = true;

const jfkWav = fs.readFileSync(path.join(ROOT, "samples", "en-jfk.wav"));
const LAB_HTML = `<!doctype html>
<meta charset="utf-8">
<title>SubtitleVx — Prueba real tabCapture (100% offline)</title>
<style>
  body{font:16px/1.5 system-ui;margin:2rem auto;max-width:680px;background:#101923;color:#f1f5f9;padding:0 1rem}
  .box{background:#1e293b;border:1px solid #334155;border-radius:10px;padding:1.2rem;margin:1rem 0}
  audio{width:100%;margin-top:1rem}
  code{background:#0f172a;padding:2px 6px;border-radius:4px}
</style>
<h1>SubtitleVx — Validación real de <code>tabCapture</code> (Etapa 3C)</h1>
<div class="box">
  <p><b>Perfil temporal aislado</b> (no es tu Chrome personal). Audio local <code>en-jfk.wav</code> (Dominio Público, 100% offline).</p>
  <ol>
    <li>Pulsa el botón de <b>Extensiones (pieza de rompecabezas)</b> arriba a la derecha y abre <b>SubtitleVx</b>.</li>
    <li>Pulsa <b>START</b> en el popup y espera ~10–15 s para ver los subtítulos traducidos al español en el overlay y popup.</li>
    <li>Pulsa <b>STOP</b> en el popup para confirmar el cierre limpio (la ventana se cerrará automáticamente al registrar STOP).</li>
  </ol>
  <audio id="player" controls autoplay loop src="/en-jfk.wav"></audio>
</div>`;

const server = http.createServer((req, res) => {
  if (req.url === "/en-jfk.wav") {
    res.writeHead(200, { "content-type": "audio/wav" });
    res.end(jfkWav);
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(LAB_HTML);
});

const port = await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
const url = `http://127.0.0.1:${port}/`;

let context = null;
try {
  context = await chromium.launchPersistentContext(resolvedProfile, {
    headless: false,
    channel: process.env.SVX_BROWSER_CHANNEL || "chromium",
    args: [
      `--disable-extensions-except=${DIST}`,
      `--load-extension=${DIST}`,
      "--autoplay-policy=no-user-gesture-required",
      "--window-size=1100,800",
      "--window-position=120,80",
    ],
  });

  context.on("request", (req) => {
    const u = req.url();
    report.networkAudit.totalRequests++;
    if (!u.startsWith("chrome-extension://") && !u.startsWith("http://127.0.0.1:") && !u.startsWith("data:") && !u.startsWith("blob:")) {
      report.networkAudit.externalRequests.push({ url: u, method: req.method() });
    }
  });

  let sw = context.serviceWorkers()[0];
  if (!sw) sw = await context.waitForEvent("serviceworker", { timeout: 30000 });
  const extId = new URL(sw.url()).host;
  report.extension.extensionId = extId;
  report.extension.serviceWorkerUrl = sw.url();

  sw.on("console", (m) => {
    const txt = m.text();
    if (/Content Security Policy|CSP|wasm-unsafe-eval|unsafe-eval/i.test(txt)) report.cspErrors.push({ from: "sw", text: txt });
  });
  sw.on("pageerror", (e) => report.exceptions.push({ from: "sw", text: String(e) }));

  const page = context.pages()[0] || (await context.newPage());
  page.on("pageerror", (e) => report.exceptions.push({ from: "lab", text: String(e) }));
  await page.goto(url);
  await page.bringToFront();

  console.log("READY_FOR_USER_GESTURE:", url, "EXT_ID:", extId);

  const seenEs = new Set();
  const deadline = Date.now() + MAX_WAIT_MS;

  while (Date.now() < deadline) {
    if (page.isClosed()) break;
    let offCount = 0;
    let trLatest = null;
    try {
      const probe = await sw.evaluate(async () => {
        const ctxs = chrome.runtime.getContexts
          ? await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })
          : [];
        let latest = null;
        if (ctxs.length > 0) {
          latest = await new Promise((resolve) => {
            const t = setTimeout(() => resolve(null), 1000);
            try {
              chrome.runtime.sendMessage({ target: "e2e-offscreen", type: "tr-latest" }, (r) => {
                clearTimeout(t);
                void chrome.runtime.lastError;
                resolve(r || null);
              });
            } catch {
              clearTimeout(t);
              resolve(null);
            }
          });
        }
        return { offCount: ctxs.length, latest };
      });
      offCount = probe.offCount;
      trLatest = probe.latest;
    } catch { /* SW restarting or closed */ }

    const overlayInfo = await page.evaluate(() => ({
      present: Boolean(document.getElementById("svx-overlay")),
      surfaceId: document.documentElement.dataset.svxSurface || null,
    })).catch(() => ({ present: false, surfaceId: null }));

    if (offCount > 0) {
      if (!report.observed.offscreenCreated) {
        report.observed.offscreenCreated = true;
        report.observed.captureStarted = true;
        report.observed.timeline.push({ t: new Date().toISOString(), event: "offscreen-active" });
      }
    }
    if (overlayInfo.present && !report.observed.overlayMounted) {
      report.observed.overlayMounted = true;
      report.observed.timeline.push({ t: new Date().toISOString(), event: "overlay-mounted", surfaceId: overlayInfo.surfaceId });
    }
    const ev = trLatest?.lastEvent?.event;
    if (ev && typeof ev.translatedText === "string" && ev.translatedText.length > 0) {
      const key = ev.sourceText + " => " + ev.translatedText;
      if (!seenEs.has(key)) {
        seenEs.add(key);
        report.observed.translatedSamples.push({
          status: ev.status,
          en: ev.sourceText,
          es: ev.translatedText,
          t: new Date().toISOString(),
        });
        console.log("[SUBTITLE ES]", ev.status, ":", ev.sourceText, "->", ev.translatedText);
      }
    }

    if (report.observed.captureStarted && offCount === 0 && !overlayInfo.present) {
      report.observed.cleanStopObserved = true;
      report.observed.timeline.push({ t: new Date().toISOString(), event: "clean-stop" });
      break;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }

  const pass =
    report.observed.captureStarted &&
    report.observed.offscreenCreated &&
    report.observed.overlayMounted &&
    report.observed.translatedSamples.length > 0 &&
    report.networkAudit.externalRequests.length === 0 &&
    report.cspErrors.length === 0 &&
    report.exceptions.length === 0;

  report.status = pass ? "PASS" : (report.observed.captureStarted ? "FAIL" : "BLOCKED");
} finally {
  if (context) await context.close().catch(() => {});
  await new Promise((resolve) => server.close(resolve));
  if (fs.existsSync(resolvedProfile) && resolvedProfile.startsWith(resolvedBase + path.sep)) {
    fs.rmSync(resolvedProfile, { recursive: true, force: true });
    report.profileIsolation.cleanedUp = !fs.existsSync(resolvedProfile);
  }
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(RESULTS_DIR, "headed-tabcapture-latest.json"), JSON.stringify(report, null, 2) + "\n");
  console.log("FINAL_REPORT_STATUS:", report.status);
}
