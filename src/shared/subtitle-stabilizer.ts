// SubtitleVx-dev — Etapa 5 (preparación): Estabilizador y segmentador de
// subtítulos consciente de contexto para mejorar la coherencia EN->ES.
//
// Resuelve problemas estructurales detectados en el pipeline actual:
// 1. Coalescencia de parciales rápidos (reduce retraducciones y parpadeo).
// 2. Deduplicación de solapes en costuras entre líneas consecutivas.
// 3. Corte limpio por frontera de oración/cláusula en textos largos (evita
//    truncado abrupto a mitad de palabra en 200 caracteres).
// 4. Ventana deslizante acotada de contexto de oraciones finalizadas.
// 5. Aislamiento estricto por sesión y reseteo limpio en STOP.

export interface StabilizerConfig {
  maxSegmentChars?: number;
  minPartialIntervalMs?: number;
  minPartialCharDelta?: number;
  maxContextSentences?: number;
}

export interface StabilizerInput {
  sessionId: string;
  lineId: string;
  kind: "started" | "updated" | "changed" | "completed";
  text: string;
  nowMs: number;
}

export interface StabilizedSegment {
  sessionId: string;
  lineId: string;
  kind: "updated" | "completed";
  text: string;
  contextSentences: string[];
  seamTrimmedWords: number;
}

function normalizeSpaces(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

// Recorta el prefijo de `nextText` que solapa con el sufijo de `prevText`
// (entre 1 y 8 palabras, insensible a mayúsculas/puntuación básica).
export function trimSeamOverlap(prevText: string, nextText: string): { text: string; trimmedWords: number } {
  const prevWords = normalizeSpaces(prevText).split(" ").filter(Boolean);
  const nextWords = normalizeSpaces(nextText).split(" ").filter(Boolean);
  if (prevWords.length === 0 || nextWords.length === 0) {
    return { text: normalizeSpaces(nextText), trimmedWords: 0 };
  }
  const norm = (w: string): string => w.toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "");
  const maxK = Math.min(8, prevWords.length, nextWords.length);
  for (let k = maxK; k >= 1; k--) {
    let match = true;
    for (let i = 0; i < k; i++) {
      if (norm(prevWords[prevWords.length - k + i]) !== norm(nextWords[i])) {
        match = false;
        break;
      }
    }
    if (match) {
      const rest = nextWords.slice(k).join(" ");
      return { text: rest, trimmedWords: k };
    }
  }
  return { text: nextWords.join(" "), trimmedWords: 0 };
}

// Acota un texto largo a `maxChars` priorizando conservar la cláusula más
// reciente desde la última frontera natural (., ?, !, ;, , o espacio) en lugar
// de cortar abruptamente a mitad de palabra.
export function fitActiveClause(text: string, maxChars: number): string {
  const clean = normalizeSpaces(text);
  if (clean.length <= maxChars) return clean;
  const tail = clean.slice(clean.length - maxChars);
  const punctIdx = tail.search(/[.?!;]\s+/);
  if (punctIdx >= 0 && tail.length - punctIdx >= Math.floor(maxChars * 0.35)) {
    return tail.slice(punctIdx + 1).trim();
  }
  const spaceIdx = tail.indexOf(" ");
  if (spaceIdx > 0 && spaceIdx < Math.floor(maxChars * 0.4)) {
    return tail.slice(spaceIdx + 1).trim();
  }
  return tail.trim();
}

export class SubtitleStabilizer {
  private readonly maxSegmentChars: number;
  private readonly minPartialIntervalMs: number;
  private readonly minPartialCharDelta: number;
  private readonly maxContextSentences: number;

  private activeSessionId: string | null = null;
  private lastFinalText = "";
  private context: string[] = [];
  private lastPartialByLine = new Map<string, { text: string; atMs: number }>();

  constructor(cfg: StabilizerConfig = {}) {
    this.maxSegmentChars = cfg.maxSegmentChars ?? 200;
    this.minPartialIntervalMs = cfg.minPartialIntervalMs ?? 300;
    this.minPartialCharDelta = cfg.minPartialCharDelta ?? 4;
    this.maxContextSentences = cfg.maxContextSentences ?? 2;
  }

  reset(sessionId: string | null = null): void {
    this.activeSessionId = sessionId;
    this.lastFinalText = "";
    this.context = [];
    this.lastPartialByLine.clear();
  }

  accept(input: StabilizerInput): StabilizedSegment | null {
    if (!input || !input.sessionId || !input.lineId) return null;
    if (input.kind === "started") return null;

    if (this.activeSessionId === null) {
      this.activeSessionId = input.sessionId;
    } else if (this.activeSessionId !== input.sessionId) {
      return null; // aislamiento estricto de sesión
    }

    const raw = normalizeSpaces(input.text || "");
    if (raw.length === 0) return null;

    const seam = trimSeamOverlap(this.lastFinalText, raw);
    const deduped = seam.text;
    if (deduped.length === 0) return null;

    const bounded = fitActiveClause(deduped, this.maxSegmentChars);
    if (bounded.length === 0) return null;

    if (input.kind === "completed") {
      this.lastPartialByLine.delete(input.lineId);
      const ctxSnapshot = this.context.slice();
      this.lastFinalText = bounded;
      this.context.push(bounded);
      if (this.context.length > this.maxContextSentences) {
        this.context.shift();
      }
      return {
        sessionId: input.sessionId,
        lineId: input.lineId,
        kind: "completed",
        text: bounded,
        contextSentences: ctxSnapshot,
        seamTrimmedWords: seam.trimmedWords,
      };
    }

    // Coalescencia de parciales: evitar tormentas de traducción ante micro-revisiones.
    const prev = this.lastPartialByLine.get(input.lineId);
    if (prev) {
      if (prev.text === bounded) return null;
      const dt = input.nowMs - prev.atMs;
      const delta = Math.abs(bounded.length - prev.text.length);
      if (dt < this.minPartialIntervalMs && delta < this.minPartialCharDelta) {
        return null;
      }
    }

    this.lastPartialByLine.set(input.lineId, { text: bounded, atMs: input.nowMs });
    return {
      sessionId: input.sessionId,
      lineId: input.lineId,
      kind: "updated",
      text: bounded,
      contextSentences: this.context.slice(),
      seamTrimmedWords: seam.trimmedWords,
    };
  }
}
