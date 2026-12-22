// SubtitleVx — Service Worker MVP (MV3).
// Responsabilidad: coordinador de sesión Fresh-Session (e2eSession como
// únicas banderas de orden) + estado idle para el popup (get-status).
// PoC-0 retirado en 1G.8 (ver nota): sin MediaRecorder/WS-echo, sin
// offscreen.html; el único Offscreen de producción es el documento de sesión.
// No toca DOM ni audio. No STT.
// Script clásico: todo el fichero vive dentro de esta IIFE para no fugar al
// scope global (tsc compila todas las entradas juntas y colisionaría) y para
// garantizar salida sin import/export.
(() => {

// `chrome` proviene de src/chrome.d.ts (MV3, sin @types/chrome para PoC mínimo).
// NOTA PoC-0 (SW clásico): sin imports/exports en este archivo. TypeScript genera
// `export {};` para todo fichero que contiene import/export aunque sea `import type`,
// y el manifest declara el SW como script clásico (sin `"type": "module"`), por lo
// que Chrome lo parsea como clásico y falla con `Unexpected token 'export'`
// (registration status 15). Los tipos canónicos viven en shared/*.ts; aquí se
// duplican localmente a propósito hasta que una fase futura justifique un bundler.
type CaptureState = "IDLE" | "STARTING" | "CAPTURING" | "STOPPING" | "ERROR";
interface StatusSnapshot {
  state: CaptureState;
  wsConnected: boolean;
  bytesSent: number;
  chunksSent: number;
  tabId: number | null;
  streamMime: string;
  lastError: string | null;
  startedAt: number | null;
  updatedAt: number;
  // Identidad de la sesión viva (null en IDLE). Permite que un popup reabierto
  // recupere el control de una captura ya en marcha en vez de mostrar IDLE.
  sessionId: string | null;
  stage: string | null;
  destroyInFlight: boolean;
}
type PopupToSwMessage =
  | { target: "service-worker"; type: "get-status" };

// PoC-1G.8: retirado el runtime de captura PoC-0 (handleStart/handleStop,
// ensureOffscreen/offscreen.html, espejo, pendings, timeouts, tab-closed).
// `snapshot` queda como estado idle para el popup (sin captura PoC-0 los
// contadores son estáticos; el estado de sesión vive en el popup + e2eSession).
let state: CaptureState = "IDLE";
let lastError: string | null = null;
let statusTabId: number | null = null;
let startedAt: number | null = null;
let sessionStage: string | null = null;

function snapshot(): StatusSnapshot {
  // El estado se DERIVA de las mismas banderas que gobiernan el lifecycle. Antes
  // `state` nunca se actualizaba y get-status devolvía IDLE con una captura
  // viva: un popup reabierto no podía ver ni detener la sesión.
  const derived: CaptureState = e2eStarting || e2eDestroying
    ? "STARTING"
    : e2eSession
      ? (e2eSession.stopped ? "STOPPING" : "CAPTURING")
      : (lastError ? "ERROR" : "IDLE");
  return {
    state: derived,
    wsConnected: false,
    bytesSent: 0,
    chunksSent: 0,
    tabId: statusTabId,
    streamMime: "",
    lastError,
    startedAt,
    updatedAt: Date.now(),
    sessionId: e2eSession ? e2eSession.sessionId : null,
    stage: sessionStage,
    destroyInFlight: e2eDestroying,
  };
}

function sendToOffscreen(msg: any): void {
  // PoC-1H.3 (O2): fire-and-forget explícito. En MV3 sendMessage sin
  // callback devuelve una Promise que rechaza si algún listener retuvo el
  // canal (return true) sin responder. Consumir ese rechazo aquí para no
  // dejar una Promise flotante (Uncaught in promise en DevTools del SW).
  // Defensa de transporte: no toca e2eSession, no hace STOP/destroy, no
  // emite e2e-error, no bloquea ni convierte el mensaje en request/response.
  try {
    const p: any = chrome.runtime.sendMessage(msg);
    if (p && typeof p.catch === "function") {
      p.catch(() => undefined);
    }
  } catch { /* fire-and-forget: el resultado viaja por e2e-status/e2e-result */ }
}

// Documento único de sesión MVP (antes "E2E aislado"; desde 1G.8 es el único
// documento de producción — nombre histórico conservado según §10).
// NOTA: Chrome permite un único offscreen document por extensión.
async function ensureE2EOffscreen(): Promise<void> {
  let has = false;
  if (chrome.offscreen && typeof chrome.offscreen.hasDocument === "function") {
    has = await chrome.offscreen.hasDocument();
  } else {
    const contexts = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
    has = !!(contexts && contexts.length > 0);
  }
  if (!has) {
    await chrome.offscreen.createDocument({
      url: "moonshine-e2e-offscreen.html",
      reasons: ["USER_MEDIA"],
      justification: "PoC-1C E2E: tabCapture -> PCM16 -> Moonshine (experimental).",
    });
    return;
  }
  // Hay un offscreen: verificar que es el E2E esperado antes de reutilizarlo.
  // Si es el de producto (u otro), fallar explícito en vez de ok:true.
  try {
    if (!chrome.runtime || typeof chrome.runtime.getContexts !== "function") {
      throw new Error("e2e-offscreen-indeterminado");
    }
    const contexts: any[] = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
    const urls: string[] = (contexts || []).map((c: any) => String((c && (c.documentUrl || c.documentURL)) || ""));
    const ours = urls.some((u) => u === "moonshine-e2e-offscreen.html" || u.endsWith("/moonshine-e2e-offscreen.html"));
    if (ours) return;
    const shown = urls.length ? urls.join(",") : "sin-contextos";
    throw new Error("e2e-offscreen-ocupado:" + shown.slice(0, 200));
  } catch (e: any) {
    if (e && e.message && String(e.message).indexOf("e2e-offscreen-ocupado:") === 0) throw e;
    throw new Error("e2e-offscreen-indeterminado");
  }
}

async function handleE2EStart(msg: any): Promise<any> {
  const tabId = Number(msg.tabId);
  if (!(tabId > 0)) throw new Error("e2e-no-tabId");
  if (e2eDestroying) throw new Error("e2e-busy:destroying");
  // PoC-1G.12 (I1 Single active session): un START adicional no puede
  // reemplazar silenciosamente la sesión activa. Rechazo explícito; el
  // llamador (popup doStart) ya guarda sessActive, pero los mensajes
  // crudos/de control deben respetar el mismo invariante. Una sesión con
  // STOP ya marcado (stopped) sí admite reemplazo: su resultado ya se
  // emitió y el destroy pendiente usa el sessionId antiguo (mismatch
  // explícito si llega tarde, nunca overwrite silencioso de una activa).
  if (e2eSession && !e2eSession.stopped) {
    throw new Error("e2e-busy:" + e2eSession.sessionId);
  }
  // Iter8/9 (I1): reserva SÍNCRONA del slot de sesión antes de cualquier await.
  // Sin este latch, dos START concurrentes superan el chequeo anterior
  // (e2eSession todavía null) y crean dos sesiones + forwardan dos capturas.
  if (e2eStarting) throw new Error("e2e-busy:starting");
  e2eStarting = true;
  try {
  // PoC-1G.5: disciplina de documento fresco — si existe un documento sin
  // sesión activa (huérfano de un ciclo anterior), exigir destroy explícito
  // en lugar de reutilizarlo silenciosamente. Con sesión activa se mantiene
  // el comportamiento 1C (el offscreen responde busy si está ocupado).
  // PoC-1H P5-I: ante huérfano, UN intento acotado de recuperación
  // (cerrar + verificar desaparición). Si falla, error accionable y la guarda
  // sigue protegiendo: ningún START procede sin estado verificado.
  const pre = await e2eHasDocument();
  if (!e2eSession && pre.has) {
    try {
      await recoverOrphanDocument(pre);
    } catch (e: any) {
      throw new Error("e2e-orphan-unrecoverable:" + String((e && e.message) || e).slice(0, 120) + ". Recarga la extension para continuar.");
    }
  }
  // PoC-1G.6 (MVP Fresh-Session): identidad inequívoca por sesión. Si el
  // llamador omite runId se genera uno único (nunca "run" compartido).
  const sid0 = String((msg as any).runId || "");
  const sessionId = sid0.length > 0 ? sid0
    : ("sess-" + Date.now() + "-" + Math.floor(Math.random() * 1e6));
  e2eSession = { sessionId, stopped: false };
  e2eStartForwarded = false;
  // Un STOP diferido solo puede pertenecer a esta sesión; ids de intentos
  // anteriores no deben sobrevivir ni aplicarse a una sesión futura.
  for (const p of [...pendingStop]) {
    if (p !== sessionId) pendingStop.delete(p);
  }
  // Estado observable para get-status (popup reabierto / recuperación).
  lastError = null;
  statusTabId = Number(msg.tabId);
  startedAt = Date.now();
  sessionStage = String((msg as any).stage || "full");
  // PoC-1G.7 (§12): si el START falla antes del forward, anular la sesión
  // recién creada para que el siguiente START sea limpio (sin fantasma).
  try {
  // PoC-1C DIAG (FASE 2, solo observación): tiempos SW + estado del tab + longitud
  // del streamId (nunca el token). Sin retries, sin cambios de flujo.
  const t0 = Date.now();
  await ensureE2EOffscreen();
  const ensureMs = Date.now() - t0;
  // PoC-1G.4 (piloto): stage "buffer" no necesita tabCapture (inyección por
  // buffer en el offscreen); PoC-1G.5: stage "tr-only" tampoco (sin audio).
  // El resto del flujo exige streamId real.
  const stage0 = String((msg as any).stage || "full");
  let streamId: string;
  if (stage0 === "buffer" || stage0 === "tr-only") {
    streamId = "";
  } else {
    try {
      streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
    } catch (e: any) {
      throw new Error("e2e-tabCapture-failed:" + (e && e.name ? e.name + ":" : "") + ((e && e.message) || String(e)));
    }
  }
  let tabInfo: any = null;
  try {
    const g: any = await chrome.tabs.get(tabId);
    tabInfo = {
      audible: !!g.audible, active: !!g.active, status: g.status ?? null,
      discarded: !!g.discarded, muted: !!((g as any).mutedInfo && (g as any).mutedInfo.muted),
    };
  } catch (e: any) { tabInfo = { err: String((e && e.message) || e) }; }
  const swDiag = { ensureMs, sidMs: Date.now() - t0, streamIdLen: String(streamId).length, tabInfo };
  // PoC-1H.3 (P2, diagnóstico): punto exacto del forward e2e-start. Solo
  // e2e-start (no todos los mensajes). No cambia sendToOffscreen() ni O2.
  console.debug("[sw] fwd e2e-start", sessionId);
  // A partir de aquí un STOP ya puede forwardarse en orden (después del start).
  e2eStartForwarded = true;
  sendToOffscreen({
    target: "e2e-offscreen",
    type: "e2e-start",
    streamId,
    tabId,
    runId: sessionId,
    sampleKey: String(msg.sampleKey || "en-30s"),
    maxCaptureMs: Number(msg.maxCaptureMs || 60000),
    stage: String((msg as any).stage || "full"),
    dwellMs: Number((msg as any).dwellMs || 8000),
    sampleUrl: String((msg as any).sampleUrl || ""),
    swDiag,
  });
  // PoC-1G.7 (§7): el coordinador devuelve el sessionId para que el llamador
  // (popup) pueda hacer stop/destroy sin inventar identificadores.
  // PoC D-7/U1: montaje de superficie best-effort tras el forward. Nunca
  // bloquea ni falla el START (U1-T6): la captura manda; un rechazo de
  // inyección queda registrado y la sesión continúa sin superficie.
  try {
    await mountSurface(sessionId, tabId);
  } catch { /* mountSurface no lanza por diseño; red defensiva */ }
  // Iter10: STOP diferido durante el arranque. Ahora que la sesión existe y el
  // e2e-start ya se forwardó, aplicarlo en orden (el offscreen arranca la
  // captura y la detiene a continuación). Sin esto, el STOP quedaba perdido.
  if (pendingStop.has(sessionId)) {
    pendingStop.delete(sessionId);
    if (e2eSession && e2eSession.sessionId === sessionId) e2eSession.stopped = true;
    void unmountSurface(sessionId).catch(() => undefined);
    sendToOffscreen({
      target: "e2e-offscreen",
      type: "e2e-stop",
      runId: sessionId,
      sampleKey: String(msg.sampleKey || "en-30s"),
    });
  }
  // PoC-1H.3 (P2, diagnóstico): confirma START aceptado. No cambia el objeto
  // de respuesta, el contrato, ni introduce ack.
  console.debug("[sw] e2e-start ok", sessionId, swDiag);
  return { ok: true, swDiag, sessionId };
  } catch (e: any) {
    e2eStartForwarded = false;
    lastError = String((e && e.message) || e).slice(0, 200);
    // PoC-1G.7 (§12): cleanup de sesión fantasma (ver nota al crear). Si el
    // documento lo creamos nosotros en este intento (pre.has === false),
    // cerrarlo best-effort para no dejar huérfano que bloquee el reintento.
    if (e2eSession && e2eSession.sessionId === sessionId && !e2eSession.stopped) {
      e2eSession = null;
    }
    // Iter10: si el START falló, descartar un STOP diferido huérfano.
    pendingStop.delete(sessionId);
    try {
      if (!pre.has) {
        const cur = await e2eHasDocument();
        if (cur.has) await chrome.offscreen.closeDocument().catch(() => undefined);
      }
    } catch { /* best-effort: el siguiente START informará si algo quedó */ }
    throw e;
  }
  } finally {
    e2eStarting = false;
  }
}

function handleE2EForward(type: string, msg: any): any {
  sendToOffscreen({
    target: "e2e-offscreen",
    type,
    runId: String((msg && msg.runId) || ""),
    sampleKey: String((msg && msg.sampleKey) || "en-30s"),
  });
  return { ok: true };
}

// PoC-1G.5 (OPCIÓN B) → PoC-1G.6 (MVP): gate de sesión para documento
// fresco por sesión; coordinador de sesión del producto (wire histórico
// `e2e-*` conservado por compatibilidad con el harness).
// Solo banderas de orden (sin estado semántico de sesión): qué sesión está
// activa y si ya pasó por STOP. El orden de COMPLETITUD (resultado observado)
// lo impone el llamador; aquí solo se impone el orden de LLAMADAS.
let e2eSession: { sessionId: string; stopped: boolean } | null = null;
// Iter8/9 (I1): latch síncrono de arranque. Se fija ANTES del primer await de
// handleE2EStart para que dos START concurrentes no creen dos sesiones activas.
let e2eStarting = false;
// Punto exacto en que el e2e-start ya se forwardó al offscreen. Un STOP que
// llega antes de este punto NO puede forwardarse (llegaría antes que el start
// y el offscreen lo ignoraría): se difiere y se aplica tras el forward.
let e2eStartForwarded = false;
// Un DESTROY en vuelo bloquea nuevos START: closeDocument + verificación son
// asíncronos y un START concurrente podía perder su documento o quedar
// borrado por el `e2eSession = null` del destroy.
let e2eDestroying = false;
// Iter10 (orden de llamadas): STOP recibido mientras un START está en vuelo. La
// sesión aún no existe (e2eSession null), así que el STOP no puede marcarse; si
// solo se forwardara, el offscreen lo recibiría ANTES del e2e-start y lo
// ignoraría (handleStop en IDLE → already-idle), dejando la captura viva y el
// destroy imposible. Se difiere aquí y se aplica en cuanto handleE2EStart crea
// la sesión con el mismo sessionId (el e2e-stop se forwarda tras el start).
const pendingStop = new Set<string>();

// PoC-1H P5-I: recuperación acotada de documento huérfano (diseño P5-R).
// UN solo intento por operación de START: cerrar + verificar desaparición.
// Sin bucles, sin timers persistentes, sin adopción silenciosa, sin persistencia.
// Solo actúa sin sesión (el llamador lo garantiza); con sesión jamás se toca.
let recovering = false;
const RECOVER_CLOSE_TIMEOUT_MS = 15000;

function recoverTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  // One-shot acotado y SIN timer persistente: al resolverse la carrera (por
  // resolución de `p` o por disparo del tope) se limpia el temporizador. Un
  // cierre colgado sigue siendo fallo explícito, pero un éxito temprano no
  // deja un timer vivo (higiene de recursos del SW tras STOP/destroy).
  let timer: ReturnType<typeof setTimeout> | null = null;
  const gate = new Promise<T>((_, rej) => {
    timer = setTimeout(() => rej(new Error(label)), ms);
  });
  return Promise.race([p, gate]).finally(() => {
    if (timer) clearTimeout(timer);
  }) as Promise<T>;
}

async function recoverOrphanDocument(pre: { has: boolean; urls: string[] }): Promise<void> {
  // 1. Solo documento propio esperado: la plataforma admite un único offscreen
  // por extensión, pero ante URLs ajenas/indeterminadas NO se cierra nada.
  const ours = (pre.urls || []).some((u) => u === "moonshine-e2e-offscreen.html" || u.endsWith("/moonshine-e2e-offscreen.html"));
  if (!ours) {
    throw new Error("e2e-orphan-foreign:" + ((pre.urls.join(",") || "sin-url").slice(0, 120)));
  }
  // 2. Serialización: un segundo START concurrente falla en limpio, sin cola
  // ni reintento (el usuario reintenta manualmente; invariante 7).
  if (recovering) {
    throw new Error("e2e-recover-busy");
  }
  recovering = true;
  try {
    console.debug("[sw] orphan-recover close");
    await recoverTimeout(
      chrome.offscreen.closeDocument(),
      RECOVER_CLOSE_TIMEOUT_MS,
      "e2e-recover-close-timeout",
    );
    // 3. Cierre completado NO es desaparición verificada: re-comprobar.
    const post = await e2eHasDocument();
    if (post.has) {
      throw new Error("e2e-orphan-still-present:" + ((post.urls.join(",") || "sin-url").slice(0, 120)));
    }
    console.debug("[sw] orphan-recover verified-absent");
    // 4. La superficie rastreada (si la hay, de la sesión muerta) ya no tiene
    // documento que la avale: desmontar best-effort antes del START fresco.
    await unmountSurface();
  } finally {
    recovering = false;
  }
}

// PoC D-7/U1: superficie de subtítulos (vista mínima en pestaña capturada).
// El SW es el único propietario del binding pestaña↔sesión y de su ciclo
// (montar por START, desmontar por STOP/destroy/recovery). La superficie NO
// arbitra nada: filtra por sesión y pinta o calla. Sin polling, sin timers
// persistentes, sin persistencia. `surface` vive solo en memoria del SW.
let surface: { sessionId: string; tabId: number; status: "mounting" | "ready" } | null = null;
const SURFACE_OP_TIMEOUT_MS = 5000;

async function mountSurface(sessionId: string, tabId: number): Promise<{ ok: boolean; remounted?: boolean; error?: string }> {
  // Idempotencia (U1-T3): misma sesión ya montada → nada que crear.
  if (surface && surface.sessionId === sessionId && surface.tabId === tabId) {
    return { ok: true, remounted: true };
  }
  // Reemplazo limpio: desmontar lo anterior antes de fijar lo nuevo.
  if (surface) {
    await unmountSurface(surface.sessionId);
  }
  surface = { sessionId, tabId, status: "mounting" };
  try {
    console.debug("[sw] surface-mount inject", sessionId, tabId);
    await chrome.scripting.executeScript({
      target: { tabId },
      func: (sid: string) => { (window as any).__svxSession = sid; },
      args: [sessionId],
    });
    await chrome.scripting.executeScript({ target: { tabId }, files: ["surface/surface-content.js"] });
    console.debug("[sw] surface-mount injected", sessionId);
    return { ok: true };
  } catch (e: any) {
    const err = String((e && e.message) || e);
    console.debug("[sw] surface-mount failed", sessionId, err.slice(0, 120));
    // Sin estado falso: si falla la inyección no hay superficie que rastrear.
    // El START nunca falla por esto (el llamador lo trata best-effort, U1-T6).
    if (surface && surface.sessionId === sessionId) surface = null;
    return { ok: false, error: err };
  }
}

async function unmountSurface(sessionId?: string): Promise<{ ok: boolean; noop?: boolean }> {
  const s = surface;
  if (!s) return { ok: true, noop: true };
  // Solo la sesión propietaria desmonta (o limpieza sin sesión indicada).
  if (typeof sessionId === "string" && sessionId.length > 0 && s.sessionId !== sessionId) {
    return { ok: true, noop: true };
  }
  try {
    console.debug("[sw] surface-unmount send", s.sessionId, s.tabId);
    // Pestaña caída o sin respuesta ⇒ se considera ida (no hay nada que
    // limpiar en un contexto muerto); el timeout acota, no reintenta.
    await recoverTimeout(
      new Promise<void>((resolve) => {
        try {
          chrome.tabs.sendMessage(s.tabId, { target: "surface", type: "surface-unmount", sessionId: s.sessionId }, () => {
            try { void chrome.runtime.lastError; } catch { /* solo consumir */ }
            resolve();
          });
        } catch { resolve(); }
      }),
      SURFACE_OP_TIMEOUT_MS,
      "surface-unmount-timeout",
    );
  } catch (e: any) {
    console.debug("[sw] surface-unmount issue", s.sessionId, String((e && e.message) || e).slice(0, 120));
  }
  if (surface === s) surface = null;
  console.debug("[sw] surface-unmount done", s.sessionId);
  return { ok: true };
}

function handleSurfaceStateReq(msg: any, sender: any, sendResponse: any): void {
  // Reconciliación bajo demanda: reemite el ÚLTIMO evento autoritativo tal
  // cual, sin revalidar ni re-arbitrar (el evento trae su sessionId y el
  // consumidor aplica sus puertas). Sin estado nuevo en el SW.
  (async () => {
    let done = false;
    const respond = (o: any): void => {
      if (done) return;
      done = true;
      try { sendResponse(o); } catch { /* canal ido */ }
    };
    try {
      const sid = String((msg as any).sessionId || "");
      const tabId = sender && sender.tab && (sender.tab as any).id;
      if (!surface || !sid || sid !== surface.sessionId || tabId !== surface.tabId ||
          !e2eSession || sid !== e2eSession.sessionId) {
        console.debug("[sw] surface-state-stale", sid.slice(0, 13));
        respond({ ok: false, stale: true });
        return;
      }
      const latest: any = await recoverTimeout(
        new Promise((resolve) => {
          try {
            chrome.runtime.sendMessage({ target: "e2e-offscreen", type: "tr-latest" }, (resp: any) => {
              try { void chrome.runtime.lastError; } catch { /* solo consumir */ }
              resolve(resp || null);
            });
          } catch { resolve(null); }
        }),
        SURFACE_OP_TIMEOUT_MS,
        "surface-state-timeout",
      ).catch(() => null);
      if (!latest || latest.ok !== true) {
        respond({ ok: false, reason: "no-offscreen" });
        return;
      }
      respond({ ok: true, sessionId: sid, runId: latest.runId || null, active: !!latest.active, lastEvent: latest.lastEvent || null });
    } catch (e: any) {
      respond({ ok: false, reason: String((e && e.message) || e).slice(0, 120) });
    }
  })();
}

function handleSurfaceMessage(msg: any, sender: any): void {
  // Anuncios fire-and-forget (sin sendResponse, como tr-event): ready/gone.
  // Doble vínculo: sessionId de la sesión vigente Y pestaña emisora igual a
  // la capturada. Toda respuesta ajena u obsoleta se descarta sin efecto (U1-T4).
  try {
    const t = (msg as any).type;
    if (t !== "surface-ready" && t !== "surface-gone") return;
    const sid = String((msg as any).sessionId || "");
    const tabId = sender && sender.tab && (sender.tab as any).id;
    if (!surface || !sid || sid !== surface.sessionId || tabId !== surface.tabId) {
      console.debug("[sw] surface-stale-ignored", t, sid.slice(0, 13));
      return;
    }
    if (t === "surface-ready" && surface.status === "mounting") {
      surface.status = "ready";
      console.debug("[sw] surface-ready", sid);
    } else if (t === "surface-gone") {
      surface = null;
      console.debug("[sw] surface-gone", sid);
    }
  } catch { /* observador: nunca rompe el canal */ }
}

async function e2eHasDocument(): Promise<{ has: boolean; urls: string[] }> {
  let has = false;
  if (chrome.offscreen && typeof chrome.offscreen.hasDocument === "function") {
    has = await chrome.offscreen.hasDocument();
  } else {
    const contexts = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
    has = !!(contexts && contexts.length > 0);
  }
  let urls: string[] = [];
  try {
    if (chrome.runtime && typeof chrome.runtime.getContexts === "function") {
      const contexts: any[] = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
      urls = (contexts || []).map((c: any) => String((c && (c.documentUrl || c.documentURL)) || ""));
    }
  } catch { /* informativo */ }
  return { has, urls };
}

async function handleE2EDestroy(msg: any): Promise<any> {
  const sid = String((msg && msg.runId) || "");
  if (!e2eSession) throw new Error("e2e-destroy-no-session");
  if (!sid || sid !== e2eSession.sessionId) throw new Error("e2e-destroy-session-mismatch");
  if (!e2eSession.stopped) throw new Error("e2e-destroy-without-stop");
  if (e2eDestroying) throw new Error("e2e-destroy-busy");
  e2eDestroying = true;
  try {
    const before = await e2eHasDocument();
    if (before.has) {
      await chrome.offscreen.closeDocument();
    }
    let still = true;
    try {
      if (chrome.offscreen && typeof chrome.offscreen.hasDocument === "function") {
        still = await chrome.offscreen.hasDocument();
      } else {
        const after = await e2eHasDocument();
        still = after.has;
      }
    } catch { still = true; }
    if (still) throw new Error("e2e-destroy-failed-still-present");
    // PoC D-7/U1: con el documento verificado ausente, desmontar la superficie
    // de la sesión destruida (esperado: ya desmontada en e2e-stop; red de
    // seguridad para STOP omitido). Determinista para pruebas: al responder,
    // la superficie de esta sesión ya no existe.
    await unmountSurface(sid);
    // Nunca pisar una sesión distinta: si el slot cambió (no debería, porque
    // START está bloqueado por e2eDestroying), se conserva la nueva.
    if (e2eSession && e2eSession.sessionId === sid) {
      e2eSession = null;
      lastError = null;
      statusTabId = null;
      startedAt = null;
      sessionStage = null;
      e2eStartForwarded = false;
    }
    return { ok: true, destroyed: true, sessionId: sid, hadDocument: before.has };
  } finally {
    e2eDestroying = false;
  }
}

// PoC-1G.8: handleStart/handleStop de PoC-0 eliminados (ver nota superior).
// El START/STOP de producto es el lifecycle MVP (e2e-start/stop/destroy).

chrome.runtime.onMessage.addListener((msg: any, _sender: any, sendResponse: any) => {
  // PoC-1G.14 (zombie-coordinator): reconciliación pasiva de estado. El
  // offscreen emite e2e-result (broadcast a todos los contextos) al
  // completar una sesión: STOP manual, auto-stop por fin de pista o fin de
  // stage. Si es la sesión activa del coordinador, marcarla stopped aunque
  // ningún popup haya enviado e2e-stop (popup muerto por GAP-3: su contexto
  // JS desaparece y nadie completa el ciclo). Solo bandera de orden: no
  // destruye el documento, no reenvía nada, no responde (sin sendResponse y
  // sin retener el canal: el return de abajo sigue siendo false para este
  // target). El siguiente START admite sesión stopped (diseño stop→start ya
  // aceptado) y un destroy tardío con el id viejo sigue válido. Igualdad
  // estricta de sessionId: jamás toca otra sesión; resultados huérfanos se
  // ignoran. No es un segundo STOP ni una segunda ruta de teardown.
  try {
    if (msg && msg.target === "e2e-control" && (msg as any).type === "e2e-result") {
      const rid = String((msg as any).runId || "");
      if (e2eSession && rid && rid === e2eSession.sessionId) {
        e2eSession.stopped = true;
      }
    }
    // Error TERMINAL del offscreen (arranque/captura/STT). Sin esta
    // reconciliación, un e2e-error sin popup dejaba e2eSession no-stopped para
    // siempre y todo START posterior fallaba con e2e-busy. No destruye ni
    // responde: solo habilita el siguiente ciclo; el destroy sigue siendo
    // explícito. Los errores no terminales (p. ej. tr-init) no tocan la sesión.
    if (msg && msg.target === "e2e-control" && (msg as any).type === "e2e-error" &&
        (msg as any).terminal === true) {
      const rid = String((msg as any).runId || "");
      if (e2eSession && rid && rid === e2eSession.sessionId) {
        e2eSession.stopped = true;
        lastError = String((msg as any).error || (msg as any).stage || "session-error").slice(0, 200);
        void unmountSurface(rid).catch(() => undefined);
      }
    }
  } catch { /* observador pasivo: nunca rompe el canal de mensajes */ }
  try {
    // PoC D-7/U2: reenvío dirigido de tr-event a la superficie (observador
    // pasivo: sin await, sin respuesta, sin estado nuevo). Solo el evento de
    // la sesión vigente y vinculada llega a captureTabId, con el payload
    // original intacto. La pérdida se detecta por callback (debug) y la cubre
    // la reconciliación; jamás hay reintento ciego ni segunda fuente.
    if (msg && (msg as any).target === "tr-control" && (msg as any).type === "tr-event") {
      const ev = (msg as any).event;
      const sid = ev && String(ev.sessionId || "");
      if (surface && e2eSession && sid && sid === surface.sessionId && sid === e2eSession.sessionId) {
        const out = { target: "surface", type: "surface-push", event: ev };
        try {
          console.debug("[sw] surface-push", sid, (ev as any).sourceSeq);
          chrome.tabs.sendMessage(surface.tabId, out, (resp: any) => {
            try {
              const le = chrome.runtime.lastError ? String(chrome.runtime.lastError.message) : null;
              // Sin respuesta del content (puerto cerrado) = no entregado;
              // con {ok} = entrega confirmada. Sin reintento: cubre reconcile.
              if (le || !resp || (resp as any).ok !== true) {
                console.debug("[sw] surface-push-lost", sid, (le || "no-ack").slice(0, 120));
              }
            } catch { /* solo consumir */ }
          });
        } catch { /* pestaña ida: lo cubre surface-state */ }
      }
    }
    // UX en frío (Iter17): reenvío dirigido de la FUENTE STT (`tr-source`) a la
    // superficie, para que el subtítulo original siga visible cuando la
    // traducción no está activa. Observador pasivo: solo la sesión vigente y
    // vinculada, payload mínimo, sin respuesta ni estado nuevo. La superficie
    // decide mostrarlo (nunca sustituye a una traducción ya aplicada).
    if (msg && (msg as any).target === "tr-control" && (msg as any).type === "tr-source") {
      const sid = String((msg as any).runId || "");
      if (surface && e2eSession && sid && sid === surface.sessionId && sid === e2eSession.sessionId) {
        const out = {
          target: "surface", type: "surface-source-push",
          event: {
            sessionId: sid,
            sourceText: (msg as any).sourceText,
            sourceId: (msg as any).sourceId,
            kind: (msg as any).kind,
          },
        };
        try {
          chrome.tabs.sendMessage(surface.tabId, out, () => {
            try { void chrome.runtime.lastError; } catch { /* pestaña ida: lo cubre surface-state */ }
          });
        } catch { /* pestaña ida: lo cubre surface-state */ }
      }
    }
  } catch { /* observador pasivo: nunca rompe el canal de mensajes */ }
  (async () => {
    // Mensajes de superficie (content script).
    if (msg && (msg as any).target === "surface") {
      // surface-state-req exige respuesta asíncrona: retener el canal SOLO
      // aquí (siempre responde exactamente una vez). El resto son anuncios.
      if ((msg as any).type === "surface-state-req") {
        handleSurfaceStateReq(msg, _sender, sendResponse);
        return;
      }
      handleSurfaceMessage(msg, _sender);
      return;
    }
    // Mensajes desde popup.
    if (msg && msg.target === "service-worker") {
      const m = msg as PopupToSwMessage;
      try {
        if ((m as any).type === "e2e-start") {
          // PoC-1G.8: START único de producto (lifecycle MVP Fresh-Session).
          const r = await handleE2EStart(m as any);
          sendResponse(r);
        } else if ((m as any).type === "e2e-destroy") {
          // PoC-1G.5: destrucción explícita y confirmada por sesión.
          try {
            const r = await handleE2EDestroy(m as any);
            sendResponse(r);
          } catch (e: any) {
            sendResponse({ ok: false, error: e && e.message ? String(e.message) : String(e) });
          }
        } else if ((m as any).type === "e2e-stop" || (m as any).type === "e2e-stop-stt" || (m as any).type === "e2e-start-stt") {
          // PoC-1G.5: marcar STOP de la sesión (orden de llamadas; la
          // completitud la observa el llamador vía e2e-result).
          // PoC D-7/U1: solo e2e-stop desmonta superficie (stop-stt/start-stt
          // son sub-ciclo STT con captura viva: la superficie persiste), y
          // solo para la sesión propia (un stop ajeno/tardío no toca nada).
          let deferred = false;
          // Iter19: sub-ciclo STT y STOP se reenvían SOLO para la sesión
          // vigente y viva. Antes se forwardaba cualquier runId; el offscreen
          // ignora el runId al aplicar STOP/STT, así que un mensaje ajeno o
          // tardío podía detener/reiniciar la sesión activa.
          let forward = false;
          try {
            const sid = String((m as any).runId || "");
            const isStop = (m as any).type === "e2e-stop";
            if (isStop && sid && e2eStarting && !e2eStartForwarded &&
                ((e2eSession && sid === e2eSession.sessionId) || !e2eSession)) {
              // Iter10 + 1H.4: STOP durante un START en vuelo. Se difiere
              // mientras el e2e-start no se haya forwardado, porque forwardarlo
              // antes lo haría llegar al offscreen antes que el start (se
              // ignoraría y la captura quedaría viva). Ya forwardado, el orden
              // natural es correcto y se reenvía de inmediato.
              pendingStop.add(sid);
              deferred = true;
            } else if (e2eSession && !e2eSession.stopped &&
                ((sid && sid === e2eSession.sessionId) || (!sid && !isStop))) {
              // Sub-ciclo STT sin runId: compatibilidad con el harness, que
              // opera sobre la única sesión viva. `e2e-stop` siempre exige id.
              forward = true;
              if (isStop) {
                e2eSession.stopped = true;
                void unmountSurface(sid).catch(() => undefined);
              }
            }
          } catch { /* no bloqueante */ }
          if (deferred) { sendResponse({ ok: true, deferred: true }); return; }
          if (!forward) { sendResponse({ ok: true, ignored: true }); return; }
          const r = handleE2EForward((m as any).type, m as any);
          sendResponse(r);
        } else if (m.type === "get-status") {
          // PoC-1G.8: único estado SW restante (idle para el popup). Los
          // mensajes PoC-0 `start`/`stop` caen a unknown-command (§18).
          sendResponse({ ok: true, status: snapshot() });
        } else {
          sendResponse({ ok: false, status: snapshot(), error: "unknown-command" });
        }
      } catch (e: any) {
        sendResponse({
          ok: false,
          status: snapshot(),
          error: e && e.message ? String(e.message) : String(e),
        });
      }
      return;
    }
    // PoC-1G.8: rama offscreen-status/offscreen-error de PoC-0 eliminada (el
    // documento offscreen.html ya no existe; ver nota superior).
  })();
  // PoC-1G.5: `true` solo cuando ESTE listener puede responder (mensajes con
  // target service-worker, siempre asíncronos, más surface-state-req, que
  // siempre responde exactamente una vez). Retornar true para otros targets
  // retiene su canal y cuelga al requester si el destinatario real no
  // responde (p. ej. offscreen ausente) sin error visible.
  return !!(msg && (msg.target === "service-worker" ||
    (msg.target === "surface" && (msg as any).type === "surface-state-req")));
});

// PoC-1G.8: red de seguridad tab-closed de PoC-0 eliminada con su runtime.
})();
