// SubtitleVx-dev — Etapa 2: Harness aislado Playwright + CDP (T2.1 - T2.6).
//
// Reglas estrictas:
// - Perfil temporal exclusivo bajo .test-profiles/ (nunca perfil personal).
// - Gate obligatorio de memoria: >= 4.00 GB de RAM libre antes de cada prueba.
// - No modifica manifest.json ni permisos, no descarga modelos ni dependencias.
// - Captura consola, excepciones, fallos CSP/WASM y métricas de memoria vía CDP
//   en Service Worker, Offscreen Document y páginas de extensión.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const MIN_FREE_RAM_GB = 4.0;
const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DIR, "../..");
const DIST = path.join(ROOT, "dist");
const PROFILES_BASE = path.join(ROOT, ".test-profiles");
const RESULTS_DIR = path.join(DIR, "results");

fs.mkdirSync(RESULTS_DIR, { recursive: true });

function measureRam() {
  const freeBytes = os.freemem();
  const totalBytes = os.totalmem();
  const freeGB = Number((freeBytes / (1024 ** 3)).toFixed(2));
  const totalGB = Number((totalBytes / (1024 ** 3)).toFixed(2));
  return {
    measuredAt: new Date().toISOString(),
    totalGB,
    freeGB,
    meetsMin4GB: freeGB >= MIN_FREE_RAM_GB,
  };
}

function findLocalModelWeights(baseDir) {
  const found = [];
  const skip = new Set(["node_modules", ".venv", ".git", ".test-profiles", "dist"]);
  const walk = (d) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (!skip.has(e.name) && !e.name.startsWith(".git-backup-")) walk(path.join(d, e.name));
      } else if (/\.(ort|onnx|gguf)$/i.test(e.name) || /^tokenizer\.bin$/i.test(e.name)) {
        found.push(path.relative(baseDir, path.join(d, e.name)));
      }
    }
  };
  walk(baseDir);
  return found;
}

function sha256File(p) {
  return createHash("sha256").update(fs.readFileSync(p)).digest("hex");
}

const report = {
  stage: "Etapa 2",
  startedAt: new Date().toISOString(),
  finishedAt: null,
  environment: {
    nodeVersion: process.version,
    platform: `${os.platform()} ${os.release()} (${os.arch()})`,
    cpus: os.cpus().length,
    root: ROOT,
    dist: DIST,
    minFreeRamGB: MIN_FREE_RAM_GB,
    channel: process.env.SVX_BROWSER_CHANNEL || "chromium",
  },
  profileIsolation: {
    profileDir: null,
    isTemporary: true,
    insideTestProfiles: false,
    personalProfileTouched: false,
    cleanedUp: false,
  },
  ramChecks: {},
  tests: {
    "T2.1": { name: "Carga MV3", status: "NOT RUN", detail: null },
    "T2.2": { name: "Offscreen Document", status: "NOT RUN", detail: null },
    "T2.3": { name: "WASM dynamic0", status: "NOT RUN", detail: null },
    "T2.4": { name: "AudioContext y AudioWorklet", status: "NOT RUN", detail: null },
    "T2.5": { name: "tabCapture", status: "NOT RUN", detail: null },
    "T2.6": { name: "Integración ASR", status: "NOT RUN", detail: null },
  },
  cdp: {
    attachedTargets: [],
    console: [],
    exceptions: [],
    cspErrors: [],
    failedLoads: [],
    memorySnapshots: [],
  },
};

function recordRam(testId) {
  const m = measureRam();
  report.ramChecks[testId] = m;
  return m;
}

function blockRemaining(fromIndex, reason, ram) {
  const ids = ["T2.1", "T2.2", "T2.3", "T2.4", "T2.5", "T2.6"];
  for (let i = fromIndex; i < ids.length; i++) {
    report.tests[ids[i]].status = "BLOCKED";
    report.tests[ids[i]].detail = { reason, ram };
  }
}

const LAB_HTML = `<!doctype html>
<meta charset="utf-8">
<title>SubtitleVx Etapa 2 Deterministic Audio Lab</title>
<h1>Deterministic Audio Lab (440Hz + 660Hz)</h1>
<button id="play">Play</button>
<button id="stop" disabled>Stop</button>
<p id="state">idle</p>
<script>
(() => {
  let ctx = null, oscs = [], timer = null;
  const q = (s) => document.querySelector(s);
  function halt() {
    clearTimeout(timer);
    for (const o of oscs) { try { o.stop(); } catch {} try { o.disconnect(); } catch {} }
    oscs = [];
    if (ctx && ctx.state !== "closed") void ctx.close();
    ctx = null;
    q("#play").disabled = false;
    q("#stop").disabled = true;
    q("#state").textContent = "stopped";
  }
  q("#play").onclick = async () => {
    halt();
    ctx = new AudioContext({ latencyHint: "interactive" });
    await ctx.resume();
    const g = ctx.createGain();
    g.gain.value = 0.05;
    g.connect(ctx.destination);
    for (const hz of [440, 660]) {
      const o = ctx.createOscillator();
      o.frequency.value = hz;
      o.connect(g);
      o.start();
      oscs.push(o);
    }
    q("#play").disabled = true;
    q("#stop").disabled = false;
    q("#state").textContent = "playing@" + ctx.sampleRate;
    timer = setTimeout(halt, 30000);
  };
  q("#stop").onclick = halt;
  window.addEventListener("pagehide", halt);
})();
</script>`;

async function attachCdpToOffscreen(context) {
  try {
    const browser = context.browser();
    if (!browser || typeof browser.newBrowserCDPSession !== "function") return null;
    const browserCdp = await browser.newBrowserCDPSession();
    const { targetInfos } = await browserCdp.send("Target.getTargets");
    const offTarget = (targetInfos || []).find((t) =>
      typeof t.url === "string" && t.url.includes("moonshine-e2e-offscreen.html"),
    );
    if (!offTarget) {
      await browserCdp.detach().catch(() => {});
      return null;
    }
    const { sessionId } = await browserCdp.send("Target.attachToTarget", {
      targetId: offTarget.targetId,
      flatten: true,
    });
    report.cdp.attachedTargets.push({
      label: "offscreen-document",
      type: offTarget.type,
      url: offTarget.url,
      targetId: offTarget.targetId,
    });
    browserCdp.on("Runtime.consoleAPICalled", (ev) => {
      const text = (ev.args || []).map((a) => a.value ?? a.description ?? "").join(" ");
      const entry = { from: "offscreen-cdp", type: ev.type, text };
      report.cdp.console.push(entry);
      if (/Content Security Policy|CSP|wasm-unsafe-eval/i.test(text)) report.cdp.cspErrors.push(entry);
    });
    browserCdp.on("Runtime.exceptionThrown", (ev) => {
      report.cdp.exceptions.push({
        from: "offscreen-cdp",
        text: ev.exceptionDetails?.exception?.description || ev.exceptionDetails?.text || "unknown",
      });
    });
    await browserCdp.send("Runtime.enable", {}, sessionId).catch(() => {});
    await browserCdp.send("Performance.enable", {}, sessionId).catch(() => {});
    const perf = await browserCdp.send("Performance.getMetrics", {}, sessionId).catch(() => null);
    if (perf?.metrics) {
      report.cdp.memorySnapshots.push({
        label: "T2.2-offscreen-cdp",
        metrics: perf.metrics.filter((x) => /Heap|Documents|Nodes/.test(x.name)),
      });
    }
    return { browserCdp, sessionId, targetId: offTarget.targetId };
  } catch (e) {
    report.cdp.console.push({ from: "harness", type: "warn", text: "offscreen-cdp-attach-skipped: " + String(e?.message || e) });
    return null;
  }
}

async function run() {
  // Prerrequisito 0: verificar dist/ y RAM antes de abrir cualquier navegador.
  if (!fs.existsSync(path.join(DIST, "manifest.json"))) {
    blockRemaining(0, "Falta dist/manifest.json (ejecutar npm run build)", measureRam());
    return;
  }

  const ramPre = recordRam("pre-launch");
  if (!ramPre.meetsMin4GB) {
    blockRemaining(
      0,
      `Prerrequisito de RAM no cumplido: ${ramPre.freeGB} GB libres (< ${MIN_FREE_RAM_GB.toFixed(2)} GB requeridos). Navegador no lanzado.`,
      ramPre,
    );
    return;
  }

  // Perfil estrictamente temporal y aislado.
  fs.mkdirSync(PROFILES_BASE, { recursive: true });
  const profileDir = path.join(PROFILES_BASE, `etapa2-${Date.now()}-${randomBytes(4).toString("hex")}`);
  fs.mkdirSync(profileDir, { recursive: true });
  const resolvedProfile = path.resolve(profileDir);
  const resolvedBase = path.resolve(PROFILES_BASE);
  if (!resolvedProfile.startsWith(resolvedBase + path.sep)) {
    throw new Error("Perfil fuera de .test-profiles — abortado por seguridad");
  }
  report.profileIsolation.profileDir = resolvedProfile;
  report.profileIsolation.insideTestProfiles = true;

  let server = null;
  let context = null;
  try {
    server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(LAB_HTML);
    });
    const port = await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
    const labUrl = `http://127.0.0.1:${port}/`;

    // T2.1 — Carga MV3
    const ram21 = recordRam("T2.1");
    if (!ram21.meetsMin4GB) {
      blockRemaining(0, `RAM libre insuficiente antes de T2.1: ${ram21.freeGB} GB`, ram21);
      return;
    }

    const channel = report.environment.channel;
    context = await chromium.launchPersistentContext(resolvedProfile, {
      headless: true,
      channel,
      args: [
        `--disable-extensions-except=${DIST}`,
        `--load-extension=${DIST}`,
        "--autoplay-policy=no-user-gesture-required",
      ],
    });

    let sw = context.serviceWorkers()[0];
    if (!sw) sw = await context.waitForEvent("serviceworker", { timeout: 30000 });
    const extId = new URL(sw.url()).host;
    report.environment.browserVersion = context.browser()?.version() ?? null;
    report.environment.extensionId = extId;

    sw.on("console", (m) => {
      const entry = { from: "service-worker", type: m.type(), text: m.text() };
      report.cdp.console.push(entry);
      if (/Content Security Policy|CSP|wasm-unsafe-eval/i.test(entry.text)) report.cdp.cspErrors.push(entry);
    });
    sw.on("pageerror", (e) => report.cdp.exceptions.push({ from: "service-worker", text: String(e) }));
    context.on("requestfailed", (r) => {
      report.cdp.failedLoads.push({ url: r.url(), error: r.failure()?.errorText || "unknown" });
    });

    const popup = context.pages()[0] || (await context.newPage());
    popup.on("console", (m) => {
      const entry = { from: "popup", type: m.type(), text: m.text() };
      report.cdp.console.push(entry);
      if (/Content Security Policy|CSP|wasm-unsafe-eval/i.test(entry.text)) report.cdp.cspErrors.push(entry);
    });
    popup.on("pageerror", (e) => report.cdp.exceptions.push({ from: "popup", text: String(e) }));

    const popupCdp = await context.newCDPSession(popup);
    await popupCdp.send("Performance.enable");
    await popup.goto(`chrome-extension://${extId}/popup.html`);
    await popup.waitForSelector("#btnStart");

    const expectedResources = [
      "manifest.json",
      "service-worker.js",
      "moonshine-e2e-offscreen.html",
      "moonshine-e2e-offscreen.js",
      "audio/pcm-worklet.js",
      "vendor/moonshine/index.js",
      "vendor/moonshine/moonshine.mjs",
      "vendor/moonshine/moonshine.wasm",
    ];
    const resourceChecks = await popup.evaluate(async (paths) => {
      const out = [];
      for (const p of paths) {
        try {
          const r = await fetch(chrome.runtime.getURL(p));
          out.push({ path: p, ok: r.ok, status: r.status });
        } catch (e) {
          out.push({ path: p, ok: false, error: String(e) });
        }
      }
      return out;
    }, expectedResources);

    const manifestObj = JSON.parse(fs.readFileSync(path.join(DIST, "manifest.json"), "utf8"));
    const allResourcesOk = resourceChecks.every((r) => r.ok);
    const t21Pass = Boolean(extId && manifestObj.manifest_version === 3 && allResourcesOk && report.cdp.exceptions.length === 0 && report.cdp.cspErrors.length === 0);
    report.tests["T2.1"] = {
      name: "Carga MV3",
      status: t21Pass ? "PASS" : "FAIL",
      detail: {
        extensionId: extId,
        serviceWorkerUrl: sw.url(),
        manifestVersion: manifestObj.manifest_version,
        permissions: manifestObj.permissions,
        wasmSha256: sha256File(path.join(DIST, "vendor", "moonshine", "moonshine.wasm")),
        resources: resourceChecks,
      },
    };
    const m21 = await popupCdp.send("Performance.getMetrics");
    report.cdp.memorySnapshots.push({ label: "after-T2.1-popup", metrics: m21.metrics.filter((x) => /Heap|Documents|Nodes/.test(x.name)) });

    // T2.2 — Offscreen Document
    const ram22 = recordRam("T2.2");
    if (!ram22.meetsMin4GB) {
      blockRemaining(1, `RAM libre insuficiente antes de T2.2: ${ram22.freeGB} GB`, ram22);
      return;
    }

    const getOffscreenContexts = () =>
      sw.evaluate(async () => (chrome.runtime.getContexts ? await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] }) : []));

    await popup.goto(`chrome-extension://${extId}/popup.html?stage=tr-only`);
    await popup.locator("#btnStart").click();
    await popup.waitForTimeout(1500);
    const offBeforeStop = await getOffscreenContexts();
    const offCdp = offBeforeStop.length === 1 ? await attachCdpToOffscreen(context) : null;

    const pingResult = await popup.evaluate(async () => {
      return await new Promise((resolve) => {
        const timer = setTimeout(() => resolve({ pong: false, error: "ping-timeout" }), 5000);
        const onMsg = (m) => {
          if (m && m.target === "e2e-control" && m.pong === true) {
            clearTimeout(timer);
            chrome.runtime.onMessage.removeListener(onMsg);
            resolve({ pong: true, phase: m.phase, runId: m.runId });
          }
        };
        chrome.runtime.onMessage.addListener(onMsg);
        chrome.runtime.sendMessage({ target: "e2e-offscreen", type: "e2e-ping" });
      });
    });

    await popup.locator("#btnStop").click();
    await popup.waitForFunction(() => document.querySelector("#stState")?.textContent === "IDLE", null, { timeout: 45000 });
    if (offCdp?.browserCdp) await offCdp.browserCdp.detach().catch(() => {});
    const offAfterStop = await getOffscreenContexts();
    const t22Pass = offBeforeStop.length === 1 && pingResult.pong === true && offAfterStop.length === 0;
    report.tests["T2.2"] = {
      name: "Offscreen Document",
      status: t22Pass ? "PASS" : "FAIL",
      detail: {
        createdCount: offBeforeStop.length,
        documentUrl: offBeforeStop[0]?.documentUrl ?? null,
        offscreenCdpAttached: Boolean(offCdp),
        pingResult,
        afterStopCount: offAfterStop.length,
      },
    };

    // T2.3 — WASM dynamic0 bajo CSP MV3 real (en página de extensión con la misma CSP MV3)
    const ram23 = recordRam("T2.3");
    if (!ram23.meetsMin4GB) {
      blockRemaining(2, `RAM libre insuficiente antes de T2.3: ${ram23.freeGB} GB`, ram23);
      return;
    }

    // Reabrir offscreen para inspeccionar T2.3 + T2.4 dentro de contexto de extensión real bajo CSP MV3
    const extPage = await context.newPage();
    extPage.on("console", (m) => {
      const entry = { from: "ext-diag", type: m.type(), text: m.text() };
      report.cdp.console.push(entry);
      if (/Content Security Policy|CSP|wasm-unsafe-eval/i.test(entry.text)) report.cdp.cspErrors.push(entry);
    });
    extPage.on("pageerror", (e) => report.cdp.exceptions.push({ from: "ext-diag", text: String(e) }));
    const extCdp = await context.newCDPSession(extPage);
    await extCdp.send("Performance.enable");
    await extPage.goto(`chrome-extension://${extId}/moonshine-e2e-offscreen.html`);

    const wasmDiag = await extPage.evaluate(async () => {
      const t0 = performance.now();
      try {
        const idxUrl = chrome.runtime.getURL("vendor/moonshine/index.js");
        const mjsUrl = chrome.runtime.getURL("vendor/moonshine/moonshine.mjs");
        const wasmUrl = chrome.runtime.getURL("vendor/moonshine/moonshine.wasm");
        const api = await import(idxUrl);
        const mod = await api.loadMoonshineModule();
        const initMs = Math.round(performance.now() - t0);
        const heapBytes = mod && mod.HEAPU8 ? mod.HEAPU8.byteLength : null;
        let opName = null;
        let opResult = null;
        if (typeof mod.getVersion === "function") {
          opName = "getVersion";
          opResult = mod.getVersion();
        } else if (typeof mod.diarizationDependencies === "function") {
          opName = "diarizationDependencies";
          const deps = mod.diarizationDependencies();
          opResult = { count: deps?.size ? deps.size() : (Array.isArray(deps) ? deps.length : typeof deps) };
        } else if (typeof mod.errorToString === "function") {
          opName = "errorToString(0)";
          opResult = mod.errorToString(0);
        }
        return {
          ok: Boolean(mod && heapBytes > 0 && opName !== null),
          idxUrl, mjsUrl, wasmUrl, initMs, heapBytes, opName, opResult,
          exportedFns: Object.keys(mod || {}).filter((k) => typeof mod[k] === "function").slice(0, 25),
        };
      } catch (e) {
        return { ok: false, error: String(e?.stack || e) };
      }
    });
    const m23 = await extCdp.send("Performance.getMetrics");
    report.cdp.memorySnapshots.push({ label: "after-T2.3-wasm", metrics: m23.metrics.filter((x) => /Heap|Documents|Nodes/.test(x.name)) });
    report.tests["T2.3"] = {
      name: "WASM dynamic0",
      status: wasmDiag.ok && report.cdp.cspErrors.length === 0 ? "PASS" : "FAIL",
      detail: wasmDiag,
    };

    // T2.4 — AudioContext y AudioWorklet (16 kHz vs 48 kHz)
    const ram24 = recordRam("T2.4");
    if (!ram24.meetsMin4GB) {
      blockRemaining(3, `RAM libre insuficiente antes de T2.4: ${ram24.freeGB} GB`, ram24);
      return;
    }

    const audioDiag = await extPage.evaluate(async () => {
      async function runRate(requestedRate) {
        const ctx = new AudioContext({ sampleRate: requestedRate });
        if (ctx.state === "suspended") await ctx.resume();
        await ctx.audioWorklet.addModule(chrome.runtime.getURL("audio/pcm-worklet.js"));
        const node = new AudioWorkletNode(ctx, "svx-pcm-capture");
        const batcher = new window.SvxAudio.PcmBatcher();
        const osc = ctx.createOscillator();
        osc.frequency.value = 440;
        const gain = ctx.createGain();
        gain.gain.value = 0.25;
        osc.connect(gain);
        gain.connect(node);

        let frames = 0, outOfOrder = 0, lastSeq = -1, blocks = 0, samplesTotal = 0, workletRate = null;
        let maxAbs = 0;
        const t0 = performance.now();
        node.port.onmessage = (ev) => {
          const m = ev.data;
          if (!m || m.type !== "svx-pcm-frame") return;
          frames++;
          if (workletRate === null) workletRate = m.sampleRate;
          if (m.seq <= lastSeq) outOfOrder++;
          lastSeq = m.seq;
          const out = batcher.push(m.samples);
          for (const b of out) {
            blocks++;
            const i16 = new Int16Array(b.buffer);
            samplesTotal += i16.length;
            for (let i = 0; i < i16.length; i++) {
              const a = Math.abs(i16[i] / 32768);
              if (a > maxAbs) maxAbs = a;
            }
          }
        };
        osc.start();
        await new Promise((r) => setTimeout(r, 1200));
        const elapsedMs = Math.round(performance.now() - t0);
        osc.stop();
        osc.disconnect();
        node.disconnect();
        const pendingBeforeClose = batcher.pending();
        await ctx.close();
        return {
          requestedRate,
          actualCtxRate: ctx.sampleRate,
          workletRate,
          elapsedMs,
          frames,
          outOfOrder,
          blocks,
          samplesTotal,
          effectiveSamplesPerSec: Math.round((samplesTotal / elapsedMs) * 1000),
          pendingBeforeClose,
          maxAbs: Number(maxAbs.toFixed(4)),
          closedState: ctx.state,
        };
      }
      const r16 = await runRate(16000);
      const r48 = await runRate(48000);
      const r16Restart = await runRate(16000);
      return { r16, r48, r16Restart };
    });
    const t24Pass = audioDiag.r16.frames > 0 && audioDiag.r16.blocks > 0 && audioDiag.r16.outOfOrder === 0 && audioDiag.r16.closedState === "closed" && audioDiag.r16Restart.blocks > 0;
    report.tests["T2.4"] = {
      name: "AudioContext y AudioWorklet",
      status: t24Pass ? "PASS" : "FAIL",
      detail: {
        ...audioDiag,
        resamplingGapDetected: audioDiag.r48.workletRate !== 16000 && audioDiag.r48.effectiveSamplesPerSec > 20000,
      },
    };

    // T2.5 — tabCapture (sin modificar manifest.json ni añadir permisos)
    const ram25 = recordRam("T2.5");
    if (!ram25.meetsMin4GB) {
      blockRemaining(4, `RAM libre insuficiente antes de T2.5: ${ram25.freeGB} GB`, ram25);
      return;
    }

    const labPage = await context.newPage();
    await labPage.goto(labUrl);
    await labPage.bringToFront();
    await labPage.locator("#play").click();
    const tab = await sw.evaluate(async () => new Promise((r) => chrome.tabs.query({ active: true, lastFocusedWindow: true }, (t) => r(t?.[0] || null))));
    const tabCaptureResult = await sw.evaluate(async (tabId) => {
      try {
        const sid = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
        return { ok: true, streamIdLen: String(sid || "").length };
      } catch (e) {
        return { ok: false, error: String(e?.message || e) };
      }
    }, tab?.id);

    if (tabCaptureResult.ok && tabCaptureResult.streamIdLen > 0) {
      report.tests["T2.5"] = { name: "tabCapture", status: "PASS", detail: { tabId: tab?.id, ...tabCaptureResult } };
    } else {
      const needsGesture = /Extension has not been invoked for the current page|activeTab/i.test(String(tabCaptureResult.error || ""));
      report.tests["T2.5"] = {
        name: "tabCapture",
        status: needsGesture ? "BLOCKED" : "FAIL",
        detail: { tabId: tab?.id, ...tabCaptureResult, requiresHumanGesture: needsGesture },
      };
    }

    // T2.6 — Integración ASR (solo si hay pesos locales en disco y RAM >= 4 GB; prohibido descargar)
    const ram26 = recordRam("T2.6");
    const localWeights = findLocalModelWeights(ROOT);
    if (!ram26.meetsMin4GB) {
      report.tests["T2.6"] = { name: "Integración ASR", status: "BLOCKED", detail: { reason: `RAM libre insuficiente: ${ram26.freeGB} GB`, ram: ram26 } };
    } else if (localWeights.length === 0) {
      report.tests["T2.6"] = {
        name: "Integración ASR",
        status: "BLOCKED",
        detail: {
          reason: "No existen pesos locales del modelo Moonshine (.ort/.onnx/tokenizer.bin) en SubtitleVx-dev y está prohibido descargar modelos en Etapa 2.",
          localWeightsFound: 0,
        },
      };
    } else {
      report.tests["T2.6"] = {
        name: "Integración ASR",
        status: "NOT RUN",
        detail: { localWeights },
      };
    }
  } finally {
    if (context) await context.close().catch(() => {});
    if (server) await new Promise((resolve) => server.close(resolve));
    if (fs.existsSync(resolvedProfile) && resolvedProfile.startsWith(resolvedBase + path.sep)) {
      fs.rmSync(resolvedProfile, { recursive: true, force: true });
      report.profileIsolation.cleanedUp = !fs.existsSync(resolvedProfile);
    }
  }
}

try {
  await run();
} catch (e) {
  report.fatalError = String(e?.stack || e);
} finally {
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(RESULTS_DIR, "latest.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
}
