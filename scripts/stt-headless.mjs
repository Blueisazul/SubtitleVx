// PoC-1B-0 — runner headless Chrome vía CDP crudo (Node 22, sin deps).
// Uso: node scripts/stt-headless.mjs <url> <timeoutMs>
// Lanza chrome --headless=new con SwiftShader WebGPU, espera
// window.__STT_DONE/__STT_ERROR e imprime el JSON resultante.
// Retorna exit 0 solo si __STT_DONE con samples>0.
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [url, timeoutMsRaw] = process.argv.slice(2);
const TIMEOUT = Number(timeoutMsRaw || 600000);
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const DEBUG_PORT = 9333;

async function cdp(path, body) {
  const res = await fetch("http://127.0.0.1:" + DEBUG_PORT + path, body
    ? { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
    : undefined);
  return res.json();
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

const profile = mkdtempSync(join(tmpdir(), "stt-poc-"));
const chrome = spawn(CHROME, [
  "--headless=new", "--no-first-run", "--no-default-browser-check",
  "--disable-dev-shm-usage", "--no-sandbox",
  "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--enable-unsafe-webgpu",
  "--remote-debugging-port=" + DEBUG_PORT,
  "--user-data-dir=" + profile, "about:blank",
], { stdio: "ignore" });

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
  const unwrap = (r) => (r && r.result && r.result.result && r.result.result.value !== undefined)
    ? r.result.result.value : (r && r.result && r.result.value);
  while (Date.now() - t0 < TIMEOUT) {
    await sleep(15000);
    const r = await evaluate("({done: !!window.__STT_DONE, err: !!window.__STT_ERROR, title: document.title})");
    const v = unwrap(r);
    process.stdout.write("poll t+" + Math.round((Date.now() - t0) / 1000) + "s " + JSON.stringify(v) + "\n");
    if (v && (v.done || v.err)) {
      const full = await evaluate("JSON.stringify(window.__STT_DONE || window.__STT_ERROR)");
      const fv = unwrap(full);
      done = fv ? JSON.parse(fv) : null;
      break;
    }
  }
  ws.close();
  if (!done) {
    const log = await new Promise((res) => {
      const ws2 = new WebSocket(target.webSocketDebuggerUrl, []);
      ws2.onopen = () => {
        let n = 0; const out = [];
        ws2.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "document.getElementById('log').textContent.slice(-2000)", returnByValue: true } }));
        ws2.onmessage = (ev) => { try { const m = JSON.parse(ev.data); if (m.id === 1) { out.push(m.result.result.value); ws2.close(); res(out[0]); } } catch { n++; if (n > 3) { ws2.close(); res("?"); } } };
      };
    }).catch(() => "?");
    console.log("TIMEOUT sin __STT_DONE. #log:\n" + log);
    process.exitCode = 2;
  } else {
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
