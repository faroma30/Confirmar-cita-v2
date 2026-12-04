// CONFIRMAR_CITAS-054: un fallo del buscador en una dirección ya no tumba la ruta, direcciones sin número de portal («S/N»),
// apóstrofos raros de TOA («┤», «´»), el último error del piloto con paso y proveedor, «Calcular desplazamientos» para todos los
// técnicos activos, «TOA · Texto / Script» sin portapapeles en iOS e importación directa. Datos 100 % ficticios, sin red ni Supabase.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";
import {
  ADDRESS_DIAGNOSTICS, LEG_DETAILS, calculateJourney, incompleteReason, journeyAddresses, journeyFingerprint, legacyReason, providerPlan, streetFields,
} from "../supabase/functions/my-routes-estimate/core.mjs";
import { routeAccess, technicianAccess } from "../supabase/functions/my-routes-estimate/policy.mjs";
import { FAULT_NAMES, faultName } from "../supabase/functions/my-routes-estimate/fault-name.mjs";
import { addressDiagnostics, legDetails } from "../my-routes-cloud.mjs";
import { pendingRecord } from "../my-routes-saved.mjs";
import { pilotErrorNames, describePilot, routeBlockMessages } from "../my-routes-pilot.mjs";
import { agendaFromActivities, normalizeApostrophes } from "../agenda-parser.mjs";
import { decodeToaFragment, parseToaRoute } from "../toa-import.mjs";

const leer = archivo => fs.readFileSync(new URL("../" + archivo, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const HOME = "Calle Casa 1, 17000, Vilaficticia";
const CP = "17599";

// ---------------------------------------------------------------- Buscador de direcciones (Geoapify simulado)
const fila = (p, cambios = {}) => ({
  country_code: "es", postcode: p.get("postcode") ?? CP, city: p.get("city"), street: p.get("street"), housenumber: p.get("housenumber"),
  lat: 42 + (p.get("street")?.length ?? 0) / 1000, lon: 2 + parseInt(p.get("housenumber") ?? "1", 10) / 1000, result_type: "building",
  rank: { confidence: 0.95, match_type: "full_match" }, ...cambios,
});
function geoapify({ rota = [], log = [] } = {}) {
  return async url => {
    const p = url.searchParams;
    if (url.pathname.endsWith("/routing")) { log.push("ruta"); return Response.json({ features: [{ properties: { distance: 1500, time: 300 } }] }); }
    const calle = (p.get("street") ?? p.get("text") ?? "").toLowerCase();
    log.push("busca:" + calle.split(" ")[1] + ":" + (p.get("housenumber") ?? "texto"));
    if (rota.some(nombre => calle.includes(nombre))) throw new Error("detalle sensible: Calle Rota 5");
    return Response.json({ results: [fila(p)] });
  };
}
const opciones = (extra = {}) => ({ apiKey: "clave-ficticia", manualFreePilot: true, charge: async () => true, ...extra });

test("un fallo del buscador en UNA dirección deja sin calcular solo sus tramos; los demás se calculan; no se repite la búsqueda", async () => {
  const log = [], faults = [], details = [], reasons = [];
  const direcciones = [HOME, "CARRER PROVA 12, 17599, VILAFICTICIA", "CARRER ROTA 5, 17599, VILAFICTICIA", "CARRER NOU 4, 17599, VILAFICTICIA", HOME];
  const estimates = await calculateJourney(direcciones, opciones({ fetcher: geoapify({ rota: ["rota"], log }), details, reasons, onFault: f => faults.push(f) }));
  assert.deepEqual(estimates.map(Boolean), [true, false, false, true]);
  assert.deepEqual(details, [null, "search_failed", "other_end_search_failed", null]);
  assert.equal(log.filter(x => x.startsWith("busca:rota")).length, 1, "la dirección que falla se busca una sola vez");
  assert.deepEqual(faults, [{ stage: "geocoding", kind: "network", http: null }], "paso y tipo, sin dirección");
  assert.ok(!JSON.stringify({ details, faults, reasons }).match(/Rota|sensible/), "ni direcciones ni textos del proveedor");
  // El motivo para la web anterior (3routes14) no se inventa: queda sin motivo.
  assert.deepEqual(Array.from({ length: 4 }, (_, i) => reasons[i] ?? null), [null, null, null, null]);
});

test("si falla justo la dirección del extremo de varios tramos, el resto sigue y el piloto no se detiene", async () => {
  const detalles = [];
  const direcciones = [HOME, "CARRER ROTA 5, 17599, VILAFICTICIA", "CARRER NOU 4, 17599, VILAFICTICIA", "CARRER PROVA 12, 17599, VILAFICTICIA", HOME];
  const estimates = await calculateJourney(direcciones, opciones({ fetcher: geoapify({ rota: ["rota"] }), details: detalles }));
  assert.deepEqual(estimates.map(Boolean), [false, false, true, true]);
  assert.deepEqual(detalles, ["search_failed", "other_end_search_failed", null, null]);
});

test("un rechazo del proveedor (401/403/429) o un fallo de la ruta siguen deteniendo todo, como antes", async () => {
  for (const status of [401, 403, 429]) {
    await assert.rejects(calculateJourney([HOME, "CARRER PROVA 12, 17599, VILAFICTICIA", HOME],
      opciones({ fetcher: async () => new Response("", { status }) })), { status: 429, providerLimited: true });
  }
  // Un fallo en la ruta (cobro dudoso) no se aísla: se propaga y detiene el piloto como siempre.
  await assert.rejects(calculateJourney([HOME, "CARRER PROVA 12, 17599, VILAFICTICIA", HOME], opciones({
    fetcher: async url => { if (url.pathname.endsWith("/routing")) throw new Error("red"); return Response.json({ results: [fila(url.searchParams)] }); },
  })), { status: 503, providerLimited: true });
  // Una cancelación de la petición tampoco se convierte en «sin calcular».
  const cancelada = new AbortController();
  cancelada.abort();
  await assert.rejects(calculateJourney([HOME, "CARRER PROVA 12, 17599, VILAFICTICIA", HOME],
    opciones({ fetcher: async () => { throw new Error("x"); }, signal: cancelada.signal })), { status: 503 });
});

test("nombres del último error del piloto: paso y proveedor, sin direcciones; la base y la web los conocen", () => {
  assert.deepEqual(faultName({ stage: "geocoding", kind: "timeout" }), "geoapify_geocoding_timeout");
  assert.equal(faultName({ stage: "geocoding", kind: "deadline" }), "geoapify_geocoding_timeout");
  assert.equal(faultName({ stage: "geocoding", kind: "network" }), "geoapify_geocoding_unavailable");
  assert.equal(faultName({ stage: "routing", kind: "provider_http", http: 500 }), "geoapify_routing_unavailable");
  assert.equal(faultName({ stage: "autocomplete", kind: "timeout" }), "geoapify_autocomplete_timeout");
  for (const raro of [null, undefined, {}, { stage: "cartociudad", kind: "timeout" }, { stage: "otro" }, "x"]) assert.equal(faultName(raro), null);
  assert.equal(FAULT_NAMES.length, 6);
  for (const nombre of FAULT_NAMES) assert.ok(pilotErrorNames[nombre], nombre + " tiene su texto en la web");
  const sql = leer("supabase/migrations/20261203180000_pilot_fault_names_054.sql");
  const lista = trozo => [...trozo.matchAll(/'([a-z_]+)'/g)].map(m => m[1]).sort();
  const permitidos = lista(sql.slice(sql.indexOf("p_error not in ("), sql.indexOf(") then return false")));
  const restriccion = lista(sql.slice(sql.indexOf("check (last_error = any (array["), sql.indexOf("]));")));
  assert.deepEqual(restriccion, permitidos, "la restricción de la tabla admite los mismos nombres que la función");
  assert.deepEqual(permitidos.sort(), ["geoapify_autocomplete_timeout", "geoapify_autocomplete_unavailable", "geoapify_geocoding_timeout",
    "geoapify_geocoding_unavailable", "geoapify_routing_timeout", "geoapify_routing_unavailable", "provider_limited", "provider_unavailable",
    "quota", "route_estimate_exceeded", "timeout"].sort());
  // Solo estos dos nombres detienen el piloto, como en la base de siempre.
  assert.match(sql, /stopped = stopped or p_error in \('provider_limited', 'route_estimate_exceeded'\)/);
  const estado = describePilot({ enabled: true, active: true, stopped: false, creditsReserved24h: 7, creditsLimit24h: 1000, routingRequests24h: 0,
    routingRequestsLimit24h: 200, quotaVerifiedAt: new Date().toISOString(), lastError: "geoapify_geocoding_timeout", lastErrorAt: new Date().toISOString() });
  assert.match(estado.lines.join("\n"), /Último error: Geoapify tardó demasiado en buscar una dirección/);
});

test("migración 054: solo cambia `cc_route_pilot_report`, con vuelta atrás y prueba SQL con marcas", () => {
  const sql = leer("supabase/migrations/20261203180000_pilot_fault_names_054.sql");
  const codigo = sql.replace(/--.*$/gm, "");
  assert.match(codigo, /^\s*begin;/);
  assert.match(codigo, /commit;\s*$/);
  assert.equal(codigo.match(/create or replace function/g).length, 1);
  // Solo toca la restricción de last_error de la fila única del piloto y la función; nada más.
  assert.equal(codigo.match(/\balter table\b/gi).length, 2);
  assert.equal(codigo.match(/alter table confirmar_citas\.route_pilot_budget (?:drop|add) constraint route_pilot_budget_last_error_check/g).length, 2);
  assert.doesNotMatch(codigo, /\b(insert|delete|truncate|grant|revoke|create table|create policy|drop table|drop function)\b/i);
  assert.match(codigo, /set local lock_timeout = '5s';/);
  assert.equal(sql.split("-- >>> cuerpo").length, 2);
  assert.equal(sql.split("-- <<< cuerpo").length, 2);
  const vuelta = leer("supabase/rollback/rollback_20261203180000_pilot_fault_names_054.sql");
  assert.match(vuelta, /'quota', 'provider_limited', 'provider_unavailable', 'route_estimate_exceeded', 'timeout'\n  \) then return false/);
  assert.doesNotMatch(vuelta.replace(/--.*$/gm, "").replace("like 'geoapify\\_%'", ""), /geoapify_/);
  assert.match(vuelta, /set last_error = case when last_error like '%\\_timeout' then 'timeout' else 'provider_unavailable' end/);
  assert.match(vuelta, /alter table confirmar_citas\.route_pilot_budget add constraint route_pilot_budget_last_error_check check \(last_error = any \(array\[\n  'quota', 'provider_limited', 'provider_unavailable', 'route_estimate_exceeded', 'timeout'\n\]\)\);/);
  const original = leer("supabase/migrations/20261120050000_route_pilot_applied_reference.sql");
  assert.ok(original.includes("update confirmar_citas.route_pilot_budget\n    set last_error = p_error, last_error_at = clock_timestamp(),\n        stopped = stopped or p_error in ('provider_limited', 'route_estimate_exceeded')"));
  const prueba = leer("supabase/tests/isolated/pilot-fault-names-054-isolated.sql");
  assert.match(prueba, /-- >>> ensayo[\s\S]*-- <<< ensayo\nrollback;/);
});

// ---------------------------------------------------------------- Direcciones sin número de portal
test("una dirección sin número («S/N», vacío o sin cifra) se calcula con la calle y el tramo siguiente también", async () => {
  for (const sinNumero of ["CARRER SENSENUM S/N, 17599, VILAFICTICIA", "CARRER SENSENUM, 17599, VILAFICTICIA", "CARRER SENSENUM S.N., 17599, VILAFICTICIA"]) {
    assert.equal(streetFields(sinNumero), null, "sin la opción, como siempre");
    assert.equal(streetFields(sinNumero, { noNumber: true }).housenumber, "1");
    const approx = [], diagnostics = [], details = [], log = [];
    const direcciones = [HOME, sinNumero, "CARRER NOU 4, 17599, VILAFICTICIA", HOME];
    const estimates = await calculateJourney(direcciones, opciones({ fetcher: geoapify({ log }), approx, diagnostics, details }));
    assert.deepEqual(estimates.map(Boolean), [true, true, true], sinNumero);
    assert.deepEqual(details, [null, null, null]);
    assert.deepEqual(approx, [true, true, false], "los dos tramos que tocan la dirección sin número son «aprox.»");
    assert.deepEqual(diagnostics, ["no_number", "no_number", null]);
    assert.ok(log.filter(x => x.includes("sensenum")).length <= 2, "como mucho 2 llamadas por dirección");
  }
  // Con número, nada cambia (sin «aprox.»).
  const approx = [];
  await calculateJourney([HOME, "CARRER PROVA 12, 17599, VILAFICTICIA", HOME], opciones({ fetcher: geoapify(), approx }));
  assert.deepEqual(approx, [false, false]);
});

test("sin número y sin calle ni municipio, o con un teléfono, nunca se busca; la dirección guardada no cambia", () => {
  for (const mala of ["17599, VILAFICTICIA", "", "S/N", "CARRER 600123123 S/N, 17599, VILAFICTICIA", "CARRER PROVA S/N"]) {
    assert.equal(streetFields(mala, { noNumber: true }), null, mala);
  }
  const direcciones = journeyAddresses({ home: { street: "Calle Casa", number: "1", municipality: "Vilaficticia", postalCode: "17000" } },
    [{ id: "a", scheduled_time: "10:00", full_address: "CARRER SENSENUM S/N", postal_code: CP, population: "VILAFICTICIA", status: "pending" }], []);
  assert.match(direcciones[1], /CARRER SENSENUM S\/N/, "el texto guardado no se toca");
  assert.equal(incompleteReason("CARRER SENSENUM S/N, 17599, VILAFICTICIA"), "missing_number");
});

test("sin número y la calle no existe (ni en CartoCiudad ni en Geoapify): motivo claro, sin inventar un tiempo", async () => {
  const details = [];
  const estimates = await calculateJourney([HOME, "CARRER NOEXISTE S/N, 17599, VILAFICTICIA", HOME],
    opciones({ details, fetcher: async url => url.pathname.endsWith("/routing") ? Response.json({ features: [] })
      : Response.json({ results: /noexiste/i.test(url.searchParams.get("street") ?? url.searchParams.get("text") ?? "") ? [] : [fila(url.searchParams)] }) }));
  assert.deepEqual(estimates, [null, null]);
  assert.deepEqual(details, ["street_not_found", "other_end"]);
});

// ---------------------------------------------------------------- Apóstrofos raros de TOA
test("«┤», «´», «’» y «`» son el apóstrofo: la dirección se busca igual y TOA los deja normalizados al importar", () => {
  for (const raro of ["┤", "´", "’", "`", "'"]) {
    const campos = streetFields(`CARRER D${raro}EN PROVA 3, 17599, PLATJA D${raro}ARO`);
    assert.ok(campos, raro);
    assert.equal(campos.city, "Castell-Platja d'Aro", raro); // 056: nombre oficial del municipio
    assert.match(campos.street, /D'en Prova|d'en Prova/i, raro);
  }
  const ruta = parseToaRoute(JSON.stringify({ format: "enruta-ruta-v2", date: "2026-12-04", activities: [
    { start: "10:00", end: "11:00", type: "Instalación", address: "CARRER D┤EN PROVA 3", postalCode: "17599", locality: "PLATJA D┤ARO",
      customerName: "PÉREZ GARCÍA, ANA", phone: "600000000" },
    { start: "12:00", type: "Kit Hogar", address: "CARRER D┤EN PROVA 3", postalCode: "17599", locality: "PLATJA D┤ARO", phone: "600000000" }] }));
  assert.equal(ruta.rows[0].population, "PLATJA D'ARO");
  assert.equal(ruta.rows[0].full_address, "CARRER D'EN PROVA 3");
  assert.equal(ruta.rows[0].customer_name, "PÉREZ GARCÍA, ANA", "nombre con coma (apellidos, nombre)");
  const parsed = agendaFromActivities(ruta.rows);
  assert.equal(parsed.installations[0].population, "Platja D'aro");
  assert.equal(parsed.ignored[0].population, "Platja D'aro");
  assert.equal(parsed.ignored[0].full_address, "CARRER D'EN PROVA 3");
  assert.doesNotMatch(JSON.stringify(parsed), /┤|´/);
  assert.equal(normalizeApostrophes("D┤ARO D´ARO D’ARO D`ARO"), "D'ARO D'ARO D'ARO D'ARO");
  // Un DNI o un teléfono en el nombre siguen descartándose.
  const dni = parseToaRoute(JSON.stringify({ format: "enruta-ruta-v2", activities: [{ start: "10:00", type: "X", customerName: "Ana 12345678Z" }] }));
  assert.equal(dni.rows[0].customer_name, "");
  assert.equal(dni.date, null, "sin fecha en la ruta: la fecha es null (hay que elegir el día)");
});

test("las dos copias del módulo de direcciones (web y función) no divergen", () => {
  assert.equal(leer("my-routes-address.mjs"), leer("supabase/functions/my-routes-estimate/oracle-address.mjs"));
});

// ---------------------------------------------------------------- La web: códigos nuevos y textos
test("la web y el servidor comparten los códigos nuevos y un tramo con el buscador caído se puede volver a pedir", () => {
  for (const codigo of ["search_failed", "other_end_search_failed"]) {
    assert.ok(LEG_DETAILS.includes(codigo) && legDetails.has(codigo), codigo);
    assert.equal(legacyReason(codigo), null, "la web anterior no ve un motivo inventado");
    assert.equal(pendingRecord({ dt: codigo, a: "x", s: "y", t: "2026-12-03T10:00:00Z" }), true, codigo + " se vuelve a pedir");
  }
  assert.ok(ADDRESS_DIAGNOSTICS.includes("no_number") && addressDiagnostics.has("no_number"));
  assert.equal(pendingRecord({ dt: "street_not_found", a: "x", s: "y", t: "2026-12-03T10:00:00Z" }), false, "una dirección mala no se repite");
  const ui = leer("my-routes-ui.mjs");
  assert.match(ui, /Calculado con la calle \(sin número\)\./);
  assert.match(ui, /Dirección que no se pudo buscar: /);
  const staff = leer("staff-routes-ui.mjs");
  assert.match(staff, /Calculado con la calle \(sin número\)\./);
  assert.match(staff, /Dirección que no se pudo buscar: /);
});

test("límite diario: el aviso lo dice claro y el Administrador lo ve en «Consultar consumo»", () => {
  for (const codigo of ["credits_limit", "routes_limit", "shared_limit"]) assert.match(routeBlockMessages[codigo], /^Límite diario alcanzado: .*Vuelve a intentarlo mañana\.$/, codigo);
  const base = { enabled: true, active: true, stopped: false, creditsLimit24h: 1000, routingRequestsLimit24h: 200, quotaVerifiedAt: new Date().toISOString() };
  assert.match(describePilot({ ...base, creditsReserved24h: 1000, routingRequests24h: 3 }).message, /Límite diario alcanzado: vuelve a intentarlo mañana\./);
  assert.match(describePilot({ ...base, creditsReserved24h: 10, routingRequests24h: 200 }).message, /Límite diario alcanzado: vuelve a intentarlo mañana\./);
});

// ---------------------------------------------------------------- Bloque C: todos los técnicos activos
const T1 = "bbbbbbbb-0000-4000-8000-000000000002";
test("acceso: todo técnico activo (también los nuevos); la lista solo acota el alcance de quien consta", () => {
  assert.deepEqual(technicianAccess(undefined, T1), { includeHome: true }, "sin lista");
  assert.deepEqual(technicianAccess("no es json", T1), { includeHome: true }, "lista mal formada");
  assert.deepEqual(technicianAccess(JSON.stringify({ "cccccccc-0000-4000-8000-000000000003": "activities" }), T1), { includeHome: true }, "técnico nuevo (no consta)");
  assert.deepEqual(technicianAccess(JSON.stringify({ [T1]: "activities" }), T1), { includeHome: false }, "consta con alcance reducido: se respeta");
  assert.deepEqual(technicianAccess(JSON.stringify({ [T1]: "home-and-activities" }), T1), { includeHome: true });
  for (const malo of [undefined, null, "", "Q04780", "BBBBBBBB-0000-4000-8000-000000000002", 5]) assert.equal(technicianAccess("{}", malo), null, String(malo));
  assert.equal(routeAccess("{}", T1), null, "routeAccess no cambia (solo la lista)");
});

register(new URL("./fixtures/edge-hooks.mjs", import.meta.url));
let handler = null;
const entorno = { MY_ROUTES_POSITION_CACHE: "no" }; // 056: la memoria de posiciones se prueba aparte
globalThis.Deno = { serve: h => { handler = h; }, env: { get: nombre => entorno[nombre] } };
await import("../supabase/functions/my-routes-estimate/index.ts");
assert.equal(typeof handler, "function");

const FECHA = "2026-12-04";
const CASA = { street: "Calle Casa", number: "1", municipality: "Vilaficticia", postalCode: "17000" };
const preferencias = { home: CASA, keys: null, tourline: null, margin: 10 };
const citas = [
  { id: "c1", scheduled_time: "10:00", scheduled_end_time: "11:00", full_address: "CARRER PROVA 12", postal_code: CP, population: "Vilaficticia", status: "pending", source_missing: false },
  { id: "c2", scheduled_time: "12:00", scheduled_end_time: "13:00", full_address: "CARRER ROTA 5", postal_code: CP, population: "Vilaficticia", status: "pending", source_missing: false },
  { id: "c3", scheduled_time: "14:00", scheduled_end_time: "15:00", full_address: "CARRER NOU 4", postal_code: CP, population: "Vilaficticia", status: "pending", source_missing: false },
];
function preparar({ usuario, rol = "technician", acceso = undefined, red = geoapify() }) {
  const llamadas = { cliente: [], service: [], red: [] };
  entorno.MY_ROUTES_GEOAPIFY_APPROVED = "yes";
  entorno.MY_ROUTES_GEOAPIFY_KEY = "clave-ficticia";
  entorno.MY_ROUTES_GEOAPIFY_MANUAL_FREE_PILOT = "yes";
  entorno.MY_ROUTES_GEOAPIFY_AUTOCOMPLETE_APPROVED = "yes";
  entorno.MY_ROUTES_CARTOCIUDAD = "no";
  if (acceso === undefined) delete entorno.MY_ROUTES_GEOAPIFY_ACCESS; else entorno.MY_ROUTES_GEOAPIFY_ACCESS = acceso;
  globalThis.__edge = {
    service: llamadas.service,
    serviceAnswer: nombre => nombre === "cc_route_pilot_status"
      ? { data: { stopped: false, active: true, quotaVerifiedAt: new Date().toISOString(), externalUsageAtVerification: 0 }, error: null }
      : nombre === "cc_route_budget_wait" ? { data: { waitSeconds: 0 }, error: null } : { data: true, error: null },
    user: { user: { id: usuario }, claims: { iat: Math.floor(Date.now() / 1000), sub: usuario }, client: { rpc: async (nombre, args) => {
      llamadas.cliente.push([nombre, args]);
      // La base solo responde a un técnico activo (cc_my_route_locations_v2: current_app_role() = technician).
      if (nombre === "cc_my_route_locations_v2") return rol === "technician" ? { data: preferencias, error: null } : { data: null, error: { code: "42501" } };
      if (nombre === "cc_my_appointments") return { data: citas, error: null };
      if (nombre === "cc_my_ignored_interventions") return { data: [], error: null };
      return { data: null, error: { code: "x" } };
    } } },
  };
  globalThis.fetch = async (url, init) => { llamadas.red.push(url.pathname); return red(url, init); };
  return llamadas;
}
async function pedir(cuerpo, usuario) {
  // Las operaciones de control y de autocompletado no llevan fecha ni huella.
  if (cuerpo.operation) {
    const respuesta = await handler(new Request("https://local.invalid/functions/v1/my-routes-estimate", { method: "POST", body: JSON.stringify({ expectedActor: usuario, ...cuerpo }) }));
    return { status: respuesta.status, cuerpo: await respuesta.json().catch(() => null) };
  }
  const direcciones = journeyAddresses(preferencias, citas, []);
  const respuesta = await handler(new Request("https://local.invalid/functions/v1/my-routes-estimate", {
    method: "POST", body: JSON.stringify({ date: FECHA, fingerprint: await journeyFingerprint(direcciones), expectedActor: usuario, ...cuerpo }),
  }));
  return { status: respuesta.status, cuerpo: await respuesta.json().catch(() => null) };
}

test("Bloque C (función): un técnico que no está en ninguna lista calcula, consulta el piloto y usa el asistente de direcciones", async () => {
  for (const acceso of [undefined, "{}", JSON.stringify({ "cccccccc-0000-4000-8000-000000000003": "home-and-activities" }), "esto no es json"]) {
    const llamadas = preparar({ usuario: T1, acceso });
    const estado = await pedir({ operation: "status" }, T1);
    assert.equal(estado.status, 200, String(acceso));
    const calculo = await pedir({}, T1);
    assert.equal(calculo.status, 200, String(acceso));
    assert.equal(calculo.cuerpo.estimates.filter(Boolean).length, 4);
    assert.ok(llamadas.service.some(x => x[0] === "cc_route_pilot_charge"), "gasta del mismo piloto compartido");
    const sugerencia = await pedir({ operation: "autocomplete", query: "Carrer Prova", kind: "home" }, T1);
    assert.equal(sugerencia.status, 200, "autocompletado de calles para el técnico");
  }
});

test("Bloque C (función): lo que no es técnico activo sigue recibiendo 403 y sin gastar nada", async () => {
  for (const rol of ["admin", "master", "otro"]) {
    const llamadas = preparar({ usuario: T1, rol });
    for (const cuerpo of [{}, { operation: "status" }, { operation: "autocomplete", query: "Carrer Prova", kind: "home" }]) {
      assert.equal((await pedir(cuerpo, T1)).status, 403, rol + " " + JSON.stringify(cuerpo));
    }
    assert.equal(llamadas.service.length, 0, rol + ": no reserva el piloto");
    assert.equal(llamadas.red.length, 0, rol + ": no llama a Geoapify");
  }
  // Quien consta en la lista con alcance reducido no puede usar el domicilio en el asistente (como antes).
  preparar({ usuario: T1, acceso: JSON.stringify({ [T1]: "activities" }) });
  assert.equal((await pedir({ operation: "autocomplete", query: "Carrer Prova", kind: "home" }, T1)).status, 403);
  assert.equal((await pedir({ operation: "autocomplete", query: "Carrer Prova", kind: "keys" }, T1)).status, 200);
});

test("Edge de punta a punta: una dirección que falla no tumba la ruta y el piloto anota paso y proveedor (sin detenerse)", async () => {
  const llamadas = preparar({ usuario: T1, red: geoapify({ rota: ["rota"] }) });
  const { status, cuerpo } = await pedir({}, T1);
  assert.equal(status, 200);
  assert.deepEqual(cuerpo.estimates.map(Boolean), [true, false, false, true], "salida, ida a la cita rota, de la rota a la siguiente y vuelta");
  assert.deepEqual(cuerpo.details.map(x => x ?? null), [null, "search_failed", "other_end_search_failed", null]);
  assert.ok(!JSON.stringify(cuerpo).match(/Rota|sensible|Prova|Casa/i), "la respuesta no lleva direcciones");
  const informe = llamadas.service.find(x => x[0] === "cc_route_pilot_report");
  assert.equal(informe[1].p_error, "geoapify_geocoding_unavailable");
  assert.ok(FAULT_NAMES.includes(informe[1].p_error));
  assert.ok(llamadas.service.some(x => x[0] === "cc_route_pilot_end"), "libera la reserva del piloto");
  assert.ok(!llamadas.service.some(x => x[0] === "cc_route_pilot_report" && /provider_limited|route_estimate/.test(x[1].p_error)));
});

test("index.ts: el error guardado usa paso y proveedor y la lista de acceso ya no es una puerta", () => {
  const index = leer("supabase/functions/my-routes-estimate/index.ts");
  assert.match(index, /import \{ faultName \} from "\.\/fault-name\.mjs";/);
  assert.match(index, /onFault: \(fault: \{ stage: string; kind: string; http: number \| null \}\) => \{/);
  assert.match(index, /: faultName\(detail\) \? faultName\(detail\)!/);
  assert.match(index, /const access = technicianAccess\(Deno\.env\.get\("MY_ROUTES_GEOAPIFY_ACCESS"\), auth\.user\.id\);/);
  assert.doesNotMatch(index, /console\.warn\([^)]*(address|street|query)/i);
});

// ---------------------------------------------------------------- TOA: iPhone, importación directa y fecha
function entornoToa({ ios, portapapeles = "" }) {
  const fuente = leer("app.js");
  const inicio = fuente.indexOf("const toaImportAllowed = ");
  const fin = fuente.indexOf("async function loadMasterAppointments()");
  const cuerpo = fuente.slice(inicio, fin);
  const eventos = [];
  const nodos = new Map();
  const nodo = id => { if (!nodos.has(id)) nodos.set(id, { id, value: "", textContent: "", hidden: false, focus() { eventos.push("foco:" + id); }, scrollIntoView() { eventos.push("scroll:" + id); } }); return nodos.get(id); };
  const lecturas = [];
  const guardadas = [];
  const alcance = {
    activeProfile: { role: "technician" }, activeUser: { id: "u1" }, readToaCode: () => "Q04780", toaPasteAllowed: () => true,
    $: nodo, setVisible: (id, visible) => { nodo(id).hidden = !visible; },
    navigator: { userAgent: ios ? "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)" : "Mozilla/5.0 (Windows NT 10.0)", platform: ios ? "iPhone" : "Win32", maxTouchPoints: ios ? 5 : 0,
      clipboard: { readText: async () => { lecturas.push("readText"); return portapapeles; } } },
    parseToaRoute, toaSummary: ruta => `${ruta.rows.length} actividades`, takePendingToa: () => null,
    appointmentDate: "2026-12-05", selectedAppointmentTeam: "e1", appointmentTeams: [{ id: "e1" }], appointmentPreferences: {},
    selectAppointmentDate: async fecha => { eventos.push("dia:" + fecha); },
    agendaFromActivities: (filas) => ({ installations: filas.map(() => ({})), ignored: [] }),
    saveParsedAgenda: async (parsed, despues) => { guardadas.push(parsed.installations.length); despues(); },
    appointmentNotice: texto => eventos.push("aviso:" + texto), oracleImportFailure: () => eventos.push("fallo"),
    processOracleText: async () => {}, saveOracleText: async () => {},
  };
  const f = new Function(...Object.keys(alcance), "let oracleImportInProgress = false;\n" + cuerpo
    + "\nreturn { toaScriptLoad, importToaScript, importToaTextBox, saveToaScript, toaScriptClose, isIos };");
  return { api: f(...Object.values(alcance)), eventos, nodo, lecturas, guardadas };
}
const ruta = (extra = {}) => JSON.stringify({ format: "enruta-ruta-v2", activities: [{ start: "10:00", type: "Instalación", address: "CARRER PROVA 3", postalCode: CP, locality: "VILAFICTICIA" }], ...extra });

test("iPhone: «TOA · Script» no lee el portapapeles; abre el cuadro de pegado con el foco y a la vista", async () => {
  const t = entornoToa({ ios: true, portapapeles: ruta({ date: "2026-12-04" }) });
  await t.api.importToaScript();
  assert.deepEqual(t.lecturas, [], "en iOS no se llama a readText (globo «Pegar/Buscar»)");
  assert.equal(t.nodo("toaScriptBox").hidden, false);
  assert.match(t.nodo("toaScriptIntro").textContent, /Mantén pulsado en el cuadro y elige «Pegar»/);
  assert.ok(t.eventos.includes("foco:toaScriptText") && t.eventos.includes("scroll:toaScriptBox"));
  assert.deepEqual(t.guardadas, []);
});

test("iPhone: «TOA · Texto» abre el cuadro grande de pegado (sin leer el portapapeles); el resto de equipos sigue leyendo", async () => {
  const t = entornoToa({ ios: true });
  t.api.importToaTextBox();
  assert.equal(t.nodo("manualImport").hidden, false);
  assert.match(t.nodo("manualImportIntro").textContent, /Mantén pulsado en el cuadro y elige «Pegar»/);
  assert.ok(t.eventos.includes("foco:oracleText") && t.eventos.includes("scroll:manualImport"));
  assert.deepEqual(t.lecturas, []);
  const pc = entornoToa({ ios: false, portapapeles: ruta({ date: "2026-12-04" }) });
  await pc.api.importToaScript();
  assert.deepEqual(pc.lecturas, ["readText"]);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(pc.guardadas, [1], "en el ordenador se importa directamente lo que hay en el portapapeles");
});

test("importa DIRECTAMENTE (sin resumen ni «Importar») cuando la ruta trae fecha, en ese día, y lleva la pantalla a la agenda", async () => {
  const t = entornoToa({ ios: true });
  assert.equal(t.api.toaScriptLoad(ruta({ date: "2026-12-04" })), true);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(t.guardadas, [1]);
  assert.ok(t.eventos.includes("dia:2026-12-04"), "cambia al día de la ruta antes de guardar");
  assert.ok(t.eventos.includes("scroll:appointmentDateTitle"), "lleva la pantalla al principio de la agenda del día importado");
  assert.equal(t.nodo("toaScriptBox").hidden, true, "el cuadro se cierra");
  assert.equal(t.nodo("toaScriptSummary").textContent, "");
});

test("sin fecha en la ruta NO se importa a ciegas: el técnico elige el día y solo entonces se guarda", async () => {
  const t = entornoToa({ ios: true });
  assert.equal(t.api.toaScriptLoad(ruta()), true);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(t.guardadas, [], "no se ha guardado nada");
  assert.equal(t.nodo("toaScriptDayBox").hidden, false);
  assert.equal(t.nodo("toaScriptDay").value, "2026-12-05", "propone el día seleccionado");
  assert.match(t.nodo("toaScriptSummary").textContent, /La ruta no trae fecha: elige el día/);
  assert.equal(t.nodo("toaScriptImport").hidden, false);
  t.nodo("toaScriptDay").value = "2026-12-07";
  await t.api.saveToaScript();
  assert.deepEqual(t.guardadas, [1]);
  assert.ok(t.eventos.includes("dia:2026-12-07"));
  // Sin elegir un día válido, tampoco.
  const otra = entornoToa({ ios: true });
  otra.api.toaScriptLoad(ruta());
  otra.nodo("toaScriptDay").value = "";
  await otra.api.saveToaScript();
  assert.deepEqual(otra.guardadas, []);
  assert.ok(otra.eventos.some(x => x.startsWith("aviso:Elige el día")));
});

test("una ruta no válida no importa nada y deja el cuadro de pegado abierto con el motivo", () => {
  const t = entornoToa({ ios: true });
  assert.equal(t.api.toaScriptLoad("esto no es una ruta"), false);
  assert.deepEqual(t.guardadas, []);
  assert.equal(t.nodo("toaScriptBox").hidden, false);
  assert.match(t.nodo("toaScriptSummary").textContent, /no es una ruta de TOA válida|no es JSON/);
});

test("app.js: pegar en el cuadro importa solo; el enlace «Enviar a EnRuta» también; el iPhone no depende del portapapeles", () => {
  const app = leer("app.js");
  assert.match(app, /\$\("toaScriptText"\)\.addEventListener\("paste", \(event\) => \{[\s\S]*?toaScriptLoad\(text\);/);
  assert.match(app, /\$\("oracleText"\)\.addEventListener\("paste", \(event\) => \{[\s\S]*?void processOracleText\(\);/);
  assert.match(app, /if \(!isIos\(\)\) \{ try \{ text = await navigator\.clipboard\.readText\(\); \} catch \{ text = ""; \} \}/);
  assert.match(app, /if \(!toaScriptLoad\(text\)\) appointmentNotice\("El enlace de TOA no traía una ruta válida\.", "error"\);/, "el enlace usa la misma importación directa");
  assert.match(app, /await saveParsedAgenda\(parsed, toaScriptClose\);\s*showImportedAgenda\(\);/);
  const html = leer("index.html");
  assert.match(html, /<div id="toaScriptDayBox" class="hidden"><label for="toaScriptDay">Día de la ruta<\/label><input id="toaScriptDay" type="date"><\/div>/);
  assert.match(html, /<button id="toaScriptLoad" class="button primary" type="button">Importar<\/button>/);
  assert.match(html, /<p id="toaScriptIntro">Mantén pulsado en el cuadro y elige «Pegar»/);
});

test("el enlace «Enviar a EnRuta» con la ruta en el fragmento se lee igual (sin cambios en el formato)", () => {
  const texto = ruta({ date: "2026-12-04" });
  const fragmento = "#toa=" + Buffer.from(texto, "utf8").toString("base64url");
  assert.equal(decodeToaFragment(fragmento), texto);
});

test("sesión: un fallo del servidor (5xx) al comprobar la sesión no la cierra; el nombre de la sesión no cambia entre versiones", () => {
  const app = leer("app.js");
  assert.match(app, /userError\.status === 0 \|\| userError\.status >= 500 \|\| navigator\.onLine === false/);
  assert.match(app, /storageKey: "confirmar-citas-v2-auth-session"/);
  assert.doesNotMatch(app, /APP_BUILD[^\n]*(signOut|removeItem)/);
  assert.doesNotMatch(leer("release-update.mjs"), /signOut|removeItem|localStorage|sessionStorage/);
});

test("versión 3routes40 publicada en la web y ninguna referencia a la anterior", () => {
  assert.match(leer("index.html"), /<meta name="app-build" content="3routes40">/);
  assert.match(leer("app.js"), /const APP_BUILD = "3routes40";/);
  for (const archivo of fs.readdirSync(new URL("../", import.meta.url)).filter(nombre => /\.(?:mjs|js|html)$/.test(nombre))) {
    assert.doesNotMatch(leer(archivo), /3routes38/, archivo);
  }
});
