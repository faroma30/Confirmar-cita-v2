// CONFIRMAR_CITAS-049: bloque 0 (el cálculo del técnico no se ve afectado por la puerta del Administrador), jefe de equipo
// sin direcciones privadas, «Calcular ruta» solo para el Administrador y migración. Datos 100 % ficticios, sin red ni Supabase.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";
import { adminRouteInputs, adminRouteRejection, adminRouteTarget } from "../supabase/functions/my-routes-estimate/admin-route.mjs";
import { journeyAddresses, journeyFingerprint } from "../supabase/functions/my-routes-estimate/core.mjs";
import { buildLegs, combineActivities, formatRouteLocation, locationlessEdits } from "../my-routes.mjs";
import { legSignatures, signatureTexts } from "../my-routes-saved.mjs";
import { adminRouteBatch, adminRouteBody, calculateStaffRoute, legsToRequest } from "../admin-route-calc.mjs";
import { buildStaffRoute, createStaffRoutesUI, MASTER_VE_DIRECCIONES_DE_CITAS } from "../staff-routes-ui.mjs";

const leer = archivo => fs.readFileSync(new URL("../" + archivo, import.meta.url), "utf8");
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

// ---------------------------------------------------------------- Edge: puerta del Administrador
const ADMIN = "aaaaaaaa-0000-4000-8000-000000000001";
const TECH = "bbbbbbbb-0000-4000-8000-000000000002";
const OTRO = "cccccccc-0000-4000-8000-000000000003";
const MASTER = "dddddddd-0000-4000-8000-000000000004";
const FECHA = "2026-12-03";
const perfilAdmin = { role: "admin", status: "active", must_change_password: false, activation_verified_at: "2026-11-01T00:00:00Z", sessions_invalid_before: null };
const perfilMaster = { ...perfilAdmin, role: "master" };

test("admin-route: solo un UUID en minúsculas es un técnico; la respuesta del personal se valida", () => {
  assert.equal(adminRouteTarget(TECH), TECH);
  for (const mal of [undefined, null, 5, "", "TEC", TECH.toUpperCase(), TECH + "x", [TECH]]) assert.equal(adminRouteTarget(mal), null, String(mal));
  assert.equal(adminRouteInputs(null), null);
  assert.equal(adminRouteInputs({ locations: {}, appointments: {}, ignored: [] }), null);
  const bien = adminRouteInputs({ locations: { home: { street: "Calle Uno", municipality: "Villa" }, margin: 15 }, appointments: [], ignored: [] });
  assert.equal(bien.preferences.margin, 15);
  assert.deepEqual(Object.keys(bien.preferences).sort(), ["home", "keys", "margin", "tourline"]);
  assert.equal(adminRouteInputs({ locations: {}, appointments: [], ignored: [] }).preferences.margin, 10);
});
test("admin-route: Administrador activo sí; Master, técnico, cuenta sin activar, sesión invalidada y error no", async () => {
  const ahora = Math.floor(Date.now() / 1000);
  const con = perfil => adminRouteRejection(async () => ({ data: perfil, error: null }), { iat: ahora });
  assert.equal(await con(perfilAdmin), null);
  for (const perfil of [perfilMaster, { ...perfilAdmin, role: "technician" }, { ...perfilAdmin, must_change_password: true },
    { ...perfilAdmin, activation_verified_at: null }, { ...perfilAdmin, status: "disabled" }, null,
    { ...perfilAdmin, sessions_invalid_before: new Date((ahora + 60) * 1000).toISOString() }]) {
    assert.equal((await con(perfil)).status, 403);
  }
  assert.equal((await adminRouteRejection(async () => ({ data: null, error: { code: "x" } }), { iat: ahora })).status, 503);
});

// ---------------------------------------------------------------- Edge: index.ts de punta a punta (con dobles locales)
register(new URL("./fixtures/edge-hooks.mjs", import.meta.url));
let handler = null;
const entorno = {};
globalThis.Deno = { serve: h => { handler = h; }, env: { get: nombre => entorno[nombre] } };
await import("../supabase/functions/my-routes-estimate/index.ts");
assert.equal(typeof handler, "function");

const CASA = { street: "Calle Sintética", number: "10", municipality: "Madrid", postalCode: "28000" };
const LLAVES = { street: "Calle Llaves", number: "3", municipality: "Madrid", postalCode: "28001" };
const cita = { id: "c1", scheduled_time: "10:00", scheduled_end_time: "11:00", full_address: "Calle Prueba 12", postal_code: "28000", population: "Madrid", status: "pending", source_missing: false };
const preferencias = { home: CASA, keys: LLAVES, tourline: null, margin: 10 };
const ubicacion = (p, cambios = {}) => ({ country_code: "es", postcode: p.get("postcode") ?? "28000", city: p.get("city"), street: p.get("street"),
  housenumber: p.get("housenumber"), lat: 40 + parseInt(p.get("housenumber"), 10) / 1000, lon: -3, result_type: "building",
  rank: { confidence: 0.95, match_type: "full_match" }, ...cambios });

function preparar({ usuario, perfil = null, staff = null, acceso = {} }) {
  const llamadas = { cliente: [], service: [], red: [] };
  entorno.MY_ROUTES_GEOAPIFY_APPROVED = "yes";
  entorno.MY_ROUTES_GEOAPIFY_KEY = "clave-ficticia";
  entorno.MY_ROUTES_GEOAPIFY_MANUAL_FREE_PILOT = "yes";
  entorno.MY_ROUTES_CARTOCIUDAD = "no";
  entorno.MY_ROUTES_GEOAPIFY_ACCESS = JSON.stringify({ [TECH]: "home-and-activities", ...acceso });
  globalThis.__edge = {
    service: llamadas.service,
    serviceAnswer: name => name === "cc_route_pilot_status"
      ? { data: { stopped: false, active: true, quotaVerifiedAt: new Date().toISOString(), externalUsageAtVerification: 0 }, error: null }
      : name === "cc_route_budget_wait" ? { data: { waitSeconds: 0 }, error: null } : { data: true, error: null },
    user: { user: { id: usuario }, claims: { iat: Math.floor(Date.now() / 1000), sub: usuario }, client: { rpc: async (name, args) => {
      llamadas.cliente.push([name, args]);
      if (name === "cc_my_profile") return { data: perfil, error: null };
      // La base solo responde a un técnico activo (cc_my_route_locations_v2: current_app_role() = technician); CONFIRMAR_CITAS-054.
      if (name === "cc_my_route_locations_v2") return perfil && perfil.role !== "technician" ? { data: null, error: { code: "42501" } } : { data: preferencias, error: null };
      if (name === "cc_my_appointments") return { data: [cita], error: null };
      if (name === "cc_my_ignored_interventions") return { data: [], error: null };
      if (name === "cc_staff_technician_route_day") return staff ?? { data: null, error: { code: "42501" } };
      return { data: null, error: { code: "x" } };
    } } },
  };
  globalThis.fetch = async url => {
    llamadas.red.push(url.pathname);
    const p = url.searchParams;
    if (p.has("housenumber")) return Response.json({ results: [ubicacion(p)] });
    return Response.json({ features: [{ properties: { distance: 1200, time: 240 } }] });
  };
  return llamadas;
}
async function pedir(cuerpo, usuario) {
  const direcciones = journeyAddresses(preferencias, [cita], []);
  const respuesta = await handler(new Request("https://local.invalid/functions/v1/my-routes-estimate", {
    method: "POST", body: JSON.stringify({ date: FECHA, fingerprint: await journeyFingerprint(direcciones), expectedActor: usuario, ...cuerpo }),
  }));
  return { status: respuesta.status, cuerpo: await respuesta.json().catch(() => null) };
}
const staffOk = { data: { locations: preferencias, appointments: [cita], ignored: [], legs: [] }, error: null };

test("Bloque 0: el camino del técnico NO cambia con la puerta del Administrador presente (calcula, reserva y cobra como antes)", async () => {
  const llamadas = preparar({ usuario: TECH });
  const { status, cuerpo } = await pedir({}, TECH);
  assert.equal(status, 200);
  assert.equal(cuerpo.estimates.filter(Boolean).length, 2, "dos tramos calculados (ida y regreso)");
  assert.deepEqual(llamadas.cliente.map(x => x[0]), ["cc_my_route_locations_v2", "cc_my_appointments", "cc_my_ignored_interventions"]);
  assert.ok(!llamadas.cliente.some(x => x[0] === "cc_my_profile" || x[0] === "cc_staff_technician_route_day"), "el técnico no pasa por la puerta del Administrador");
  assert.equal(llamadas.service.find(x => x[0] === "cc_route_pilot_begin")[1].p_actor, TECH);
  assert.ok(llamadas.red.includes("/v1/routing"));
});
test("Bloque 0: un técnico que pide el cálculo de otro, y un Master, reciben 403 sin gastar nada", async () => {
  for (const [usuario, perfil, acceso] of [[TECH, null, {}], [MASTER, perfilMaster, {}], [OTRO, { ...perfilAdmin, role: "technician" }, { [OTRO]: "activities" }]]) {
    const llamadas = preparar({ usuario, perfil, staff: staffOk, acceso });
    const { status } = await pedir({ technicianId: TECH }, usuario);
    assert.equal(status, 403, usuario);
    assert.ok(!llamadas.cliente.some(x => x[0] === "cc_staff_technician_route_day"), "no lee la agenda de otro");
    assert.equal(llamadas.service.length, 0, "no reserva el piloto");
    assert.equal(llamadas.red.length, 0, "no llama a Geoapify");
  }
});
test("Bloque 2: el Administrador calcula la ruta de un técnico con los mismos límites del piloto (reserva a su nombre)", async () => {
  const llamadas = preparar({ usuario: ADMIN, perfil: perfilAdmin, staff: staffOk });
  const { status, cuerpo } = await pedir({ technicianId: TECH }, ADMIN);
  assert.equal(status, 200);
  assert.equal(cuerpo.estimates.filter(Boolean).length, 2);
  assert.deepEqual(llamadas.cliente.map(x => x[0]), ["cc_my_profile", "cc_staff_technician_route_day"]);
  assert.deepEqual(llamadas.cliente[1][1], { p_technician_id: TECH, p_work_date: FECHA });
  assert.equal(llamadas.service.find(x => x[0] === "cc_route_pilot_begin")[1].p_actor, ADMIN);
  assert.ok(llamadas.service.some(x => x[0] === "cc_route_pilot_charge"), "cobra del mismo piloto");
  assert.ok(!llamadas.cliente.some(x => x[0] === "cc_my_route_locations_v2"), "no lee las ubicaciones del propio Administrador");
});
test("Bloque 2: sin técnico válido, sin agenda o sin permiso, el Administrador no gasta nada", async () => {
  for (const [cuerpo, staff, esperado] of [
    [{ technicianId: "no-es-uuid" }, staffOk, 400], [{ technicianId: TECH.toUpperCase() }, staffOk, 400],
    [{ technicianId: TECH }, { data: null, error: { code: "42501" } }, 403], [{ technicianId: TECH }, { data: null, error: { code: "22023" } }, 400],
    [{ technicianId: TECH }, { data: { locations: {} }, error: null }, 503]]) {
    const llamadas = preparar({ usuario: ADMIN, perfil: perfilAdmin, staff });
    const { status } = await pedir(cuerpo, ADMIN);
    assert.equal(status, esperado, JSON.stringify(cuerpo));
    assert.equal(llamadas.service.length, 0);
    assert.equal(llamadas.red.length, 0);
  }
  // `technicianId` no se admite en el buscador de direcciones (CartoCiudad activado): solicitud no válida.
  entorno.MY_ROUTES_CARTOCIUDAD = "yes";
  const buscador = preparar({ usuario: ADMIN, perfil: perfilAdmin, staff: staffOk });
  entorno.MY_ROUTES_CARTOCIUDAD = "yes";
  assert.equal((await pedir({ operation: "suggest", query: "Calle Uno", technicianId: TECH }, ADMIN)).status, 400);
  assert.equal(buscador.service.length, 0);
  // Un Administrador sin `technicianId` sigue como antes: no es técnico del piloto, 403.
  const llamadas = preparar({ usuario: ADMIN, perfil: perfilAdmin, staff: staffOk });
  assert.equal((await pedir({}, ADMIN)).status, 403);
  assert.equal(llamadas.service.length, 0);
});
test("Bloque 2: pedir solo algunos tramos (`only`) funciona para el Administrador", async () => {
  const llamadas = preparar({ usuario: ADMIN, perfil: perfilAdmin, staff: staffOk });
  const { status, cuerpo } = await pedir({ technicianId: TECH, only: [0] }, ADMIN);
  assert.equal(status, 200);
  assert.equal(cuerpo.estimates.filter(Boolean).length, 1);
  assert.equal(llamadas.red.filter(ruta => ruta === "/v1/routing").length, 1);
});

// ---------------------------------------------------------------- Ver Mis rutas: jefe de equipo sin direcciones privadas
const PH = { casa: "Casa privada, oculta", llaves: "Recogida de llaves privada, oculta" };
const marcas = { home: { street: "Casa privada", municipality: "oculta" }, keys: { street: "Recogida de llaves privada", municipality: "oculta" }, tourline: null, margin: 10 };
const citas = [
  { id: "c1", scheduled_time: "09:00", scheduled_end_time: "10:00", population: "Villaficticia", status: "pending", source_missing: false, full_address: "Carrer Inventat 5", postal_code: "17002" },
  { id: "c2", scheduled_time: "12:00", scheduled_end_time: "13:00", population: "Villaficticia", status: "pending", source_missing: false, full_address: "Carrer Fals 7", postal_code: "17003" },
];
const agenda = [{ time: "08:30", type: "Recogida de llaves" }];
const nodo = (tag = "") => ({
  tag, children: [], value: "", hidden: false, disabled: false, textContent: "", events: {}, open: false, attributes: {}, id: "", className: "", parent: null,
  classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, toggle(c, on) { on ? this._s.add(c) : this._s.delete(c); }, contains(c) { return this._s.has(c); } },
  addEventListener(nombre, fn) { this.events[nombre] = fn; }, setAttribute(n, v) { this.attributes[n] = String(v); },
  append(...ns) { for (const n of ns) { if (typeof n !== "string") n.parent = this; this.children.push(n); } },
  replaceChildren(...ns) { this.children.length = 0; this.append(...ns); }, showModal() { this.open = true; }, close() { this.open = false; this.events.close?.(); },
});
const textos = raiz => { const s = []; const r = n => { if (typeof n === "string") { s.push(n); return; } if (n.textContent) s.push(n.textContent); n.children.forEach(r); }; r(raiz); return s; };
function pantalla() {
  const ids = new Map(); const creados = [];
  globalThis.document = { createElement: tag => { const n = nodo(tag); creados.push(n); return n; } };
  return { $: id => { if (!ids.has(id)) ids.set(id, nodo()); return ids.get(id); }, creados };
}
const tecnico = { user_id: TECH, display_name: "Técnica Ficticia" };
// Lo que haría la base para el Master: las huellas con las direcciones reales (aquí, con las del técnico ficticio).
async function baseDelMaster(textos_) {
  const real = { home: CASA, keys: LLAVES };
  const legsReales = buildLegs(formatRouteLocation(CASA), combineActivities(citas, agenda, real));
  const duraciones = [900, 300, 1800, 1200];
  const guardado = [];
  for (const [i, leg] of legsReales.entries()) guardado.push({ ...(await legSignatures(TECH, leg)), t: "2026-12-03T06:30:00.000Z", d: duraciones[i], m: 1000 * (i + 1) });
  const sustituir = t => t === PH.casa ? formatRouteLocation(CASA) : t === PH.llaves ? formatRouteLocation(LLAVES) : t;
  const huella = async (desde, hasta) => legSignatures(TECH, { from: { address: sustituir(desde) }, to: { address: sustituir(hasta) } });
  return Promise.all(textos_.map(async ([agendaDesde, agendaHasta, usadaDesde, usadaHasta]) => {
    const { a } = await huella(agendaDesde, agendaHasta);
    const { s } = await huella(usadaDesde, usadaHasta);
    const hallado = guardado.find(g => g.a === a);
    if (!hallado) return null;
    const { a: _a, s: _s, ...resto } = hallado;
    return { ...resto, match: hallado.s === s };
  }));
}
test("Jefe de equipo: ve las citas con su dirección y los tiempos, y solo marcas donde iría una dirección privada", async () => {
  assert.equal(MASTER_VE_DIRECCIONES_DE_CITAS, true);
  const { $ } = pantalla();
  const llamadas = [];
  const ui = createStaffRoutesUI({
    $, getProfile: () => ({ role: "master" }), getUser: () => ({ id: MASTER }), notify() {}, now: () => new Date("2026-12-03T07:00:00Z"),
    rpc: async (nombre, args) => {
      llamadas.push([nombre, args]);
      if (nombre === "cc_master_technician_route_day") return { data: { appointments: citas, ignored: agenda, locations: marcas }, error: null };
      if (nombre === "cc_master_route_leg_results") return { data: await baseDelMaster(args.p_legs), error: null };
      return { data: null, error: { code: "42501" } };
    },
  });
  ui.bind();
  await ui.open(tecnico);
  assert.deepEqual(llamadas.map(x => x[0]), ["cc_master_technician_route_day", "cc_master_route_leg_results"], "solo las dos funciones del jefe de equipo");
  const visto = textos($("staffRoutesList")).join("\n");
  assert.match(visto, /Carrer Inventat 5/, "ve la dirección de las citas");
  assert.match(visto, /Carrer Fals 7/);
  assert.match(visto, /Recogida de llaves/);
  assert.match(visto, /Sale de casa a las 08:05/);
  assert.match(visto, /Vuelve a casa hacia las 13:20/);
  assert.match(visto, /Llegada estimada: 10:30/);
  assert.match(visto, /Regreso a casa/);
  for (const secreto of ["Avenida", "Calle Sintética", "Calle Llaves", "28001", "oculta"]) assert.ok(!visto.includes(secreto), "no ve «" + secreto + "»");
  // A la base solo viajan textos con marcas, nunca las direcciones privadas.
  assert.ok(!JSON.stringify(llamadas).includes("Calle Sintética") && !JSON.stringify(llamadas).includes("Calle Llaves"));
  assert.equal($("staffRoutesCalculate").classList.contains("hidden"), true, "el jefe de equipo no tiene «Calcular ruta»");
});
function uiMaster(resultados) {
  const { $ } = pantalla();
  const ui = createStaffRoutesUI({
    $, getProfile: () => ({ role: "master" }), getUser: () => ({ id: MASTER }), notify() {}, now: () => new Date("2026-12-03T07:00:00Z"),
    rpc: async nombre => nombre === "cc_master_technician_route_day"
      ? { data: { appointments: citas, ignored: agenda, locations: marcas }, error: null } : resultados(),
  });
  ui.bind();
  return { $, ui };
}
test("Jefe de equipo: sin cálculo guardado dice «Sin ruta calculada»; un casado no válido o con error no enseña nada", async () => {
  const sin = uiMaster(() => ({ data: [null, null, null, null], error: null }));
  await sin.ui.open(tecnico);
  assert.match(sin.$("staffRoutesNotice").textContent, /Sin ruta calculada/);
  assert.ok(!textos(sin.$("staffRoutesList")).join(String.fromCharCode(10)).includes("🚗"));
  for (const respuesta of [{ data: [{ d: 1 }], error: null }, { data: null, error: { code: "42501" } }, { data: "x", error: null }]) {
    const malo = uiMaster(() => respuesta);
    await malo.ui.open(tecnico);
    assert.equal(malo.$("staffRoutesList").children.length, 0);
    assert.match(malo.$("staffRoutesNotice").textContent, /No se pudo mostrar/);
  }
});

// ---------------------------------------------------------------- «Calcular ruta» solo para el Administrador
const datosAdmin = { appointments: citas, ignored: agenda, legs: [], locations: { home: CASA, keys: LLAVES, tourline: null, margin: 10 } };
test("Calcular ruta: pide solo lo que falta, guarda como ruta del técnico y usa solo la función del piloto", async () => {
  const ruta = await buildStaffRoute(TECH, datosAdmin);
  assert.equal(legsToRequest(ruta).length, 4);
  const peticiones = [];
  const guardados = [];
  const invoke = async (nombre, { body }) => {
    peticiones.push([nombre, body]);
    const ahora = "2026-12-03T08:00:00.000Z";
    return { data: { estimates: ruta.legs.map((_, i) => ({ durationSeconds: 600 + i, distanceMeters: 1000 + i, calculatedAt: ahora })),
      reasons: ruta.legs.map(() => null), retryAfterSeconds: 60 }, error: null };
  };
  const rpc = async (nombre, args) => { guardados.push([nombre, args]); return { data: true, error: null }; };
  const salida = await calculateStaffRoute({ invoke, rpc, adminId: ADMIN, technicianId: TECH, date: FECHA, route: ruta, now: () => new Date("2026-12-03T08:00:00Z") });
  assert.deepEqual(salida, { status: "done", requested: 4, calculated: 4, retryAfterSeconds: 60 });
  assert.equal(peticiones.length, 1);
  assert.equal(peticiones[0][0], "my-routes-estimate");
  const cuerpo = peticiones[0][1];
  assert.equal(cuerpo.technicianId, TECH);
  assert.equal(cuerpo.expectedActor, ADMIN);
  assert.equal(cuerpo.only, undefined, "todos los tramos pendientes: sin `only`");
  assert.match(cuerpo.fingerprint, /^[a-f0-9]{64}$/);
  assert.deepEqual(guardados.map(x => x[0]), ["cc_admin_save_technician_route_day"]);
  assert.equal(guardados[0][1].p_technician_id, TECH);
  assert.equal(guardados[0][1].p_work_date, FECHA);
  assert.equal(guardados[0][1].p_legs.length, 4);
  for (const registro of guardados[0][1].p_legs) assert.deepEqual(Object.keys(registro).sort().filter(k => !["ap", "src"].includes(k)), ["a", "d", "m", "s", "t"]);
  // Mismas huellas que Mis rutas del técnico: el técnico ve el resultado al abrir Mis rutas.
  const firmas = await Promise.all(ruta.legs.map(leg => legSignatures(TECH, leg)));
  assert.deepEqual(guardados[0][1].p_legs.map(r => r.a).sort(), firmas.map(f => f.a).sort());
  // El cuerpo coincide con la huella del servidor (misma cadena de direcciones).
  const servidor = await journeyFingerprint(journeyAddresses({ home: CASA, keys: LLAVES, tourline: null }, citas, agenda, new Map(ruta.outside)));
  assert.equal(cuerpo.fingerprint, servidor);
});
test("Calcular ruta: con todo calculado no pide nada; con solo algunos tramos, pide `only`", async () => {
  const completa = await buildStaffRoute(TECH, datosAdmin);
  const conRegistros = { ...datosAdmin, legs: [] };
  for (const [i, leg] of completa.legs.entries()) conRegistros.legs.push({ ...(await legSignatures(TECH, leg)), t: "2026-12-03T06:30:00.000Z", d: 100 + i, m: 1000 });
  const calculada = await buildStaffRoute(TECH, conRegistros);
  assert.equal(legsToRequest(calculada).length, 0);
  assert.deepEqual(await calculateStaffRoute({ invoke: async () => assert.fail("no pide nada"), rpc: async () => assert.fail("no guarda"),
    adminId: ADMIN, technicianId: TECH, date: FECHA, route: calculada }), { status: "nothing" });
  const parcial = { ...datosAdmin, legs: conRegistros.legs.slice(0, 2) };
  const ruta = await buildStaffRoute(TECH, parcial);
  assert.deepEqual(legsToRequest(ruta), [2, 3]);
  const cuerpo = await adminRouteBody({ adminId: ADMIN, technicianId: TECH, date: FECHA, route: ruta, requested: [2, 3] });
  assert.deepEqual(cuerpo.only, [2, 3]);
});
test("Calcular ruta: los errores del servicio se dicen en claro y no se guarda nada", async () => {
  const ruta = await buildStaffRoute(TECH, datosAdmin);
  let guardado = 0;
  const rpc = async () => { guardado++; return { data: true, error: null }; };
  for (const [estado, texto] of [[403, /Solo el Administrador/], [429, /no se puede calcular/i], [409, /agenda cambió/], [503, /desactivado/]]) {
    const invoke = async () => ({ data: null, error: { context: { status: estado } } });
    const salida = await calculateStaffRoute({ invoke, rpc, adminId: ADMIN, technicianId: TECH, date: FECHA, route: ruta });
    assert.equal(salida.status, "error");
    assert.match(salida.message, texto);
  }
  assert.equal((await calculateStaffRoute({ invoke: async () => { throw new Error("red"); }, rpc, adminId: ADMIN, technicianId: TECH, date: FECHA, route: ruta })).status, "error");
  const sinGuardar = await calculateStaffRoute({ invoke: async () => ({ data: { estimates: [] }, error: null }), rpc: async () => ({ data: false, error: null }),
    adminId: ADMIN, technicianId: TECH, date: FECHA, route: ruta });
  assert.match(sinGuardar.message, /no se pudo guardar/);
  assert.equal(guardado, 0);
  assert.equal(adminRouteBatch({ estimates: [null, null] }, 2).length, 2);
});
test("Calcular ruta en pantalla: solo el Administrador ve el botón; confirma antes de gastar y no lo hace sin confirmar", async () => {
  for (const [rol, visible] of [["admin", true], ["master", false]]) {
    const { $ } = pantalla();
    const llamadas = [];
    const preguntas = [];
    const ui = createStaffRoutesUI({
      $, getProfile: () => ({ role: rol }), getUser: () => ({ id: rol === "admin" ? ADMIN : MASTER }), notify() {}, now: () => new Date("2026-12-03T07:00:00Z"),
      // 058: al abrir, el Administrador consulta el estado del piloto («status»); eso no cuenta como calcular.
      invoke: async (...a) => { if (a[1]?.body?.operation !== "status") llamadas.push(a); return { data: null, error: { context: { status: 503 } } }; },
      confirmAction: texto => { preguntas.push(texto); return false; },
      rpc: async nombre => nombre === "cc_staff_technician_route_day" ? { data: datosAdmin, error: null }
        : nombre === "cc_master_technician_route_day" ? { data: { appointments: citas, ignored: agenda, locations: marcas }, error: null }
          : { data: [], error: null },
    });
    ui.bind();
    await ui.open(tecnico);
    assert.equal(!$("staffRoutesCalculate").classList.contains("hidden"), visible, rol);
    await $("staffRoutesCalculate").events.click?.();
    await pause(10);
    assert.equal(llamadas.length, 0, "sin confirmar no se llama al servicio");
    if (visible) { assert.equal(preguntas.length, 1); assert.match(preguntas[0], /1\.000 créditos y 200 consultas/); } else assert.equal(preguntas.length, 0);
  }
});

// ---------------------------------------------------------------- Migración
test("Migración 049: función del Master sin direcciones privadas ni huellas; casado dentro de la base; guardado solo del Administrador", () => {
  const sql = leer("supabase/migrations/20261203130000_staff_route_049.sql");
  const cuerpo = sql.slice(sql.indexOf("-- >>> cuerpo"), sql.indexOf("-- <<< cuerpo"));
  const nombres = [...cuerpo.matchAll(/create (?:or replace )?function ([a-z_.]+)\(/g)].map(m => m[1]);
  assert.deepEqual(nombres, ["confirmar_citas.route_location_text", "public.cc_staff_technician_route_day", "public.cc_master_technician_route_day",
    "public.cc_master_route_leg_results", "public.cc_admin_save_technician_route_day"]);
  assert.ok(!/\b(alter|truncate)\b|drop (?:table|column|policy)|create (?:table|policy)/i.test(cuerpo.replace(/--.*$/gm, "")), "ni tablas ni RLS");
  // 1. La del 048 pasa a ser solo del Administrador.
  const staff = cuerpo.slice(cuerpo.indexOf("public.cc_staff_technician_route_day"), cuerpo.indexOf("-- 2."));
  assert.match(staff, /v_role::text <> 'admin'/);
  assert.ok(!/master/.test(staff.replace(/--.*$/gm, "")), "ya no hay rama de Master");
  // 2. La del Master no devuelve ninguna dirección privada ni huellas ni teléfonos.
  const master = cuerpo.slice(cuerpo.indexOf("create function public.cc_master_technician_route_day"), cuerpo.indexOf("-- 3."));
  assert.match(master, /is_technician_in_my_team\(p_technician_id\)/);
  assert.match(master, /is_team_master\(a\.team_id\)/);
  assert.match(master, /jsonb_build_object\('street', 'Casa privada', 'municipality', 'oculta'\)/);
  assert.match(master, /return jsonb_build_object\('appointments', v_appointments, 'ignored', v_ignored, 'locations', v_locations\);/);
  assert.ok(!/'legs'|home_location\)|key_pickup_location\)|tourline_location\)/.test(master.slice(master.indexOf("return jsonb_build_object"))), "no devuelve huellas ni ubicaciones reales");
  assert.ok(!/phone|private_note|cancellation_reason|prospect_ref|customer_name/.test(master.replace(/--.*$/gm, "")), "ni teléfono, ni notas, ni nombre del cliente");
  // 3. El casado: huellas con el mismo formato que Mis rutas y sin devolverlas.
  const casado = cuerpo.slice(cuerpo.indexOf("create function public.cc_master_route_leg_results"), cuerpo.indexOf("-- 4."));
  assert.match(casado, /'\["agenda",'/);
  assert.match(casado, /'\["usada",'/);
  assert.match(casado, /encode\(sha256\(convert_to\(/);
  assert.match(casado, /\(v_item - 'a' - 's'\)/, "se quitan las huellas de lo que se devuelve");
  assert.ok(!/\binsert\b|\bupdate\b|\bdelete\b/i.test(casado.replace(/--.*$/gm, "")), "solo lee");
  // 4. Guardar: solo Administrador; mismas validaciones que el técnico.
  const guardar = cuerpo.slice(cuerpo.indexOf("create function public.cc_admin_save_technician_route_day"), cuerpo.indexOf("revoke all on function public.cc_master_technician_route_day"));
  assert.match(guardar, /current_app_role\(\)::text is distinct from 'admin'/);
  assert.match(guardar, /octet_length\(p_legs::text\) > 60000/);
  assert.match(guardar, /\^\[a-f0-9\]\{64\}\$/);
  assert.match(guardar, /p_work_date < v_today or p_work_date > v_today \+ 1/);
  for (const f of ["cc_master_technician_route_day(uuid, date)", "cc_master_route_leg_results(uuid, date, jsonb)", "cc_admin_save_technician_route_day(uuid, date, jsonb)"]) {
    assert.ok(cuerpo.includes(`public.${f}`), f);
  }
  assert.match(cuerpo, /from public, anon, authenticated, service_role;\s*grant execute on function public\.cc_master_technician_route_day/);
  const vuelta = leer("supabase/rollback/rollback_20261203130000_staff_route_049.sql");
  assert.equal([...vuelta.matchAll(/drop function if exists ([a-z_.]+)\(/g)].map(m => m[1]).join(), "public.cc_admin_save_technician_route_day,public.cc_master_route_leg_results,public.cc_master_technician_route_day,confirmar_citas.route_location_text");
  assert.match(vuelta, /v_role::text not in \('admin', 'master'\)/, "la vuelta atrás deja la función del 048 con Master");
  assert.match(leer("supabase/tests/isolated/staff-route-049-isolated.sql"), /^rollback;/m);
});
test("Aplicación: versión 3routes47, archivos nuevos publicados y la ruta del técnico no cambia", () => {
  assert.match(leer("index.html"), /content="3routes47"/);
  const flujo = leer(".github/workflows/pages.yml");
  assert.match(flujo, /^\s+admin-route-calc\.mjs\s*$/m);
  assert.match(flujo, /^\s+staff-routes-ui\.mjs\s*$/m);
  const edge = leer("supabase/functions/my-routes-estimate/index.ts");
  assert.match(edge, /const access = technicianAccess\(Deno\.env\.get\("MY_ROUTES_GEOAPIFY_ACCESS"\), auth\.user\.id\);/);
  // Todo lo nuevo del Administrador cuelga de `technicianId`; sin él, nada cambia.
  assert.match(edge, /if \(input\.technicianId !== undefined\) \{/);
  assert.match(edge, /\["date", "fingerprint", "expectedActor", "edits", "useHome", "only", "technicianId"\]/);
  assert.equal(leer("my-routes-cloud.mjs").includes("technicianId"), false, "el cliente del técnico no envía technicianId");
  assert.deepEqual(signatureTexts({ from: { address: "A" }, to: { key: "k", agendaAddress: "B", address: "C" } }), ["A", "B", "A", "C"]);
});
void locationlessEdits;
