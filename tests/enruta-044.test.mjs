// CONFIRMAR_CITAS-044: nombre y logo EnRuta, créditos de desarrollador y arranque sin Wifi Connect. Sin red, datos ficticios.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const read = file => readFile(new URL(file, root), "utf8");
const html = await read("index.html");
const app = await read("app.js");
const manifest = JSON.parse(await read("manifest.webmanifest"));

test("044 bloque 1: EnRuta en todos los textos visibles y ningún «Citafirme» visible", async () => {
  assert.match(html, /<title>EnRuta · Acceso de equipo<\/title>/);
  assert.match(html, /<h1>EnRuta<span id="runningBuild"/);
  assert.match(html, /No se pudo cargar o inicializar EnRuta\./);
  assert.match(html, /<meta name="apple-mobile-web-app-title" content="EnRuta">/);
  assert.match(html, />EnRuta<\/button>[\s\S]*>Wifi Connect<\/button>/);
  assert.match(html, /AGENDA PERSONAL<\/p><h2>EnRuta<\/h2>/);
  assert.equal(manifest.name, "EnRuta");
  assert.equal(manifest.short_name, "EnRuta");
  assert.match(await read("issues-ui.mjs"), /\["cc", "Nuevo reporte de EnRuta"\]/);
  assert.match(await read("push-sw.js"), /showNotification\("EnRuta"/);
  for (const [name, source] of [["index.html", html], ["manifest", JSON.stringify(manifest)], ["app.js", app],
    ["issues-ui.mjs", await read("issues-ui.mjs")], ["push-sw.js", await read("push-sw.js")]]) {
    assert.doesNotMatch(source, /citafirme/i, name);
  }
});

test("044 bloque 1: lo que no cambia (color de tema, ruta de la app, texto del aviso push del servidor y lo que ve el cliente)", async () => {
  assert.equal(manifest.theme_color, "#0e5e6f");
  assert.equal(manifest.background_color, "#0e5e6f");
  assert.equal(manifest.start_url, "/Confirmar-cita-v2/");
  assert.equal(manifest.scope, "/Confirmar-cita-v2/");
  assert.match(html, /<meta name="theme-color" content="#0e5e6f">/);
  assert.match(await read("push-sw.js"), /"Nuevo reporte de Confirmar Citas"/);
  for (const kept of ["técnico de la alarma de Verisure* para hacer la instalación", "técnico de la alarma de Verisure* para hacer el mantenimiento"]) {
    assert.ok(app.includes(kept), kept);
  }
});

async function pngSize(file) {
  const data = await readFile(new URL(file, root));
  assert.equal(data.subarray(1, 4).toString(), "PNG", file);
  return [data.readUInt32BE(16), data.readUInt32BE(20)];
}

test("044 bloque 1: iconos enruta-* existentes y de los tamaños correctos; los antiguos siguen en disco", async () => {
  assert.deepEqual(manifest.icons.map(icon => icon.purpose + " " + icon.sizes), ["any 192x192", "any 512x512", "maskable 512x512"]);
  for (const icon of manifest.icons) {
    const file = icon.src.replace("/Confirmar-cita-v2/", "");
    assert.match(file, /^icons\/enruta-/);
    assert.deepEqual(await pngSize(file), icon.sizes.split("x").map(Number));
  }
  assert.deepEqual(await pngSize("icons/enruta-apple-touch-180.png"), [180, 180]);
  assert.match(html, /rel="icon" type="image\/svg\+xml" href="\.\/icons\/icono-enruta\.svg\?v=/);
  assert.match(html, /rel="apple-touch-icon" href="\.\/icons\/enruta-apple-touch-180\.png\?v=/);
  assert.match(html, /<img class="brand-logo" src="\.\/icons\/marca-enruta\.svg\?v=[a-z0-9]+" alt="EnRuta" width="210" height="74">/);
  assert.match(await read("push-sw.js"), /icon: "\.\/icons\/enruta-192\.png"/);
  for (const file of ["icons/icono-enruta.svg", "icons/marca-enruta.svg", "icons/icono-enruta-maskable.svg"]) assert.match(await read(file), /<svg /);
  for (const old of ["icons/citafirme-192.png", "icons/citafirme-512.png", "icons/citafirme-icono.svg"]) await read(old);
});

test("044 bloque 2: créditos en el pie de la pantalla de acceso, una sola línea y sin otros datos", () => {
  const login = html.slice(html.indexOf('<section id="authPanel"'), html.indexOf("</section>", html.indexOf('<section id="authPanel"')));
  assert.match(login, /<p class="fine dev-credit">Desarrollador: Fabián Rodríguez Martínez<\/p>/);
  assert.equal((html.match(/Desarrollador:/g) || []).length, 1);
  assert.ok(login.indexOf("dev-credit") > login.indexOf("login-help"), "va al final, tras la ayuda de acceso");
  assert.doesNotMatch(html, /Rodríguez Martínez[^<]*[@\d]/);
});

// Bloque 3: se ejecuta la función real de app.js con sus dependencias simuladas.
function restoreToolSelectionFor(saved) {
  const start = app.indexOf("function restoreToolSelection()");
  const end = app.indexOf("\nfunction ", start + 10);
  const source = app.slice(start, end);
  const calls = [];
  const storage = { getItem: () => saved, setItem() {}, removeItem() {} };
  const run = new Function("selectTool", "localStorage", "toolStorageKey", "activeUser", `${source}; return restoreToolSelection;`)(
    (tool, options) => { calls.push([tool, options]); }, storage, id => `cc-v2-tool-${id}`, { id: "usuario-ficticio" });
  run();
  return calls;
}

test("044 bloque 3: con «wifi» guardado, al arrancar se abre «confirmar» y no se carga Wifi Connect", () => {
  assert.deepEqual(restoreToolSelectionFor("wifi"), [["confirmar", { push: false }]]);
  assert.deepEqual(restoreToolSelectionFor("confirmar"), [["confirmar", { push: false }]]);
  assert.deepEqual(restoreToolSelectionFor(null), [["confirmar", { push: false }]]);
});

test("044 bloque 3: Wifi Connect solo se importa al tocar su pestaña o al volver atrás a ella; lo demás sigue igual", () => {
  const imports = app.match(/import\("\.\/wifi-connect\/entry\.mjs[^)]*\)/g) || [];
  assert.equal(imports.length, 1);
  assert.ok(!/^import .*wifi-connect/m.test(app), "sin import estático de wifi-connect");
  assert.match(app, /\$\("wifiToolTab"\)\.addEventListener\("click", \(\) => \{ void selectTool\("wifi"\); \}\);/);
  assert.match(app, /\$\("confirmarToolTab"\)\.addEventListener\("click", \(\) => \{ void selectTool\("confirmar"\); \}\);/);
  // 059: la tercera pestaña «Etiqueta QR» se suma sin cambiar el comportamiento de las otras dos.
  assert.match(app, /void selectTool\(\["wifi", "label"\]\.includes\(event\.state\?\.ccTool\) \? event\.state\.ccTool : "confirmar", \{ push: false \}\);/);
  assert.match(app, /const toolScroll = \{ confirmar: 0, wifi: 0, label: 0 \};/);
  assert.match(app, /localStorage\.setItem\(toolStorageKey\(activeUser\.id\), tool\)/);
  assert.match(app, /localStorage\.removeItem\(toolStorageKey\(userId\)\)/);
});
