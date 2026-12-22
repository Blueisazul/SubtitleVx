// PoC-1C — página de control E2E (extension page, módulo).
//
// Orquesta: crea tab de medios (audio real) -> ping offscreen E2E -> SW e2e-start
// (tabCapture del tab de medios) -> recolecta e2e-status/result -> SW e2e-stop,
// N runs + 1 ciclo de degradación (stop-stt / start-stt con captura viva).
// Calcula WER/coverage contra la referencia conocida y expone todo en #e2e-json.
import {
  normWordsEn, lcsTable, omittedRefWords,
} from "./audio/stream-sched.js";

const REF_EN_30S = "This is a speech recognition test for SubtitleVx. We are comparing two local models running entirely in the browser. The first model is small and fast. The second model is larger and may be more accurate. Both models listen to English, Japanese, and Korean voices. Our goal is real time subtitles without any server. Thank you for listening to this test recording.";

function el(id: string): HTMLElement {
  const e = document.getElementById(id);
  if (!e) throw new Error("sin #" + id);
  return e;
}
const T0 = performance.now();
function log(msg: string): void {
  el("log").textContent += "[+" + Math.round(performance.now() - T0) + "ms] " + msg + "\n";
}
function editRate(a: string[], b: string[]): number {
  const m = a.length, n = b.length;
  if (m === 0) return n === 0 ? 0 : 1;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return +(prev[n] / m).toFixed(3);
}

interface Pending {
  resolve: (v: any) => void;
  timer: any;
}
let pendingResult: Pending | null = null;
let pendingPong: Pending | null = null;
const statuses: any[] = [];
let lastResult: any = null;
// PoC-1G.4 (piloto, aditivo): render en vivo de TranslationEvent.
// Política EMPTY_APPLIED (§11): updated + translatedText==="" es NO-OP:
// no borra el subtítulo visible, no genera error, cuenta noopSkips.
let trLive: any[] = [];
let trVisible: string = "";
let trNoopSkips = 0;

function trRender(rec: any): void {
  const ev = rec && rec.event;
  if (!ev) return;
  trLive.push(rec);
  if (trLive.length > 200) trLive.shift();
  if (ev.status === "updated" && ev.translatedText === "") {
    trNoopSkips++; // NO-OP: se conserva trVisible
    return;
  }
  if (typeof ev.translatedText === "string" && ev.translatedText.length > 0) {
    trVisible = ev.translatedText;
  }
  try {
    const d = el("tr-live");
    d.textContent = "[" + ev.status + "] " + trVisible + "  (noopSkips=" + trNoopSkips + ")";
  } catch { /* sin div en runs antiguos */ }
}

chrome.runtime.onMessage.addListener((msg: any) => {
  if (!msg || msg.target !== "e2e-control") {
    if (msg && msg.target === "tr-control" && msg.type === "tr-event") trRender(msg);
    return;
  }
  if (msg.type === "e2e-pong" && pendingPong) {
    clearTimeout(pendingPong.timer);
    const r = pendingPong.resolve; pendingPong = null; r(true);
  } else if (msg.type === "e2e-status") {
    statuses.push({ t: Math.round(performance.now() - T0), ...msg });
    if ((msg as any).pong && pendingPong) {
      clearTimeout(pendingPong.timer);
      const r = pendingPong.resolve; pendingPong = null; r(true);
    }
  } else if (msg.type === "e2e-result") {
    lastResult = msg;
    if (pendingResult) {
      clearTimeout(pendingResult.timer);
      const r = pendingResult.resolve; pendingResult = null; r(msg);
    }
  } else if (msg.type === "e2e-error") {
    statuses.push({ t: Math.round(performance.now() - T0), error: msg.error });
    if (pendingResult) {
      clearTimeout(pendingResult.timer);
      const r = pendingResult.resolve; pendingResult = null;
      r({ error: msg.error });
    }
  }
});

function sendSw(msg: any): Promise<any> {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(msg, (resp: any) => resolve(resp ?? { ok: false }));
    } catch (e: any) {
      resolve({ ok: false, error: String((e && e.message) || e) });
    }
  });
}
function sendOff(msg: any): void {
  try { chrome.runtime.sendMessage(msg); } catch { /* noop */ }
}
function waitResult(timeoutMs: number): Promise<any> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { pendingResult = null; resolve({ timeout: true }); }, timeoutMs);
    pendingResult = { resolve, timer };
  });
}
function waitPong(timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { pendingPong = null; resolve(false); }, timeoutMs);
    pendingPong = { resolve: () => resolve(true), timer };
    sendOff({ target: "e2e-offscreen", type: "e2e-ping" });
  });
}
function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function main(): Promise<void> {
  const q = new URLSearchParams(location.search);
  if (q.get("auto") !== "1") return;
  const mediaUrl = q.get("mediaUrl") || "";
  const sample = q.get("sample") || "en-30s";
  const runs = Number(q.get("runs") || 3);
  const runSecs = Number(q.get("runSecs") || 34);
  const doDegrade = q.get("degrade") !== "0";
  // PoC-1C DIAG (FASE 3): stage=gum|audio|pcm|full (defecto full=flujo actual).
  const stage = q.get("stage") || "full";
  const dwellMs = Number(q.get("dwellMs") || 8000);
  // PoC-1G.4 (piloto): stage=buffer usa sampleUrl (misma ruta STT, sin tabCapture).
  const sampleUrl = q.get("sampleUrl") || "";
  if (!mediaUrl) throw new Error("falta mediaUrl");
  const out: any = { runs: [], degradation: null, mediaUrl, sample };
  try {
    log("ENV isolated=" + window.crossOriginIsolated + " sab=" + typeof SharedArrayBuffer);
    // 1. Tab de medios con audio real.
    // El tab de medios debe estar ACTIVO y audible: las tabs background no
    // renderizan audio (capture aborta) y Memory Saver las descarta. El producto
    // captura el tab activo; el experimento hace lo mismo.
    const tab: any = await chrome.tabs.create({ url: mediaUrl, active: true });
    const mediaTabId = tab.id as number;
    out.mediaTabId = mediaTabId;
    log("media tab=" + mediaTabId);
    await sleep(4000);
    try {
      const g: any = await chrome.tabs.get(mediaTabId);
      log("media audible=" + g.audible + " status=" + g.status);
      out.mediaAudibleAtStart = !!g.audible;
    } catch { /* informativo */ }
    await sleep(4000);
    // 2. Ping al documento offscreen E2E (el SW lo crea en e2e-start; ping previo
    //    puede fallar si aún no existe: se reintenta tras el primer start).
    // 3. Runs.
    const refToks = normWordsEn(REF_EN_30S);
    for (let i = 1; i <= runs; i++) {
      const runId = "run" + i;
      log("RUN " + runId + " start");
      lastResult = null;
      const s = await sendSw({
        target: "service-worker", type: "e2e-start",
        tabId: mediaTabId, sampleKey: sample, runId,
        maxCaptureMs: (runSecs + 20) * 1000,
        stage, dwellMs, sampleUrl,
      });
      log("e2e-start resp " + JSON.stringify(s).slice(0, 300));
      const pong = await waitPong(15000);
      log("pong=" + pong);
      const res = await waitResult(runSecs * 1000 + 90000);
      if (res && (res.timeout || res.error)) {
        log("RUN " + runId + " SIN resultado (" + (res.timeout ? "timeout" : res.error) + "); forzando stop");
        const tail = statuses.slice(-3).map((x) => JSON.stringify(x).slice(0, 300)).join(" | ");
        log("last-status " + tail);
        await sendSw({ target: "service-worker", type: "e2e-stop" });
        await sleep(3000);
        out.runs.push({
          runId, failed: res.timeout ? "timeout" : res.error, stage,
          diag: statuses.filter((m: any) => m.stage || m.error).map((m: any) => ({
            t: m.t, stage: m.stage || null, err: m.err || m.error || null, gumMs: m.gumMs ?? null,
          })),
        });
        continue;
      }
      await sendSw({ target: "service-worker", type: "e2e-stop" });
      await sleep(3000);
      const cyc = res.cycle || {};
      const hypToks = normWordsEn(String(cyc.finalText || ""));
      const rec = {
        runId, stage, stageReached: (res as any).stageReached ?? null,
        loadMs: cyc.loadMs ?? null, modelBytes: cyc.modelBytes ?? null,
        pcmBlocks: res.pcm ? res.pcm.blocks : null,
        pcmBytes: res.pcm ? res.pcm.bytes : null,
        pcmSamples: res.pcm ? res.pcm.samples : null,
        invariantBytesOk: res.pcm ? res.pcm.bytes === res.pcm.blocks * 3200 : null,
        trackChannels: res.pcm ? res.pcm.trackChannels : null,
        ctxRate: res.pcm ? res.pcm.ctxRate : null,
        workletRate: res.pcm ? res.pcm.workletRate : null,
        meanAbs: res.pcm ? +res.pcm.meanAbs.toExponential(2) : null,
        maxAbs: res.pcm ? +res.pcm.maxAbs.toExponential(2) : null,
        outOfOrder: res.pcm ? res.pcm.outOfOrder : null,
        lateBlocks: res.pcm ? res.pcm.lateBlocks : null,
        tailDropped: res.pcm ? res.pcm.tailDropped : null,
        loopback: res.pcm ? res.pcm.loopback : null,
        firstEventMs: cyc.firstEventMs ?? null,
        firstMeaningfulMs: cyc.firstMeaningfulMs ?? null,
        firstStableMs: cyc.firstStableMs ?? null,
        eventCount: cyc.eventCount ?? null,
        completedLines: cyc.completedLines ?? null,
        revisions: cyc.revisions ?? null,
        maxBacklogMs: cyc.maxBacklogMs ?? null,
        wallMs: cyc.wallMs ?? null,
        finalScore: editRate(refToks, hypToks),
        coverage: refToks.length ? +(lcsTable(refToks, hypToks) / refToks.length).toFixed(3) : null,
        finalText: String(cyc.finalText || ""),
        streamClosedOk: cyc.streamClosedOk ?? null,
        trClosedOk: cyc.trClosedOk ?? null,
        resources: res.resources ?? null,
        tr: (res as any).tr ?? null,
      };
      log("RUN " + runId + " WER=" + rec.finalScore + " cov=" + rec.coverage +
        " blocks=" + rec.pcmBlocks + " events=" + rec.eventCount);
      out.runs.push(rec);
    }
    // 4. Degradación: stop-stt con captura viva -> restart -> stop.
    if (doDegrade) {
      log("DEG start");
      const deg: any = { phases: [] };
      await sendSw({
        target: "service-worker", type: "e2e-start",
        tabId: mediaTabId, sampleKey: sample, runId: "deg",
        maxCaptureMs: 120000,
      });
      await waitPong(15000);
      await sleep(12000);
      const ticksBefore = statuses.filter((s) => s.tick).length;
      await sendSw({ target: "service-worker", type: "e2e-stop-stt" });
      await sleep(2000);
      const closedMsg = statuses.filter((s) => s.stt === "closed").slice(-1)[0] || null;
      deg.stopStt = closedMsg ? { captureAlive: !!closedMsg.captureAlive } : { missing: true };
      log("DEG stop-stt alive=" + (closedMsg && closedMsg.captureAlive));
      const blocksAtStop = statuses.filter((s) => s.tick).slice(-1)[0];
      await sleep(10000);
      const blocksLater = statuses.filter((s) => s.tick).slice(-1)[0];
      deg.captureKeptFlowing = !!(blocksAtStop && blocksLater &&
        (blocksLater.pcmBlocks || 0) > (blocksAtStop.pcmBlocks || 0));
      log("DEG capture-kept-flowing=" + deg.captureKeptFlowing);
      await sendSw({
        target: "service-worker", type: "e2e-start-stt", runId: "deg2", sampleKey: sample,
      });
      await sleep(12000);
      const restarted = statuses.filter((s) => s.stt === "restarted").slice(-1)[0] || null;
      deg.restarted = !!restarted;
      log("DEG restarted=" + deg.restarted);
      lastResult = null;
      await sendSw({ target: "service-worker", type: "e2e-stop" });
      const res = await waitResult(30000);
      deg.finalResult = !!(res && res.cycle);
      deg.finalEvents = res && res.cycle ? res.cycle.eventCount : null;
      log("DEG final-result=" + deg.finalResult + " events=" + deg.finalEvents);
      await sleep(2000);
      out.degradation = { ...deg, ticksObserved: statuses.filter((s) => s.tick).length - ticksBefore };
    }
    try { await chrome.tabs.remove(mediaTabId); } catch { /* noop */ }
    (out as any).trEvents = trLive.length;
    (out as any).trVisible = trVisible;
    (out as any).trNoopSkips = trNoopSkips;
    (out as any).trLast = trLive.length ? trLive[trLive.length - 1].event : null;
    (window as any).__E2E_DONE = out;
    document.title = "E2E-DONE";
    el("e2e-json").textContent = JSON.stringify({ ...out, statuses: statuses.slice(-60) });
    log("E2E-DONE runs=" + out.runs.length);
  } catch (e: any) {
    const err = { error: String((e && e.message) || e), stack: String((e && e.stack) || "").slice(0, 2000) };
    (window as any).__E2E_ERROR = err;
    document.title = "E2E-ERROR";
    el("e2e-json").textContent = JSON.stringify(err);
    log("E2E-ERROR " + err.error);
  }
}

void main();
