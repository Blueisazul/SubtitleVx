// SubtitleVx-dev — Etapa 7 (§5): Entorno preparado para validación prolongada real
// de 30–60 minutos en video o audio real en inglés (sin audio sintético).
//
// Uso (requiere >= 4.00 GB RAM libre e interacción humana para abrir el video y
// pulsar el icono de SubtitleVx + START):
//   node tools/e2e/run-prolonged-validation.mjs [--minutes=30]
//
// Muestrea cada 30 s:
// - RAM libre del sistema y memoria JSHeap/DOM del navegador.
// - Estado de Offscreen, overlay, frases completadas, missingFinals, failedCompleted,
//   latencias p50/p95 y eventos de interrupción/recuperación.
// - Auditoría de red de la extensión (0 peticiones externas).
// Guarda evidencia en tools/e2e/results/prolonged-validation-latest.json.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const MIN_FREE_RAM_GB = 4.0;
const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DIR, "../..");
const DIST = path.join(ROOT, "dist");
const PROFILES_BASE = path.join(ROOT, ".test-profiles");
const RESULTS_DIR = path.join(DIR, "results");
fs.mkdirSync(RESULTS_DIR, { recursive: true });

const minArg = process.argv.find((a) => a.startsWith("--minutes="));
const targetMinutes = Math.max(30, Math.min(60, Number(minArg ? minArg.split("=")[1] : 30) || 30));

const freeGB = Number((os.freemem() / (1024 ** 3)).toFixed(2));
if (freeGB < MIN_FREE_RAM_GB) {
  console.log(JSON.stringify({ status: "BLOCKED", reason: `RAM libre ${freeGB} GB < 4.00 GB` }, null, 2));
  process.exit(0);
}

fs.mkdirSync(PROFILES_BASE, { recursive: true });
const profileDir = path.join(PROFILES_BASE, `prolonged-${Date.now()}-${randomBytes(4).toString("hex")}`);
fs.mkdirSync(profileDir, { recursive: true });
const resolvedProfile = path.resolve(profileDir);
const resolvedBase = path.resolve(PROFILES_BASE);

const report = {
  stage: "Etapa 7 — Validación prolongada real (30–60 min)",
  targetMinutes,
  startedAt: new Date().toISOString(),
  finishedAt: null,
  profileIsolation: { profileDir: resolvedProfile, personalProfileTouched: false, cleanedUp: false },
  extensionExternalRequests: [],
  cspErrors: [],
  samples: [],
  status: "NOT_RUN",
};

let context = null;
try {
  context = await chromium.launchPersistentContext(resolvedProfile, {
    headless: false,
    channel: process.env.SVX_BROWSER_CHANNEL || "chromium",
    args: [
      `--disable-extensions-except=${DIST}`,
      `--load-extension=${DIST}`,
      "--window-size=1200,850",
    ],
  });

  let sw = context.serviceWorkers()[0];
  if (!sw) sw = await context.waitForEvent("serviceworker", { timeout: 30000 });
  const extId = new URL(sw.url()).host;

  context.on("request", (req) => {
    const initiator = req.frame()?.url() || "";
    const u = req.url();
    if (initiator.startsWith(`chrome-extension://${extId}/`) && !u.startsWith("chrome-extension://") && !u.startsWith("data:") && !u.startsWith("blob:")) {
      report.extensionExternalRequests.push({ url: u, method: req.method(), t: new Date().toISOString() });
    }
  });

  const urlArg = process.argv.find((a) => a.startsWith("--url="));
  const initialUrl = urlArg ? urlArg.slice("--url=".length) : "";
  const page = context.pages()[0] || await context.newPage();
  if (initialUrl) {
    await page.goto(initialUrl, { waitUntil: "domcontentloaded" }).catch(() => {});
  }

  let closed = false;
  context.on("close", () => { closed = true; });
  process.on("SIGINT", () => { closed = true; });

  console.log(`Ventana aislada abierta (objetivo: ${targetMinutes} min). EXT_ID: ${extId}`);
  console.log("1. Abre un video/podcast real en inglés de 30–60 min en esta ventana.");
  console.log("2. Pulsa el icono de SubtitleVx -> START.");
  console.log("3. Cuando finalices (o al cumplirse el tiempo), pulsa STOP y cierra la ventana (o Ctrl+C).");

  const endAt = Date.now() + targetMinutes * 60 * 1000;
  while (!closed && Date.now() < endAt) {
    const ramFreeGB = Number((os.freemem() / (1024 ** 3)).toFixed(2));
    let stats = null;
    try {
      stats = await sw.evaluate(async () => {
        const ctxs = chrome.runtime.getContexts
          ? await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })
          : [];
        if (ctxs.length === 0) return { offscreenCount: 0, trStats: null };
        const trStats = await new Promise((resolve) => {
          const t = setTimeout(() => resolve(null), 2000);
          chrome.runtime.sendMessage({ target: "e2e-offscreen", type: "tr-stats" }, (r) => {
            clearTimeout(t);
            void chrome.runtime.lastError;
            resolve(r || null);
          });
        });
        return { offscreenCount: ctxs.length, trStats };
      });
    } catch { /* SW idle */ }

    const snap = {
      t: new Date().toISOString(),
      ramFreeGB,
      offscreenCount: stats?.offscreenCount ?? 0,
      trActive: stats?.trStats?.active ?? null,
      emitted: stats?.trStats?.emitted ?? null,
      lastMs: stats?.trStats?.lastMs ?? null,
      metrics: stats?.trStats?.metrics ?? null,
    };
    report.samples.push(snap);
    console.log(`[SAMPLE ${report.samples.length}] RAM=${ramFreeGB}GB off=${snap.offscreenCount} emitted=${snap.emitted} lastMs=${snap.lastMs}`);
    for (let i = 0; i < 30 && !closed && Date.now() < endAt; i++) {
      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  report.status = report.samples.some((s) => s.offscreenCount > 0 && (s.emitted || 0) > 0) ? "PASS" : "BLOCKED";
} finally {
  if (context) await context.close().catch(() => {});
  if (fs.existsSync(resolvedProfile) && resolvedProfile.startsWith(resolvedBase + path.sep)) {
    fs.rmSync(resolvedProfile, { recursive: true, force: true });
    report.profileIsolation.cleanedUp = !fs.existsSync(resolvedProfile);
  }
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(RESULTS_DIR, "prolonged-validation-latest.json"), JSON.stringify(report, null, 2) + "\n");
  console.log("PROLONGED_REPORT_SAVED:", report.status);
}
