// Contratos de mensajes PoC-0. Solo tipos (sin runtime).
// Canales: popup <-> service-worker, service-worker <-> offscreen.
// Todo mensaje lleva `target` para filtrado.

import type { StatusSnapshot } from "./types.js";

export type PopupToSwMessage =
  | { target: "service-worker"; type: "start" }
  | { target: "service-worker"; type: "stop" }
  | { target: "service-worker"; type: "get-status" };

export type SwToPopupResponse =
  | { ok: true; status: StatusSnapshot }
  | { ok: false; status: StatusSnapshot; error: string };

export type SwToOffscreenMessage =
  | {
      target: "offscreen";
      type: "start-capture";
      streamId: string;
      tabId: number;
      wsUrl: string;
      timesliceMs: number;
      requestId: string;
    }
  | { target: "offscreen"; type: "stop-capture"; requestId: string };

export type OffscreenToSwMessage = {
  target: "service-worker";
  type: "offscreen-status" | "offscreen-error";
  status: StatusSnapshot;
};
