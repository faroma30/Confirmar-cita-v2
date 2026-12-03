// CONFIRMAR_CITAS-048: buscador de direcciones para el Administrador y «Ver Mis rutas» (Administrador y jefes de equipo).
// Sin red ni Supabase. Datos ficticios.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import { adminSuggestRejection } from "../supabase/functions/my-routes-estimate/admin-suggest.mjs";
import { createCloudAddressSuggest } from "../my-routes-cloud.mjs";
import { createAdminLocationsUI } from "../admin-locations-ui.mjs";
import { buildStaffRoute, createStaffRoutesUI, MASTER_VE_DIRECCIONES_DE_CITAS } from "../staff-routes-ui.mjs";
import { buildLegs, combineActivities, formatRouteLocation, locationlessEdits } from "../my-routes.mjs";
import { legSignatures } from "../my-routes-saved.mjs";

const leer = ruta => fs.readFileSync(new URL("../" + ruta, import.meta.url), "utf8");

// ---------------------------------------------------------------- Edge: solo `suggest` para el Administrador
const perfil = (extra = {}) => ({ role: "admin", status: "active", must_change_password: false,
  activation_verified_at: "2026-12-01T10:00:00Z", sessions_invalid_before: null, ...extra });
const ahora = Math.floor(Date.now() / 1000);

test("Edge: un Administrador activo y verificado puede buscar direcciones", async () => {
  assert.equal(await adminSuggestRejection(async () => ({ data: perfil(), error: null }), { iat: ahora }), null);
});
test("Edge: Master, técnico, cuenta sin activar, sesión anterior a la invalidación y errores quedan fuera", async () => {
  for (const data of [perfil({ role: "master" }), perfil({ role: "technician" }), perfil({ status: "disabled" }),
    perfil({ must_change_password: true }), perfil({ activation_verified_at: null }), null]) {
    const rechazo = await adminSuggestRejection(async () => ({ data, error: null }), { iat: ahora });
    assert.equal(rechazo.status, 403);
    assert.deepEqual(rechazo.body, { error: "Acceso denegado." });
  }
  const vieja = await adminSuggestRejection(
    async () => ({ data: perfil({ sessions_invalid_before: new Date((ahora + 60) * 1000).toISOString() }), error: null }), { iat: ahora });
  assert.equal(vieja.status, 403);
  assert.equal((await adminSuggestRejection(async () => ({ data: null, error: { code: "x" } }), { iat: ahora })).status, 503);
  assert.equal((await adminSuggestRejection(async () => { throw new Error("red"); }, { iat: ahora })).status, 503);
});
test("Edge: index.ts solo abre la puerta del Administrador para `suggest`; el cálculo y Geoapify no cambian", () => {
  const index = leer("supabase/functions/my-routes-estimate/index.ts");
  assert.match(index, /import \{ adminSuggestRejection \} from "\.\/admin-suggest\.mjs"/);
  assert.equal([...index.matchAll(/suggest \? await adminSuggest\(\)/g)].length, 2);
  const inicio = index.indexOf("const adminSuggest = async () => {");
  const bloque = index.slice(inicio, index.indexOf("const access = routeAccess"));
  assert.match(bloque, /adminSuggestRejection\(\(\) => auth\.client\.rpc\("cc_my_profile"\), auth\.claims\)/);
  assert.match(bloque, /suggestAddresses\(input/);
  for (const prohibido of ["cc_route_pilot", "cc_route_budget", "serviceClient", "apiKey", "calculateJourney", "autocompleteStreets"]) {
    assert.ok(!bloque.includes(prohibido), "el bloque del Administrador no usa " + prohibido);
  }
  // El resto sigue igual: el técnico sin acceso o un no técnico (Master) sin ser Administrador recibe 403.
  assert.match(index, /if \(!access\) return suggest \? await adminSuggest\(\) : denied\(\);/);
  assert.match(index, /42501"\) return suggest \? await adminSuggest\(\) : reply\(\{ error: "Acceso denegado\." \}, 403\)/);
});

// ---------------------------------------------------------------- Cliente: el buscador por rol
test("Cliente: el buscador de Mis rutas sigue siendo del técnico y el del Administrador solo del Administrador", async () => {
  const llamadas = [];
  const invoke = async (nombre, opciones) => { llamadas.push([nombre, opciones.body]); return { data: { suggestions: [
    { street: "Carrer Inventat", number: "5", municipality: "Vilaficticia", province: "Girona", postalCode: "17000" }] }, error: null }; };
  let actor = { id: "adm-1", role: "admin" };
  const delTecnico = createCloudAddressSuggest({ invoke, getActor: () => actor });
  const delAdmin = createCloudAddressSuggest({ invoke, getActor: () => actor }, { role: "admin" });
  assert.deepEqual(await delTecnico({ query: "Carrer Inv" }), []);
  assert.equal(llamadas.length, 0);
  const salida = await delAdmin({ query: "Carrer Inv", municipality: "Vilaficticia" });
  assert.equal(llamadas.length, 1);
  assert.deepEqual(llamadas[0][1], { operation: "suggest", query: "Carrer Inv", expectedActor: "adm-1", municipality: "Vilaficticia" });
  assert.equal(salida[0].label, "Carrer Inventat 5 · Vilaficticia (Girona) 17000");
  actor = { id: "mas-1", role: "master" };
  assert.deepEqual(await delAdmin({ query: "Carrer Inv" }), []);
  actor = { id: "tec-1", role: "technician" };
  assert.deepEqual(await delAdmin({ query: "Carrer Inv" }), []);
  assert.equal(llamadas.length, 1);
  assert.deepEqual((await delTecnico({ query: "Carrer Inv" })).length, 1);
});

// ---------------------------------------------------------------- DOM mínimo
function nodo(tag = "") {
  return {
    tag, children: [], value: "", hidden: false, disabled: false, textContent: "", events: {}, open: false, attributes: {},
    id: "", type: "", className: "", maxLength: 0, autocomplete: "", inputMode: "", pattern: "", parent: null,
    addEventListener(name, handler) { this.events[name] = handler; },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    append(...nodes) { for (const n of nodes) { if (typeof n !== "string") n.parent = this; this.children.push(n); } },
    replaceChildren(...nodes) { this.children.length = 0; this.append(...nodes); },
    after(...nodes) { const hermanos = this.parent.children; hermanos.splice(hermanos.indexOf(this) + 1, 0, ...nodes); },
    closest() { return this.parent; },
    focus() {},
    showModal() { this.open = true; },
    close() { this.open = false; this.events.close?.(); },
  };
}
const textos = raiz => {
  const salida = [];
  const recorrer = n => { if (typeof n === "string") { salida.push(n); return; } if (n.textContent) salida.push(n.textContent); n.children.forEach(recorrer); };
  recorrer(raiz);
  return salida;
};
function entorno() {
  const ids = new Map();
  const creados = [];
  globalThis.document = { createElement: tag => { const n = nodo(tag); creados.push(n); return n; } };
  const $ = id => creados.find(n => n.id === id) ?? (ids.has(id) ? ids.get(id) : (ids.set(id, nodo()), ids.get(id)));
  return { $, ids, creados };
}

// ---------------------------------------------------------------- Direcciones del Administrador con asistente
const tecnico = { user_id: "tec-ficticio", display_name: "Técnica Ficticia" };
const guardado = { home: null, keys: null, tourline: null, margin: 10 };

test("Direcciones: el Administrador escribe la calle, elige una sugerencia y se rellenan número, población, provincia y código postal", async () => {
  const { $, creados } = entorno();
  const busquedas = [];
  const ui = createAdminLocationsUI({
    $, getProfile: () => ({ role: "admin" }), getUser: () => ({ id: "adm-1" }), notify() {},
    rpc: async nombre => ({ data: nombre === "cc_admin_technician_locations" ? guardado : null, error: null }),
    autocomplete: async (consulta, senal) => {
      busquedas.push(consulta);
      return [{ street: "Carrer Inventat", number: "5", municipality: "Vilaficticia", province: "Girona", postalCode: "17000",
        label: "Carrer Inventat 5 · Vilaficticia (Girona) 17000" }];
    },
  });
  ui.bind();
  await ui.open(tecnico);
  const campo = nombre => creados.find(n => n.id === "adminLoc-home-" + nombre);
  campo("street").value = "Carrer Inven";
  campo("street").events.input();
  await pause(420);
  assert.equal(busquedas.length, 1);
  assert.equal(busquedas[0].query, "Carrer Inven");
  const sugerencia = creados.find(n => n.tag === "button" && n.textContent.startsWith("Carrer Inventat 5"));
  assert.ok(sugerencia, "se ofrece la sugerencia con su pueblo");
  sugerencia.events.click();
  assert.deepEqual([campo("street").value, campo("number").value, campo("municipality").value, campo("province").value,
    campo("postalCode").value], ["Carrer Inventat", "5", "Vilaficticia", "Girona", "17000"]);
});
test("Direcciones: sin buscador (desactivado) los campos manuales siguen funcionando y guardan", async () => {
  const { $, creados } = entorno();
  const llamadas = [];
  const ui = createAdminLocationsUI({
    $, getProfile: () => ({ role: "admin" }), getUser: () => ({ id: "adm-1" }), notify() {},
    rpc: async (nombre, args) => { llamadas.push([nombre, args]); return { data: nombre === "cc_admin_technician_locations" ? guardado : null, error: null }; },
  });
  ui.bind();
  await ui.open(tecnico);
  const campo = nombre => creados.find(n => n.id === "adminLoc-home-" + nombre);
  campo("street").value = "Calle Ficticia"; campo("municipality").value = "Vilaficticia";
  await $("adminLocationsForm").events.submit({ preventDefault() {} });
  const guardar = llamadas.find(([nombre]) => nombre === "cc_admin_save_technician_locations");
  assert.equal(guardar[1].p_home.street, "Calle Ficticia");
});
test("Direcciones: un Master no puede abrir el cuadro ni buscar", async () => {
  const { $ } = entorno();
  const busquedas = [];
  const llamadas = [];
  const ui = createAdminLocationsUI({
    $, getProfile: () => ({ role: "master" }), getUser: () => ({ id: "mas-1" }), notify() {},
    rpc: async (...a) => { llamadas.push(a); return { data: null, error: null }; },
    autocomplete: async c => { busquedas.push(c); return []; },
  });
  ui.bind();
  await ui.open(tecnico);
  assert.equal(llamadas.length, 0);
  assert.equal(busquedas.length, 0);
  assert.equal($("adminLocationsDialog").open, false);
});

// ---------------------------------------------------------------- Ver Mis rutas
const CASA = { street: "Calle Ficticia", number: "1", municipality: "Vilaficticia", postalCode: "17000" };
const LLAVES = { street: "Avenida de Prueba", number: "S/N", municipality: "Vilaficticia", postalCode: "17001" };
const citas = [
  { id: "c1", scheduled_time: "09:00", scheduled_end_time: "10:00", population: "Vilaficticia", status: "pending", source_missing: false,
    full_address: "Carrer Inventat 5", postal_code: "17002" },
  { id: "c2", scheduled_time: "12:00", scheduled_end_time: "13:00", population: "Vilaficticia", status: "pending", source_missing: false,
    full_address: "Carrer Fals 7", postal_code: "17003" },
];
const agenda = [{ time: "08:30", type: "Recogida de llaves" }];
async function datosDelDia({ calculado = true } = {}) {
  const preferences = { margin: 10, home: CASA, keys: LLAVES, tourline: null };
  const actividades = combineActivities(citas, agenda, preferences);
  const legs = buildLegs(formatRouteLocation(CASA), actividades);
  const duraciones = [900, 300, 1800, 1200];
  const registros = [];
  if (calculado) {
    for (const [i, leg] of legs.entries()) {
      const firma = await legSignatures("tec-ficticio", leg);
      registros.push({ ...firma, t: "2026-12-03T06:30:00.000Z", d: duraciones[i], m: 1000 * (i + 1) });
    }
  }
  return { appointments: citas, ignored: agenda, legs: registros, locations: { home: CASA, keys: LLAVES, tourline: null, margin: 10 } };
}

test("Ver Mis rutas: se reconstruye la ruta del técnico con sus horas de salida, llegada y regreso", async () => {
  const ruta = await buildStaffRoute("tec-ficticio", await datosDelDia());
  assert.equal(ruta.legs.length, 4);
  assert.equal(ruta.estimates.filter(Boolean).length, 4);
  assert.equal(ruta.departure.time, "08:05");   // 08:30 - 15 min - margen de 10
  assert.equal(ruta.homecoming.time, "13:20");  // fin 13:00 + 20 min
});
test("Ver Mis rutas: el Administrador lo ve todo (direcciones privadas y de las citas)", async () => {
  const { $ } = entorno();
  const llamadas = [];
  const datos = await datosDelDia();
  const ui = createStaffRoutesUI({
    $, getProfile: () => ({ role: "admin" }), getUser: () => ({ id: "adm-1" }), notify() {},
    now: () => new Date("2026-12-03T07:00:00Z"),
    rpc: async (nombre, args) => { llamadas.push([nombre, args]); return { data: datos, error: null }; },
  });
  ui.bind();
  await ui.open(tecnico);
  assert.deepEqual(llamadas, [["cc_staff_technician_route_day", { p_technician_id: "tec-ficticio", p_work_date: "2026-12-03" }]]);
  const visto = textos($("staffRoutesList")).join("\n");
  assert.match(visto, /Sale de casa a las 08:05/);
  assert.match(visto, /Vuelve a casa hacia las 13:20/);
  assert.match(visto, /Avenida de Prueba/);
  assert.match(visto, /Carrer Inventat 5/);
  assert.match(visto, /Llegada estimada: 10:30/);
  assert.match(visto, /Llegada estimada a casa: 13:20/);
  assert.match(visto, /Regreso a casa/);
  assert.equal($("staffRoutesTitle").textContent, "Mis rutas de Técnica Ficticia");
  // Mañana pide otra fecha y no cambia nada más.
  const botonManana = $("staffRoutesDays").children.find(n => n.textContent === "Mañana");
  botonManana.events.click();
  await pause(30);
  assert.equal(llamadas.at(-1)[1].p_work_date, "2026-12-04");
  // Al cerrar no queda ninguna dirección en pantalla.
  ui.close();
  assert.equal($("staffRoutesList").children.length, 0);
  assert.equal($("staffRoutesDialog").open, false);
});
test("Ver Mis rutas: el jefe de equipo ve las horas, pero no las direcciones privadas del técnico ni las de las citas", async () => {
  assert.equal(MASTER_VE_DIRECCIONES_DE_CITAS, false);
  const { $ } = entorno();
  const ui = createStaffRoutesUI({
    $, getProfile: () => ({ role: "master" }), getUser: () => ({ id: "mas-1" }), notify() {},
    now: () => new Date("2026-12-03T07:00:00Z"),
    rpc: async () => ({ data: await datosDelDia(), error: null }),
  });
  ui.bind();
  await ui.open(tecnico);
  const visto = textos($("staffRoutesList")).join("\n");
  assert.match(visto, /Sale de casa a las 08:05/);
  assert.match(visto, /Vuelve a casa hacia las 13:20/);
  assert.match(visto, /Recogida de llaves/);
  for (const secreto of ["Avenida de Prueba", "Calle Ficticia", "Carrer Inventat", "Carrer Fals", "17001", "17002"]) {
    assert.ok(!visto.includes(secreto), "el jefe de equipo no ve «" + secreto + "»");
  }
});
test("Ver Mis rutas: si el técnico no ha calculado, dice «Sin ruta calculada» y no inventa nada", async () => {
  const { $ } = entorno();
  const ui = createStaffRoutesUI({
    $, getProfile: () => ({ role: "admin" }), getUser: () => ({ id: "adm-1" }), notify() {},
    now: () => new Date("2026-12-03T07:00:00Z"),
    rpc: async () => ({ data: await datosDelDia({ calculado: false }), error: null }),
  });
  ui.bind();
  await ui.open(tecnico);
  assert.match($("staffRoutesNotice").textContent, /Sin ruta calculada/);
  const visto = textos($("staffRoutesList")).join("\n");
  assert.match(visto, /Sin ruta calculada/);
  assert.ok(!/Sale de casa/.test(visto));
  assert.ok(!visto.includes("🚗"));
});
test("Ver Mis rutas: un técnico, un Master caducado o sin sesión no abren nada ni llaman a la base", async () => {
  for (const [perfil, usuario] of [[{ role: "technician" }, { id: "t" }], [null, null], [{ role: "admin" }, null]]) {
    const { $ } = entorno();
    const llamadas = [];
    const ui = createStaffRoutesUI({ $, getProfile: () => perfil, getUser: () => usuario, notify() {},
      rpc: async (...a) => { llamadas.push(a); return { data: null, error: null }; } });
    ui.bind();
    await ui.open(tecnico);
    assert.equal(llamadas.length, 0);
    assert.equal($("staffRoutesDialog").open, false);
  }
});
test("Ver Mis rutas: un error de la base o de permisos se dice sin mostrar nada", async () => {
  const { $ } = entorno();
  const ui = createStaffRoutesUI({ $, getProfile: () => ({ role: "master" }), getUser: () => ({ id: "m" }), notify() {},
    rpc: async () => ({ data: null, error: { code: "42501" } }) });
  ui.bind();
  await ui.open(tecnico);
  assert.match($("staffRoutesNotice").textContent, /No se pudo cargar/);
  assert.equal($("staffRoutesList").children.length, 0);
});
test("Ver Mis rutas: es solo lectura (no calcula, no llama a ningún proveedor y no guarda nada)", () => {
  const codigo = leer("staff-routes-ui.mjs");
  for (const prohibido of ["my-routes-estimate", "estimateJourney", "estimateLeg", "functions.invoke", "invoke(", "fetch(",
    "localStorage", "sessionStorage", "save(", "cc_save", "geoapify", "Geoapify"]) {
    assert.ok(!codigo.includes(prohibido), "no usa " + prohibido);
  }
  assert.equal([...codigo.matchAll(/rpc\("([a-z_]+)"/g)].map(m => m[1]).join(), "cc_staff_technician_route_day");
});

// ---------------------------------------------------------------- Base y publicación
test("Migración: una sola función de lectura, solo Administrador y jefe de equipo de ese técnico, sin escribir", () => {
  const sql = leer("supabase/migrations/20261203090000_staff_technician_route_day.sql");
  assert.equal([...sql.matchAll(/create (?:or replace )?function ([a-z_.]+)\(/g)].map(m => m[1]).join(), "public.cc_staff_technician_route_day");
  const cuerpo = sql.slice(sql.indexOf("-- >>> cuerpo"), sql.indexOf("-- <<< cuerpo"));
  assert.match(cuerpo, /language plpgsql stable security definer/);
  assert.match(cuerpo, /set search_path = pg_catalog, confirmar_citas, pg_temp/);
  assert.match(cuerpo, /not in \('admin', 'master'\)/);
  assert.match(cuerpo, /is_technician_in_my_team\(p_technician_id\)/);
  assert.match(cuerpo, /p\.role = 'technician'/);
  assert.match(cuerpo, /errcode = '42501'/);
  assert.match(cuerpo, /p_work_date < v_today or p_work_date > v_today \+ 1/);
  assert.ok(!/\b(insert|update|delete|drop|alter|truncate)\b/i.test(cuerpo.replace(/--.*$/gm, "")), "no escribe ni borra");
  assert.ok(!/phone|private_note|cancellation_reason|prospect_ref/.test(cuerpo), "no devuelve teléfono ni notas");
  assert.match(cuerpo, /revoke all on function public\.cc_staff_technician_route_day\(uuid, date\) from public, anon, authenticated, service_role/);
  assert.match(cuerpo, /grant execute on function public\.cc_staff_technician_route_day\(uuid, date\) to authenticated/);
  const vuelta = leer("supabase/rollback/rollback_20261203090000_staff_technician_route_day.sql");
  assert.match(vuelta, /drop function if exists public\.cc_staff_technician_route_day\(uuid, date\);/);
  assert.equal([...vuelta.matchAll(/drop function/g)].length, 1);
  assert.match(leer("supabase/tests/isolated/staff-technician-route-day-isolated.sql"), /^rollback;/m);
});
test("Aplicación: la acción «Ver Mis rutas» está para el Administrador (Cuentas) y el jefe de equipo (Mis técnicos) y se publica", () => {
  const app = leer("app.js");
  assert.match(app, /label: "Ver Mis rutas", run: \(\) => staffRoutesUI\.open\(profile\)/);
  assert.match(app, /routes\.textContent = "Ver Mis rutas"/);
  assert.match(app, /staffRoutesUI\.open\(\{ user_id: technicianId, display_name: name \}\)/);
  assert.match(app, /createCloudAddressSuggest\(myRoutesGeoapify, \{ role: "admin" \}\)/);
  const html = leer("index.html");
  for (const id of ["staffRoutesDialog", "staffRoutesTitle", "staffRoutesDays", "staffRoutesNotice", "staffRoutesList", "staffRoutesClose"]) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  assert.match(leer(".github/workflows/pages.yml"), /^\s+staff-routes-ui\.mjs\s*$/m);
  assert.ok(!html.includes("el buscador de calles es del propio técnico"));
});
test("Aplicación: la ruta del técnico en Mis rutas no cambia (sin tocar my-routes.mjs ni las funciones del técnico)", () => {
  assert.match(leer("supabase/functions/my-routes-estimate/index.ts"), /const access = routeAccess\(Deno\.env\.get\("MY_ROUTES_GEOAPIFY_ACCESS"\), auth\.user\.id\);/);
});
