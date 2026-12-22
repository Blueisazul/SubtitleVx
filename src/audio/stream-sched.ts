// PoC-1B-3 — lógica pura de ventanas/dedup/cobertura (sin DOM, sin Chrome).
// Testeado en Node (scripts/stream-sched-test.mjs). La página stream-test.ts
// importa estas funciones; stt-test.ts / pcm-whisper-test.ts NO se tocan.

export interface Window { startMs: number; endMs: int; index: number }
type int = number;

// Estrategias del protocolo 1B-3. Clamp al final del audio (última ventana puede
// ser más corta; se registra tal cual, sin relleno silencioso oculto).
// PoC-1B-4 añade "WxH" personalizado ("5000x2500"); las ramas A-D quedan intactas.
export function buildSchedule(kind: string, durationMs: number): Window[] {
  const out: Window[] = [];
  const push = (s: number, e: number) => out.push({ startMs: s, endMs: Math.min(Math.round(e), Math.round(durationMs)), index: out.length });
  const m = /^(\d+)x(\d+)$/.exec(kind);
  if (m) {
    const w = Number(m[1]), hop = Number(m[2]);
    if (!(w > 0 && hop > 0)) throw new Error("schedule-custom-invalido:" + kind);
    for (let s = 0; s < durationMs; s += hop) push(s, s + w);
    return out;
  }
  if (kind === "A") {
    for (let e = 5000; ; e += 5000) {
      if (e >= durationMs) { push(0, durationMs); break; }
      push(0, e);
    }
    return out;
  }
  const cfg = kind === "B" ? { w: 10000, hop: 5000 }
    : kind === "C" ? { w: 10000, hop: 8000 }
    : { w: 5000, hop: 2500 };
  for (let s = 0; s < durationMs; s += cfg.hop) push(s, s + cfg.w);
  return out;
}

// Normalización EN mínima (duplicada a propósito; ver stt-test.ts).
export function normWordsEn(s: string): string[] {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean);
}

// Normalización JA/KO para CER (PoC-1B-4; misma que stt-test.ts): sin puntuación
// ni espacios; tokens = caracteres (sin segmentador de palabras disponible).
export function normCharsJaKo(s: string): string[] {
  return [...s.replace(/[\s　、。！？「」『』（）()［\]・…〜～!?,.;:'"“”‘’—–-]+/g, "").toLowerCase()];
}

// p95 de una muestra (nearest-rank; null si vacía).
export function p95(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1)];
}

export interface DedupState { emitted: string[]; discarded: number; revisions: number; fresh: number }
export function newDedup(): DedupState { return { emitted: [], discarded: 0, revisions: 0, fresh: 0 }; }

// Solapamiento: (1) sufijo de emitted == prefijo de c (continuación limpia);
// (2) si no, prefijo de c contenido en la cola de emitted (revisión: el modelo
// cambió texto ya emitido y continúa); (3) si no, arranque fresco (hueco).
export function dedupAppend(st: DedupState, words: string[]): { added: string[]; dropped: number; kind: "overlap" | "revision" | "fresh" } {
  const KMAX = 50, TAIL = 60;
  const e = st.emitted, c = words;
  if (e.length === 0) { st.emitted = [...c]; st.fresh++; return { added: [...c], dropped: 0, kind: "fresh" }; }
  const kmax = Math.min(KMAX, e.length, c.length);
  for (let k = kmax; k >= 1; k--) {
    let same = true;
    for (let i = 0; i < k; i++) if (e[e.length - k + i] !== c[i]) { same = false; break; }
    if (same) {
      const added = c.slice(k);
      st.emitted.push(...added);
      st.discarded += k;
      return { added, dropped: k, kind: "overlap" };
    }
  }
  const tail = e.slice(-TAIL).join(" ");
  let best = 0;
  for (let j = Math.min(c.length, TAIL); j >= 2; j--) {
    if (tail.includes(c.slice(0, j).join(" "))) { best = j; break; }
  }
  if (best > 0) {
    // Revisión: realinear emitted al punto donde reaparece el prefijo.
    const needle = c.slice(0, best).join(" ");
    const joined = tail.split(" ");
    let pos = -1;
    for (let i = 0; i + best <= joined.length; i++) {
      if (joined.slice(i, i + best).join(" ") === needle) pos = i;
    }
    if (pos >= 0) st.emitted = [...st.emitted.slice(0, st.emitted.length - (joined.length - pos)), ...c];
    else st.emitted.push(...c);
    st.discarded += best;
    st.revisions++;
    return { added: c.slice(best), dropped: best, kind: "revision" };
  }
  st.emitted.push(...c);
  st.fresh++;
  return { added: [...c], dropped: 0, kind: "fresh" };
}

// LCS (subsecuencia común más larga) ref->emitido: coverage y omisión honesta.
export function lcsTable(a: string[], b: string[]): number {
  const m = a.length, n = b.length;
  let prev = new Array<number>(n + 1).fill(0);
  for (let i = 1; i <= m; i++) {
    const cur = [0];
    for (let j = 1; j <= n; j++) cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    prev = cur;
  }
  return prev[n];
}

// Palabras de ref presentes como subsecuencia de hyp (greedy): lo ausente = omisión.
// El cursor solo avanza con matches (una búsqueda fallida no consume hipótesis).
export function omittedRefWords(ref: string[], hyp: string[]): string[] {
  const out: string[] = [];
  let j = 0;
  for (const w of ref) {
    let k = j, found = false;
    for (; k < hyp.length; k++) if (hyp[k] === w) { found = true; break; }
    if (found) j = k + 1;
    else out.push(w);
  }
  return out;
}

// Bigramas repetidos en el texto final (duplicación residual visible).
export function repeatedBigrams(words: string[]): { bigram: string; count: number }[] {
  const freq = new Map<string, number>();
  for (let i = 0; i + 1 < words.length; i++) {
    const b = words[i] + " " + words[i + 1];
    freq.set(b, (freq.get(b) || 0) + 1);
  }
  return [...freq.entries()].filter(([, c]) => c > 1).map(([bigram, count]) => ({ bigram, count }))
    .sort((x, y) => y.count - x.count).slice(0, 10);
}
