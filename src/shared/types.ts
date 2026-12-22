// Tipos compartidos PoC-0. Solo tipos (sin runtime) para compilar sin bundler.
// Importar siempre con `import type`.

export type CaptureState = "IDLE" | "STARTING" | "CAPTURING" | "STOPPING" | "ERROR";

export interface StatusSnapshot {
  state: CaptureState;
  wsConnected: boolean;
  bytesSent: number;
  chunksSent: number;
  tabId: number | null;
  streamMime: string;
  lastError: string | null;
  startedAt: number | null;
  updatedAt: number;
  sessionId: string | null;
  stage: string | null;
  destroyInFlight: boolean;
}

export const WS_DEFAULT_URL = "ws://127.0.0.1:8765";
export const RECORDER_TIMESLICE_MS = 1000;
