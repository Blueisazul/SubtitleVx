// SubtitleVx-dev — Etapa 5/6: Validación E2E 100% OFFLINE en Chromium MV3 aislado.
//
// Prueba la cadena completa dentro de la extensión MV3 real bajo CSP estricto:
//   WAV 44.1 kHz (en-jfk.wav) -> StreamingResampler (16 kHz) -> Float32Batcher ->
//   Moonshine TinyStreaming EN (TranscriberFromFiles local) -> SubtitleStabilizer ->
//   LocalTranslationEngine + BergamotWorkerBackend (Dedicated Worker v0.4.5 + EN->ES v2.1) ->
//   Subtítulos finales en español.
//
// Controles:
// - Gate de RAM libre >= 4.00 GB antes de lanzar Chromium.
// - Perfil temporal aislado bajo .test-profiles/ (limpiado al finalizar).
// - Verificación estricta de 0 peticiones de red externas (solo chrome-extension:// y 127.0.0.1).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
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
  stage: "Etapa 5/6 Offline E2E (MV3)",
  startedAt: new Date().toISOString(),
  finishedAt: null,
  ramBefore: measureRam(),
  profileIsolation: { profileDir: null, cleanedUp: false, personalProfileTouched: false },
  networkAudit: { totalRequests: 0, externalRequests: [] },
  cspErrors: [],
  exceptions: [],
  e2eResult: null,
  status: "BLOCKED",
};

async function run() {
  if (!report.ramBefore.meetsMin4GB) {
    report.e2eResult = { reason: `RAM libre insuficiente: ${report.ramBefore.freeGB} GB (< 4.00 GB)` };
    return;
  }

  fs.mkdirSync(PROFILES_BASE, { recursive: true });
  const profileDir = path.join(PROFILES_BASE, `e2e-offline-${Date.now()}-${randomBytes(4).toString("hex")}`);
  fs.mkdirSync(profileDir, { recursive: true });
  const resolvedProfile = path.resolve(profileDir);
  const resolvedBase = path.resolve(PROFILES_BASE);
  if (!resolvedProfile.startsWith(resolvedBase + path.sep)) throw new Error("Perfil fuera de .test-profiles");
  report.profileIsolation.profileDir = resolvedProfile;

  let server = null;
  let context = null;
  try {
    const jfkWav = fs.readFileSync(path.join(ROOT, "samples", "en-jfk.wav"));
    server = http.createServer((req, res) => {
      if (req.url === "/en-jfk.wav") {
        res.writeHead(200, {
          "content-type": "audio/wav",
          "access-control-allow-origin": "*",
        });
        res.end(jfkWav);
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });
    const port = await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
    const wavUrl = `http://127.0.0.1:${port}/en-jfk.wav`;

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

    await page.goto(`chrome-extension://${extId}/moonshine-e2e-offscreen.html`);
    const wavBase64 = jfkWav.toString("base64");

    const res = await page.evaluate(async (b64) => {
      const binStr = atob(b64);
      const rawBytes = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i++) rawBytes[i] = binStr.charCodeAt(i);
      const dv = new DataView(rawBytes.buffer);
      let off = 12, sampleRate = 16000, channels = 1, dataStart = -1, dataLen = 0;
      while (off + 8 <= rawBytes.length) {
        const id = String.fromCharCode(rawBytes[off], rawBytes[off + 1], rawBytes[off + 2], rawBytes[off + 3]);
        const sz = dv.getUint32(off + 4, true);
        if (id === "fmt ") {
          channels = dv.getUint16(off + 10, true);
          sampleRate = dv.getUint32(off + 12, true);
        } else if (id === "data") {
          dataStart = off + 8;
          dataLen = sz;
          break;
        }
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

      // 1. Inicializar Bergamot Dedicated Worker (100% local)
      const tMt0 = performance.now();
      const mtBackend = new bergamotMod.BergamotWorkerBackend();
      await mtBackend.init(
        chrome.runtime.getURL("translation/bergamot-worker.js"),
        chrome.runtime.getURL("vendor/mt/bergamot-enes-v21/"),
      );
      const mtInitMs = Math.round(performance.now() - tMt0);
      const mtEngine = new mtMod.LocalTranslationEngine({
        sourceLanguage: "en",
        targetLanguage: "es",
        backend: mtBackend,
        translateTimeoutMs: 10000,
        abortPreviousInFlight: true,
      });

      const translatedEvents = [];
      const scheduler = schedMod.createTranslationScheduler("es", mtEngine, (ev) => {
        translatedEvents.push(ev);
      });
      const stabilizer = new stabMod.SubtitleStabilizer({ maxSegmentChars: 200, minPartialIntervalMs: 250, minPartialCharDelta: 4 });
      stabilizer.reset("e2e-offline-1");

      // 2. Cargar Moonshine TinyStreaming EN (100% local vía TranscriberFromFiles)
      const tAsr0 = performance.now();
      const reader = loaderMod.createExtensionAssetReader(chrome.runtime.getURL("vendor/models/moonshine-tiny-streaming-en/"));
      const manifest = await loaderMod.readLocalManifestJson(reader);
      const asrLoaded = await loaderMod.loadLocalMoonshineTranscriber({
        manifest,
        reader,
        transcriberLoader: moonshineMod.Transcriber,
      });
      const asrLoadMs = Math.round(performance.now() - tAsr0);
      const tr = asrLoaded.transcriber;

      // 3. Alimentar audio 44.1 kHz -> StreamingResampler (16 kHz) -> Float32Batcher -> Moonshine -> Stabilizer -> Bergamot
      const resampler = new window.SvxAudio.StreamingResampler(sampleRate, 16000);
      const batcher = new window.SvxAudio.Float32Batcher(1600);
      const stream = tr.createStream();
      let seq = 0;
      const sttCompleted = [];

      const onLine = (kind, line) => {
        const text = String(line.text || "");
        if (kind === "completed") sttCompleted.push(text);
        const seg = stabilizer.accept({
          sessionId: "e2e-offline-1",
          lineId: String(line.id),
          kind,
          text,
          nowMs: Date.now(),
        });
        if (!seg) return;
        seq++;
        scheduler.accept({
          version: 1,
          type: "stt-event",
          sessionId: "e2e-offline-1",
          seq,
          tSendMs: Date.now(),
          tWallMs: Date.now(),
          audioMsFed: 0,
          kind: seg.kind,
          id: seg.lineId,
          text: seg.text,
        });
      };

      stream.addListener({
        onLineStarted: (e) => onLine("started", e.line),
        onLineUpdated: (e) => onLine("updated", e.line),
        onLineTextChanged: (e) => onLine("changed", e.line),
        onLineCompleted: (e) => onLine("completed", e.line),
      });

      const tPipe0 = performance.now();
      stream.start();
      for (let i = 0; i < mono.length; i += 128) {
        const y16 = resampler.push(mono.subarray(i, Math.min(i + 128, mono.length)));
        for (const b of batcher.push(y16)) {
          stream.addAudio(b.samples, 16000);
          stream.transcribe();
        }
      }
      const rem = batcher.flush();
      if (rem) { stream.addAudio(rem.samples, 16000); stream.transcribe(); }
      stream.stop();
      // Esperar que las traducciones en vuelo en el Dedicated Worker completen
      await new Promise((r) => setTimeout(r, 1200));
      const pipelineMs = Math.round(performance.now() - tPipe0);

      scheduler.stopSession("e2e-offline-1");
      const schedMetrics = scheduler.getMetrics();
      const mtMetrics = mtEngine.getMetrics();
      stream.close();
      tr.close();
      mtEngine.destroy();

      return {
        wavRate: sampleRate,
        asrLoadMs,
        asrBytes: asrLoaded.totalBytes,
        mtInitMs,
        pipelineMs,
        sttCompleted,
        translatedCompleted: translatedEvents.filter((e) => e.status === "completed").map((e) => ({ en: e.sourceText, es: e.translatedText })),
        translatedCount: translatedEvents.length,
        schedMetrics,
        mtMetrics,
      };
    }, wavBase64);

    report.e2eResult = res;
    const pass =
      res.translatedCompleted.length > 0 &&
      res.sttCompleted.length > 0 &&
      report.networkAudit.externalRequests.length === 0 &&
      report.cspErrors.length === 0 &&
      report.exceptions.length === 0;
    report.status = pass ? "PASS" : "FAIL";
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
  report.status = "FAIL";
  report.fatalError = String(e?.stack || e);
} finally {
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(RESULTS_DIR, "offline-e2e-latest.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
}
if (report.status === "FAIL") process.exitCode = 1;
