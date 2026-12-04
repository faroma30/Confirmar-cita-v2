// CONFIRMAR_CITAS-046/049: «TOA · Texto» y «TOA · Script» (Confirmar) solo para la lista de técnicos permitidos; formatos
// enruta-ruta-v2 (con nombre y teléfono del cliente), enruta-ruta-v1 y citafirme-ruta-v1 (sin ellos); texto inválido rechazado;
// nunca DNI ni texto libre; enlace #toa=; Mis rutas sin «Pegar ruta de TOA». Datos 100 % ficticios.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { decodeToaFragment, parseToaRoute, TOA_PASTE_ALLOWED_CODES, toaPasteAllowed, toaSummary } from "../toa-import.mjs";
import { agendaFromActivities, parseOracleInstallations } from "../agenda-parser.mjs";

const ruta = (formato = "enruta-ruta-v1") => JSON.stringify({
  format: formato, date: "2026-12-03",
  activities: [
    { start: "08:30", end: "09:30", type: "Instalación", maintenance: "MT-0001", postalCode: "00001", locality: "Villaficticia", address: "Calle Uno 10", name: "Nombre Inventado", phone: "600000000" },
    { start: "10:00", end: "10:30", type: "Desplazamiento Alianzas", address: "", postalCode: "", locality: "" },
    { start: "11:00", end: "12:00", type: "Instalación", postalCode: "00001", locality: "Villaficticia", address: "Calle Dos 20" },
    { start: "14:00", end: "15:00", type: "Comida" },
  ],
});

test("la lista de permitidos está en un único sitio y solo contiene Q04780", () => {
  assert.deepEqual([...TOA_PASTE_ALLOWED_CODES], ["Q04780"]);
  for (const ok of ["Q04780", "q04780", " Q-04780 ", "Q 04780"]) assert.equal(toaPasteAllowed(ok), true, ok);
  for (const no of ["", "Q04781", "Q047800", "admin", "master", null, undefined, 4780, "Q0478"]) assert.equal(toaPasteAllowed(no), false, String(no));
  // Ningún otro archivo repite la lista.
  for (const file of ["app.js", "my-routes-ui.mjs", "admin-locations-ui.mjs", "my-routes.mjs", "index.html"]) {
    assert.doesNotMatch(fs.readFileSync(new URL("../" + file, import.meta.url), "utf8"), /Q04780/, file);
  }
});

test("acepta enruta-ruta-v1 y citafirme-ruta-v1 y conserva solo los campos permitidos", () => {
  for (const formato of ["enruta-ruta-v1", "citafirme-ruta-v1"]) {  // v1: sin nombre ni teléfono
    const route = parseToaRoute(ruta(formato));
    assert.equal(route.date, "2026-12-03");
    assert.equal(route.rows.length, 4);
    assert.deepEqual(route.rows[0], { type: "Instalación", time: "08:30", end_time: "09:30", customer_name: "", phone: "", full_address: "Calle Uno 10", postal_code: "00001", population: "Villaficticia" });
    assert.deepEqual(route.rows[1], { type: "Desplazamiento Alianzas", time: "10:00", end_time: "10:30", customer_name: "", phone: "", full_address: "", postal_code: "", population: "" });
    assert.deepEqual(route.rows[3], { type: "Comida", time: "14:00", end_time: "15:00", customer_name: "", phone: "", full_address: "", postal_code: "", population: "" });
    const todo = JSON.stringify(route);
    assert.doesNotMatch(todo, /Nombre Inventado|600000000|MT-0001/, "el v1 no lee nombre ni teléfono aunque vinieran");
  }
  assert.equal(toaSummary(parseToaRoute(ruta())), "4 actividades del 03/12/2026, 2 con dirección");
});

test("acepta los nombres de campo en español y la hora con segundos", () => {
  const texto = JSON.stringify({ formato: "citafirme-ruta-v1", fecha: "2026-12-03", actividades: [
    { inicio: "9:05:00", fin: "10:00", tipo: "Instalación", cp: "00001", localidad: "Villaficticia", direccion: "Calle Tres 3" }] });
  assert.deepEqual(parseToaRoute(texto).rows[0], { type: "Instalación", time: "09:05", end_time: "10:00", customer_name: "", phone: "", full_address: "Calle Tres 3", postal_code: "00001", population: "Villaficticia" });
});

test("rechaza texto inválido con un aviso claro", () => {
  const casos = ["", "   ", "hola", "[1,2]", "null", "{}", JSON.stringify({ format: "otra-cosa", activities: [{ start: "08:00", type: "x" }] }),
    JSON.stringify({ format: "enruta-ruta-v1", activities: [] }), JSON.stringify({ format: "enruta-ruta-v1" }),
    JSON.stringify({ format: "enruta-ruta-v1", activities: [{ type: "Instalación" }] }),
    JSON.stringify({ format: "enruta-ruta-v1", activities: [{ start: "25:00", type: "Instalación" }] }),
    JSON.stringify({ format: "enruta-ruta-v1", activities: [{ start: "08:00" }] }),
    JSON.stringify({ format: "enruta-ruta-v1", activities: ["x"] }),
    JSON.stringify({ format: "enruta-ruta-v1", date: "2026-02-31", activities: [{ start: "08:00", type: "x" }] }),
    JSON.stringify({ format: "enruta-ruta-v1", activities: Array.from({ length: 61 }, () => ({ start: "08:00", type: "x" })) }),
    "x".repeat(200_000)];
  for (const texto of casos) {
    assert.throws(() => parseToaRoute(texto), error => error instanceof Error && error.message.length > 10 && !/undefined|\[object/.test(error.message), texto.slice(0, 30));
  }
});

test("un teléfono o un DNI dentro de la dirección se descarta y nunca llega a la ruta", () => {
  const texto = JSON.stringify({ format: "enruta-ruta-v1", activities: [
    { start: "08:00", type: "Instalación", address: "Calle Uno 1 tel 600 000 000", locality: "Villaficticia", postalCode: "00001" },
    { start: "09:00", type: "Instalación", address: "Calle Dos 2 12345678Z", locality: "Villaficticia", postalCode: "00001" }] });
  const { rows } = parseToaRoute(texto);
  assert.deepEqual(rows.map(row => row.full_address), ["", ""]);
  assert.doesNotMatch(JSON.stringify(rows), /600|12345678Z/);
});

test("el fragmento #toa= se decodifica y lo que no es un fragmento válido se ignora", () => {
  const texto = ruta();
  const codificado = Buffer.from(texto, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  assert.equal(decodeToaFragment("#toa=" + codificado), texto);
  for (const mal of ["", "#", "#otra=abc", "#toa=", "#toa=@@@", "#toa=abc/def", null, undefined, "?toa=abc", "#toa=" + "A".repeat(130_000)]) {
    assert.equal(decodeToaFragment(mal), null, String(mal).slice(0, 20));
  }
  assert.equal(decodeToaFragment("#toa=_w"), null, "bytes que no son UTF-8");
});

const rutaV2 = () => JSON.stringify({
  format: "enruta-ruta-v2", date: "2026-12-03",
  activities: [
    { start: "08:30", end: "09:30", type: "Instalación Kit Hogar", postalCode: "00001", locality: "Villaficticia", address: "Calle Uno 10", customerName: "Ana Ficticia", phone: "+34 600 000 000", dni: "12345678Z", notes: "texto libre del cliente" },
    { start: "10:00", end: "10:30", type: "Mantenimiento", postalCode: "00001", locality: "Villaficticia", address: "Calle Dos 20", customerName: "Luis 600000000", phone: "123" },
    { start: "14:00", end: "15:00", type: "Comida", customerName: "Pedro Ficticio", phone: "600 000 001" },
  ],
});

test("v2 conserva el nombre y el teléfono del cliente, y nunca el DNI ni el texto libre", () => {
  const { rows } = parseToaRoute(rutaV2());
  assert.equal(rows[0].customer_name, "Ana Ficticia");
  assert.equal(rows[0].phone, "+34600000000");
  assert.equal(rows[1].customer_name, "", "un nombre con cifras de teléfono se descarta");
  assert.equal(rows[1].phone, "", "un teléfono demasiado corto se descarta");
  assert.equal(rows[2].customer_name, "Pedro Ficticio");
  assert.equal(rows[2].phone, "600000001");
  assert.doesNotMatch(JSON.stringify(rows), /12345678Z|texto libre|dni|notes/);
  assert.deepEqual(Object.keys(rows[0]).sort(), ["customer_name", "end_time", "full_address", "phone", "population", "postal_code", "time", "type"]);
});

test("el script v1.5 y la app aceptan v1 y v2", () => {
  assert.equal(parseToaRoute(ruta("enruta-ruta-v1")).rows.length, 4);
  assert.equal(parseToaRoute(rutaV2()).rows.length, 3);
  assert.throws(() => parseToaRoute(ruta("enruta-ruta-v3")), /Formato no reconocido/);
});

test("«TOA · Script» deja las citas con la misma forma que el importador de Oracle (instalaciones y no confirmables)", () => {
  const { rows } = parseToaRoute(rutaV2());
  const { installations, ignored } = agendaFromActivities(rows);
  assert.equal(installations.length, 1);
  assert.deepEqual(Object.keys(installations[0]).sort(), Object.keys(parseOracleInstallations(
    "08:30 - 09:30 Cliente: Ana Ficticia Tipo: Instalación Kit Hogar Panel: X - Villaficticia - Calle Uno 10 CP: 00001 Tlf: 600000000 Mto: 1234")
    .installations[0]).sort());
  assert.equal(installations[0].phone, "+34600000000");
  assert.equal(installations[0].full_address, "Calle Uno 10");
  assert.equal(installations[0].population, "Villaficticia");
  assert.equal(installations[0].prospect_ref, null);
  assert.equal(installations[0].end_time, "09:30");
  assert.deepEqual(installations[0].issues, []);
  assert.equal(ignored.length, 2);
  assert.deepEqual(ignored.map(item => item.type), ["Mantenimiento", "Comida"]);
  assert.equal(ignored[1].customer_name, "Pedro Ficticio");
  assert.equal(ignored[1].phone, "600000001");
  // Mismas claves que las actividades no confirmables de Oracle.
  assert.deepEqual(Object.keys(ignored[0]).sort(), Object.keys(parseOracleInstallations(
    "10:00 - 10:30 Cliente: Luis Tipo: Mantenimiento Panel: X - Villaficticia - Calle Dos 20 CP: 00001 Tlf: 600000000 Mto: 99").ignored[0]).sort());
});

// ------------------------------------------------------------------------------------------------ aplicación
const leer = archivo => fs.readFileSync(new URL("../" + archivo, import.meta.url), "utf8");

test("Mis rutas queda como antes del 046: sin «Pegar ruta de TOA», sin «Quitar la ruta de TOA» y sin su cuadro", () => {
  for (const archivo of ["index.html", "my-routes-ui.mjs"]) {
    assert.doesNotMatch(leer(archivo), /myRoutesPasteToa|myRoutesToaDrop|myRoutesToaBox|myRoutesToaText|myRoutesToaLoad|toaDays|Pegar ruta de TOA|Quitar la ruta de TOA|toa-import/, archivo);
  }
  const app = leer("app.js");
  assert.doesNotMatch(app, /readClipboard|pendingToa:|myRoutes\??\.toaOffer/);
  assert.match(app, /\{ id: activeUser\?\.id, role: activeProfile\.role \}/, "el actor de Mis rutas no lleva el código");
});

test("«Confirmar»: dos botones solo para la lista de permitidos; el resto sigue con «Importar desde Oracle»", () => {
  const html = leer("index.html");
  assert.match(html, /<button id="importClipboard"[^>]*>📋 Importar desde Oracle<\/button>/);
  assert.match(html, /<button id="importToaText" class="button primary hidden" type="button">📋 TOA · Texto<\/button>/);
  assert.match(html, /<button id="importToaScript" class="button primary hidden" type="button">📋 TOA · Script<\/button>/);
  const app = leer("app.js");
  // CONFIRMAR_CITAS-056: además del código de la lista, dos técnicos habilitados por su cuenta.
  assert.match(app, /const toaImportAllowed = \(\) => activeProfile\?\.role === "technician"\s*&& \(toaPasteAllowed\(readToaCode\(activeUser\?\.id\)\) \|\| toaPasteAllowedUser\(activeUser\?\.id\)\);/);
  assert.match(app, /setVisible\("importClipboard", !allowed\);\s*setVisible\("importToaText", allowed\);\s*setVisible\("importToaScript", allowed\);/);
  // «TOA · Texto» es exactamente el importador de siempre.
  // CONFIRMAR_CITAS-054: en iOS no se lee el portapapeles (globo «Pegar/Buscar»): cuadro de pegado; en el resto, el de siempre.
  assert.match(app, /\$\("importClipboard"\)\.addEventListener\("click", importFromClipboard\);\s*\$\("importToaText"\)\.addEventListener\("click", \(\) => \{ if \(isIos\(\)\) importToaTextBox\(\); else void importFromClipboard\(\); \}\);/);
  assert.doesNotMatch(app + html, /Q04780/);
});

test("«TOA · Script» guarda por la misma función atómica de agenda que el importador de Oracle", () => {
  const app = leer("app.js");
  assert.equal([...app.matchAll(/supabase\.rpc\("cc_import_oracle_agenda"/g)].length, 1, "una sola llamada a la función de agenda");
  assert.match(app, /async function saveParsedAgenda\(parsed, afterSaved\) \{/);
  assert.match(app, /await saveParsedAgenda\(parsed, \(\) => \{ if \(\$\("oracleText"\)\.value === text\)/);
  assert.match(app, /await saveParsedAgenda\(parsed, toaScriptClose\);/);
  assert.match(app, /agendaFromActivities\(route\.rows, appointmentPreferences\.installation_keywords\)/);
  // CONFIRMAR_CITAS-054: se importa directamente (sin resumen ni «Importar»); solo sin fecha se pide elegir el día.
  assert.doesNotMatch(app, /¿Importar a la agenda\?/);
  assert.match(app, /if \(route\.date\) \{ void saveToaScript\(route\); return true; \}/);
  assert.match(app, /La ruta no trae fecha: elige el día y pulsa «Importar en este día»\./);
  assert.match(leer("index.html"), /id="toaScriptImport"[^>]*>Importar en este día<\/button><button id="toaScriptCancel"[^>]*>Cancelar<\/button>/);
});

test("app.js borra el fragmento al arrancar, no lo escribe en ningún sitio y solo lo guarda 15 minutos en memoria", () => {
  const app = leer("app.js");
  assert.match(app, /decodeToaFragment\(window\.location\.hash\)/);
  assert.match(app, /history\.replaceState\(window\.history\.state, "", window\.location\.pathname \+ window\.location\.search\)/);
  assert.match(app, /15 \* 60 \* 1000/);
  assert.doesNotMatch(app, /(?:localStorage|sessionStorage)\.setItem\([^)]*pendingToa/);
  assert.match(app, /rememberToaCode\(data\.session\?\.user\?\.id, employeeId\)/);
  // El enlace solo abre el resumen de «TOA · Script» (Confirmar), nunca Mis rutas.
  assert.match(app, /if \(!toaScriptLoad\(text\)\) appointmentNotice\("El enlace de TOA no traía una ruta válida\.", "error"\);/);
});

test("el módulo no hace ninguna llamada de red ni escribe en almacenamiento", () => {
  const codigo = leer("toa-import.mjs");
  assert.doesNotMatch(codigo, /fetch\(|XMLHttpRequest|localStorage|sessionStorage|supabase|rpc\(|navigator\./);
});
