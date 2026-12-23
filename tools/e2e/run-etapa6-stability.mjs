// SubtitleVx-dev — Etapa 6: Suite de estabilidad prolongada, sesiones repetidas,
// interrupción/recuperación, análisis de memoria/fugas, estabilidad de overlay
// Shadow DOM y auditoría 100% offline en Chromium MV3 aislado.
//
// Controles:
// - Gate obligatorio de RAM libre >= 4.00 GB.
// - Perfil temporal aislado bajo .test-profiles/ (limpiado al finalizar).
// - Verificación estricta de 0 peticiones de red externas, 0 errores CSP, 0 excepciones.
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

function measureRam() {
  const freeGB = Number((os.freemem() / (1024 ** 3)).toFixed(2));
  const totalGB = Number((os.totalmem() / (1024 ** 3)).toFixed(2));
  return { measuredAt: new Date().toISOString(), totalGB, freeGB, meetsMin4GB: freeGB >= MIN_FREE_RAM_GB };
}

const report = {
  stage: "Etapa 6 — Estabilidad, sesiones repetidas, recuperación, memoria y overlay (MV3)",
  startedAt: new Date().toISOString(),
  finishedAt: null,
  ramBefore: measureRam(),
  ramAfter: null,
  profileIsolation: { profileDir: null, cleanedUp: false, personalProfileTouched: false },
  networkAudit: { totalRequests: 0, externalRequests: [] },
  cspErrors: [],
  exceptions: [],
  sessions: [],
  interruptionTest: null,
  overlayStability: null,
  memoryTrendMB: [],
  status: "BLOCKED",
};

async function run() {
  if (!report.ramBefore.meetsMin4GB) {
    report.reason = `RAM libre ${report.ramBefore.freeGB} GB < 4.00 GB`;
    return;
  }

  fs.mkdirSync(PROFILES_BASE, { recursive: true });
  const profileDir = path.join(PROFILES_BASE, `etapa6-stability-${Date.now()}-${randomBytes(4).toString("hex")}`);
  fs.mkdirSync(profileDir, { recursive: true });
  const resolvedProfile = path.resolve(profileDir);
  const resolvedBase = path.resolve(PROFILES_BASE);
  if (!resolvedProfile.startsWith(resolvedBase + path.sep)) throw new Error("Perfil fuera de .test-profiles");
  report.profileIsolation.profileDir = resolvedProfile;

  let context = null;
  try {
    context = await chromium.launchPersistentContext(resolvedProfile, {
      headless: true,
      channel: "chromium",
      args: [
        `--disable-extensions-except=${DIST}`,
        `--load-extension=${DIST}`,
        "--autoplay-policy=no-user-gesture-required",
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

    const page = context.pages()[0] || (await context.newPage());
    page.on("console", (m) => {
      const txt = m.text();
      if (/Content Security Policy|CSP|wasm-unsafe-eval|unsafe-eval/i.test(txt)) {
        report.cspErrors.push({ type: m.type(), text: txt });
      }
    });
    page.on("pageerror", (e) => report.exceptions.push(String(e)));

    const cdp = await context.newCDPSession(page);
    await cdp.send("Performance.enable");
    const snapMem = async (label) => {
      const { metrics } = await cdp.send("Performance.getMetrics");
      const used = metrics.find((x) => x.name === "JSHeapUsedSize")?.value ?? 0;
      const total = metrics.find((x) => x.name === "JSHeapTotalSize")?.value ?? 0;
      const nodes = metrics.find((x) => x.name === "Nodes")?.value ?? 0;
      const row = {
        label,
        jsHeapUsedMB: Number((used / 1048576).toFixed(2)),
        jsHeapTotalMB: Number((total / 1048576).toFixed(2)),
        domNodes: nodes,
      };
      report.memoryTrendMB.push(row);
      return row;
    };

    await page.goto(`chrome-extension://${extId}/moonshine-e2e-offscreen.html`);
    await snapMem("baseline-before-sessions");

    const jfkBase64 = fs.readFileSync(path.join(ROOT, "samples", "en-jfk.wav")).toString("base64");

    // Ejecutar 3 sesiones completas consecutivas (33 s de audio real) + 1 sesión interrumpida a mitad + recuperación
    const runSessionInBrowser = async (sessionId, interruptAfterBlocks = 0) => {
      return await page.evaluate(async ({ b64, sid, interruptAt }) => {
        const binStr = atob(b64);
        const rawBytes = new Uint8Array(binStr.length);
        for (let i = 0; i < binStr.length; i++) rawBytes[i] = binStr.charCodeAt(i);
        const dv = new DataView(rawBytes.buffer);
        let off = 12, sampleRate = 16000, channels = 1, dataStart = -1, dataLen = 0;
        while (off + 8 <= rawBytes.length) {
          const id = String.fromCharCode(rawBytes[off], rawBytes[off + 1], rawBytes[off + 2], rawBytes[off + 3]);
          const sz = dv.getUint32(off + 4, true);
          if (id === "fmt ") { channels = dv.getUint16(off + 10, true); sampleRate = dv.getUint32(off + 12, true); }
          else if (id === "data") { dataStart = off + 8; dataLen = sz; break; }
          off += 8 + sz + (sz % 2);
        }
        const frames = Math.floor(dataLen / (channels * 2));
        const mono = new Float32Array(frames);
        for (let i = 0; i < frames; i++) {
          let s = 0;
          for (let c = 0; c < channels; c++) s += dv.getInt16(dataStart + (i * channels + c) * 2, true) / 32768;
          mono[i] = s / channels;
        }

        const [moonshineMod, loaderMod, mtMod, bergamotMod, stabMod, schedMod] = await Promise.all([
          import(chrome.runtime.getURL("vendor/moonshine/index.js")),
          import(chrome.runtime.getURL("asr/local-moonshine-loader.js")),
          import(chrome.runtime.getURL("translation/local-translation-engine.js")),
          import(chrome.runtime.getURL("translation/bergamot-worker-backend.js")),
          import(chrome.runtime.getURL("shared/subtitle-stabilizer.js")),
          import(chrome.runtime.getURL("shared/translation-scheduler.js")),
        ]);

        const mtBackend = new bergamotMod.BergamotWorkerBackend();
        await mtBackend.init(
          chrome.runtime.getURL("translation/bergamot-worker.js"),
          chrome.runtime.getURL("vendor/mt/bergamot-enes-v21/"),
        );
        const mtEngine = new mtMod.LocalTranslationEngine({
          sourceLanguage: "en", targetLanguage: "es", backend: mtBackend,
          translateTimeoutMs: 10000, abortPreviousInFlight: true,
        });

        const translatedEvents = [];
        const scheduler = schedMod.createTranslationScheduler("es", mtEngine, (ev) => translatedEvents.push(ev));
        const stabilizer = new stabMod.SubtitleStabilizer({ maxSegmentChars: 200, minPartialIntervalMs: 250, minPartialCharDelta: 4 });
        stabilizer.reset(sid);

        const reader = loaderMod.createExtensionAssetReader(chrome.runtime.getURL("vendor/models/moonshine-tiny-streaming-en/"));
        const manifest = await loaderMod.readLocalManifestJson(reader);
        const asrLoaded = await loaderMod.loadLocalMoonshineTranscriber({ manifest, reader, transcriberLoader: moonshineMod.Transcriber });
        const tr = asrLoaded.transcriber;

        const resampler = new window.SvxAudio.StreamingResampler(sampleRate, 16000);
        const batcher = new window.SvxAudio.Float32Batcher(1600);
        const stream = tr.createStream();
        let seq = 0;
        let blocksFed = 0;
        let interrupted = false;

        const onLine = (kind, line) => {
          const seg = stabilizer.accept({ sessionId: sid, lineId: String(line.id), kind, text: String(line.text || ""), nowMs: Date.now() });
          if (!seg) return;
          seq++;
          scheduler.accept({
            version: 1, type: "stt-event", sessionId: sid, seq,
            tSendMs: Date.now(), tWallMs: Date.now(), audioMsFed: blocksFed * 100,
            kind: seg.kind, id: seg.lineId, text: seg.text,
          });
        };
        stream.addListener({
          onLineStarted: (e) => onLine("started", e.line),
          onLineUpdated: (e) => onLine("updated", e.line),
          onLineTextChanged: (e) => onLine("changed", e.line),
          onLineCompleted: (e) => onLine("completed", e.line),
        });

        const t0 = performance.now();
        stream.start();
        outer: for (let i = 0; i < mono.length; i += 128) {
          const y16 = resampler.push(mono.subarray(i, Math.min(i + 128, mono.length)));
          for (const b of batcher.push(y16)) {
            stream.addAudio(b.samples, 16000);
            stream.transcribe();
            blocksFed++;
            if (interruptAt > 0 && blocksFed >= interruptAt) {
              interrupted = true;
              break outer;
            }
          }
        }
        if (!interrupted) {
          const rem = batcher.flush();
          if (rem) { stream.addAudio(rem.samples, 16000); stream.transcribe(); }
        }
        stream.stop();
        if (interrupted) {
          // STOP abrupto inmediato: congelar scheduler y destruir worker sin esperar
          scheduler.stopSession(sid);
          const postBefore = translatedEvents.length;
          await new Promise((r) => setTimeout(r, 400));
          const postAfter = translatedEvents.length;
          stream.close();
          tr.close();
          mtEngine.destroy();
          return {
            sessionId: sid, interrupted: true, blocksFed,
            durationMs: Math.round(performance.now() - t0),
            postStopEventsLeak: postAfter - postBefore,
            schedMetrics: scheduler.getMetrics(),
          };
        }

        await new Promise((r) => setTimeout(r, 1000));
        scheduler.stopSession(sid);
        const schedMetrics = scheduler.getMetrics();
        const mtMetrics = mtEngine.getMetrics();
        stream.close();
        tr.close();
        mtEngine.destroy();

        return {
          sessionId: sid, interrupted: false, blocksFed,
          durationMs: Math.round(performance.now() - t0),
          completedEsCount: translatedEvents.filter((e) => e.status === "completed").length,
          schedMetrics, mtMetrics,
        };
      }, { b64: jfkBase64, sid: sessionId, interruptAt: interruptAfterBlocks });
    };

    for (let n = 1; n <= 3; n++) {
      const s = await runSessionInBrowser(`etapa6-sess-${n}`, 0);
      report.sessions.push(s);
      await snapMem(`after-session-${n}`);
    }

    // Prueba de interrupción abrupta a mitad de audio (bloque 45 ~ 4.5 s) + recuperación en sesión 4
    const interrupted = await runSessionInBrowser("etapa6-interrupted", 45);
    await snapMem("after-interrupted-session");
    const recovered = await runSessionInBrowser("etapa6-recovered", 0);
    await snapMem("after-recovered-session");
    report.interruptionTest = { interrupted, recovered };

    // Prueba de estabilidad del overlay Shadow DOM (montaje, 50 actualizaciones rápidas, desmontaje sin fugas)
    const overlayPage = await context.newPage();
    await overlayPage.setContent("<!doctype html><html><body><div id='app'>Host page</div></body></html>");
    const surfaceCode = fs.readFileSync(path.join(DIST, "surface", "surface-content.js"), "utf8");
    const overlayResult = await overlayPage.evaluate((code) => {
      let msgListener = null;
      window.chrome = {
        runtime: {
          onMessage: {
            addListener: (fn) => { msgListener = fn; },
            removeListener: (fn) => { if (msgListener === fn) msgListener = null; },
          },
          sendMessage: (_m, cb) => { if (typeof cb === "function") cb({ ok: false }); },
        },
      };
      window.__svxSession = "ov-sess-1";
      new Function(code)();
      const mounted = Boolean(document.getElementById("svx-overlay"));
      const nodesBefore = document.querySelectorAll("*").length;
      for (let i = 1; i <= 50; i++) {
        msgListener({
          target: "surface", type: "surface-push",
          event: { sessionId: "ov-sess-1", sourceSeq: i, status: i === 50 ? "completed" : "updated", translatedText: "Subtítulo ES #" + i },
        }, {}, () => {});
      }
      // Evento ajeno debe ignorarse
      msgListener({
        target: "surface", type: "surface-push",
        event: { sessionId: "alien-sess", sourceSeq: 99, status: "completed", translatedText: "INTRUSO" },
      }, {}, () => {});
      const nodesDuring = document.querySelectorAll("*").length;
      msgListener({ target: "surface", type: "surface-unmount", sessionId: "ov-sess-1" }, {}, () => {});
      const unmounted = !document.getElementById("svx-overlay");
      const listenerCleaned = msgListener === null;
      return { mounted, unmounted, listenerCleaned, nodesBefore, nodesDuring, noDomLeak: nodesDuring === nodesBefore };
    }, surfaceCode);
    await overlayPage.close();
    report.overlayStability = overlayResult;

    const allSessionsOk = report.sessions.every((s) => s.completedEsCount === 4 && s.schedMetrics.missingFinals === 0 && s.schedMetrics.failedCompleted === 0);
    const interruptionOk = interrupted.postStopEventsLeak === 0 && recovered.completedEsCount === 4 && recovered.schedMetrics.missingFinals === 0;
    const overlayOk = overlayResult.mounted && overlayResult.unmounted && overlayResult.listenerCleaned && overlayResult.noDomLeak;
    const offlineOk = report.networkAudit.externalRequests.length === 0 && report.cspErrors.length === 0 && report.exceptions.length === 0;
    const heapStart = report.memoryTrendMB[1]?.jsHeapUsedMB ?? 0;
    const heapEnd = report.memoryTrendMB[report.memoryTrendMB.length - 1]?.jsHeapUsedMB ?? 0;
    report.memoryLeakCheck = {
      heapAfterSession1MB: heapStart,
      heapAfterSession5MB: heapEnd,
      heapGrowthMB: Number((heapEnd - heapStart).toFixed(2)),
      stable: (heapEnd - heapStart) < 15.0,
    };

    report.status = (allSessionsOk && interruptionOk && overlayOk && offlineOk && report.memoryLeakCheck.stable) ? "PASS" : "FAIL";
  } finally {
    if (context) await context.close().catch(() => {});
    if (fs.existsSync(resolvedProfile) && resolvedProfile.startsWith(resolvedBase + path.sep)) {
      fs.rmSync(resolvedProfile, { recursive: true, force: true });
      report.profileIsolation.cleanedUp = !fs.existsSync(resolvedProfile);
    }
    report.ramAfter = measureRam();
  }
}

try {
  await run();
} catch (e) {
  report.status = "FAIL";
  report.fatalError = String(e?.stack || e);
} finally {
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(RESULTS_DIR, "etapa6-stability-latest.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
}
if (report.status === "FAIL") process.exitCode = 1;
