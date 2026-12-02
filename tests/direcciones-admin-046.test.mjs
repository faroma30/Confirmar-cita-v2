// CONFIRMAR_CITAS-046: el Administrador ve y edita las direcciones de un técnico; nadie más. Datos ficticios.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createAdminLocationsUI } from "../admin-locations-ui.mjs";

const leer = ruta => fs.readFileSync(new URL("../" + ruta, import.meta.url), "utf8");

function nodo(tag = "") {
  return {
    tag, children: [], value: "", hidden: false, disabled: false, textContent: "", events: {}, open: false,
    id: "", type: "", className: "", maxLength: 0, autocomplete: "", inputMode: "", pattern: "",
    addEventListener(name, handler) { this.events[name] = handler; },
    append(...nodes) { this.children.push(...nodes); },
    showModal() { this.open = true; },
    close() { this.open = false; this.events.close?.(); },
  };
}

function montar({ role = "admin", data, error = null, saveError = null } = {}) {
  const ids = new Map();
  const creados = [];
  const $ = id => {
    const propio = creados.find(item => item.id === id);
    if (propio) return propio;
    if (!ids.has(id)) ids.set(id, nodo());
    return ids.get(id);
  };
  globalThis.document = { createElement: tag => { const item = nodo(tag); creados.push(item); return item; } };
  const llamadas = [];
  const avisos = [];
  const perfil = { role };
  const ui = createAdminLocationsUI({
    $, getProfile: () => perfil, getUser: () => ({ id: "admin-ficticio" }),
    notify: (texto, tipo) => avisos.push([texto, tipo]),
    rpc: async (nombre, args) => {
      llamadas.push([nombre, args]);
      if (nombre === "cc_admin_technician_locations") return { data, error };
      return { data: null, error: saveError };
    },
  });
  ui.bind();
  return { $, ui, llamadas, avisos, perfil, ids, creados };
}
const campos = app => app.creados.filter(item => item.id.startsWith("adminLoc-"));
const tecnico = { user_id: "tecnico-ficticio", display_name: "Técnica Ficticia" };
const datos = {
  home: { street: "Calle Ficticia", number: "1", municipality: "Villaficticia", postalCode: "00001" },
  keys: { street: "Avenida de Prueba", number: "S/N", municipality: "Villaficticia", postalCode: "", province: "Girona" },
  tourline: null, margin: 15,
};

test("el Administrador abre la ficha: lee con la función del Administrador y rellena domicilio, llaves y Tourline", async () => {
  const app = montar({ data: datos });
  await app.ui.open(tecnico);
  assert.deepEqual(app.llamadas, [["cc_admin_technician_locations", { p_technician_id: "tecnico-ficticio" }]]);
  assert.equal(app.$("adminLocationsDialog").open, true);
  assert.equal(app.$("adminLocationsTitle").textContent, "Direcciones de Técnica Ficticia");
  assert.equal(app.$("adminLocationsForm").hidden, false);
  assert.equal(app.$("adminLoc-home-street").value, "Calle Ficticia");
  assert.equal(app.$("adminLoc-keys-province").value, "Girona");
  assert.equal(app.$("adminLoc-tourline-street").value, "");
  assert.equal(campos(app).length, 15, "tres ubicaciones de cinco campos");
});

test("guardar envía las tres ubicaciones validadas (vacía = null), avisa y cierra sin dejar direcciones en la página", async () => {
  const app = montar({ data: datos });
  await app.ui.open(tecnico);
  app.$("adminLoc-tourline-street").value = "  Polígono Inventado ";
  app.$("adminLoc-tourline-municipality").value = "Villaficticia";
  app.$("adminLoc-keys-street").value = "";
  for (const campo of ["number", "municipality", "postalCode", "province"]) app.$("adminLoc-keys-" + campo).value = "";
  await app.$("adminLocationsForm").events.submit({ preventDefault() {} });
  const guardado = app.llamadas.at(-1);
  assert.equal(guardado[0], "cc_admin_save_technician_locations");
  assert.deepEqual(Object.keys(guardado[1]).sort(), ["p_home", "p_keys", "p_technician_id", "p_tourline"]);
  assert.equal(guardado[1].p_keys, null);
  assert.equal(guardado[1].p_tourline.street, "Polígono Inventado");
  assert.equal(guardado[1].p_home.postalCode, "00001");
  assert.deepEqual(app.avisos, [["Direcciones guardadas. El técnico las verá al abrir Mis rutas.", "success"]]);
  assert.equal(app.$("adminLocationsDialog").open, false);
  assert.equal(app.$("adminLoc-home-street").value, "", "las direcciones privadas no se quedan en la página");
});

test("un dato no válido se avisa y no se guarda nada", async () => {
  const app = montar({ data: datos });
  await app.ui.open(tecnico);
  app.$("adminLoc-home-postalCode").value = "12";
  await app.$("adminLocationsForm").events.submit({ preventDefault() {} });
  assert.equal(app.llamadas.length, 1, "solo la lectura");
  assert.match(app.$("adminLocationsNotice").textContent, /código postal|cinco dígitos/i);
  app.$("adminLoc-home-postalCode").value = "00001";
  app.$("adminLoc-home-street").value = "";
  await app.$("adminLocationsForm").events.submit({ preventDefault() {} });
  assert.equal(app.llamadas.length, 1);
});

test("un error de la base se explica y no se da por guardado", async () => {
  const app = montar({ data: datos, saveError: { code: "42501" } });
  await app.ui.open(tecnico);
  await app.$("adminLocationsForm").events.submit({ preventDefault() {} });
  assert.equal(app.avisos.length, 0);
  assert.match(app.$("adminLocationsNotice").textContent, /No se pudieron guardar/);
  assert.equal(app.$("adminLocationsDialog").open, true);
  const fallo = montar({ data: null, error: { code: "42501" } });
  await fallo.ui.open(tecnico);
  assert.match(fallo.$("adminLocationsNotice").textContent, /No se pudieron cargar/);
  assert.equal(fallo.$("adminLocationsForm").hidden, true);
});

test("Master, técnico y sesión sin perfil no llegan a leer ni a guardar: no se hace ninguna llamada", async () => {
  for (const role of ["master", "technician", null]) {
    const app = montar({ role, data: datos });
    await app.ui.open(tecnico);
    await app.$("adminLocationsForm").events.submit({ preventDefault() {} });
    assert.deepEqual(app.llamadas, [], String(role));
    assert.equal(app.$("adminLocationsDialog").open, false);
  }
  // Si la sesión deja de ser de Administrador mientras se carga, no se rellena nada.
  const app = montar({ data: datos });
  const apertura = app.ui.open(tecnico);
  app.perfil.role = "master";
  await apertura;
  assert.equal(app.$("adminLoc-home-street").value, "");
});

test("al cerrar con Escape o cerrar sesión se vacían los campos", async () => {
  const app = montar({ data: datos });
  await app.ui.open(tecnico);
  app.$("adminLocationsDialog").close();
  assert.equal(app.$("adminLoc-home-street").value, "");
  await app.ui.open(tecnico);
  app.ui.reset();
  assert.equal(app.$("adminLoc-home-street").value, "");
  assert.equal(app.$("adminLocationsForm").hidden, true);
});

test("app.js solo ofrece «Direcciones» al Administrador y lo reinicia con el resto de pantallas de administración", () => {
  const app = leer("app.js");
  assert.match(app, /profile\.role === "technician" && activeProfile\?\.role === "admin"[\s\S]{0,120}label: "Direcciones", run: \(\) => adminLocationsUI\.open\(profile\)/);
  assert.equal((app.match(/adminLocationsUI\.open\(/g) ?? []).length, 1);
  assert.equal((app.match(/adminRoutesUI\.reset\(\);/g) ?? []).length, (app.match(/adminRoutesUI\.reset\(\); adminLocationsUI\.reset\(\);/g) ?? []).length);
  assert.match(app, /adminLocationsUI\.bind\(\)/);
  // La función de la base del Administrador no se llama desde ningún otro sitio (Master, técnico).
  for (const archivo of ["my-routes-ui.mjs", "my-routes.mjs", "my-routes-cloud.mjs", "admin-routes-ui.mjs", "issues-ui.mjs"]) {
    assert.doesNotMatch(leer(archivo), /cc_admin_technician_locations|cc_admin_save_technician_locations/, archivo);
  }
  assert.equal((app.match(/cc_admin_technician_locations/g) ?? []).length, 0, "solo el módulo del Administrador la llama");
  assert.match(leer("index.html"), /<dialog id="adminLocationsDialog"/);
});

test("la migración añade solo dos funciones, solo para Administrador, sin tocar tablas ni las funciones del técnico", () => {
  const sql = leer("supabase/migrations/20261202090000_admin_technician_locations.sql");
  assert.equal((sql.match(/create function /g) ?? []).length, 2);
  assert.doesNotMatch(sql, /create or replace|alter table|drop |create table|create policy|alter policy|truncate|delete from|update confirmar_citas|grant all/i);
  assert.equal((sql.match(/current_app_role\(\) is distinct from 'admin'/g) ?? []).length, 2);
  assert.match(sql, /grant execute on function public\.cc_admin_technician_locations\(uuid\),\s*public\.cc_admin_save_technician_locations\(uuid, jsonb, jsonb, jsonb\) to authenticated;/);
  assert.match(sql, /revoke all on function[\s\S]*from public, anon, authenticated, service_role;/);
  assert.match(sql, /security definer\s*set search_path = pg_catalog, pg_temp/);
  assert.match(sql, /normalize_route_location\(p_home\)/);
  assert.doesNotMatch(sql, /margin_minutes\s*=/, "no cambia el margen");
  const vuelta = leer("supabase/rollback/rollback_20261202090000_admin_technician_locations.sql");
  assert.match(vuelta, /drop function if exists public\.cc_admin_save_technician_locations\(uuid, jsonb, jsonb, jsonb\);/);
  assert.match(vuelta, /drop function if exists public\.cc_admin_technician_locations\(uuid\);/);
  assert.doesNotMatch(vuelta, /drop table|truncate|delete from/i);
  assert.ok(fs.existsSync(new URL("../supabase/tests/isolated/admin-technician-locations-isolated.sql", import.meta.url)));
});

test("la web publicada incluye los módulos nuevos y no incluye herramientas ni supabase", () => {
  const flujo = leer(".github/workflows/pages.yml");
  assert.match(flujo, /^\s+toa-import\.mjs\s*$/m);
  assert.match(flujo, /^\s+admin-locations-ui\.mjs\s*$/m);
  assert.doesNotMatch(flujo, /herramientas|toa-para-enruta|\.user\.js/);
  assert.doesNotMatch(flujo, /^\s+supabase\s*$/m);
});
