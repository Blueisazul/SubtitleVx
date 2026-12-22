// SubtitleVx — gate puro de vigencia para `tr-recheck` (Iter19).
//
// La re-comprobación de traducción es asíncrona: entre la validación inicial y
// la activación puede ocurrir STOP o un START nuevo. Este gate permite
// revalidar sesión/fase/época antes y después de cada await, sin tocar Chrome.
export type RecheckGate = "ok" | "session-mismatch" | "session-changed";

export function recheckGate(
  currentRunId: string | null,
  requestedRunId: string,
  currentPhase: string,
  currentEpoch: number,
  expectedEpoch: number,
): RecheckGate {
  if (!currentRunId || requestedRunId !== currentRunId) return "session-mismatch";
  if (currentEpoch !== expectedEpoch) return "session-changed";
  if (currentPhase !== "STT" && currentPhase !== "CAPTURING") return "session-changed";
  return "ok";
}
