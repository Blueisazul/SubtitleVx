// SubtitleVx-dev — Etapa 4: Backend LocalMtBackend sobre Dedicated Worker Bergamot.
import type { LocalMtBackend, LocalMtTranslateOptions } from "./local-translation-engine.js";

export class BergamotWorkerBackend implements LocalMtBackend {
  readonly kind = "bergamot-wasm" as const;

  private worker: Worker | null = null;
  private initialized = false;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: string) => void; reject: (e: Error) => void }>();

  async init(workerUrl: string, modelBaseUrl: string): Promise<void> {
    if (this.initialized) return;
    if (!workerUrl.startsWith("chrome-extension://") || !modelBaseUrl.startsWith("chrome-extension://")) {
      throw new Error("bergamot-backend: solo se permiten URLs chrome-extension://");
    }
    const w = new Worker(workerUrl);
    this.worker = w;
    w.onmessage = (ev: MessageEvent) => {
      const m = ev.data;
      if (!m || typeof m !== "object" || typeof m.id !== "number") return;
      const entry = this.pending.get(m.id);
      if (!entry) return;
      this.pending.delete(m.id);
      if (m.type === "init-ok") entry.resolve("ok");
      else if (m.type === "translate-ok") entry.resolve(String(m.translatedText || ""));
      else entry.reject(new Error(String(m.error || "bergamot-worker-error")));
    };
    w.onerror = (ev: any) => {
      const err = new Error("bergamot-worker-onerror:" + String((ev && ev.message) || "unknown"));
      for (const [, p] of this.pending) p.reject(err);
      this.pending.clear();
    };
    const id = this.nextId++;
    await new Promise<string>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      w.postMessage({ type: "init", id, baseUrl: modelBaseUrl });
    });
    this.initialized = true;
  }

  isReady(): boolean {
    return this.initialized && this.worker !== null;
  }

  translate(text: string, opts: LocalMtTranslateOptions): Promise<string> {
    if (!this.worker || !this.initialized) {
      return Promise.reject(new Error("bergamot-backend-not-initialized"));
    }
    if (opts.signal && opts.signal.aborted) {
      return Promise.reject(new Error("bergamot-aborted"));
    }
    const id = this.nextId++;
    return new Promise<string>((resolve, reject) => {
      const onAbort = () => {
        if (this.pending.delete(id)) reject(new Error("bergamot-aborted"));
      };
      if (opts.signal) opts.signal.addEventListener("abort", onAbort, { once: true });
      this.pending.set(id, {
        resolve: (v) => {
          if (opts.signal) opts.signal.removeEventListener("abort", onAbort);
          resolve(v);
        },
        reject: (e) => {
          if (opts.signal) opts.signal.removeEventListener("abort", onAbort);
          reject(e);
        },
      });
      this.worker!.postMessage({ type: "translate", id, text });
    });
  }

  destroy(): void {
    this.initialized = false;
    const err = new Error("bergamot-destroyed");
    for (const [, p] of this.pending) p.reject(err);
    this.pending.clear();
    if (this.worker) {
      try { this.worker.postMessage({ type: "destroy", id: this.nextId++ }); } catch { /* noop */ }
      try { this.worker.terminate(); } catch { /* noop */ }
      this.worker = null;
    }
  }
}
