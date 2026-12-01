// CONFIRMAR_CITAS-043 (bloque C): identidad Citafirme, solo visual. Comprobaciones sin red.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const read = file => readFile(new URL(file, root), "utf8");
const html = await read("index.html");
const manifest = JSON.parse(await read("manifest.webmanifest"));
const styles = (await Promise.all(["app.css", "agenda.css", "admin-directory.css", "tool-categories.css"].map(read))).join("\n");

test("043 C: nombre Citafirme en título, cabecera, error de arranque, manifiesto y aviso", async () => {
  assert.match(html, /<title>Citafirme · Acceso de equipo<\/title>/);
  assert.match(html, /<h1>Citafirme<span id="runningBuild"/);
  assert.match(html, /No se pudo cargar o inicializar Citafirme\./);
  assert.match(html, /<meta name="apple-mobile-web-app-title" content="Citafirme">/);
  assert.equal(manifest.name, "Citafirme");
  assert.equal(manifest.short_name, "Citafirme");
  assert.match(await read("push-sw.js"), /showNotification\("Citafirme"/);
  // Lo técnico no cambia: misma dirección de la app instalada.
  assert.equal(manifest.start_url, "/Confirmar-cita-v2/");
  assert.equal(manifest.scope, "/Confirmar-cita-v2/");
  assert.match(html, />Citafirme<\/button>[\s\S]*>Wifi Connect<\/button>/);
  assert.match(html, /AGENDA PERSONAL<\/p><h2>Citafirme<\/h2>/);
  assert.doesNotMatch(html, /Confirmar Citas|Verisure/i);
  assert.match(await read("issues-ui.mjs"), /\["cc", "Nuevo reporte de Citafirme"\]/);
});

test("043 C: lo que va al cliente y el texto del push del servidor no cambian", async () => {
  const app = await read("app.js");
  for (const kept of ['DEFAULT_CANCEL_TO = "toa.alianzas@verisure.es"', "técnico de la alarma de Verisure* para hacer la instalación",
    "técnico de la alarma de Verisure* para hacer el mantenimiento", 'storageKey: "confirmar-citas-v2-auth-session"']) {
    assert.ok(app.includes(kept), kept);
  }
  // La función `notify-new-report` envía este texto y el service worker lo compara: cambia con ella, aparte.
  const worker = await read("push-sw.js");
  assert.match(worker, /"Nuevo reporte de Confirmar Citas"/);
  assert.match(await read("supabase/functions/notify-new-report/core.mjs"), /Nuevo reporte de Confirmar Citas/);
});

async function pngSize(file) {
  const data = await readFile(new URL(file, root));
  assert.equal(data.subarray(1, 4).toString(), "PNG", file);
  return [data.readUInt32BE(16), data.readUInt32BE(20)];
}

test("043 C: iconos válidos desde los SVG (favicon, 192/512, maskable, apple-touch y cabecera)", async () => {
  assert.deepEqual(manifest.icons.map(icon => icon.purpose + " " + icon.sizes),
    ["any 192x192", "any 512x512", "maskable 192x192", "maskable 512x512"]);
  for (const icon of manifest.icons) {
    const file = icon.src.replace("/Confirmar-cita-v2/", "");
    assert.match(file, /^icons\/citafirme-/);
    assert.deepEqual(await pngSize(file), icon.sizes.split("x").map(Number));
  }
  assert.deepEqual(await pngSize("icons/citafirme-apple-touch.png"), [180, 180]);
  assert.match(html, /rel="icon" type="image\/svg\+xml" href="\.\/icons\/citafirme-icono\.svg\?v=/);
  assert.match(html, /rel="apple-touch-icon" href="\.\/icons\/citafirme-apple-touch\.png\?v=/);
  assert.match(html, /<img class="brand-logo" src="\.\/icons\/citafirme-marca-sobre-oscuro\.svg\?v=[a-z0-9]+" alt="Citafirme" width="210" height="74">/);
  for (const file of ["icons/citafirme-icono.svg", "icons/citafirme-marca-sobre-oscuro.svg"]) {
    assert.match(await read(file), /<svg[^>]+aria-label="Citafirme"/);
  }
});

test("043 C: sin restos de la identidad anterior en los elementos de marca", async () => {
  for (const [name, source] of [["index.html", html], ["manifest", JSON.stringify(manifest)], ["css", styles],
    ["push-sw.js", await read("push-sw.js")]]) {
    assert.doesNotMatch(source, /verisure|#e30613|#e30613..|#f0002f|#d90012|#ab001c|--red|icon-192\.png/i, name);
  }
  assert.equal(manifest.theme_color, "#0e5e6f");
  assert.match(html, /<meta name="theme-color" content="#0e5e6f">/);
  assert.match(styles, /--brand:#0e5e6f/);
});

test("043 C: los colores de estado no cambian", () => {
  for (const rule of [".state-badge{border-radius:999px;padding:5px 9px;font-size:11px;font-weight:800;background:#fff4ce;color:#6e5300}",
    ".state-badge.confirmed{background:#e3f5e9;color:#17653b}", ".state-badge.cancelled{background:#ffe5e5;color:#8e1920}",
    ".dashboard-stat.confirmed{background:#e3f5e9;color:#17653b}", ".dashboard-stat.cancelled{background:#ffe5e5;color:#8e1920}",
    ".notice.error{border-color:#f0b5b9;background:#fff5f5;color:#8b1019}", ".account-status.disabled{color:#a10c15!important}"]) {
    assert.ok(styles.includes(rule), rule);
  }
});

const luminance = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
  .map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  .reduce((total, v, i) => total + v * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };

test("043 C: contraste de al menos 4,5:1 en los colores de marca usados con texto", () => {
  for (const [text, background] of [["#ffffff", "#0e5e6f"], ["#ffffff", "#13758a"], ["#0e5e6f", "#ffffff"],
    ["#0e5e6f", "#e8f3f5"], ["#0e5e6f", "#f4f5f7"], ["#1f2430", "#f2a900"], ["#1f2430", "#ffffff"]]) {
    assert.ok(contrast(text, background) >= 4.5, `${text} sobre ${background}: ${contrast(text, background).toFixed(2)}`);
  }
});
