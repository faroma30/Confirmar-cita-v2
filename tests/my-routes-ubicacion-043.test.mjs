// CONFIRMAR_CITAS-043 (bloque A): Maps solo busca la dirección de la cita elegida y las actividades sin ubicación
// no cuentan en el cálculo (siguen en la lista). Datos 100 % ficticios, sin red.
import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { buildLegs, combineActivities, formatRouteLocation, locationlessEdits, mapsLink } from "../my-routes.mjs";
import { routeFingerprint } from "../my-routes-cloud.mjs";
import { journeyAddresses, journeyFingerprint } from "../supabase/functions/my-routes-estimate/core.mjs";
import { parseActivityEdits } from "../supabase/functions/my-routes-estimate/policy.mjs";
import { mountMyRoutes } from "../my-routes-ui.mjs";
import { fakePanel, settle, texts } from "./my-routes-fake-dom.mjs";

const casa = { street: "Calle Ficticia", number: "1", municipality: "Villaficticia", postalCode: "00001" };
const prefs = { home: casa, keys: null, tourline: null, margin: 10 };
const cita = (id, hora, fin, calle) => ({ id, scheduled_time: hora, scheduled_end_time: fin, full_address: calle, postal_code: "00001", population: "Villaficticia", status: "pending" });
const otra = (type, time, end_time, calle = "") => ({ type, time, end_time, full_address: calle, postal_code: calle ? "00001" : "", population: calle ? "Villaficticia" : "" });
const citas = [cita("a", "09:00", "10:00", "Calle Uno 10"), cita("b", "13:00", "14:00", "Calle Dos 20")];
const sinUbicacion = [otra("Alianzas", "07:30", "08:00"), otra("Bloqueo agenda", "10:15", "10:45"),
  otra("Reunión de equipo", "11:00", "11:30"), otra("Comida", "12:00", "12:30")];
const house = formatRouteLocation(casa);
const names = legs => legs.map(leg => leg.from.type + ">" + leg.to.type + " " + leg.to.time);

function mount({ appointments = citas, ignored = sinUbicacion, calls = [] } = {}) {
  const { panel, get } = fakePanel();
  const provider = { manual: false, clear() {}, async estimateJourney(legs, options) {
    calls.push({ legs, options });
    return legs.map(leg => leg.from.address && leg.to.address
      ? { durationSeconds: 600, distanceMeters: 5000, calculatedAt: "2026-11-25T08:00:00Z" } : null);
  } };
  const ui = mountMyRoutes({ panel, agenda: { hidden: false }, getActor: () => ({ id: "tecnico-ficticio", role: "technician" }),
    getDate: () => "2026-11-25", provider, preferencesStore: { read: async () => prefs, clear() {} },
    loadActivities: async () => ({ appointments, ignored }) });
  ui.sync();
  return { get, calls };
}
async function open(options) {
  const view = mount(options);
  view.get("Tab").events.click();
  await settle(12);
  return view;
}
const all = (node, found = []) => { for (const child of node.children ?? []) { found.push(child); all(child, found); } return found; };
const cards = get => get("List").children.filter(node => node.tag === "article");
const cardText = card => texts(card).join("\n");

test("043 A1: cada botón de Maps es una búsqueda de la dirección de su tarjeta, sin origen", async () => {
  const { get } = await open();
  const links = cards(get).map(card => ({ title: card.children[0].textContent, link: all(card).find(n => n.className === "button secondary route-maps") }))
    .filter(item => item.link);
  assert.deepEqual(links.map(item => item.title), ["09:00 · Instalación", "13:00 · Instalación", "Regreso a casa"]);
  const expected = ["Calle Uno 10, 00001, Villaficticia", "Calle Dos 20, 00001, Villaficticia", house];
  for (const [index, { link }] of links.entries()) {
    const url = new URL(link.href);
    assert.equal(url.origin + url.pathname, "https://www.google.com/maps/search/");
    assert.deepEqual([...url.searchParams.keys()], ["api", "query"]);
    assert.equal(url.searchParams.get("query"), expected[index]);
  }
});

test("043 A1: sin el domicilio guardado la cita sigue teniendo su botón; sin dirección, no", () => {
  const [visit] = combineActivities([citas[0]], []);
  assert.equal(new URL(mapsLink(buildLegs("", [visit])[0])).searchParams.get("query"), visit.address);
  assert.equal(mapsLink({ from: { address: "x" }, to: { address: "" } }), "");
});

test("043 A1: la web no pide ni usa la ubicación del dispositivo", async () => {
  const root = new URL("../", import.meta.url);
  for (const file of (await readdir(root)).filter(name => /\.(m?js|html|webmanifest)$/.test(name))) {
    assert.doesNotMatch(await readFile(new URL(file, root), "utf8"), /geolocation|getCurrentPosition|watchPosition/, file);
  }
});

test("043 A2: sin ubicación no hay tramo; va de la última con ubicación a la siguiente", () => {
  const base = combineActivities(citas, sinUbicacion, prefs);
  const outside = locationlessEdits(base);
  assert.deepEqual(base.filter(a => outside.has(a.key)).map(a => a.type), ["Alianzas", "Bloqueo agenda", "Reunión de equipo"]);
  const legs = buildLegs(house, combineActivities(citas, sinUbicacion, prefs, outside));
  assert.deepEqual(names(legs), ["Casa>Instalación 09:00", "Instalación>Instalación 13:00", "Instalación>Casa undefined"]);
  assert.equal(legs[1].from.endTime, "12:30", "el tiempo ocupado sigue contando para llegar a la siguiente");
});

test("043 A2: no se tocan las visitas sin dirección, las citas ni lo decidido por el técnico", () => {
  const visitas = ["Mantenimiento", "Avería", "Reparación", "Revisión anual", "Inspección", "Instalación kit", "Tipo no detectado"]
    .map((type, i) => otra(type, "1" + i + ":00", ""));
  assert.equal(locationlessEdits(combineActivities([cita("c", "09:00", "10:00", "")], visitas, prefs)).size, 0);
  const [bloqueo] = combineActivities([], [sinUbicacion[1]], prefs);
  const manual = new Map([[bloqueo.key, { travel: "travel", location: null }]]);
  assert.equal(locationlessEdits(combineActivities([], [sinUbicacion[1]], prefs, manual)).size, 0);
  // Con dirección (de la agenda o de Ajustes) sí cuenta.
  assert.equal(locationlessEdits(combineActivities([], [otra("Alianzas", "08:00", "", "Calle Tres 30")], prefs)).size, 0);
  assert.equal(locationlessEdits(combineActivities([], [otra("Recogida de llaves", "08:00", "")], { ...prefs, keys: casa })).size, 0);
});

test("043 A2: la función sin cambios calcula la misma cadena y admite las correcciones enviadas", async () => {
  const { calls } = await open();
  const { legs, options } = calls[0];
  assert.deepEqual(names(legs), ["Casa>Instalación 09:00", "Instalación>Instalación 13:00", "Instalación>Casa undefined"]);
  const edits = parseActivityEdits(options.edits);
  assert.equal(edits.size, 3);
  assert.equal(await journeyFingerprint(journeyAddresses(prefs, citas, sinUbicacion, edits)), await routeFingerprint(legs));
});

test("043 A2: las actividades sin ubicación siguen visibles y los totales solo suman lo calculado", async () => {
  const { get } = await open();
  const list = cards(get);
  assert.deepEqual(list.map(card => card.children[0].textContent).slice(1), ["07:30 · Alianzas", "09:00 · Instalación",
    "10:15 · Bloqueo agenda", "11:00 · Reunión de equipo", "12:00 · Comida", "13:00 · Instalación", "Regreso a casa"]);
  for (const index of [1, 3, 4]) assert.match(cardText(list[index]), /Sin ubicación: no entra en el cálculo/);
  assert.match(cardText(list[5]), /Sin desplazamiento/);
  const page = texts(get("List")).join("\n");
  assert.doesNotMatch(page, /Falta la dirección|Sin calcular|desplazamientos calculados/);
  assert.match(page, /Conducción total: 30 min · 15 km/);
  // La salida se calcula para la primera actividad con ubicación.
  assert.match(page, /Sal de casa a las 08:40/);
  assert.match(page, /10 min · 5 km desde la cita anterior/);
});

test("043 A2: con una jornada sin nada fuera, no se envía ninguna corrección nueva", async () => {
  const { calls } = await open({ ignored: [sinUbicacion[3]] });
  assert.deepEqual(calls[0].options.edits, []);
});
