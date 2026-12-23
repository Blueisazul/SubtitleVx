// Inspect official Mozilla Firefox Translations models registry & Bergamot WASM releases (read-only).
async function getJson(url) {
  const r = await fetch(url, { headers: { "User-Agent": "SubtitleVx-dev/1.0" } });
  return { status: r.status, data: r.ok ? await r.json() : null };
}
async function getText(url) {
  const r = await fetch(url, { headers: { "User-Agent": "SubtitleVx-dev/1.0" } });
  return { status: r.status, text: r.ok ? await r.text() : "" };
}

const reg = await getJson("https://raw.githubusercontent.com/mozilla/firefox-translations-models/main/registry.json");
console.log("REGISTRY_STATUS:", reg.status);
if (reg.data) {
  console.log("ENES:", JSON.stringify(reg.data.enes || reg.data["en-es"], null, 2));
}
const lic = await getText("https://raw.githubusercontent.com/mozilla/firefox-translations-models/main/LICENSE");
console.log("MODELS_LICENSE_STATUS:", lic.status, "HEAD:", lic.text.slice(0, 140).replace(/\s+/g, " "));

const rel = await getJson("https://api.github.com/repos/mozilla/translations/releases?per_page=5");
console.log("MOZILLA_TRANSLATIONS_RELEASES:", rel.status, (rel.data || []).map((x) => ({ tag: x.tag_name, assets: (x.assets || []).map((a) => a.name).slice(0, 8) })));

const bgRel = await getJson("https://api.github.com/repos/browsermt/bergamot-translator/releases?per_page=5");
console.log("BERGAMOT_RELEASES:", bgRel.status, (bgRel.data || []).map((x) => ({ tag: x.tag_name, assets: (x.assets || []).map((a) => a.name).slice(0, 8) })));
