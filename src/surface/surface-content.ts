// SubtitleVx — Superficie de subtítulos, content script U1/U2/U3-I.
//
// Clásico, sin imports/exports (el manifest declara el SW sin "type": "module"
// y tsc compila todas las entradas juntas; ver nota equivalente en
// service-worker.ts). U1: marcador, handshake, teardown. U2: pintado mínimo
// desde push dirigido + reconciliación (filtros de sesión intactos). U3-I:
// presentación visual mínima en Shadow DOM cerrado (estilos propios,
// posicionamiento fijo, aria base). Sin polling, sin arbitraje: solo pinta el
// evento de la sesión montada o calla. La sesión la fija el bootstrap
// (executeScript con args); sin session bootstrap no se monta nada.
(function () {
  const w: any = window as any;
  // Estado en el objeto global (re-ejecuciones del fichero comparten mundo:
  // nada de `let` de nivel superior, que rompería la segunda inyección).
  const MAX_HISTORY = 2;
  const st: {
    sessionId: string | null; onMsg: any; text: string | null; error: boolean;
    lang: string; sourceText: string | null; esApplied: boolean; lastSeq: number;
    host: any; root: any;
    history: Array<{ key: string; text: string }>;
    activeLine: { key: string; text: string; completed: boolean } | null;
  } = (w.__svxSurface = w.__svxSurface || {
    sessionId: null, onMsg: null, text: null, error: false,
    lang: "es", sourceText: null, esApplied: false, lastSeq: -1,
    host: null, root: null,
    history: [],
    activeLine: null,
  });
  // Re-inyección de una versión previa: campos nuevos pueden faltar. Se
  // normalizan sin romper la sesión en curso.
  if (typeof st.lang !== "string") st.lang = "es";
  if (st.sourceText === undefined) st.sourceText = null;
  if (st.esApplied !== true && st.esApplied !== false) st.esApplied = false;
  if (typeof st.lastSeq !== "number" || !isFinite(st.lastSeq)) st.lastSeq = -1;
  if (st.host === undefined) st.host = null;
  if (st.root === undefined) st.root = null;
  if (!Array.isArray(st.history)) st.history = [];
  if (st.activeLine === undefined) st.activeLine = null;

  // U3-I + Etapa 7: estilos propios dentro del Shadow DOM (tamaño fijo para
  // evitar saltos visuales al cambiar la longitud de la frase, con mini-historial
  // de 2 líneas finalizadas atenuadas y compactas sobre la línea activa).
  const CSS_TEXT =
    ".svx-cap{position:fixed;left:50%;bottom:6vh;transform:translateX(-50%);" +
    "width:min(720px,90vw);height:116px;box-sizing:border-box;" +
    "display:flex;flex-direction:column;justify-content:flex-end;" +
    "background:rgba(15,17,21,.86);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);" +
    "border:1px solid rgba(255,255,255,.08);border-radius:12px;" +
    "box-shadow:0 8px 28px rgba(0,0,0,.35);color:#f8fafc;" +
    "font:16.5px/1.35 system-ui,-apple-system,Segoe UI,sans-serif;padding:8px 14px;" +
    "text-align:center;z-index:2147483647;pointer-events:none;" +
    "visibility:visible;overflow:hidden;}" +
    ".svx-cap[hidden]{display:none;}" +
    ".svx-cap.svx-err{opacity:.78;}" +
    ".svx-hist{display:flex;flex-direction:column;justify-content:flex-end;gap:1px;margin-bottom:4px;overflow:hidden;}" +
    ".svx-hist[hidden]{display:none;}" +
    ".svx-hist-line{font-size:11.5px;line-height:16px;color:rgba(248,250,252,.58);" +
    "white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}" +
    ".svx-hist-line[hidden]{display:none;}" +
    ".svx-text{font-weight:500;font-size:16.5px;line-height:22px;min-height:46px;max-height:48px;" +
    "overflow:hidden;overflow-wrap:break-word;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;}" +
    ".svx-badge{display:block;font-size:10.5px;line-height:13px;color:rgba(248,250,252,.72);margin-top:2px;}";

  function send(o: any): void {
    try {
      const p: any = chrome.runtime.sendMessage(o);
      if (p && typeof p.catch === "function") p.catch(() => undefined);
    } catch { /* fire-and-forget: el SW observa, no responde */ }
  }

  function sendQuery(o: any, ms: number): Promise<any> {
    return new Promise((resolve) => {
      let done = false;
      const to = setTimeout(() => { if (!done) { done = true; resolve(null); } }, ms);
      try {
        chrome.runtime.sendMessage(o, (resp: any) => {
          if (done) return;
          done = true;
          clearTimeout(to);
          resolve(resp === undefined ? null : resp);
        });
      } catch { if (!done) { done = true; clearTimeout(to); resolve(null); } }
    });
  }

  function ensureHost(): any {
    // Host claro en light DOM (portador neutro) + Shadow cerrado con estilos
    // y estructura propios. Las referencias viven en el estado aislado, no en
    // el DOM: la página no puede leer ni sustituir el overlay por id.
    try {
      if (st.host && st.host.isConnected && st.root) return st.host;
      st.host = null;
      st.root = null;
      const host = document.createElement("div");
      host.id = "svx-overlay";
      host.setAttribute("data-svx-owned", "1");
      try {
        // El host vive en light DOM y sí lo alcanzan las reglas globales de
        // la página (p. ej. `div{display:none!important}` de bloqueadores o
        // resets agresivos): blindaje inline !important, que vence a
        // cualquier regla de hoja. El resto vive en el Shadow, inaccesible.
        (host as any).style.setProperty("display", "block", "important");
      } catch { /* sin blindaje se sigue montando; el CSS hostil lo delata */ }
      const root = (host as any).attachShadow ? (host as any).attachShadow({ mode: "closed" }) : null;
      if (!root) return null;
      const style = document.createElement("style");
      style.textContent = CSS_TEXT;
      root.appendChild(style);
      const cap = document.createElement("div");
      cap.className = "svx-cap";
      cap.setAttribute("hidden", "");
      cap.setAttribute("lang", "es");
      cap.setAttribute("role", "status");
      cap.setAttribute("aria-live", "polite");
      cap.setAttribute("aria-atomic", "true");
      const hist = document.createElement("div");
      hist.className = "svx-hist";
      hist.setAttribute("hidden", "");
      for (let i = 0; i < MAX_HISTORY; i++) {
        const hl = document.createElement("div");
        hl.className = "svx-hist-line svx-hist-" + i;
        hl.setAttribute("hidden", "");
        hist.appendChild(hl);
      }
      const text = document.createElement("div");
      text.className = "svx-text";
      const badge = document.createElement("div");
      badge.className = "svx-badge";
      badge.setAttribute("hidden", "");
      badge.textContent = "error de traducción";
      cap.appendChild(hist);
      cap.appendChild(text);
      cap.appendChild(badge);
      root.appendChild(cap);
      st.host = host;
      st.root = root;
      document.body.appendChild(host);
      return host;
    } catch { return null; }
  }

  // U3-I: render derivado de (text, error). Sin cambios si es idéntico
  // (anti-parpadeo: ni reescritura ni anuncios redundantes). Vacío = oculto
  // (montada-vacía); error = conserva texto + insignia atenuada.
  function render(): void {
    try {
      const host = st.host;
      const root: any = st.root;
      if (!host || !host.isConnected || !root) return;
      const cap = root.querySelector(".svx-cap");
      const hist = root.querySelector(".svx-hist");
      const text = root.querySelector(".svx-text");
      const badge = root.querySelector(".svx-badge");
      if (!cap || !text || !badge) return;
      if (st.text === null || st.text === "") {
        cap.setAttribute("hidden", "");
        if (hist) hist.setAttribute("hidden", "");
        return;
      }
      if (hist) {
        if (st.history.length === 0) {
          hist.setAttribute("hidden", "");
        } else {
          hist.removeAttribute("hidden");
        }
        for (let i = 0; i < MAX_HISTORY; i++) {
          const slot = root.querySelector(".svx-hist-" + i);
          if (!slot) continue;
          const entry = st.history[i];
          if (entry && entry.text) {
            if (slot.textContent !== entry.text) slot.textContent = entry.text;
            slot.removeAttribute("hidden");
          } else {
            if (slot.textContent !== "") slot.textContent = "";
            slot.setAttribute("hidden", "");
          }
        }
      }
      if (text.textContent !== st.text) text.textContent = st.text;
      // Idioma real del texto mostrado (fuente EN frente a traducción ES) para
      // accesibilidad: el overlay declara qué idioma está pintando.
      cap.setAttribute("lang", st.lang === "en" ? "en" : "es");
      if (st.error) {
        cap.classList.add("svx-err");
        badge.removeAttribute("hidden");
      } else {
        cap.classList.remove("svx-err");
        badge.setAttribute("hidden", "");
      }
      cap.removeAttribute("hidden");
    } catch { /* vista mínima: nunca rompe */ }
  }

  // U2/U3-I: acepta SOLO eventos de la sesión montada. Misma semántica mínima
  // que el popup (EMPTY_APPLIED para updated vacío); el resto se ignora sin
  // efecto. El overlay muestra texto plano traducido (sin prefijos técnicos).
  function paintEvent(ev: any): void {
    if (!ev || typeof ev !== "object") return;
    if (ev.sessionId !== st.sessionId) return; // ajeno/obsoleto: callar (U1-T4/P5.1)
    // Anti-regresión: una reconciliación (surface-state-req) puede entregar un
    // evento anterior al ya pintado; sin esta puerta, un push más nuevo seguido
    // de la respuesta de reconciliación repintaba el texto viejo.
    if (typeof ev.sourceSeq === "number" && isFinite(ev.sourceSeq)) {
      if (ev.sourceSeq < st.lastSeq) return;
      st.lastSeq = ev.sourceSeq;
    }
    if (ev.status === "error") {
      // Error: conserva el último texto válido + insignia; follow-latest (un
      // éxito posterior apaga solo). Sin texto previo no hay nada que mostrar.
      if (st.text === null || st.text === "") return;
      if (!st.error) { st.error = true; render(); }
      return;
    }
    if (ev.status === "updated" && ev.translatedText === "") return; // NO-OP
    if (typeof ev.translatedText !== "string" || ev.translatedText.length === 0) return;
    // U3-I: el host puede haberlo eliminado la página anfitriona; recrearlo
    // aquí mantiene la invariante host⇔sesión (una sesión pintada siempre
    // tiene superficie visible).
    ensureHost();
    const key = (typeof ev.sourceId === "string" && ev.sourceId.length > 0)
      ? ev.sourceId
      : ("seq-" + String(typeof ev.sourceSeq === "number" ? ev.sourceSeq : 0));
    const isCompleted = ev.status === "completed";
    // Etapa 7: solo frases finalizadas (`completed`) pasan al mini-historial
    // cuando llega una nueva frase, evitando duplicar la línea activa.
    if (st.activeLine && st.activeLine.completed && st.activeLine.key !== key) {
      const lastHist = st.history.length > 0 ? st.history[st.history.length - 1] : null;
      if (!lastHist || lastHist.key !== st.activeLine.key) {
        st.history.push({ key: st.activeLine.key, text: st.activeLine.text });
        while (st.history.length > MAX_HISTORY) st.history.shift();
      }
    }
    st.activeLine = { key, text: ev.translatedText, completed: isCompleted };
    st.text = ev.translatedText;
    st.lang = "es";
    st.esApplied = true; // una traducción aplicada manda sobre la fuente
    st.error = false;
    render();
  }

  // Iter17 (UX en frío): pinta el texto FUENTE (STT) SOLO mientras no se haya
  // aplicado ninguna traducción de esta sesión. En cuanto llega una traducción,
  // deja de pintarse (la fuente nunca sobrescribe ni parpadea sobre la
  // traducción). Evento ajeno/obsoleto: se ignora (misma puerta de sesión).
  function paintSource(ev: any): void {
    if (!ev || typeof ev !== "object") return;
    if (ev.sessionId !== st.sessionId) return;
    if (typeof ev.sourceText !== "string" || ev.sourceText.length === 0) return;
    if (st.esApplied) return; // ya hay traducción: no interferir
    ensureHost();
    st.sourceText = ev.sourceText;
    st.text = ev.sourceText;
    st.lang = "en";
    // Se conserva st.error: un evento de fuente posterior no puede borrar el
    // badge de error de traducción mientras el estado sigue siendo degradado.
    render();
  }

  function teardownLocal(): void {
    try {
      if (st.onMsg) chrome.runtime.onMessage.removeListener(st.onMsg);
    } catch { /* best-effort */ }
    st.onMsg = null;
    st.sessionId = null;
    st.text = null;
    st.error = false;
    st.lang = "es";
    st.sourceText = null;
    st.esApplied = false;
    st.lastSeq = -1;
    st.history = [];
    st.activeLine = null;
    try {
      delete document.documentElement.dataset.svxSurface;
    } catch { /* best-effort */ }
    try {
      // U3-I: eliminar el host propio por referencia (nunca por id: un nodo
      // duplicado de la página no puede desviar el teardown). Eliminar el host
      // elimina Shadow, estilos y listeners de accesibilidad de una vez.
      const host = st.host;
      if (host && host.parentNode) host.parentNode.removeChild(host);
    } catch { /* best-effort */ }
    st.host = null;
    st.root = null;
    try {
      // Legado U2 (div plano pre-Shadow): retirar si existiera.
      const legacy = document.getElementById("svx-u2-text");
      if (legacy && legacy.parentNode) legacy.parentNode.removeChild(legacy);
    } catch { /* best-effort */ }
  }

  function onMsg(msg: any, _sender: any, sendResponse: any): void {
    if (!msg || typeof msg !== "object") return;
    if ((msg as any).target === "surface" && (msg as any).type === "surface-unmount") {
      // Solo la sesión propietaria desmonta; una ajena se ignora (U1-T4/T5).
      if (typeof (msg as any).sessionId === "string" && (msg as any).sessionId !== st.sessionId) return;
      const sid = st.sessionId;
      teardownLocal();
      send({ target: "surface", type: "surface-gone", sessionId: sid });
      return;
    }
    // U2: push dirigido del SW con el TranslationEvent original intacto.
    // Responde ACK síncrono para que el SW distinga entrega de pérdida
    // (sin respuesta, el puerto se cierra y todo push parecería perdido).
    if ((msg as any).target === "surface" && (msg as any).type === "surface-push" && (msg as any).event) {
      paintEvent((msg as any).event);
      try {
        if (typeof sendResponse === "function") sendResponse({ ok: true });
      } catch { /* el SW ya acotó por timeout */ }
      return;
    }
    // Iter17: push dirigido del texto FUENTE (STT). Sin ACK (observador pasivo,
    // el SW no retiene canal); pinta solo mientras no haya traducción aplicada.
    if ((msg as any).target === "surface" && (msg as any).type === "surface-source-push" && (msg as any).event) {
      paintSource((msg as any).event);
      return;
    }
  }

  const wanted: string | null =
    (typeof w.__svxSession === "string" && (w.__svxSession as string).length > 0)
      ? (w.__svxSession as string)
      : null;
  if (!wanted) return; // Sin bootstrap de sesión: no montar, no anunciar.
  if (st.sessionId && st.sessionId !== wanted) teardownLocal(); // Reemplazo limpio.
  if (st.sessionId === wanted && st.onMsg) {
    // Re-inyección misma sesión: idempotente, solo re-confirma (U1-T3).
    send({ target: "surface", type: "surface-ready", sessionId: wanted });
  } else {
    // U3-I: sesión nueva arranca sin texto heredado (vacía hasta evento propio).
    st.sessionId = wanted;
    st.text = null;
    st.error = false;
    st.lang = "es";
    st.sourceText = null;
    st.esApplied = false;
    st.lastSeq = -1;
    st.history = [];
    st.activeLine = null;
    try {
      document.documentElement.dataset.svxSurface = wanted;
    } catch { /* sin marcador visible no hay prueba; se sigue anunciando */ }
    // U3-I: el host visual nace aquí (vacío y oculto: montada-vacía).
    ensureHost();
    render();
    st.onMsg = onMsg;
    try {
      chrome.runtime.onMessage.addListener(onMsg);
    } catch { /* sin listener no hay teardown remoto; el marcador lo delata */ }
    send({ target: "surface", type: "surface-ready", sessionId: wanted });
  }
  // U2: reconciliación tras montar o re-confirmar (recupera el último evento
  // propio si ya existe; si no hay nada o es ajeno, la vista queda vacía).
  // Es la vía de recuperación tras reinicio/reinyección del content.
  void sendQuery({ target: "surface", type: "surface-state-req", sessionId: wanted }, 8000).then((resp: any) => {
    try {
      if (!resp || resp.ok !== true) return;
      if (resp.sessionId !== st.sessionId) return; // respuesta tardía de otra vida: ignorar
      if (resp.lastEvent) paintEvent(resp.lastEvent);
    } catch { /* vista mínima: nunca rompe */ }
  }).catch(() => undefined);
})();
