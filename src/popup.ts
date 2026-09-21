// SubtitleVx PoC-0 — Popup mínimo (START/STOP + estado).
// Sin frameworks. Hace polling get-status cada 1s.
// `chrome` viene de src/chrome.d.ts; `document` del lib DOM.

function sendToSw(msg: any): Promise<any> {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(msg, (resp: any) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, status: null, error: chrome.runtime.lastError.message });
          return;
        }
        resolve(resp);
      });
    } catch (e: any) {
      resolve({ ok: false, status: null, error: String((e && e.message) || e) });
    }
  });
}

function render(status: any): void {
  const $ = (id: string): HTMLElement | null => document.getElementById(id);
  const setText = (id: string, v: string): void => {
    const el = $(id);
    if (el) el.textContent = v;
  };
  if (!status) return;
  setText("stState", status.state);
  setText("stConn", status.wsConnected ? "Connected" : "Disconnected");
  setText("stCap", String(status.state).charAt(0) + String(status.state).slice(1).toLowerCase());
  setText("stBytes", String(status.bytesSent));
  setText("stChunks", String(status.chunksSent));
  setText("stErr", status.lastError ? String(status.lastError) : "—");
  const btnStart = $("btnStart") as HTMLButtonElement | null;
  const btnStop = $("btnStop") as HTMLButtonElement | null;
  if (btnStart) btnStart.disabled = status.state === "CAPTURING" || status.state === "STARTING" || status.state === "STOPPING";
  if (btnStop) btnStop.disabled = status.state === "IDLE";
}

async function refresh(): Promise<void> {
  const resp = await sendToSw({ target: "service-worker", type: "get-status" });
  if (resp && resp.status) render(resp.status);
}

async function init(): Promise<void> {
  const btnStart = document.getElementById("btnStart") as HTMLButtonElement | null;
  const btnStop = document.getElementById("btnStop") as HTMLButtonElement | null;
  if (btnStart) {
    btnStart.addEventListener("click", async () => {
      btnStart.disabled = true;
      const resp = await sendToSw({ target: "service-worker", type: "start" });
      if (resp && resp.status) render(resp.status);
      else await refresh();
    });
  }
  if (btnStop) {
    btnStop.addEventListener("click", async () => {
      const resp = await sendToSw({ target: "service-worker", type: "stop" });
      if (resp && resp.status) render(resp.status);
      else await refresh();
    });
  }
  await refresh();
  setInterval(refresh, 1000);
}

document.addEventListener("DOMContentLoaded", () => { void init(); });
