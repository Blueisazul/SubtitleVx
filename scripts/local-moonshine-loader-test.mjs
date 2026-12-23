// SubtitleVx-dev — Etapa 3A: Pruebas unitarias del cargador offline de Moonshine.
//
// Usa exclusivamente buffers sintéticos en memoria y mocks del cargador
// Transcriber.load (sin pesos reales, sin red, sin CDN, sin navegador).
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TMP = mkdtempSync(join(tmpdir(), "moonshine-loader-test-"));

let t = 0;
const check = (cond, msg) => {
  t++;
  assert.ok(cond, msg);
  console.log("ok " + t + " - " + msg);
};

function sha256(u8) {
  return createHash("sha256").update(u8).digest("hex");
}

try {
  execSync(
    `"${process.execPath}" tools/typescript/bin/tsc src/asr/local-moonshine-loader.ts --outDir "${TMP}" --module commonjs --target es2020 --skipLibCheck --typeRoots tools/empty-types`,
    { cwd: ROOT, stdio: "inherit" },
  );
  const mod = await import(pathToFileURL(join(TMP, "local-moonshine-loader.js")).href);
  const {
    TINY_STREAMING_REQUIRED_FILES,
    MODEL_ARCH_TINY_STREAMING,
    LocalModelError,
    validateLocalMoonshineManifest,
    loadLocalMoonshineTranscriber,
    createExtensionAssetReader,
    readLocalManifestJson,
  } = mod;

  // Crear fixture sintético en memoria con todos los archivos requeridos
  const store = new Map();
  const entries = [];
  for (const name of TINY_STREAMING_REQUIRED_FILES) {
    const bytes = new TextEncoder().encode("synthetic-payload-for-" + name);
    store.set(name, bytes);
    entries.push({ name, bytes: bytes.byteLength, sha256: sha256(bytes) });
  }
  const validManifest = {
    schemaVersion: 1,
    modelId: "moonshine-tiny-streaming-en",
    modelArch: "tiny_streaming",
    modelArchCode: MODEL_ARCH_TINY_STREAMING,
    language: "en",
    license: "MIT",
    files: entries,
  };

  const reader = {
    async readBytes(name) {
      return store.get(name) ?? null;
    },
  };

  // 1. Camino feliz: carga exacta vía TranscriberFromFiles (sin language, sin red)
  {
    let capturedOpts = null;
    const mockLoader = {
      async load(opts) {
        capturedOpts = opts;
        return { kind: "mock-transcriber" };
      },
    };
    const res = await loadLocalMoonshineTranscriber({
      manifest: validManifest,
      reader,
      transcriberLoader: mockLoader,
    });
    check(res.modelId === "moonshine-tiny-streaming-en", "modelId preservado");
    check(res.modelArchCode === 2, "modelArchCode === TinyStreaming (2)");
    check(res.verifiedFiles.length === TINY_STREAMING_REQUIRED_FILES.length, "8 archivos verificados");
    check(capturedOpts && capturedOpts.files instanceof Map && capturedOpts.files.size === 8, "TranscriberFromFiles recibe Map de 8 Uint8Array");
    check(!("language" in capturedOpts), "sin campo language (bloquea ruta CDN)");
  }

  // 2. Fail-closed: falta archivo en lector local -> LOCAL_MODEL_MISSING_FILE (loader nunca invocado)
  {
    let loaderCalled = false;
    const missingReader = {
      async readBytes(name) {
        return name === "tokenizer.bin" ? null : (store.get(name) ?? null);
      },
    };
    await assert.rejects(
      () =>
        loadLocalMoonshineTranscriber({
          manifest: validManifest,
          reader: missingReader,
          transcriberLoader: { async load() { loaderCalled = true; return null; } },
        }),
      (err) => err instanceof LocalModelError && err.code === "LOCAL_MODEL_MISSING_FILE" && err.fileName === "tokenizer.bin",
    );
    check(!loaderCalled, "archivo faltante rechaza sin invocar loader ni CDN");
  }

  // 3. Fail-closed: tamaño incorrecto -> LOCAL_MODEL_SIZE_MISMATCH
  {
    const badSizeReader = {
      async readBytes(name) {
        return name === "encoder.ort" ? new Uint8Array([1, 2, 3]) : (store.get(name) ?? null);
      },
    };
    await assert.rejects(
      () =>
        loadLocalMoonshineTranscriber({
          manifest: validManifest,
          reader: badSizeReader,
          transcriberLoader: { async load() { return null; } },
        }),
      (err) => err instanceof LocalModelError && err.code === "LOCAL_MODEL_SIZE_MISMATCH" && err.fileName === "encoder.ort",
    );
    check(true, "tamaño incorrecto rechazado (LOCAL_MODEL_SIZE_MISMATCH)");
  }

  // 4. Fail-closed: SHA-256 corrupto -> LOCAL_MODEL_HASH_MISMATCH
  {
    const corruptedReader = {
      async readBytes(name) {
        const orig = store.get(name);
        if (name !== "decoder_kv.ort") return orig ?? null;
        const copy = new Uint8Array(orig);
        copy[0] ^= 0xff;
        return copy;
      },
    };
    await assert.rejects(
      () =>
        loadLocalMoonshineTranscriber({
          manifest: validManifest,
          reader: corruptedReader,
          transcriberLoader: { async load() { return null; } },
        }),
      (err) => err instanceof LocalModelError && err.code === "LOCAL_MODEL_HASH_MISMATCH" && err.fileName === "decoder_kv.ort",
    );
    check(true, "SHA-256 corrupto rechazado (LOCAL_MODEL_HASH_MISMATCH)");
  }

  // 5. Fail-closed: manifiesto sin archivo obligatorio, path traversal o arch no soportada
  assert.throws(
    () => validateLocalMoonshineManifest({ ...validManifest, files: entries.slice(0, 3) }),
    (err) => err instanceof LocalModelError && err.code === "LOCAL_MODEL_MISSING_FILE",
  );
  assert.throws(
    () => validateLocalMoonshineManifest({ ...validManifest, modelArchCode: 99 }),
    (err) => err instanceof LocalModelError && err.code === "LOCAL_MODEL_ARCH_UNSUPPORTED",
  );
  assert.throws(
    () => validateLocalMoonshineManifest({ ...validManifest, files: [{ name: "../evil.ort", bytes: 10, sha256: "a".repeat(64) }] }),
    (err) => err instanceof LocalModelError && err.code === "LOCAL_MODEL_MANIFEST_INVALID",
  );
  t += 3;
  console.log("ok " + (t - 2) + " - manifiesto incompleto rechazado");
  console.log("ok " + (t - 1) + " - arquitectura no soportada rechazada");
  console.log("ok " + t + " - path traversal rechazado");

  // 6. Anti-CDN estricto: createExtensionAssetReader rechaza URLs http/https
  assert.throws(
    () => createExtensionAssetReader("https://download.moonshine.ai/models/"),
    (err) => err instanceof LocalModelError && err.code === "LOCAL_MODEL_LOAD_FAILED",
  );
  await assert.rejects(
    () => readLocalManifestJson({ async readBytes() { return null; } }),
    (err) => err instanceof LocalModelError && err.code === "LOCAL_MODEL_MISSING_FILE",
  );
  t += 2;
  console.log("ok " + (t - 1) + " - URL remota rechazada por createExtensionAssetReader");
  console.log("ok " + t + " - manifiesto local ausente falla cerrado (sin descarga)");

  console.log("\nLOCAL-MOONSHINE-LOADER-TEST OK (" + t + " checks)");
} finally {
  rmSync(TMP, { recursive: true, force: true });
}
