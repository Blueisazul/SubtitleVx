// SubtitleVx-dev — Etapa 4: Dedicated Worker clásico para Bergamot WASM (EN->ES).
// Carga 100% local desde chrome-extension://.../vendor/mt/bergamot-enes-v21/
// sin llamadas de red externas ni eval/new Function (MV3 CSP compliant).
(() => {
  let Module: any = null;
  let service: any = null;
  let model: any = null;
  let vocabs: any = null;
  let ready = false;

  const w: any = self as any;

  async function fetchLocalBytes(baseUrl: string, name: string): Promise<Uint8Array> {
    if (!baseUrl.startsWith("chrome-extension://")) {
      throw new Error("bergamot-worker: solo se permiten URLs chrome-extension://");
    }
    const resp = await fetch(baseUrl + name);
    if (!resp.ok) throw new Error("bergamot-worker: HTTP " + resp.status + " para " + name);
    return new Uint8Array(await resp.arrayBuffer());
  }

  function toAligned(bytes: Uint8Array, alignment: number): any {
    const mem = new Module.AlignedMemory(bytes.byteLength, alignment);
    mem.getByteArrayView().set(bytes);
    return mem;
  }

  async function handleInit(baseUrl: string): Promise<void> {
    if (ready) return;
    const norm = baseUrl.endsWith("/") ? baseUrl : baseUrl + "/";
    const [wasmBytes, modelBytes, lexBytes, vocabBytes] = await Promise.all([
      fetchLocalBytes(norm, "bergamot-translator-worker.wasm"),
      fetchLocalBytes(norm, "model.enes.intgemm.alphas.bin"),
      fetchLocalBytes(norm, "lex.50.50.enes.s2t.bin"),
      fetchLocalBytes(norm, "vocab.enes.spm"),
    ]);

    Module = await new Promise<any>((resolve, reject) => {
      w.Module = {
        wasmBinary: wasmBytes,
        print: () => {},
        printErr: () => {},
        onAbort: (r: any) => reject(new Error("bergamot-abort:" + String(r))),
        onRuntimeInitialized: () => resolve(w.Module),
      };
      try {
        w.importScripts(norm + "bergamot-translator-worker.js");
      } catch (e) {
        reject(e);
      }
    });

    const modelMem = toAligned(modelBytes, 256);
    const lexMem = toAligned(lexBytes, 64);
    const vocabMem = toAligned(vocabBytes, 64);
    vocabs = new Module.AlignedMemoryList();
    vocabs.push_back(vocabMem);

    const config = [
      "beam-size: 1",
      "normalize: 1.0",
      "word-penalty: 0",
      "max-length-break: 128",
      "mini-batch-words: 1024",
      "workspace: 128",
      "max-length-factor: 2.0",
      "skip-cost: true",
      "cpu-threads: 0",
      "quiet: true",
      "quiet-translation: true",
      "gemm-precision: int8shiftAlphaAll",
      "alignment: soft",
    ].join("\n");

    service = new Module.BlockingService({ cacheSize: 0 });
    model = new Module.TranslationModel(config, modelMem, lexMem, vocabs, null);
    ready = true;
  }

  function handleTranslate(text: string): string {
    if (!ready || !service || !model || !Module) {
      throw new Error("bergamot-worker-not-ready");
    }
    const inputs = new Module.VectorString();
    inputs.push_back(String(text || ""));
    const opts = new Module.VectorResponseOptions();
    opts.push_back({ qualityScores: false, alignment: false, html: false });
    try {
      const responses = service.translate(model, inputs, opts);
      try {
        return String(responses.get(0).getTranslatedText() || "");
      } finally {
        responses.delete();
      }
    } finally {
      inputs.delete();
      opts.delete();
    }
  }

  function handleDestroy(): void {
    ready = false;
    try { if (model) model.delete(); } catch { /* noop */ }
    try { if (service) service.delete(); } catch { /* noop */ }
    try { if (vocabs) vocabs.delete(); } catch { /* noop */ }
    model = null;
    service = null;
    vocabs = null;
  }

  w.onmessage = async (ev: MessageEvent) => {
    const msg = ev.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "init") {
      try {
        await handleInit(String(msg.baseUrl || ""));
        w.postMessage({ type: "init-ok", id: msg.id });
      } catch (e: any) {
        w.postMessage({ type: "init-err", id: msg.id, error: String((e && e.message) || e) });
      }
      return;
    }
    if (msg.type === "translate") {
      try {
        const translatedText = handleTranslate(String(msg.text || ""));
        w.postMessage({ type: "translate-ok", id: msg.id, translatedText });
      } catch (e: any) {
        w.postMessage({ type: "translate-err", id: msg.id, error: String((e && e.message) || e) });
      }
      return;
    }
    if (msg.type === "destroy") {
      handleDestroy();
      w.postMessage({ type: "destroy-ok", id: msg.id });
    }
  };
})();
