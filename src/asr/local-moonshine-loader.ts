// SubtitleVx-dev — Etapa 3A: Cargador offline-first de Moonshine (TranscriberFromFiles).
//
// Política cerrada (fail-closed):
// - Carga modelos exclusivamente desde un lector local (p. ej. recursos empaquetados
//   en la extensión vía chrome.runtime.getURL) validando nombres canónicos, tamaños
//   exactos y SHA-256 completo contra el manifiesto local.
// - Si falta el manifiesto, falta algún archivo, o falla tamaño/SHA-256, lanza un
//   LocalModelError explícito y NUNCA hace fallback a CDN ni a Transcriber.load({language}).
// - Sin dependencias npm nuevas y sin llamadas de red externas.

export const TINY_STREAMING_REQUIRED_FILES: readonly string[] = [
  "frontend.model.ort",
  "frontend.weights.ort",
  "encoder.ort",
  "adapter.ort",
  "cross_kv.ort",
  "decoder_kv.ort",
  "streaming_config.json",
  "tokenizer.bin",
];

export const MODEL_ARCH_TINY_STREAMING = 2;

export type LocalModelErrorCode =
  | "LOCAL_MODEL_MANIFEST_INVALID"
  | "LOCAL_MODEL_MISSING_FILE"
  | "LOCAL_MODEL_SIZE_MISMATCH"
  | "LOCAL_MODEL_HASH_MISMATCH"
  | "LOCAL_MODEL_ARCH_UNSUPPORTED"
  | "LOCAL_MODEL_LOAD_FAILED";

export class LocalModelError extends Error {
  readonly code: LocalModelErrorCode;
  readonly fileName?: string;

  constructor(code: LocalModelErrorCode, message: string, fileName?: string) {
    super(message);
    this.name = "LocalModelError";
    this.code = code;
    this.fileName = fileName;
  }
}

export interface LocalMoonshineFileEntry {
  name: string;
  bytes: number;
  sha256: string;
}

export interface LocalMoonshineManifest {
  schemaVersion: number;
  modelId: string;
  modelArch: string;
  modelArchCode: number;
  language: string;
  license: string;
  files: LocalMoonshineFileEntry[];
}

export interface LocalAssetReader {
  readBytes(fileName: string): Promise<Uint8Array | null>;
}

export interface TranscriberLoaderLike {
  load(opts: { files: Map<string, Uint8Array>; modelArch: number }): Promise<unknown>;
}

export interface LoadLocalMoonshineOptions {
  manifest: unknown;
  reader: LocalAssetReader;
  transcriberLoader: TranscriberLoaderLike;
  sha256Hex?: (bytes: Uint8Array) => Promise<string>;
  requiredFiles?: readonly string[];
}

export interface LoadLocalMoonshineResult {
  transcriber: unknown;
  modelId: string;
  modelArchCode: number;
  totalBytes: number;
  verifiedFiles: string[];
}

const HEX64_RE = /^[0-9a-f]{64}$/;
const SAFE_FILENAME_RE = /^[a-zA-Z0-9._-]+$/;

async function defaultSha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = (globalThis as any)?.crypto?.subtle;
  if (!subtle || typeof subtle.digest !== "function") {
    throw new LocalModelError(
      "LOCAL_MODEL_LOAD_FAILED",
      "crypto.subtle.digest no disponible para verificar SHA-256",
    );
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await subtle.digest("SHA-256", copy.buffer);
  const view = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < view.length; i++) {
    hex += view[i].toString(16).padStart(2, "0");
  }
  return hex;
}

export function validateLocalMoonshineManifest(
  raw: unknown,
  requiredFiles: readonly string[] = TINY_STREAMING_REQUIRED_FILES,
): LocalMoonshineManifest {
  if (!raw || typeof raw !== "object") {
    throw new LocalModelError("LOCAL_MODEL_MANIFEST_INVALID", "Manifiesto ausente o no es objeto");
  }
  const m = raw as Record<string, unknown>;
  if (m.schemaVersion !== 1) {
    throw new LocalModelError("LOCAL_MODEL_MANIFEST_INVALID", "schemaVersion debe ser 1");
  }
  if (typeof m.modelId !== "string" || m.modelId.trim().length === 0) {
    throw new LocalModelError("LOCAL_MODEL_MANIFEST_INVALID", "modelId inválido");
  }
  if (m.modelArchCode !== MODEL_ARCH_TINY_STREAMING) {
    throw new LocalModelError(
      "LOCAL_MODEL_ARCH_UNSUPPORTED",
      "modelArchCode no soportado: " + String(m.modelArchCode),
    );
  }
  if (typeof m.language !== "string" || m.language.trim().length === 0) {
    throw new LocalModelError("LOCAL_MODEL_MANIFEST_INVALID", "language inválido");
  }
  if (typeof m.license !== "string" || m.license.trim().length === 0) {
    throw new LocalModelError("LOCAL_MODEL_MANIFEST_INVALID", "license inválida o ausente");
  }
  if (!Array.isArray(m.files) || m.files.length === 0) {
    throw new LocalModelError("LOCAL_MODEL_MANIFEST_INVALID", "files vacío o inválido");
  }

  const seen = new Set<string>();
  const validated: LocalMoonshineFileEntry[] = [];
  for (const item of m.files) {
    if (!item || typeof item !== "object") {
      throw new LocalModelError("LOCAL_MODEL_MANIFEST_INVALID", "Entrada de archivo inválida");
    }
    const f = item as Record<string, unknown>;
    if (typeof f.name !== "string" || !SAFE_FILENAME_RE.test(f.name) || f.name.includes("..")) {
      throw new LocalModelError("LOCAL_MODEL_MANIFEST_INVALID", "Nombre de archivo inválido: " + String(f.name));
    }
    if (seen.has(f.name)) {
      throw new LocalModelError("LOCAL_MODEL_MANIFEST_INVALID", "Archivo duplicado en manifiesto: " + f.name, f.name);
    }
    if (typeof f.bytes !== "number" || !Number.isInteger(f.bytes) || f.bytes <= 0) {
      throw new LocalModelError("LOCAL_MODEL_MANIFEST_INVALID", "Tamaño inválido para " + f.name, f.name);
    }
    const hash = typeof f.sha256 === "string" ? f.sha256.toLowerCase() : "";
    if (!HEX64_RE.test(hash)) {
      throw new LocalModelError("LOCAL_MODEL_MANIFEST_INVALID", "SHA-256 inválido para " + f.name, f.name);
    }
    seen.add(f.name);
    validated.push({ name: f.name, bytes: f.bytes, sha256: hash });
  }

  for (const req of requiredFiles) {
    if (!seen.has(req)) {
      throw new LocalModelError(
        "LOCAL_MODEL_MISSING_FILE",
        "Falta archivo obligatorio en manifiesto: " + req,
        req,
      );
    }
  }

  return {
    schemaVersion: 1,
    modelId: m.modelId,
    modelArch: typeof m.modelArch === "string" ? m.modelArch : "tiny_streaming",
    modelArchCode: MODEL_ARCH_TINY_STREAMING,
    language: m.language,
    license: m.license,
    files: validated,
  };
}

export async function loadLocalMoonshineTranscriber(
  opts: LoadLocalMoonshineOptions,
): Promise<LoadLocalMoonshineResult> {
  const manifest = validateLocalMoonshineManifest(opts.manifest, opts.requiredFiles);
  const hashFn = opts.sha256Hex ?? defaultSha256Hex;
  const fileMap = new Map<string, Uint8Array>();
  const verifiedFiles: string[] = [];
  let totalBytes = 0;

  for (const entry of manifest.files) {
    const data = await opts.reader.readBytes(entry.name);
    if (!(data instanceof Uint8Array) || data.byteLength === 0) {
      throw new LocalModelError(
        "LOCAL_MODEL_MISSING_FILE",
        "Archivo local no encontrado o vacío: " + entry.name,
        entry.name,
      );
    }
    if (data.byteLength !== entry.bytes) {
      throw new LocalModelError(
        "LOCAL_MODEL_SIZE_MISMATCH",
        `Tamaño incorrecto para ${entry.name}: esperado ${entry.bytes}, obtenido ${data.byteLength}`,
        entry.name,
      );
    }
    const gotHash = (await hashFn(data)).toLowerCase();
    if (gotHash !== entry.sha256) {
      throw new LocalModelError(
        "LOCAL_MODEL_HASH_MISMATCH",
        `SHA-256 no coincide para ${entry.name}: esperado ${entry.sha256}, obtenido ${gotHash}`,
        entry.name,
      );
    }
    fileMap.set(entry.name, data);
    verifiedFiles.push(entry.name);
    totalBytes += data.byteLength;
  }

  // Invoca estrictamente TranscriberFromFiles (files + modelArch), sin language/CDN.
  const transcriber = await opts.transcriberLoader.load({
    files: fileMap,
    modelArch: manifest.modelArchCode,
  });

  return {
    transcriber,
    modelId: manifest.modelId,
    modelArchCode: manifest.modelArchCode,
    totalBytes,
    verifiedFiles,
  };
}

// Lector estrictamente local para paquetes Chrome MV3: solo admite URLs
// chrome-extension:// (bloquea cualquier http/https/CDN por diseño).
export function createExtensionAssetReader(baseUrl: string): LocalAssetReader {
  if (typeof baseUrl !== "string" || !baseUrl.startsWith("chrome-extension://")) {
    throw new LocalModelError(
      "LOCAL_MODEL_LOAD_FAILED",
      "Solo se permiten recursos locales chrome-extension:// (recibido: " + String(baseUrl).slice(0, 64) + ")",
    );
  }
  const normalized = baseUrl.endsWith("/") ? baseUrl : baseUrl + "/";
  return {
    async readBytes(fileName: string): Promise<Uint8Array | null> {
      if (!SAFE_FILENAME_RE.test(fileName) || fileName.includes("..")) {
        throw new LocalModelError("LOCAL_MODEL_MANIFEST_INVALID", "Nombre de archivo inválido: " + fileName, fileName);
      }
      try {
        const resp = await fetch(normalized + fileName);
        if (!resp.ok) return null;
        return new Uint8Array(await resp.arrayBuffer());
      } catch {
        return null;
      }
    },
  };
}

export async function readLocalManifestJson(
  reader: LocalAssetReader,
  manifestFileName: string = "manifest.sha256.json",
): Promise<unknown> {
  const raw = await reader.readBytes(manifestFileName);
  if (!raw || raw.byteLength === 0) {
    throw new LocalModelError(
      "LOCAL_MODEL_MISSING_FILE",
      "Falta manifiesto local de pesos ASR (" + manifestFileName + "). Sin descarga automática (política offline).",
      manifestFileName,
    );
  }
  try {
    return JSON.parse(new TextDecoder("utf-8").decode(raw));
  } catch (e: any) {
    throw new LocalModelError(
      "LOCAL_MODEL_MANIFEST_INVALID",
      "Manifiesto local JSON inválido: " + String((e && e.message) || e),
      manifestFileName,
    );
  }
}
