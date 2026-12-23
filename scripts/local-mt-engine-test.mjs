// SubtitleVx-dev — Pruebas unitarias de LocalTranslationEngine (sin red, sin Chrome).
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TMP = mkdtempSync(join(tmpdir(), "local-mt-test-"));
let t = 0;
const check = (cond, msg) => { t++; assert.ok(cond, msg); console.log("ok " + t + " - " + msg); };

try {
  execSync(
    `"${process.execPath}" tools/typescript/bin/tsc src/translation/local-translation-engine.ts src/shared/translation-scheduler.ts src/shared/messages.ts --outDir "${TMP}" --module commonjs --target es2020 --skipLibCheck --typeRoots tools/empty-types`,
    { cwd: ROOT, stdio: "inherit" },
  );
  const { LocalTranslationEngine, LocalMtError } = await import(
    pathToFileURL(join(TMP, "translation", "local-translation-engine.js")).href,
  );

  // 1. Fail-closed si faltan pesos locales
  {
    const engine = new LocalTranslationEngine({
      sourceLanguage: "en",
      targetLanguage: "es",
      backend: {
        kind: "bergamot-wasm",
        isReady: () => false,
        translate: async () => "never",
        destroy: () => {},
      },
    });
    check(engine.ready === false, "ready=false sin pesos locales");
    await assert.rejects(
      () => engine.translate({ sessionId: "s1", sourceId: "1", sourceSeq: 1, sourceText: "Hello", targetLanguage: "es" }),
      (e) => e instanceof LocalMtError && e.code === "LOCAL_MT_MODEL_MISSING",
    );
    check(true, "rechaza fail-closed con LOCAL_MT_MODEL_MISSING");
  }

  // 2. Traducción exitosa + target mismatch
  {
    const engine = new LocalTranslationEngine({
      sourceLanguage: "en",
      targetLanguage: "es",
      backend: {
        kind: "bergamot-wasm",
        isReady: () => true,
        translate: async (txt) => "ES:" + txt,
        destroy: () => {},
      },
    });
    const out = await engine.translate({ sessionId: "s1", sourceId: "1", sourceSeq: 1, sourceText: "Good morning", targetLanguage: "es" });
    check(out.translatedText === "ES:Good morning", "traducción local exitosa");
    await assert.rejects(
      () => engine.translate({ sessionId: "s1", sourceId: "1", sourceSeq: 2, sourceText: "Hi", targetLanguage: "fr" }),
      (e) => e instanceof LocalMtError && e.code === "LOCAL_MT_TARGET_MISMATCH",
    );
    check(true, "rechaza targetLanguage distinto");
  }

  // 3. Cancelación single-flight (supersede de traducción obsoleta en vuelo)
  {
    let firstAborted = false;
    let resolveFirst;
    const engine = new LocalTranslationEngine({
      sourceLanguage: "en",
      targetLanguage: "es",
      backend: {
        kind: "opus-mt-onnx",
        isReady: () => true,
        translate: (txt, opts) =>
          new Promise((resolve) => {
            if (txt === "first") {
              opts.signal?.addEventListener("abort", () => { firstAborted = true; });
              resolveFirst = () => resolve("ES:first");
            } else {
              resolve("ES:" + txt);
            }
          }),
        destroy: () => {},
      },
    });
    const p1 = engine.translate({ sessionId: "s1", sourceId: "1", sourceSeq: 1, sourceText: "first", targetLanguage: "es" });
    const p2 = engine.translate({ sessionId: "s1", sourceId: "1", sourceSeq: 2, sourceText: "second", targetLanguage: "es" });
    resolveFirst();
    const r2 = await p2;
    await assert.rejects(() => p1, (e) => e instanceof LocalMtError && e.code === "LOCAL_MT_ABORTED");
    check(firstAborted && r2.translatedText === "ES:second", "single-flight aborta traducción anterior y aplica la nueva");
    check(engine.getMetrics().aborted === 1 && engine.getMetrics().completed === 1, "métricas de aborto y completado exactas");
  }

  // 4. Timeout acotado + destroy
  {
    let destroyed = false;
    const engine = new LocalTranslationEngine({
      sourceLanguage: "en",
      targetLanguage: "es",
      translateTimeoutMs: 40,
      backend: {
        kind: "bergamot-wasm",
        isReady: () => true,
        translate: () => new Promise(() => {}),
        destroy: () => { destroyed = true; },
      },
    });
    await assert.rejects(
      () => engine.translate({ sessionId: "s1", sourceId: "1", sourceSeq: 1, sourceText: "hang", targetLanguage: "es" }),
      (e) => e instanceof LocalMtError && e.code === "LOCAL_MT_TIMEOUT",
    );
    check(engine.getMetrics().timeouts === 1, "timeout acotado registrado");
    engine.destroy();
    check(destroyed && !engine.ready, "destroy libera backend");
    await assert.rejects(
      () => engine.translate({ sessionId: "s1", sourceId: "1", sourceSeq: 2, sourceText: "after", targetLanguage: "es" }),
      (e) => e instanceof LocalMtError && e.code === "LOCAL_MT_NOT_INITIALIZED",
    );
    check(true, "rechaza tras destroy");
  }

  console.log("\nLOCAL-MT-ENGINE-TEST OK (" + t + " checks)");
} finally {
  rmSync(TMP, { recursive: true, force: true });
}
