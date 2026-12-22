// Runner headed (con ventana) para WebGPU real. Uso: node stt-headed.mjs "<url>" <timeoutMs>
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const [url, timeoutMsRaw] = process.argv.slice(2);
const TIMEOUT = Number(timeoutMsRaw || 600000);
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const DEBUG_PORT = 9338;
async function cdp(path, body) {
  const res = await fetch("http://127.0.0.1:" + DEBUG_PORT + path, body
    ? { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
    : undefined);
  return res.json();
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
const profile = mkdtempSync(join(tmpdir(), "stt-headed-"));
const chrome = spawn(CHROME, [
  "--no-first-run", "--no-default-browser-check",
  "--disable-dev-shm-usage", "--no-sandbox",
  "--enable-unsafe-webgpu",
  "--autoplay-policy=no-user-gesture-required",
  "--remote-debugging-port=" + DEBUG_PORT,
  "--user-data-dir=" + profile, "about:blank",
], { stdio: "ignore" });
const unwrap = (r) => (r && r.result && r.result.result && r.result.result.value !== undefined)
  ? r.result.result.value : (r && r.result && r.result.value);
let target = null;
const t0 = Date.now();
try {
  while (Date.now() - t0 < 30000) {
    await sleep(1000);
    try {
      const tabs = await cdp("/json/list");
      target = (tabs || []).find((t) => t.type === "page");
      if (target) break;
    } catch { /* chrome aún arranca */ }
  }
  if (!target) throw new Error("sin target CDP");
  const ws = new WebSocket(target.webSocketDebuggerUrl, []);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("cdp ws")); });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    try {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    } catch { /* noop */ }
  };
  const evaluate = (expr) => new Promise((res) => {
    const myId = ++id;
    pending.set(myId, res);
    ws.send(JSON.stringify({ id: myId, method: "Runtime.evaluate", params: { expression: expr, returnByValue: true } }));
  });
  await evaluate("location.href=" + JSON.stringify(url));
  console.log("CDP navegando a " + url);
  let done = null;
  while (Date.now() - t0 < TIMEOUT) {
    await sleep(15000);
    const r = await evaluate("({done: !!window.__STT_DONE, err: !!window.__STT_ERROR, title: document.title})");
    const v = unwrap(r);
    process.stdout.write("poll t+" + Math.round((Date.now() - t0) / 1000) + "s " + JSON.stringify(v) + "\n");
    if (v && (v.done || v.err)) {
      const full = await evaluate("JSON.stringify(window.__STT_DONE || window.__STT_ERROR)");
      done = JSON.parse(unwrap(full));
      break;
    }
  }
  ws.close();
  if (!done) { console.log("TIMEOUT"); process.exitCode = 2; }
  else {
    console.log("RESULT_JSON_BEGIN");
    console.log(JSON.stringify(done));
    console.log("RESULT_JSON_END");
    process.exitCode = done.samples && done.samples.length > 0 ? 0 : 1;
  }
} catch (e) {
  console.log("RUNNER-ERROR " + String((e && e.message) || e));
  process.exitCode = 3;
} finally {
  try { chrome.kill(); } catch { /* noop */ }
}
