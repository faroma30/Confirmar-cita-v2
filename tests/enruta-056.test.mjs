// CONFIRMAR_CITAS-056: municipio oficial («Platja d'Aro»), un único reintento si el buscador agota el tiempo, centro de la población
// cuando la calle no se encuentra («aprox.»), posiciones ya encontradas que no se vuelven a buscar, «TOA · Texto/Script» para los
// dos técnicos nuevos (y nadie más) y el aviso de «no hay actividades» al calcular. Datos 100 % ficticios, sin red ni Supabase.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  ADDRESS_DIAGNOSTICS, calculateJourney, officialMunicipality, sameMunicipality, streetFields, POSITION_CACHE_MAX,
} from "../supabase/functions/my-routes-estimate/core.mjs";
import { addressDiagnostics } from "../my-routes-cloud.mjs";
import {
  TOA_PASTE_ALLOWED_CODES, TOA_PASTE_ALLOWED_USER_IDS, toaPasteAllowed, toaPasteAllowedUser,
} from "../toa-import.mjs";

const leer = archivo => fs.readFileSync(new URL("../" + archivo, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const HOME = "Calle Casa 1, 17000, Vilaficticia";
const CP = "17599";
const opciones = (extra = {}) => ({ apiKey: "clave-ficticia", manualFreePilot: true, charge: async () => true, ...extra });
const fila = (p, cambios = {}) => ({
  country_code: "es", postcode: p.get("postcode") ?? CP, city: p.get("city"), street: p.get("street"), housenumber: p.get("housenumber"),
  lat: 42 + (p.get("street")?.length ?? 0) / 1000, lon: 2 + parseInt(p.get("housenumber") ?? "1", 10) / 1000, result_type: "building",
  rank: { confidence: 0.95, match_type: "full_match" }, ...cambios,
});
const colgar = signal => new Promise((_, rechazar) => signal.addEventListener("abort", () => rechazar(new Error("abort")), { once: true }));

test("el municipio se busca con su nombre oficial y se reconoce con cualquiera de sus nombres", () => {
  for (const nombre of ["Platja d'Aro", "PLATJA D'ARO", "platja d´aro", "Castell-Platja d'Aro", "Playa de Aro"]) {
    assert.equal(officialMunicipality(nombre), "Castell-Platja d'Aro", nombre);
  }
  assert.equal(officialMunicipality("Vilaficticia"), "Vilaficticia", "los demás no cambian");
  assert.equal(sameMunicipality("Platja d'Aro", "Castell-Platja d'Aro"), true);
  assert.equal(sameMunicipality("Platja d'Aro", "Sant Feliu de Guíxols"), false);
  assert.equal(streetFields("CARRER PROVA 10, 17250, PLATJA D'ARO").city, "Castell-Platja d'Aro");
  assert.equal(streetFields("CARRER PROVA 10, 17250, VILAFICTICIA").city, "Vilaficticia");
});

test("Platja d'Aro: si el buscador agota el tiempo se repite UNA vez y el tramo se calcula; con un fallo de red no se repite", async () => {
  const log = [];
  let primera = true;
  const fetcher = async (url, { signal }) => {
    const p = url.searchParams;
    if (url.pathname.endsWith("/routing")) return Response.json({ features: [{ properties: { distance: 1500, time: 300 } }] });
    log.push("busca:" + (p.get("city") ?? "texto"));
    if (p.get("city") === "Castell-Platja d'Aro" && primera) { primera = false; return colgar(signal); }
    return Response.json({ results: [fila(p)] });
  };
  let cargos = 0;
  const details = [];
  const estimates = await calculateJourney([HOME, "CARRER PROVA 10, 17250, PLATJA D'ARO", HOME],
    opciones({ fetcher, details, geocodingTimeoutMs: 30, charge: async () => { cargos++; return true; } }));
  assert.deepEqual(estimates.map(Boolean), [true, true]);
  assert.deepEqual(details, [null, null]);
  assert.equal(log.filter(x => x === "busca:Castell-Platja d'Aro").length, 2, "se busca con el nombre oficial y se repite una vez");
  assert.equal(cargos, 5, "casa (1) + dirección (2 intentos) + 2 rutas: el reintento se cobra al piloto como cualquier consulta");
  // Un fallo de red (no un tiempo agotado) no se repite.
  const redLog = [];
  const caida = await calculateJourney([HOME, "CARRER PROVA 10, 17250, PLATJA D'ARO", HOME], opciones({
    fetcher: async url => { redLog.push(url.pathname); throw new Error("red"); }, details: [] }));
  assert.deepEqual(caida.map(Boolean), [false, false]);
  assert.equal(redLog.length, 2, "cada dirección se busca una sola vez (casa y la otra), sin reintento");
});

test("el reintento tiene tope: dos por cálculo; lo que toca una dirección lenta queda sin calcular y el resto sigue", async () => {
  const log = [], details = [];
  const fetcher = async (url, { signal }) => {
    if (url.pathname.endsWith("/routing")) return Response.json({ features: [{ properties: { distance: 1500, time: 300 } }] });
    const texto = url.searchParams.get("street") ?? url.searchParams.get("text") ?? "";
    log.push(texto);
    if (/LENTA/i.test(texto)) return colgar(signal);
    return Response.json({ results: [fila(url.searchParams)] });
  };
  const estimates = await calculateJourney([HOME, "CARRER LENTA 1, 17599, VILAFICTICIA", "CARRER LENTA 2, 17599, VILAFICTICIA",
    "CARRER LENTA 3, 17599, VILAFICTICIA", "CARRER NOU 4, 17599, VILAFICTICIA", HOME], opciones({ fetcher, details, geocodingTimeoutMs: 20 }));
  assert.equal(log.filter(x => /LENTA/i.test(x)).length, 5, "1.ª y 2.ª: dos intentos; 3.ª: uno (tope de dos reintentos por cálculo)");
  assert.deepEqual(estimates.map(Boolean), [false, false, false, false, true]);
  assert.equal(details[0], "search_failed");
  assert.equal(details[3], "other_end_search_failed");
});

// ---------------------------------------------------------------- Gualta: calle no encontrada → centro de la población
const MUNICIPIO = [{ type: "municipio", muni: "Vilaficticia", poblacion: "Vilaficticia", province: "Girona", address: "Vilaficticia", lat: 42.1234, lng: 2.4321 }];
const OTRO = [{ ...MUNICIPIO[0], muni: "Altrepoble", poblacion: "Altrepoble", address: "Altrepoble" }];
function jornada({ carto = "centro", geo = [] } = {}) {
  const log = [];
  const cartociudad = carto === null ? null : { fetcher: async url => {
    const q = url.searchParams.get("q") ?? "";
    const centro = q === "Vilaficticia";
    log.push("carto:" + url.pathname.split("/").at(-1) + ":" + (centro ? "centro" : "calle"));
    const datos = !centro ? [] : carto === "ambiguo" ? [...MUNICIPIO, { ...MUNICIPIO[0], lat: 43.5, lng: 2.9 }]
      : carto === "otro" ? OTRO : MUNICIPIO;
    return new Response(JSON.stringify(datos), { status: 200 });
  } };
  const fetcher = async url => {
    if (url.pathname.endsWith("/routing")) { log.push("ruta"); return Response.json({ features: [{ properties: { distance: 4000, time: 600 } }] }); }
    const p = url.searchParams;
    const calle = p.get("street") ?? p.get("text") ?? "";
    log.push("geo:" + (/INVENTADA/i.test(calle) ? "inventada" : "ok"));
    return Response.json({ results: /INVENTADA/i.test(calle) ? geo : [fila(p)] });
  };
  return { log, fetcher, cartociudad };
}
async function calcular(mundo, direcciones = [HOME, "CARRER INVENTADA 4, 17599, VILAFICTICIA", HOME]) {
  const details = [], diagnostics = [], approx = [], sources = [], suggestions = [];
  const estimates = await calculateJourney(direcciones, opciones({
    fetcher: mundo.fetcher, cartociudad: mundo.cartociudad, details, diagnostics, approx, sources, suggestions }));
  return { estimates, details, diagnostics, approx, sources, suggestions };
}

test("Gualta: la calle no existe en ninguna parte → se calcula con el centro de la población, marcada «aprox.» con su motivo", async () => {
  const mundo = jornada();
  const r = await calcular(mundo);
  assert.deepEqual(r.estimates.map(Boolean), [true, true], "ida y vuelta calculadas");
  assert.deepEqual(r.details, [null, null]);
  assert.deepEqual(r.approx, [true, true]);
  assert.deepEqual(r.diagnostics, ["town_center", "town_center"]);
  assert.equal(r.sources[1], "cartociudad");
  assert.ok(ADDRESS_DIAGNOSTICS.includes("town_center") && addressDiagnostics.has("town_center"), "servidor y web comparten el código");
  assert.ok(mundo.log.filter(x => x.endsWith(":centro")).length <= 2, "como mucho dos consultas gratuitas por el municipio");
  assert.equal(mundo.log.filter(x => x.startsWith("geo:inventada")).length, 2, "Geoapify se prueba igual que antes (sin consultas nuevas)");
});

test("Gualta: sin CartoCiudad, con un municipio dudoso o con dos posiciones distintas, NO se inventa la posición", async () => {
  for (const carto of [null, "otro", "ambiguo"]) {
    const r = await calcular(jornada({ carto }));
    assert.deepEqual(r.estimates.map(Boolean), [false, false], String(carto));
    assert.ok(["street_not_found", "other_end"].includes(r.details[0]) && ["street_not_found", "other_end"].includes(r.details[1]), String(carto));
    assert.deepEqual(r.approx, [false, false], String(carto));
  }
});

test("el centro de la población solo se usa con «calle no encontrada»: un portal que falta o una dirección incompleta siguen como antes", async () => {
  const mundo = jornada();
  const incompleta = await calcular(mundo, [HOME, "17599, VILAFICTICIA", HOME]);
  assert.deepEqual(incompleta.estimates.map(Boolean), [false, false]);
  assert.ok(!mundo.log.some(x => x.endsWith(":centro")), "una dirección que no se puede buscar no se localiza por municipio");
});

// ---------------------------------------------------------------- Posiciones ya encontradas
test("una posición encontrada no se vuelve a buscar en el siguiente cálculo; lo no encontrado nunca se guarda", async () => {
  const memoria = new Map();
  const direcciones = [HOME, "CARRER PROVA 10, 17599, VILAFICTICIA", "CARRER INVENTADA 4, 17599, VILAFICTICIA", HOME];
  const log1 = [], log2 = [];
  const mundo = log => async url => {
    if (url.pathname.endsWith("/routing")) return Response.json({ features: [{ properties: { distance: 1000, time: 100 } }] });
    const texto = url.searchParams.get("street") ?? url.searchParams.get("text") ?? "";
    log.push(texto);
    return Response.json({ results: /INVENTADA/i.test(texto) ? [] : [fila(url.searchParams)] });
  };
  await calculateJourney(direcciones, opciones({ fetcher: mundo(log1), positionCache: memoria, details: [] }));
  await calculateJourney(direcciones, opciones({ fetcher: mundo(log2), positionCache: memoria, details: [] }));
  const buscadas = log => log.filter(x => !/INVENTADA/i.test(x)).length;
  assert.equal(buscadas(log1), 2, "casa y CARRER PROVA se buscan la primera vez");
  assert.equal(buscadas(log2), 0, "la segunda vez salen de la memoria");
  assert.ok(log2.filter(x => /INVENTADA/i.test(x)).length > 0, "la que no se encontró se vuelve a intentar");
  assert.equal(memoria.size, 2);
  assert.ok(memoria.size <= POSITION_CACHE_MAX);
  assert.ok(![...memoria.keys()].some(clave => /INVENTADA/i.test(clave)));
});

test("la memoria de posiciones vive solo en la función (sin base ni registros) y se puede desactivar", () => {
  const index = leer("supabase/functions/my-routes-estimate/index.ts");
  assert.match(index, /const positionCache = new Map\(\);/);
  assert.match(index, /positionCache: Deno\.env\.get\("MY_ROUTES_POSITION_CACHE"\) === "no" \? undefined : positionCache/);
  assert.doesNotMatch(index, /positionCache[^\n]*(console|rpc)/);
  assert.equal(fs.readdirSync(new URL("../supabase/migrations/", import.meta.url)).some(nombre => /056/.test(nombre)), false, "sin migración nueva");
});

// ---------------------------------------------------------------- TOA para dos técnicos más
test("«TOA · Texto/Script»: el código de siempre y dos técnicos habilitados por cuenta; nadie más", () => {
  assert.deepEqual([...TOA_PASTE_ALLOWED_CODES], ["Q04780"]);
  assert.deepEqual([...TOA_PASTE_ALLOWED_USER_IDS], ["8323593d-7371-4039-a12d-5aab0909cc75", "51bd9409-9f2d-4ab2-b408-4123745a8cee"]);
  for (const ok of TOA_PASTE_ALLOWED_USER_IDS) { assert.equal(toaPasteAllowedUser(ok), true); assert.equal(toaPasteAllowedUser(" " + ok.toUpperCase() + " "), true); }
  for (const no of ["", "8323593d-7371-4039-a12d-5aab0909cc76", "00000000-0000-0000-0000-000000000000", null, undefined, 123, {}, "Q04780"]) {
    assert.equal(toaPasteAllowedUser(no), false, String(no));
  }
  assert.equal(toaPasteAllowed("8323593d-7371-4039-a12d-5aab0909cc75"), false, "el identificador no es un código de matrícula");
  assert.equal(toaPasteAllowed("Q04780"), true);
});

test("app.js: el botón de TOA lo ven los técnicos de la lista y los dos nuevos; la privacidad por rol no cambia", () => {
  const app = leer("app.js");
  assert.match(app, /const toaImportAllowed = \(\) => activeProfile\?\.role === "technician"\n\s+&& \(toaPasteAllowed\(readToaCode\(activeUser\?\.id\)\) \|\| toaPasteAllowedUser\(activeUser\?\.id\)\);/);
  assert.match(app, /import \{[^}]*toaPasteAllowedUser[^}]*\} from "\.\/toa-import\.mjs\?v=3routes40";/);
  // Solo técnicos: un Administrador o un Master con ese identificador no tendría el botón.
  assert.match(app, /activeProfile\?\.role === "technician"/);
  for (const archivo of ["my-routes-ui.mjs", "admin-locations-ui.mjs", "my-routes.mjs", "index.html"]) {
    assert.doesNotMatch(leer(archivo), /8323593d|51bd9409/, archivo);
  }
});

test("«Calcular desplazamientos» sin actividades dice que falta importar el día; con actividades, el aviso de siempre", () => {
  const ui = leer("my-routes-ui.mjs");
  assert.match(ui, /activities\.length \? "No se envió la consulta\. Se necesitan dos actividades consecutivas de Oracle con dirección completa\."\s*:\s*"No se envió la consulta: no hay actividades importadas para este día\. Importa antes la ruta de ese día\."/);
  assert.match(ui, /town_center/);
  assert.match(leer("staff-routes-ui.mjs"), /town_center/);
});

test("versión 3routes40 publicada en la web y ninguna referencia a la anterior", () => {
  assert.match(leer("index.html"), /<meta name="app-build" content="3routes40">/);
  assert.match(leer("app.js"), /const APP_BUILD = "3routes40";/);
});
