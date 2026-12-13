// CONFIRMAR_CITAS-062: actividad de técnicos y Masters (quién entra y qué hace), con filtros. Sin red ni Supabase y con datos ficticios.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { ENTRY_EVERY_MS, USAGE_KINDS, USAGE_OUTCOMES, USAGE_TIMEOUT_MS, createUsageLogger } from "../usage-log.mjs";
import { ACTIVITY_KINDS, activityEntries, activityText, buildAccountRow, lastEntryText } from "../admin-home.mjs";

const leer = archivo => fs.readFileSync(new URL("../" + archivo, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const TEC = { status: "active", role: "technician" };

function logger({ perfil = TEC, usuario = "u1", reloj = { t: 1_000_000 }, rpc = async () => ({ data: true, error: null }), storage = null } = {}) {
  const llamadas = [];
  const registro = createUsageLogger({
    rpc: async (nombre, args) => { llamadas.push([nombre, args]); return rpc(nombre, args); },
    getProfile: () => perfil, getUserId: () => usuario, storage, now: () => reloj.t,
  });
  return { registro, llamadas, reloj };
}

// ---------------------------------------------------------------- registro en la app
test("cada tipo se registra con solo su tipo, un número o un resultado cerrado: nunca otra cosa", async () => {
  const { registro, llamadas } = logger();
  assert.equal(await registro.log("toa_import", { quantity: 7 }), true);
  assert.equal(await registro.log("whatsapp", { quantity: 1 }), true);
  assert.equal(await registro.log("route_calc", { outcome: "partial" }), true);
  assert.equal(await registro.log("appointment_status", { outcome: "confirmed" }), true);
  assert.equal(await registro.log("addresses"), true);
  assert.equal(await registro.log("sign_out"), true);
  assert.deepEqual(llamadas.map(([nombre]) => nombre), Array(6).fill("cc_log_usage"));
  assert.deepEqual(llamadas[0][1], { p_kind: "toa_import", p_quantity: 7, p_outcome: null });
  assert.deepEqual(llamadas[2][1], { p_kind: "route_calc", p_quantity: null, p_outcome: "partial" });
  // Todo lo que no sea un tipo, una cifra pequeña o un resultado de la lista se descarta: ni teléfonos, ni direcciones, ni texto libre.
  assert.equal(await registro.log("telefono", { quantity: 1 }), false);
  await registro.log("route_calc", { outcome: "Calle Falsa 1, Vilaficticia" });
  await registro.log("toa_import", { quantity: 6123456789 });
  await registro.log("toa_import", { quantity: "612345678" });
  await registro.log("whatsapp", { quantity: 1, phone: "600000000", address: "Calle X", note: "hola" });
  for (const [, args] of llamadas.slice(6)) {
    assert.deepEqual(Object.keys(args).sort(), ["p_kind", "p_outcome", "p_quantity"]);
    assert.ok(args.p_outcome === null || USAGE_OUTCOMES.includes(args.p_outcome));
    assert.ok(args.p_quantity === null || (Number.isInteger(args.p_quantity) && args.p_quantity <= 999));
  }
  assert.deepEqual(llamadas.at(-1)[1], { p_kind: "whatsapp", p_quantity: 1, p_outcome: null });
  assert.equal(USAGE_KINDS.length, 9);
});

test("una entrada cada 30 minutos (y lo mismo para abrir una herramienta); el resto sin límite en la app", async () => {
  const { registro, llamadas, reloj } = logger();
  assert.equal(await registro.log("entry"), true);
  assert.equal(await registro.log("entry"), false);
  reloj.t += ENTRY_EVERY_MS - 1;
  assert.equal(await registro.log("entry"), false);
  reloj.t += 2;
  assert.equal(await registro.log("entry"), true);
  assert.equal(await registro.log("tool_wifi"), true);
  assert.equal(await registro.log("tool_wifi"), false);
  assert.equal(await registro.log("tool_label"), true);
  assert.equal(await registro.log("whatsapp", { quantity: 1 }), true);
  assert.equal(await registro.log("whatsapp", { quantity: 1 }), true);
  assert.equal(llamadas.filter(([, a]) => a.p_kind === "entry").length, 2);
  // Con almacenamiento (el móvil), el límite sobrevive a recargar la app.
  const guardado = new Map();
  const almacen = { getItem: k => guardado.get(k) ?? null, setItem: (k, v) => guardado.set(k, v) };
  const uno = logger({ storage: almacen, reloj: { t: 5_000_000 } });
  assert.equal(await uno.registro.log("entry"), true);
  const dos = logger({ storage: almacen, reloj: { t: 5_000_100 } });
  assert.equal(await dos.registro.log("entry"), false);
  assert.doesNotMatch(JSON.stringify([...guardado]), /cc_log|telefono|direccion/i);
});

test("solo técnicos y Masters activos con sesión: el Administrador, los desactivados y sin sesión no registran", async () => {
  for (const [perfil, usuario] of [[{ status: "active", role: "admin" }, "a"], [{ status: "disabled", role: "technician" }, "t"], [TEC, null], [null, "x"], [{ status: "active", role: "master" }, "m"]]) {
    const { registro, llamadas } = logger({ perfil, usuario });
    const enviado = await registro.log("whatsapp", { quantity: 1 });
    assert.equal(enviado, perfil?.role === "master" && Boolean(usuario) && perfil?.status === "active");
    assert.equal(llamadas.length, enviado ? 1 : 0);
  }
});

test("registrar nunca frena ni rompe la app: errores, rechazos y servidor colgado no se notan", async () => {
  for (const rpc of [async () => { throw new Error("sin red"); }, async () => ({ data: null, error: { code: "42501" } }), () => { throw new Error("síncrono"); }]) {
    const { registro } = logger({ rpc });
    assert.doesNotReject(registro.log("whatsapp", { quantity: 1 }));
    const resultado = await registro.log("route_calc", { outcome: "calculated" });
    assert.equal(typeof resultado, "boolean");
  }
  // Un servidor que no responde no retiene la acción más de USAGE_TIMEOUT_MS.
  const colgado = logger({ rpc: () => new Promise(() => {}) });
  const t0 = Date.now();
  await colgado.registro.log("sign_out");
  assert.ok(Date.now() - t0 < USAGE_TIMEOUT_MS + 1500);
});

// ---------------------------------------------------------------- pantalla del Administrador
test("texto de la actividad: persona, qué hizo y solo el número o resultado cerrado; la gestión de siempre se conserva", () => {
  const base = { source: "usage", user_name: "Ana Técnica", role: "technician", teams: ["Equipo Uno"], created_at: "2026-12-13T07:12:00Z" };
  assert.equal(activityText({ ...base, kind: "entry" }), "Ana Técnica · Entró en la app");
  assert.equal(activityText({ ...base, kind: "toa_import", quantity: 7 }), "Ana Técnica · Importó la ruta (7 actividades)");
  assert.equal(activityText({ ...base, kind: "whatsapp", quantity: 1 }), "Ana Técnica · Abrió WhatsApp (1 cita)");
  assert.equal(activityText({ ...base, kind: "route_calc", outcome: "partial" }), "Ana Técnica · Calculó la ruta (en parte)");
  assert.equal(activityText({ ...base, kind: "route_calc", outcome: "error" }), "Ana Técnica · Calculó la ruta (con error)");
  assert.equal(activityText({ ...base, kind: "appointment_status", outcome: "confirmed" }), "Ana Técnica · Cambió el estado de una cita (a confirmada)");
  assert.equal(activityText({ ...base, kind: "tool_label" }), "Ana Técnica · Usó Etiqueta QR");
  assert.equal(activityText({ ...base, kind: "tool_wifi" }), "Ana Técnica · Usó Wifi Connect");
  assert.equal(activityText({ ...base, kind: "addresses" }), "Ana Técnica · Actualizó sus direcciones");
  assert.equal(activityText({ ...base, kind: "sign_out" }), "Ana Técnica · Cerró sesión");
  assert.equal(activityText({ source: "audit", kind: "account_created", user_name: "Ana Técnica" }), "Cuenta creada · Ana Técnica");
  const entradas = activityEntries([{ ...base, kind: "entry" }, { source: "audit", kind: "team_created", user_name: "Equipo Dos", teams: ["Equipo Dos"], created_at: "2026-12-12T09:15:00Z" }]);
  assert.deepEqual(entradas[0], { title: "Ana Técnica · Entró en la app", detail: "Técnico · Equipo Uno · 13/12 08:12" });
  assert.deepEqual(entradas[1], { title: "Equipo creado · Equipo Dos", detail: "Equipo Dos · 12/12 10:15" });
  assert.deepEqual(ACTIVITY_KINDS.map(([clave]) => clave), ["", "entries", "routes", "appointments", "tools", "management"]);
  assert.deepEqual(activityEntries(null), []);
});

test("«Última entrada»: hoy, ayer, hace N días o sin entradas, en hora de Madrid", () => {
  const ahora = new Date("2026-12-13T12:00:00Z");
  assert.equal(lastEntryText("2026-12-13T07:12:00Z", ahora), "Última entrada: hoy 08:12");
  assert.equal(lastEntryText("2026-12-12T17:03:00Z", ahora), "Última entrada: ayer 18:03");
  assert.equal(lastEntryText("2026-12-10T10:00:00Z", ahora), "Última entrada: hace 3 días");
  assert.equal(lastEntryText(null, ahora), "Sin entradas en 30 días");
  assert.equal(lastEntryText("no es una fecha", ahora), "Sin entradas en 30 días");
  // Medianoche de Madrid: las 23:30 del día anterior en Madrid siguen siendo «ayer» aunque en UTC sea el mismo día.
  assert.equal(lastEntryText("2026-12-12T22:30:00Z", new Date("2026-12-13T08:00:00Z")), "Última entrada: ayer 23:30");
});

class Nodo {
  constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.attributes = {}; this.textContent = ""; this.className = ""; this.listeners = {};
    this.classList = { contains: c => this.className.split(/\s+/).includes(c), add: c => { this.className = (this.className + " " + c).trim(); } }; }
  append(...n) { this.children.push(...n); } replaceChildren(...n) { this.children = [...n]; }
  setAttribute(k, v) { this.attributes[k] = String(v); } addEventListener(t, f) { (this.listeners[t] ??= []).push(f); }
  buscar(c, o = []) { if (c(this)) o.push(this); for (const h of this.children) h.buscar(c, o); return o; }
}
test("la fila enseña «Última entrada» y el menú ⋯ trae «Ver actividad»", () => {
  const doc = { createElement: t => new Nodo(t) };
  let abierta = 0;
  const fila = buildAccountRow(doc, { profile: { user_id: "t1", role: "technician", display_name: "Ana Técnica", status: "active", employee_id_display: "T-1001" }, teamNames: ["Equipo Uno"],
    route: "none", actions: [{ label: "Ver actividad", run: () => abierta++ }], lastEntry: "Última entrada: hoy 08:12" });
  const pequenos = fila.buscar(n => n.tagName === "SMALL").map(n => n.textContent);
  assert.deepEqual(pequenos, ["Matrícula T-1001 · Equipo Uno", "Última entrada: hoy 08:12"]);
  const opcion = fila.buscar(n => n.className.split(/\s+/).includes("admin-menu-option"))[0];
  assert.equal(opcion.textContent, "Ver actividad");
  opcion.listeners.click[0]();
  assert.equal(abierta, 1);
});

// ---------------------------------------------------------------- integración (aplicación)
test("la app registra entrada, salida, WhatsApp, estado de cita, importación, rutas, direcciones y herramientas, y solo eso", () => {
  const app = leer("app.js"), rutas = leer("my-routes-ui.mjs");
  assert.match(app, /void usage\.log\("entry"\);/);
  assert.match(app, /await usage\.log\("sign_out"\);/);
  assert.match(app, /void usage\.log\("whatsapp", \{ quantity: 1 \}\);/);
  assert.match(app, /void usage\.log\("appointment_status", \{ outcome: status \}\);/);
  assert.match(app, /void usage\.log\("toa_import", \{ quantity: rows\.length \+ parsed\.ignored\.length \}\);/);
  assert.match(app, /void usage\.log\("tool_wifi"\);/);
  assert.match(app, /void usage\.log\("tool_label"\);/);
  assert.match(app, /onUsage: \(kind, details\) => \{ void usage\.log\(kind, details\); \}/);
  assert.match(rutas, /onUsage\?\.\("route_calc", \{ outcome: failure \? "error" : "calculated" \}\)/);
  assert.match(rutas, /onUsage\?\.\("addresses"\)/);
  assert.match(rutas, /outcome: estimates\.filter\(Boolean\)\.length >= plan\.legs\.length \? "calculated" : "partial"/);
  // Ninguna llamada de registro lleva más que un tipo, un número o un resultado cerrado.
  const llamadas = [...app.matchAll(/usage\.log\(([^)]*)\)/g)].map(m => m[1]);
  assert.ok(llamadas.length >= 8);
  for (const argumentos of llamadas) assert.doesNotMatch(argumentos, /phone|address|full_|name|serial|note|password|ssid|lat|lng|photo|text/i, argumentos);
  // Registrar no está en el camino de nada: siempre «void» (salvo la salida, que espera como mucho 4 s) y dentro del módulo, con try/catch.
  assert.match(leer("usage-log.mjs"), /catch \{ return false; \}/);
});

test("el aviso a los técnicos está en el acceso y en Ajustes, con el texto acordado, y no bloquea nada", () => {
  const html = leer("index.html");
  const aviso = "EnRuta registra la actividad de uso (entradas y acciones, sin datos de clientes) durante 30 días para la gestión del equipo.";
  assert.ok(html.includes(`<p class="fine usage-notice" id="usageNoticeLogin">${aviso}</p>`));
  assert.ok(html.includes(`<p class="fine usage-notice" id="usageNoticeSettings">${aviso}</p>`));
  assert.ok(html.indexOf("usageNoticeLogin") < html.indexOf('id="loginForm"') + 600, "visible junto al formulario de acceso");
  assert.doesNotMatch(leer("app.js"), /usageNotice/, "es solo texto: ningún código lo hace obligatorio");
});

test("el Administrador filtra por persona, rol, tipo y día; «Ver actividad» abre el historial ya filtrado", () => {
  const html = leer("index.html"), app = leer("app.js");
  for (const id of ["adminActivityUser", "adminActivityRole", "adminActivityKind", "adminActivityDay", "adminActivityClear"]) assert.ok(html.includes(`id="${id}"`), id);
  for (const valor of ["entries", "routes", "appointments", "tools", "management"]) assert.ok(html.includes(`value="${valor}"`), valor);
  assert.match(app, /p_user_id: \$\("adminActivityUser"\)\.value \|\| null, p_role: \$\("adminActivityRole"\)\.value \|\| null/);
  assert.match(app, /p_kind: \$\("adminActivityKind"\)\.value \|\| null, p_day: \$\("adminActivityDay"\)\.value \|\| null/);
  assert.match(app, /actions\.push\(\{ label: "Ver actividad", run: \(\) => openAdminActivity\(\{ userId: profile\.user_id \}\) \}\);/);
  assert.match(app, /if \(userId\) \$\("adminActivityUser"\)\.value = userId;/);
  assert.match(app, /supabase\.rpc\("cc_usage_last_entries"\)/);
  assert.match(app, /supabase\.rpc\("cc_usage_activity", \{ p_limit: 5, p_offset: 0 \}\)/);
  assert.match(app, /lastEntryText\(adminLastEntries\.get\(profile\.user_id\) \?\? null, new Date\(\)\)/);
});

// ---------------------------------------------------------------- base
test("migración: tabla solo con hechos, RLS sin acceso directo, límites, permisos por rol en el servidor y retención de 30 días", () => {
  const sql = leer("supabase/migrations/20261213120000_usage_activity_062.sql");
  const cuerpo = sql.slice(sql.indexOf("-- >>> cuerpo"), sql.indexOf("-- <<< cuerpo"));
  const tabla = cuerpo.slice(cuerpo.indexOf("create table"), cuerpo.indexOf(");", cuerpo.indexOf("create table")));
  const columnas = [...tabla.matchAll(/^\s{2}(\w+) (?:bigint|timestamptz|uuid|confirmar_citas\.app_role|text|smallint)/gm)].map(m => m[1]);
  assert.deepEqual(columnas, ["id", "created_at", "user_id", "role", "team_ids", "kind", "quantity", "outcome"]);
  assert.doesNotMatch(tabla.replace("'addresses'", ""), /phone|telefono|address|direccion|nombre|\bname|serial|password|ssid|\blat\b|\blng\b|photo|foto|matricula|\bnote/i);
  assert.match(cuerpo, /alter table confirmar_citas\.usage_events enable row level security;/);
  assert.match(cuerpo, /revoke all on table confirmar_citas\.usage_events from public, anon, authenticated, service_role;/);
  assert.doesNotMatch(cuerpo, /create policy|grant (select|insert|update|delete)/i);
  // Registro: una entrada cada 30 min, 400 al día, tipos y resultados cerrados, el Administrador no se registra.
  assert.match(cuerpo, /interval '30 minutes'/);
  assert.match(cuerpo, />= 400/);
  assert.match(cuerpo, /v_role::text not in \('master', 'technician'\) then return false/);
  // Lectura: 42501 para todo lo que no sea Administrador o Master; el Master solo su equipo (y la suya) y sin gestión.
  assert.equal([...cuerpo.matchAll(/v_role::text not in \('admin', 'master'\)/g)].length, 2);
  assert.match(cuerpo, /v_role::text = 'admin' or e\.user_id = v_uid or confirmar_citas\.is_technician_in_my_team\(e\.user_id\)/);
  assert.match(cuerpo, /where v_role::text = 'admin' and l\.created_at >= v_since/, "la gestión solo para el Administrador");
  assert.match(cuerpo, /errcode = '42501'/);
  // Retención de 30 días: se lee solo lo de los últimos 30 días y cada alta borra un lote de lo antiguo.
  assert.equal([...cuerpo.matchAll(/interval '30 days'/g)].length, 3);
  assert.match(cuerpo, /delete from confirmar_citas\.usage_events where id in \(/);
  // Zona horaria y permisos de las funciones.
  assert.match(cuerpo, /at time zone 'Europe\/Madrid'/);
  for (const firma of ["cc_log_usage(text, integer, text)", "cc_usage_activity(integer, integer, uuid, text, text, date)", "cc_usage_last_entries()"]) {
    assert.ok(cuerpo.includes(`revoke all on function public.${firma} from public, anon, authenticated, service_role;`), firma);
    assert.ok(cuerpo.includes(`grant execute on function public.${firma} to authenticated;`), firma);
  }
  // No toca nada existente: ni la retención de 3 días de las citas ni el historial de gestión.
  assert.doesNotMatch(cuerpo, /alter table (?!confirmar_citas\.usage_events)|drop |retention_days|create or replace/i);
  const vuelta = leer("supabase/rollback/rollback_20261213120000_usage_activity_062.sql");
  for (const objeto of ["function if exists public.cc_usage_last_entries()", "function if exists public.cc_log_usage(text, integer, text)", "table if exists confirmar_citas.usage_events"]) assert.ok(vuelta.includes(objeto), objeto);
  const ensayo = leer("supabase/tests/isolated/usage-activity-062-isolated.sql");
  for (const caso of ["el técnico no lee actividad", "no ve a un técnico de otro equipo", "el Administrador no se registra", "tope diario", "la retención borra lo de más de 30 días", "el Master no ve la gestión"]) assert.ok(ensayo.includes(caso), caso);
  assert.match(ensayo.trim(), /rollback;$/);
});

test("se publica (módulo nuevo) y la versión es 3routes48", () => {
  assert.match(leer(".github/workflows/pages.yml"), /^\s+usage-log\.mjs$/m);
  assert.match(leer("index.html"), /<meta name="app-build" content="3routes48">/);
  assert.match(leer("app.js"), /const APP_BUILD = "3routes48";/);
});
