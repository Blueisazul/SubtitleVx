// SubtitleVx — test de regresion del verificador dist/ (sin dependencias).
// Prueba que verify-dist.mjs acepta un artefacto valido y rechaza manifiestos
// invalidos, runtime incompleto y fugas del laboratorio. Fixtures en tempdir.
// Uso: node scripts/verify-dist-test.mjs (exit != 0 si falla).
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRIPT = join(ROOT, "scripts", "verify-dist.mjs");

const REQUIRED = [
  "service-worker.js",
  "popup.js",
  "popup.html",
  "popup.css",
  "prepare.js",
  "prepare.html",
  "prepare.css",
  "moonshine-e2e-offscreen.js",
  "moonshine-e2e-offscreen.html",
  join("audio", "pcm-worklet.js"),
  join("audio", "pcm16.js"),
  join("audio", "pcm-decode.js"),
  join("shared", "messages.js"),
  join("shared", "translation-ux.js"),
  join("shared", "translation-recheck.js"),
  join("shared", "translation-scheduler.js"),
  join("translation", "chrome-translator-engine.js"),
  join("surface", "surface-content.js"),
];

const GOOD_MANIFEST = {
  manifest_version: 3,
  name: "SubtitleVx",
  version: "1.0.0",
  action: { default_popup: "popup.html" },
  background: { service_worker: "service-worker.js" },
  permissions: ["tabCapture", "offscreen", "activeTab", "scripting"],
  content_security_policy: {
    extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none';",
  },
};

let t = 0;
const check = (cond, msg) => { t++; assert.ok(cond, msg); console.log("ok " + t + " - " + msg); };

function makeDist(root, manifest, extra) {
  const dist = join(root, "dist");
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(dist, "manifest.json"), JSON.stringify(manifest, null, 2));
  for (const f of REQUIRED) {
    mkdirSync(join(dist, dirname(f)), { recursive: true });
    writeFileSync(join(dist, f), "// first-party runtime, sin fugas\n");
  }
  if (extra) extra(dist);
  return dist;
}

function run(dist, args = []) {
  return spawnSync(process.execPath, [SCRIPT, dist, ...args], { encoding: "utf8" });
}

const base = mkdtempSync(join(tmpdir(), "verify-dist-test-"));
try {
  // 1. Artefacto valido -> exit 0.
  {
    const dist = makeDist(join(base, "ok"), GOOD_MANIFEST);
    const r = run(dist);
    check(r.status === 0, "artefacto valido -> exit 0");
  }

  // 2. Version no numerica -> exit != 0.
  {
    const dist = makeDist(join(base, "badver"), { ...GOOD_MANIFEST, version: "1.0.0-candidate" });
    const r = run(dist);
    check(r.status !== 0, "version no numerica -> rechazada");
  }

  // 3. manifest no MV3 -> exit != 0.
  {
    const dist = makeDist(join(base, "notmv3"), { ...GOOD_MANIFEST, manifest_version: 2 });
    const r = run(dist);
    check(r.status !== 0, "manifest v2 -> rechazado");
  }

  // 4. Falta un permiso requerido -> exit != 0.
  {
    const dist = makeDist(join(base, "noperm"), { ...GOOD_MANIFEST, permissions: ["tabCapture", "offscreen"] });
    const r = run(dist);
    check(r.status !== 0, "permiso requerido ausente -> rechazado");
  }

  // 5. Falta un fichero de runtime -> exit != 0.
  {
    const dist = makeDist(join(base, "nofile"), GOOD_MANIFEST, (d) => {
      rmSync(join(d, "surface", "surface-content.js"));
    });
    const r = run(dist);
    check(r.status !== 0, "runtime incompleto -> rechazado");
  }

  // 6. Fuga first-party (forensics/) -> exit != 0.
  {
    const dist = makeDist(join(base, "leakfx"), GOOD_MANIFEST, (d) => {
      writeFileSync(join(d, "popup.js"), "// testeado en forensics/harness-pcm.mjs\n");
    });
    const r = run(dist);
    check(r.status !== 0, "referencia forensics/ -> rechazada");
  }

  // 7. Nombre del laboratorio en cualquier fichero -> exit != 0.
  {
    const dist = makeDist(join(base, "leaklab"), GOOD_MANIFEST, (d) => {
      writeFileSync(join(d, "service-worker.js"), "// origen: C:\\SubtitleFull\\SubtitleVxLab\n");
    });
    const r = run(dist);
    check(r.status !== 0, "nombre del laboratorio -> rechazado");
  }

  // 8. Dist inexistente -> exit 2.
  {
    const r = run(join(base, "noexiste"));
    check(r.status === 2, "dist inexistente -> exit 2");
  }

  // 9. Falta la dependencia de runtime shared/messages.js -> exit != 0.
  {
    const dist = makeDist(join(base, "nomsg"), GOOD_MANIFEST, (d) => {
      rmSync(join(d, "shared", "messages.js"));
    });
    const r = run(dist);
    check(r.status !== 0, "falta shared/messages.js (dependencia del scheduler) -> rechazado");
  }

  // 10. Sintaxis de módulo ES en un script clásico -> exit != 0.
  {
    const dist = makeDist(join(base, "modsw"), GOOD_MANIFEST, (d) => {
      writeFileSync(join(d, "service-worker.js"), "export default 1;\n");
    });
    const r = run(dist);
    check(r.status !== 0, "import/export en el service worker clásico -> rechazado");
  }

  // 11. Vendor web de laboratorio (onnxruntime) presente -> exit != 0.
  {
    const dist = makeDist(join(base, "labort"), GOOD_MANIFEST, (d) => {
      mkdirSync(join(d, "vendor", "ort"), { recursive: true });
      writeFileSync(join(d, "vendor", "ort", "ort.bundle.min.js"), "// onnxruntime-web\n");
    });
    const r = run(dist);
    check(r.status !== 0, "vendor/ort de laboratorio presente -> rechazado");
  }

  // 12. transformers de laboratorio presente -> exit != 0.
  {
    const dist = makeDist(join(base, "labtr"), GOOD_MANIFEST, (d) => {
      mkdirSync(join(d, "vendor", "transformers"), { recursive: true });
      writeFileSync(join(d, "vendor", "transformers", "transformers.web.min.js"), "// transformers\n");
    });
    const r = run(dist);
    check(r.status !== 0, "vendor/transformers de laboratorio presente -> rechazado");
  }

  // 13. vendor/moonshine (runtime real) con NOTICE + aviso ORT permitido -> exit 0.
  {
    const dist = makeDist(join(base, "moonshine"), GOOD_MANIFEST, (d) => {
      mkdirSync(join(d, "vendor", "moonshine"), { recursive: true });
      writeFileSync(join(d, "vendor", "moonshine", "index.js"), "// moonshine binding\n");
      writeFileSync(join(d, "vendor", "moonshine", "NOTICE"), "MIT — Useful Sensors, Inc.\nONNX Runtime embebido (MIT).\n");
      writeFileSync(join(d, "vendor", "moonshine", "ONNX-RUNTIME-LICENSE.txt"), "MIT License\nCopyright (c) Microsoft Corporation\n");
      writeFileSync(join(d, "vendor", "moonshine", "MOONSHINE-LICENSE.txt"), "MIT License\nPermission is hereby granted, free of charge.\nTHE SOFTWARE IS PROVIDED \"AS IS\".\n");
    });
    const r = run(dist);
    check(r.status === 0, "vendor/moonshine (runtime) con NOTICE + aviso ORT -> exit 0");
  }

  // 14. vendor/moonshine sin NOTICE (atribución MIT) -> exit != 0.
  {
    const dist = makeDist(join(base, "noattr"), GOOD_MANIFEST, (d) => {
      mkdirSync(join(d, "vendor", "moonshine"), { recursive: true });
      writeFileSync(join(d, "vendor", "moonshine", "index.js"), "// moonshine binding\n");
    });
    const r = run(dist);
    check(r.status !== 0, "vendor/moonshine sin NOTICE de atribución -> rechazado");
  }

  // 15. NOTICE que omite ONNX Runtime (dependencia embebida) -> exit != 0.
  {
    const dist = makeDist(join(base, "noort"), GOOD_MANIFEST, (d) => {
      mkdirSync(join(d, "vendor", "moonshine"), { recursive: true });
      writeFileSync(join(d, "vendor", "moonshine", "index.js"), "// moonshine binding\n");
      writeFileSync(join(d, "vendor", "moonshine", "NOTICE"), "MIT — Useful Sensors, Inc.\n");
    });
    const r = run(dist);
    check(r.status !== 0, "NOTICE sin mención a ONNX Runtime -> rechazado");
  }

  // 16. Artefacto de PRODUCTO con host_permissions de laboratorio -> exit != 0.
  {
    const dist = makeDist(join(base, "prodhost"), { ...GOOD_MANIFEST, host_permissions: ["http://127.0.0.1/*"] });
    const r = run(dist);
    check(r.status !== 0, "producto con host_permissions 127.0.0.1 -> rechazado");
  }

  // 17. Modo LAB sin host_permissions de laboratorio -> exit != 0.
  {
    const dist = makeDist(join(base, "labnohost"), GOOD_MANIFEST);
    const r = run(dist, ["--lab"]);
    check(r.status !== 0, "modo lab sin host_permissions de laboratorio -> rechazado");
  }

  // 18. Modo LAB con host_permissions de laboratorio -> exit 0.
  {
    const dist = makeDist(join(base, "labhost"), { ...GOOD_MANIFEST, host_permissions: ["http://127.0.0.1/*"] });
    const r = run(dist, ["--lab"]);
    check(r.status === 0, "modo lab con host_permissions 127.0.0.1 -> exit 0");
  }

  // 19. vendor/moonshine con NOTICE (menciona ORT) pero SIN aviso ORT -> exit != 0.
  {
    const dist = makeDist(join(base, "noortlic"), GOOD_MANIFEST, (d) => {
      mkdirSync(join(d, "vendor", "moonshine"), { recursive: true });
      writeFileSync(join(d, "vendor", "moonshine", "index.js"), "// moonshine binding\n");
      writeFileSync(join(d, "vendor", "moonshine", "NOTICE"), "MIT — Useful Sensors, Inc.\nONNX Runtime embebido (MIT).\n");
    });
    const r = run(dist);
    check(r.status !== 0, "falta ONNX-RUNTIME-LICENSE.txt -> rechazado");
  }

  // 20. vendor/moonshine con una declaración TS (.d.ts) -> exit != 0.
  {
    const dist = makeDist(join(base, "vendordts"), GOOD_MANIFEST, (d) => {
      mkdirSync(join(d, "vendor", "moonshine"), { recursive: true });
      writeFileSync(join(d, "vendor", "moonshine", "index.js"), "// moonshine binding\n");
      writeFileSync(join(d, "vendor", "moonshine", "NOTICE"), "MIT — Useful Sensors, Inc.\nONNX Runtime embebido (MIT).\n");
      writeFileSync(join(d, "vendor", "moonshine", "ONNX-RUNTIME-LICENSE.txt"), "MIT License\n");
      writeFileSync(join(d, "vendor", "moonshine", "index.d.ts"), "export declare const x: number;\n");
    });
    const r = run(dist);
    check(r.status !== 0, "vendor/moonshine con .d.ts -> rechazado");
  }

  // 21. vendor/moonshine con un source map (.js.map) -> exit != 0.
  {
    const dist = makeDist(join(base, "vendormap"), GOOD_MANIFEST, (d) => {
      mkdirSync(join(d, "vendor", "moonshine"), { recursive: true });
      writeFileSync(join(d, "vendor", "moonshine", "index.js"), "// moonshine binding\n//# sourceMappingURL=index.js.map\n");
      writeFileSync(join(d, "vendor", "moonshine", "NOTICE"), "MIT — Useful Sensors, Inc.\nONNX Runtime embebido (MIT).\n");
      writeFileSync(join(d, "vendor", "moonshine", "ONNX-RUNTIME-LICENSE.txt"), "MIT License\n");
      writeFileSync(join(d, "vendor", "moonshine", "index.js.map"), "{}\n");
    });
    const r = run(dist);
    check(r.status !== 0, "vendor/moonshine con .js.map -> rechazado");
  }

  // 22. Producto con un host permission NO local -> exit != 0 (Iter18).
  {
    const dist = makeDist(join(base, "prodremotehost"), {
      ...GOOD_MANIFEST, host_permissions: ["https://example.com/*"],
    });
    const r = run(dist);
    check(r.status !== 0, "producto con host_permissions remoto -> rechazado");
  }

  // 23. Producto con optional_host_permissions -> exit != 0 (Iter18).
  {
    const dist = makeDist(join(base, "prodoptionalhost"), {
      ...GOOD_MANIFEST, optional_host_permissions: ["https://example.com/*"],
    });
    const r = run(dist);
    check(r.status !== 0, "producto con optional_host_permissions -> rechazado");
  }

  // 24. Endpoint local con esquema en código propio -> exit != 0 (Iter18).
  {
    const dist = makeDist(join(base, "localendpoint"), GOOD_MANIFEST, (d) => {
      writeFileSync(join(d, "popup.js"), "// Lab: http://127.0.0.1:8127/en-30s.mp3\n");
    });
    const r = run(dist);
    check(r.status !== 0, "endpoint 127.0.0.1 con esquema en código propio -> rechazado");
  }

  // 25. Mención de 127.0.0.1 sin URL -> permitida (no es una fuga).
  {
    const dist = makeDist(join(base, "bareloopback"), GOOD_MANIFEST, (d) => {
      writeFileSync(join(d, "service-worker.js"), "// sin permisos: 127.0.0.1 y <all_urls> fallan igual\n");
    });
    const r = run(dist);
    check(r.status === 0, "mención de 127.0.0.1 sin URL -> exit 0");
  }

  // 26. Página *-test en dist -> exit != 0 (Iter18).
  {
    const dist = makeDist(join(base, "testpage"), GOOD_MANIFEST, (d) => {
      writeFileSync(join(d, "moonshine-e2e-test.html"), "<!doctype html>\n");
    });
    const r = run(dist);
    check(r.status !== 0, "página *-test en dist -> rechazada");
  }

  // 27. Modo lab con un host permission ajeno -> exit != 0 (Iter18).
  {
    const dist = makeDist(join(base, "labextrahost"), {
      ...GOOD_MANIFEST,
      host_permissions: ["http://127.0.0.1/*", "https://example.com/*"],
    });
    const r = run(dist, ["--lab"]);
    check(r.status !== 0, "modo lab con host permission ajeno -> rechazado");
  }

  // 28. Artefacto de desarrollo (source map) en dist -> exit != 0 (Iter19).
  {
    const dist = makeDist(join(base, "devartifact"), GOOD_MANIFEST, (d) => {
      writeFileSync(join(d, "popup.js.map"), "{}\n");
    });
    const r = run(dist);
    check(r.status !== 0, "source map en dist -> rechazado");
  }

  // 29. package.json de desarrollo en dist -> exit != 0 (Iter19).
  {
    const dist = makeDist(join(base, "devpackage"), GOOD_MANIFEST, (d) => {
      writeFileSync(join(d, "package.json"), "{}\n");
    });
    const r = run(dist);
    check(r.status !== 0, "package.json en dist -> rechazado");
  }

  // 30. Falta popup.css referenciado por popup.html -> exit != 0.
  {
    const dist = makeDist(join(base, "nocss"), GOOD_MANIFEST, (d) => {
      rmSync(join(d, "popup.css"));
    });
    const r = run(dist);
    check(r.status !== 0, "falta popup.css -> rechazado");
  }

  // 31. Falta el HTML offscreen usado por createDocument -> exit != 0.
  {
    const dist = makeDist(join(base, "nooffscreenhtml"), GOOD_MANIFEST, (d) => {
      rmSync(join(d, "moonshine-e2e-offscreen.html"));
    });
    const r = run(dist);
    check(r.status !== 0, "falta moonshine-e2e-offscreen.html -> rechazado");
  }

  // 32. Falta pcm16.js cargado como script clásico -> exit != 0.
  {
    const dist = makeDist(join(base, "nopcm16"), GOOD_MANIFEST, (d) => {
      rmSync(join(d, "audio", "pcm16.js"));
    });
    const r = run(dist);
    check(r.status !== 0, "falta audio/pcm16.js -> rechazado");
  }

  // 33. Vendor Moonshine sin el texto completo de permiso MIT -> exit != 0.
  {
    const dist = makeDist(join(base, "nomit"), GOOD_MANIFEST, (d) => {
      mkdirSync(join(d, "vendor", "moonshine"), { recursive: true });
      writeFileSync(join(d, "vendor", "moonshine", "index.js"), "// moonshine binding\n");
      writeFileSync(join(d, "vendor", "moonshine", "NOTICE"), "MIT - Useful Sensors, Inc.\nONNX Runtime embebido (MIT).\n");
      writeFileSync(join(d, "vendor", "moonshine", "ONNX-RUNTIME-LICENSE.txt"), "MIT License\n");
    });
    const r = run(dist);
    check(r.status !== 0, "vendor/moonshine sin MOONSHINE-LICENSE.txt -> rechazado");
  }

  // 34. CSP con unsafe-eval -> exit != 0.
  {
    const dist = makeDist(join(base, "unsafeeval"), {
      ...GOOD_MANIFEST,
      content_security_policy: {
        extension_pages: "script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'; object-src 'none';",
      },
    });
    const r = run(dist);
    check(r.status !== 0, "CSP con unsafe-eval -> rechazada");
  }
} finally {
  rmSync(base, { recursive: true, force: true });
}

console.log("# verify-dist-test OK (" + t + " checks)");
