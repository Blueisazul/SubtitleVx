# Guía de Instalación y Uso — SubtitleVx (Local-First / Offline)

**Versión:** `1.0.0` (Chrome Manifest V3)  
**Modo de operación:** 100% local y offline (sin servidores externos, sin APIs de pago, sin CDN, sin Chrome Translator API).

---

## 1. Requisitos del sistema

- **Navegador:** Google Chrome o Chromium compatible con Manifest V3 y WebAssembly SIMD.
- **Memoria RAM recomendada:** al menos **4 GB de RAM libre** durante sesiones activas (ASR + MT locales).
- **Conexión a Internet:** **No requerida** tras construir el paquete `dist/`.

---

## 2. Construcción y verificación del paquete (`dist/`)

Desde el directorio `SubtitleVx-dev`:

```powershell
# 1. Comprobar TypeScript
npm run check

# 2. Compilar extensión y empaquetar modelos verificados por SHA-256
npm run build

# 3. Verificar integridad del artefacto dist/ (MV3, permisos mínimos, sin fugas)
npm run verify

# 4. Ejecutar las 19 suites de pruebas (656 checks)
npm test
```

El artefacto listo para cargar en Chrome se genera en `SubtitleVx-dev\dist\`.

---

## 3. Instalación en Chrome (Load unpacked)

1. Abre Chrome y navega a `chrome://extensions`.
2. Activa el **Modo de desarrollador** (esquina superior derecha).
3. Pulsa **Cargar descomprimida** (*Load unpacked*).
4. Selecciona la carpeta:
   `C:\Users\sant1\Downloads\bk\SubtitleVx\SubtitleVx-dev\dist`
5. Verifica que **SubtitleVx v1.0.0** aparece habilitada sin errores.

---

## 4. Uso diario (captura de pestaña y subtítulos EN → ES)

1. Abre la pestaña con el audio/video en inglés que deseas subtitular (p. ej. una clase, video o audio local).
2. Haz clic en el icono de **SubtitleVx** en la barra de herramientas de Chrome (este gesto concede el permiso temporal `activeTab` solo sobre esa pestaña).
3. En el popup, pulsa **START**:
   - El audio de la pestaña se captura mediante `tabCapture`, se remuestrea deterministamente a **16 kHz** si es necesario y se transcribe localmente con **Moonshine TinyStreaming EN** (MIT).
   - Los segmentos se estabilizan (`SubtitleStabilizer`) y se traducen localmente de inglés a español en un Dedicated Worker con **Bergamot v0.4.5 + Mozilla Firefox Translations EN→ES v2.1** (MPL-2.0).
   - Los subtítulos traducidos aparecen en tiempo real en el **overlay Shadow DOM** de la pestaña y en el popup.
4. Pulsa **STOP** para detener la captura, cerrar el Offscreen Document, desmontar el overlay y liberar la memoria inmediatamente.

---

## 5. Seguridad, privacidad y permisos

- **Permisos declarados (`manifest.json`):** únicamente `tabCapture`, `offscreen`, `activeTab` y `scripting`. Sin `host_permissions` permanentes.
- **CSP estricta:** `script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none';`.
- **Privacidad:** ningún audio ni texto sale del dispositivo. Los modelos ASR y MT viven empaquetados localmente en `dist/vendor/` con verificación SHA-256 y licencias MIT / MPL-2.0 incluidas.
