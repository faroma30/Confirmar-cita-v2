// CONFIRMAR_CITAS-046: «Pegar ruta de TOA» solo para la lista de técnicos permitidos; formatos enruta-ruta-v1 y
// citafirme-ruta-v1; texto inválido rechazado; sin nombre, teléfono ni DNI; enlace #toa=. Datos 100 % ficticios.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { decodeToaFragment, parseToaRoute, TOA_PASTE_ALLOWED_CODES, toaPasteAllowed, toaSummary } from "../toa-import.mjs";
import { mountMyRoutes } from "../my-routes-ui.mjs";
import { fakePanel, settle, texts } from "./my-routes-fake-dom.mjs";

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
  for (const formato of ["enruta-ruta-v1", "citafirme-ruta-v1"]) {
    const route = parseToaRoute(ruta(formato));
    assert.equal(route.date, "2026-12-03");
    assert.equal(route.rows.length, 4);
    assert.deepEqual(route.rows[0], { type: "Instalación", time: "08:30", end_time: "09:30", full_address: "Calle Uno 10", postal_code: "00001", population: "Villaficticia" });
    assert.deepEqual(route.rows[1], { type: "Desplazamiento Alianzas", time: "10:00", end_time: "10:30", full_address: "", postal_code: "", population: "" });
    assert.deepEqual(route.rows[3], { type: "Comida", time: "14:00", end_time: "15:00", full_address: "", postal_code: "", population: "" });
    const todo = JSON.stringify(route);
    assert.doesNotMatch(todo, /Nombre Inventado|600000000|MT-0001/);
  }
  assert.equal(toaSummary(parseToaRoute(ruta())), "4 actividades del 03/12/2026, 2 con dirección");
});

test("acepta los nombres de campo en español y la hora con segundos", () => {
  const texto = JSON.stringify({ formato: "citafirme-ruta-v1", fecha: "2026-12-03", actividades: [
    { inicio: "9:05:00", fin: "10:00", tipo: "Instalación", cp: "00001", localidad: "Villaficticia", direccion: "Calle Tres 3" }] });
  assert.deepEqual(parseToaRoute(texto).rows[0], { type: "Instalación", time: "09:05", end_time: "10:00", full_address: "Calle Tres 3", postal_code: "00001", population: "Villaficticia" });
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

// ------------------------------------------------------------------------------------------------ interfaz
const casa = { street: "Calle Ficticia", number: "1", municipality: "Villaficticia", postalCode: "00001" };
const prefs = { home: casa, keys: null, tourline: null, margin: 10 };
const cita = { id: "a", scheduled_time: "09:00", scheduled_end_time: "10:00", full_address: "Calle Agenda 5", postal_code: "00001", population: "Villaficticia", status: "pending" };

function montar({ role = "technician", code = "Q04780", clipboard = async () => "", pending = null, confirm = () => true } = {}) {
  const { panel, get } = fakePanel();
  const actor = { id: "tecnico-ficticio", role, code };
  let carga = 0;
  let estimaciones = 0;
  const provider = { manual: true, clear() {}, async estimateJourney() { estimaciones++; return []; } };
  const ui = mountMyRoutes({ panel, agenda: { hidden: false }, getActor: () => actor, getDate: () => "2026-12-02", provider,
    readClipboard: clipboard, pendingToa: () => pending, confirmAction: confirm,
    preferencesStore: { read: async () => prefs, write: async () => {}, clear() {} },
    loadActivities: async () => { carga++; return { appointments: [cita], ignored: [] }; } });
  get("Tab").click = () => get("Tab").events.click();
  ui.sync();
  return { get, ui, actor, cargas: () => carga, estimaciones: () => estimaciones };
}
const todo = get => texts(get("List")).join(" | ");

test("el botón «Pegar ruta de TOA» solo se ve con un código de la lista", () => {
  assert.equal(montar().get("PasteToa").hidden, false);
  for (const [role, code] of [["technician", "Q04781"], ["technician", ""], ["technician", null], ["master", "Q04780"], ["admin", "Q04780"]]) {
    assert.equal(montar({ role, code }).get("PasteToa").hidden, true, role + " " + code);
  }
});

test("pegar una ruta válida la carga con las horas de TOA, sin base de datos y sin calcular desplazamientos", async () => {
  const app = montar({ clipboard: async () => ruta() });
  app.get("Tab").events.click();
  await settle(10);
  const antes = app.cargas();
  assert.match(todo(app.get), /09:00 · Instalación/);
  await app.get("PasteToa").events.click();
  await settle(10);
  assert.equal(app.get("Date").value, "2026-12-03");
  const lista = todo(app.get);
  assert.match(lista, /08:30 · Instalación/);
  assert.match(lista, /10:00 · Desplazamiento Alianzas/);
  assert.match(lista, /14:00 · Comida/);
  assert.match(lista, /Ruta cargada de TOA \(4 actividades\)/);
  assert.match(lista, /Calle Uno 10/);
  assert.doesNotMatch(lista, /Calle Agenda 5|Nombre Inventado|600000000|MT-0001/);
  assert.equal(app.cargas(), antes, "no vuelve a leer la agenda de la base de datos para ese día");
  assert.equal(app.estimaciones(), 0, "no pide nada al servidor de rutas");
  assert.equal(app.get("ToaDrop").hidden, false);
  // Las actividades sin ubicación no cuentan, como ya hace la app.
  assert.match(lista, /Sin desplazamiento|Sin ubicación|Sin dirección/);
  // Con «Calcular desplazamientos» no se llama al servidor.
  await app.get("Calculate").events.click();
  assert.equal(app.estimaciones(), 0);
  assert.match(app.get("CalculationNotice").textContent, /no se calculan/);
});

test("el formato antiguo citafirme-ruta-v1 también se carga", async () => {
  const app = montar({ clipboard: async () => ruta("citafirme-ruta-v1") });
  app.get("Tab").events.click();
  await settle(10);
  await app.get("PasteToa").events.click();
  await settle(10);
  assert.match(todo(app.get), /Ruta cargada de TOA \(4 actividades\)/);
});

test("un texto inválido muestra un aviso claro y no cambia la ruta", async () => {
  const app = montar({ clipboard: async () => "esto no es una ruta" });
  app.get("Tab").events.click();
  await settle(10);
  await app.get("PasteToa").events.click();
  await settle(10);
  assert.equal(app.get("ToaBox").hidden, false);
  assert.match(app.get("ToaNotice").textContent, /no es una ruta de TOA válida/);
  assert.match(todo(app.get), /09:00 · Instalación/);
  assert.doesNotMatch(todo(app.get), /Ruta cargada de TOA/);
});

test("sin permiso de portapapeles aparece el cuadro para pegar y «Cargar ruta» funciona", async () => {
  const app = montar({ clipboard: async () => { throw new Error("denegado"); } });
  app.get("Tab").events.click();
  await settle(10);
  await app.get("PasteToa").events.click();
  await settle(10);
  assert.equal(app.get("ToaBox").hidden, false);
  assert.match(app.get("ToaNotice").textContent, /No se pudo leer el portapapeles/);
  app.get("ToaText").value = ruta();
  app.get("ToaLoad").events.click();
  await settle(10);
  assert.match(todo(app.get), /Ruta cargada de TOA \(4 actividades\)/);
  assert.equal(app.get("ToaBox").hidden, true);
  assert.equal(app.get("ToaText").value, "", "el texto pegado no se queda en el cuadro");
});

test("«Quitar la ruta de TOA» vuelve a la agenda de EnRuta de ese día", async () => {
  const app = montar({ clipboard: async () => ruta() });
  app.get("Tab").events.click();
  await settle(10);
  await app.get("PasteToa").events.click();
  await settle(10);
  await app.get("ToaDrop").events.click();
  await settle(10);
  assert.match(todo(app.get), /09:00 · Instalación/);
  assert.doesNotMatch(todo(app.get), /Ruta cargada de TOA/);
  assert.equal(app.get("ToaDrop").hidden, true);
});

test("quien no está en la lista no puede cargar una ruta ni por el enlace ni por un botón oculto", async () => {
  const ficha = ruta();
  const app = montar({ code: "Q04781", clipboard: async () => ficha, pending: ficha });
  app.get("Tab").events.click();
  await settle(10);
  await app.get("PasteToa").events.click();
  app.get("ToaLoad").events.click();
  app.ui.toaOffer();
  await settle(10);
  assert.doesNotMatch(todo(app.get), /Ruta cargada de TOA/);
  assert.match(todo(app.get), /09:00 · Instalación/);
});

test("el enlace «Enviar a EnRuta» pide confirmar y solo entonces carga la ruta", async () => {
  const preguntas = [];
  const app = montar({ pending: ruta(), confirm: pregunta => { preguntas.push(pregunta); return false; } });
  app.ui.toaOffer();
  await settle(10);
  assert.equal(preguntas.length, 1);
  assert.match(preguntas[0], /4 actividades del 03\/12\/2026/);
  assert.equal(app.get("View").hidden, true, "rechazada: nada se carga");
  const si = montar({ pending: ruta() });
  si.ui.toaOffer();
  await settle(10);
  assert.match(todo(si.get), /Ruta cargada de TOA \(4 actividades\)/);
  si.ui.toaOffer();
});

test("app.js borra el fragmento al arrancar, no lo escribe en ningún sitio y solo lo guarda 15 minutos en memoria", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(app, /decodeToaFragment\(window\.location\.hash\)/);
  assert.match(app, /history\.replaceState\(window\.history\.state, "", window\.location\.pathname \+ window\.location\.search\)/);
  assert.match(app, /15 \* 60 \* 1000/);
  assert.doesNotMatch(app, /(?:localStorage|sessionStorage)\.setItem\([^)]*pendingToa/);
  // El código de matrícula se recuerda solo si está en la lista y solo para la cuenta con la que se entró.
  assert.match(app, /rememberToaCode\(data\.session\?\.user\?\.id, employeeId\)/);
  assert.match(app, /role: activeProfile\.role, code: activeProfile\.role === "technician" \? readToaCode/);
});

test("el módulo no hace ninguna llamada de red ni escribe en almacenamiento", () => {
  const codigo = fs.readFileSync(new URL("../toa-import.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(codigo, /fetch\(|XMLHttpRequest|localStorage|sessionStorage|supabase|rpc\(|navigator\./);
});

test("los botones de Google Maps de Mis rutas buscan solo la dirección de esa cita", async () => {
  const app = montar({ clipboard: async () => ruta() });
  app.get("Tab").events.click();
  await settle(10);
  await app.get("PasteToa").events.click();
  await settle(10);
  const enlaces = [];
  const recorrer = nodo => { if (nodo.tag === "a" && /Google Maps/.test(nodo.textContent)) enlaces.push(nodo.href); (nodo.children ?? []).forEach(recorrer); };
  recorrer(app.get("List"));
  assert.equal(enlaces.length, 3, "una por cada cita con dirección y la de «Regreso a casa»");
  for (const url of enlaces) {
    assert.match(url, /^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=[^&]+$/, "búsqueda de una sola dirección");
    assert.equal(new URL(url).searchParams.get("origin"), null, "sin origen ni ruta con paradas");
    assert.equal(new URL(url).searchParams.get("destination"), null);
  }
  const consulta = url => new URL(url).searchParams.get("query");
  assert.equal(consulta(enlaces[0]), "Calle Uno 10, 00001, Villaficticia");
  assert.equal(consulta(enlaces[1]), "Calle Dos 20, 00001, Villaficticia");
});
