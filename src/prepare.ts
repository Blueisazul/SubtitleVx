// SubtitleVx — página de preparación explícita del par EN→ES.
// El clic ocurre aquí (no en el offscreen) para conservar la activación
// transitoria que Chrome exige a Translator.create(). La descarga la gestiona
// Chrome y solo se inicia tras una acción del usuario.
namespace SvxPrepare {
type PrepareAvailability = SvxTrUx.Availability;

const SOURCE_LANGUAGE = "en";
const TARGET_LANGUAGE = "es";
// Una descarga real tarda decenas de segundos; 120 s acota un create()
// bloqueado sin confundirlo con una descarga lenta pero viva.
const CREATE_TIMEOUT_MS = 120000;

let availability: PrepareAvailability | null = null;
let status: SvxTrUx.Status = "unknown";
let inFlight = false;
let attemptSeq = 0;
let runId: string | null = null;

function byId(id: string): HTMLElement | null {
  return document.getElementById(id);
}

function setText(id: string, value: string): void {
  const el = byId(id);
  if (el) el.textContent = value;
}

function setState(value: string): void {
  setText("prState", value);
}

function setNote(value: string): void {
  setText("prNote", value);
}

function setBar(loaded: unknown): void {
  const bar = byId("prBar");
  const fill = byId("prBarFill");
  if (!bar || !fill) return;
  bar.hidden = false;
  if (typeof loaded === "number" && isFinite(loaded)) {
    const pct = Math.max(0, Math.min(100, Math.round(loaded * 100)));
    fill.style.width = pct + "%";
  } else {
    fill.style.width = "0%";
  }
}

function resetBar(): void {
  const bar = byId("prBar");
  const fill = byId("prBarFill");
  if (bar) bar.hidden = true;
  if (fill) fill.style.width = "0%";
}

function updateStatus(active: boolean): void {
  status = SvxTrUx.deriveStatus({
    active,
    availability,
    initFailed: false,
    errorSeen: false,
  });
}

function sessionStateLabel(): string {
  if (availability === "available") return "Traducción disponible";
  if (availability === "downloadable" || availability === "downloading") {
    return "Idioma pendiente de preparar";
  }
  if (availability === "unavailable") return "Traducción no disponible";
  return "Estado de traducción desconocido";
}

function render(): void {
  const btn = byId("btnPrepare") as HTMLButtonElement | null;
  if (!btn) return;
  const can = SvxTrUx.canPrepare(status, inFlight);
  const visible = status === "downloadable" || inFlight;
  btn.hidden = !visible;
  btn.disabled = !can;
  btn.textContent = inFlight ? "Preparando…" : SvxTrUx.prepareLabel(status);
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const gate = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(label + ":" + ms + "ms")), ms);
  });
  return (Promise.race([promise, gate]) as Promise<T>).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function sendMessage(msg: any, timeoutMs: number): Promise<any> {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        resolve({ ok: false, error: "timeout" });
      }
    }, timeoutMs);
    try {
      chrome.runtime.sendMessage(msg, (resp: any) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        resolve(resp);
      });
    } catch (e: any) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ok: false, error: String((e && e.message) || e) });
    }
  });
}

async function querySession(): Promise<void> {
  const resp = await sendMessage({ target: "e2e-offscreen", type: "tr-stats" }, 3000);
  if (resp && resp.ok === true && typeof resp.runId === "string" && resp.runId.length > 0) {
    runId = resp.runId;
  }
}

async function activateSession(): Promise<void> {
  if (!runId) await querySession();
  if (!runId) {
    setNote("No hay una sesión activa. El idioma quedará listo para la próxima.");
    return;
  }
  const resp = await sendMessage(
    { target: "e2e-offscreen", type: "tr-recheck", runId },
    10000,
  );
  if (resp && resp.ok === true && resp.active === true) {
    setNote("Traducción activa en la sesión actual.");
    return;
  }
  if (resp && resp.ok === true && resp.availability === "available") {
    setNote("Traducción disponible; se activará con el próximo texto.");
    return;
  }
  setNote("Idioma preparado. La sesión sigue mostrando el texto original hasta que llegue texto nuevo.");
}

function onPreparationFailed(err: unknown): void {
  inFlight = false;
  const text = String(
    (err && typeof err === "object" && "name" in err)
      ? (err as { name?: unknown }).name || ""
      : err || "",
  ) + " " + String(
    (err && typeof err === "object" && "message" in err)
      ? (err as { message?: unknown }).message || ""
      : err || "",
  );
  if (/NotSupportedError/.test(text)) {
    availability = "unavailable";
    updateStatus(false);
  } else {
    status = "downloadable";
  }
  setState("No se pudo preparar");
  setNote(SvxTrUx.prepareErrorNote(err));
  resetBar();
  render();
}

function startPreparation(): void {
  if (inFlight) return;
  const T: any = (globalThis as any).Translator;
  if (!T || typeof T.create !== "function") {
    onPreparationFailed(new Error("Translator no disponible"));
    return;
  }
  inFlight = true;
  const attempt = ++attemptSeq;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const succeed = (translator: any): void => {
    try {
      if (translator && typeof translator.destroy === "function") translator.destroy();
    } catch { /* liberación best-effort */ }
    if (closed) return;
    closed = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (attempt !== attemptSeq || !inFlight) return;
    inFlight = false;
    availability = "available";
    updateStatus(false);
    setBar(100);
    setState("Traducción preparada");
    setNote("El idioma ya está disponible en este perfil.");
    render();
    void activateSession().catch(() => undefined);
  };

  const fail = (err: unknown): void => {
    if (closed) return;
    closed = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (attempt !== attemptSeq) return;
    inFlight = false;
    onPreparationFailed(err);
  };

  setState("Preparando traducción…");
  setNote("Iniciando la descarga del idioma…");
  setBar(0);
  render();

  timer = setTimeout(() => {
    fail(new Error("translator-timeout:create:" + CREATE_TIMEOUT_MS + "ms"));
  }, CREATE_TIMEOUT_MS);

  let createP: Promise<any>;
  try {
    createP = T.create({
      sourceLanguage: SOURCE_LANGUAGE,
      targetLanguage: TARGET_LANGUAGE,
      monitor(m: any) {
        try {
          if (!m || typeof m.addEventListener !== "function") return;
          m.addEventListener("downloadprogress", (e: any) => {
            if (!inFlight || attempt !== attemptSeq) return;
            const loaded = e && e.loaded;
            setBar(loaded);
            setState(SvxTrUx.prepareProgressLabel(loaded));
          });
        } catch { /* monitor best-effort */ }
      },
    });
  } catch (e: any) {
    fail(e);
    return;
  }

  void createP.then(succeed, fail);
}

async function probeAvailability(): Promise<void> {
  setState("Comprobando…");
  setNote("");
  const T: any = (globalThis as any).Translator;
  if (!T || typeof T.availability !== "function") {
    availability = "unavailable";
    updateStatus(false);
    setState(sessionStateLabel());
    setNote("Este Chrome no ofrece la API de traducción.");
    render();
    return;
  }
  try {
    const raw = await withTimeout(
      T.availability({ sourceLanguage: SOURCE_LANGUAGE, targetLanguage: TARGET_LANGUAGE }),
      5000,
      "translator-timeout:availability",
    );
    availability = SvxTrUx.normalizeAvailability(raw);
    updateStatus(false);
    setState(sessionStateLabel());
    if (availability === "available") {
      setNote("El idioma ya está habilitado. No hace falta descargar nada.");
    } else if (availability === "downloadable" || availability === "downloading") {
      setNote("Chrome puede descargar el idioma ahora. La descarga solo se inicia al pulsar el botón.");
    } else if (availability === "unavailable") {
      setNote("Este Chrome no puede traducir EN→ES.");
    } else {
      setNote("No se pudo determinar el estado del idioma.");
    }
  } catch (e: any) {
    availability = null;
    status = "error";
    setState("No se pudo comprobar");
    setNote("No se pudo consultar el estado de la traducción. Recarga la página para reintentar.");
  }
  render();
}

function closePage(): void {
  try {
    chrome.tabs.getCurrent((tab: any) => {
      try {
        if (tab && typeof tab.id === "number") chrome.tabs.remove(tab.id);
        else window.close();
      } catch { window.close(); }
    });
  } catch {
    window.close();
  }
}

function init(): void {
  const btnPrepare = byId("btnPrepare") as HTMLButtonElement | null;
  const btnClose = byId("btnClose") as HTMLButtonElement | null;
  if (btnPrepare) {
    btnPrepare.addEventListener("click", () => { startPreparation(); });
  }
  if (btnClose) {
    btnClose.addEventListener("click", () => { closePage(); });
  }
  render();
  void querySession().catch(() => undefined);
  void probeAvailability().catch(() => undefined);
}

document.addEventListener("DOMContentLoaded", () => { init(); });
}
