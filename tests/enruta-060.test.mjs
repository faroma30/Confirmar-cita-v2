// CONFIRMAR_CITAS-060: inicio del Administrador ordenado y compacto. Sin red ni Supabase y con datos ficticios.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  AUDIT_LABELS, ROLE_LABELS, ROUTE_BADGES, buildAccountRow, buildTeamMenu, classifyRoute, compactStamp, filterHomeAccounts, pilotCard, recentActivity,
  renderCards, renderRecent, routesCard, routesPill, teamLabel, techniciansCard,
} from "../admin-home.mjs";
import { createAdminPilotPanel } from "../admin-pilot-panel.mjs";

const leer = archivo => fs.readFileSync(new URL("../" + archivo, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const AHORA = new Date("2026-12-13T10:00:00Z");
const activo = { enabled: true, active: true, stopped: false, creditsReserved24h: 8, creditsLimit24h: 1000, routingRequests24h: 4, routingRequestsLimit24h: 200,
  externalUsageAtVerification: 21, quotaVerifiedAt: "2026-12-13T08:00:00Z", lastError: null };
const cuentas = [
  { user_id: "a", role: "admin", display_name: "Admin Ficticio", status: "active", teams: [] },
  { user_id: "m", role: "master", display_name: "Marta Ficticia", employee_id_display: "M-0001", status: "active", teams: [{ team_id: "t1", team_name: "Equipo Uno", membership_status: "active" }] },
  { user_id: "t1", role: "technician", display_name: "Ana Técnica", employee_id_display: "T-1001", status: "active", teams: [{ team_id: "t1", team_name: "Equipo Uno", membership_status: "active" }] },
  { user_id: "t2", role: "technician", display_name: "Álvaro Prueba", employee_id_display: "T-1002", status: "active", teams: [{ team_id: "t2", team_name: "Equipo Dos", membership_status: "active" }] },
  { user_id: "t3", role: "technician", display_name: "Berta Baja", employee_id_display: "T-1003", status: "disabled", teams: [] },
];
const equipos = [{ id: "t1", name: "Equipo Uno", active: true }, { id: "t2", name: "Equipo Dos", active: false }];

// ---------------------------------------------------------------- barra: estado de rutas
test("la barra dice el estado real del piloto: activo (verde), en pausa con la hora (naranja), parado con motivo y hora (rojo)", () => {
  assert.deepEqual(routesPill(activo, AHORA), { kind: "active", tone: "ok", text: "Rutas: activo", canStart: false });
  const pausa = routesPill({ ...activo, lastError: "provider_limited", lastRejectionHttp: 429, lastRejectionAt: "2026-12-13T09:55:00Z", pausedUntil: "2026-12-13T10:10:00Z" }, AHORA);
  assert.deepEqual([pausa.kind, pausa.tone, pausa.text, pausa.canStart], ["paused", "warn", "Rutas: en pausa hasta 11:10", true]);
  const clave = routesPill({ ...activo, active: false, stopped: true, lastError: "provider_limited", lastRejectionHttp: 401, lastRejectionStage: "geocoding", lastRejectionAt: "2026-12-12T09:15:00Z" }, AHORA);
  assert.deepEqual([clave.kind, clave.tone, clave.text, clave.canStart], ["stopped", "error", "Rutas: parado — clave rechazada 12/12 10:15", true]);
  assert.equal(routesPill({ ...activo, active: false, stopped: true, lastError: null }, AHORA).text, "Rutas: parado");
  assert.equal(routesPill({ ...activo, creditsReserved24h: 1000 }, AHORA).text, "Rutas: límite diario alcanzado");
  assert.equal(routesPill({ ...activo, enabled: false }, AHORA).kind, "unavailable");
  assert.equal(routesPill(null, AHORA), null, "sin datos no se inventa nada");
  assert.equal(compactStamp("2026-12-12T09:15:00Z"), "12/12 10:15");
  assert.equal(compactStamp("no es una fecha"), "");
});

// ---------------------------------------------------------------- tarjetas de «Hoy»
test("tarjeta de técnicos: cuenta real por rol y equipos, y los desactivados solo si los hay", () => {
  const tarjeta = techniciansCard(equipos, cuentas);
  assert.deepEqual([tarjeta.title, tarjeta.value], ["Técnicos", "3"]);
  assert.equal(tarjeta.caption, "2 técnicos · 1 Master · 2 equipos · 1 desactivado");
  assert.equal(techniciansCard([equipos[0]], cuentas.slice(0, 3)).caption, "1 técnico · 1 Master · 1 equipo");
  assert.equal(techniciansCard([], []).value, "0");
});

test("clasificar la ruta de hoy: calculada, en parte, sin calcular, sin actividades o no disponible", () => {
  assert.equal(classifyRoute({ legs: [1, 2], estimates: [{}, {}] }), "calculated");
  assert.equal(classifyRoute({ legs: [1, 2], estimates: [{}, null] }), "partial");
  assert.equal(classifyRoute({ legs: [1, 2], estimates: [null, null] }), "none");
  assert.equal(classifyRoute({ legs: [], estimates: [] }), "none-activity");
  assert.equal(classifyRoute(null), "error");
  for (const clave of ["calculated", "partial", "none", "none-activity", "error", "loading"]) assert.ok(ROUTE_BADGES[clave].text);
});

test("tarjeta de rutas de hoy: «N de M» solo con lo comprobado; mientras carga, ni cifras ni inventos", () => {
  assert.equal(routesCard(cuentas, null).value, "…");
  const estados = new Map([["t1", "calculated"], ["t2", "none-activity"]]);
  const tarjeta = routesCard(cuentas, estados);
  assert.equal(tarjeta.value, "1 de 2", "solo cuentan los técnicos activos");
  assert.match(tarjeta.caption, /Toca un técnico para ver o calcular/);
  assert.match(tarjeta.caption, /1 sin actividades hoy/);
  const fallo = routesCard(cuentas, new Map([["t1", "calculated"]]));
  assert.match(fallo.caption, /no se pudo comprobar 1/);
});

test("tarjeta del piloto: estado y último rechazo reales (o «sin rechazos registrados»), con el consumo", () => {
  const bien = pilotCard(activo, AHORA);
  assert.deepEqual([bien.value, bien.tone], ["Activo", "ok"]);
  assert.equal(bien.caption, "Sin rechazos de Geoapify registrados · 8/1000 créditos en 24 h");
  const parado = pilotCard({ ...activo, active: false, stopped: true, lastError: "provider_limited", lastRejectionHttp: 403, lastRejectionAt: "2026-12-12T09:15:00Z" }, AHORA);
  assert.deepEqual([parado.value, parado.tone], ["Parado", "error"]);
  assert.match(parado.caption, /Último rechazo de Geoapify: HTTP 403 el 12\/12 10:15/);
  assert.equal(pilotCard(null, AHORA).value, "Sin datos");
});

// ---------------------------------------------------------------- lista del equipo: un solo buscador
test("buscador único: nombre, matrícula, rol y estado, sin tildes; equipo aparte; el Administrador no sale en la lista", () => {
  const nombres = lista => lista.map(item => item.display_name);
  assert.deepEqual(nombres(filterHomeAccounts(cuentas, {})), ["Marta Ficticia", "Ana Técnica", "Álvaro Prueba", "Berta Baja"]);
  assert.deepEqual(nombres(filterHomeAccounts(cuentas, { text: "alvaro" })), ["Álvaro Prueba"]);
  assert.deepEqual(nombres(filterHomeAccounts(cuentas, { text: "t-1003" })), ["Berta Baja"]);
  assert.deepEqual(nombres(filterHomeAccounts(cuentas, { text: "master" })), ["Marta Ficticia"]);
  assert.deepEqual(nombres(filterHomeAccounts(cuentas, { text: "tecnico" })), ["Ana Técnica", "Álvaro Prueba", "Berta Baja"]);
  assert.deepEqual(nombres(filterHomeAccounts(cuentas, { text: "desactivado" })), ["Berta Baja"]);
  assert.deepEqual(nombres(filterHomeAccounts(cuentas, { teamId: "t1" })), ["Marta Ficticia", "Ana Técnica"]);
  assert.deepEqual(nombres(filterHomeAccounts(cuentas, { teamId: "t1", text: "ana" })), ["Ana Técnica"]);
  assert.deepEqual(filterHomeAccounts(cuentas, { text: "inexistente" }), []);
  assert.equal(teamLabel(equipos, "t2"), "Equipo Dos");
  assert.equal(teamLabel(equipos, ""), "Todos los equipos");
});

// ---------------------------------------------------------------- componentes DOM (documento simulado)
class Nodo {
  constructor(tag) {
    this.tagName = tag.toUpperCase(); this.children = []; this.attributes = {}; this.listeners = {}; this.textContent = ""; this.className = ""; this.open = false; this.value = "";
    const tokens = () => this.className.split(/\s+/).filter(Boolean);
    this.classList = { toggle: (c, on) => { const l = tokens().filter(x => x !== c); if (on ?? !tokens().includes(c)) l.push(c); this.className = l.join(" "); }, add: c => { this.className = [...new Set([...tokens(), c])].join(" "); }, contains: c => tokens().includes(c) };
  }
  append(...nodos) { this.children.push(...nodos); }
  replaceChildren(...nodos) { this.children = [...nodos]; }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return this.attributes[k]; }
  addEventListener(tipo, fn) { (this.listeners[tipo] ??= []).push(fn); }
  click() { for (const fn of this.listeners.click ?? []) fn({}); }
  buscar(cond, out = []) { if (cond(this)) out.push(this); for (const h of this.children) h.buscar(cond, out); return out; }
}
const doc = { createElement: tag => new Nodo(tag) };
const porClase = (raiz, clase) => raiz.buscar(n => n.classList.contains(clase));
const botonesDe = raiz => raiz.buscar(n => n.tagName === "BUTTON");

test("tarjetas: tres recuadros con título, valor y pie; un dato que no existe no se inventa", () => {
  const raiz = new Nodo("div");
  renderCards(doc, raiz, [techniciansCard(equipos, cuentas), routesCard(cuentas, null), pilotCard(activo, AHORA)]);
  assert.deepEqual(raiz.children.map(c => c.getAttribute("data-card")), ["technicians", "routes", "pilot"]);
  assert.deepEqual(raiz.children[2].children.map(c => c.textContent), ["Piloto de rutas", "Activo", "Sin rechazos de Geoapify registrados · 8/1000 créditos en 24 h"]);
  assert.ok(raiz.children[2].classList.contains("admin-tone-ok"));
});

test("fila de técnico: nombre, rol, ruta de hoy, «Ver ruta» y menú ⋯ con TODAS las acciones; las de Master y desactivados también", () => {
  const llamadas = [];
  const acciones = ["Regularizar matrícula", "Desactivar cuenta", "Restablecer contraseña", "Direcciones", "Asignar: Equipo Uno"].map(label => ({ label, run: () => llamadas.push(label) }));
  const fila = buildAccountRow(doc, { profile: cuentas[2], teamNames: ["Equipo Uno"], route: "calculated", onViewRoute: () => llamadas.push("ver"), actions: acciones });
  assert.equal(porClase(fila, "admin-avatar")[0].textContent, "A");
  assert.equal(fila.buscar(n => n.tagName === "STRONG")[0].textContent, "Ana Técnica");
  assert.equal(fila.buscar(n => n.tagName === "SMALL")[0].textContent, "Matrícula T-1001 · Equipo Uno");
  assert.equal(porClase(fila, "admin-row-role")[0].textContent, "Técnico");
  assert.equal(porClase(fila, "admin-badge")[0].textContent, "Ruta calculada");
  const ver = porClase(fila, "admin-row-view")[0];
  assert.equal(ver.textContent, "Ver ruta");
  assert.equal(ver.classList.contains("hidden"), false);
  ver.click();
  const menu = porClase(fila, "admin-row-menu")[0];
  assert.equal(menu.buscar(n => n.tagName === "SUMMARY")[0].getAttribute("aria-label"), "Más acciones de Ana Técnica");
  const opciones = porClase(menu, "admin-menu-option");
  assert.deepEqual(opciones.map(o => o.textContent), acciones.map(a => a.label), "todas las acciones, en el menú");
  menu.open = true; opciones[3].click();
  assert.equal(menu.open, false, "el menú se cierra al elegir");
  assert.deepEqual(llamadas, ["ver", "Direcciones"]);
  // Master: sin «Ver ruta» ni estado de ruta; desactivado: etiqueta de estado; cambio de contraseña pendiente.
  const master = buildAccountRow(doc, { profile: cuentas[1], teamNames: ["Equipo Uno"], route: null, onViewRoute: null, actions: acciones.slice(0, 2) });
  assert.ok(porClase(master, "admin-row-view")[0].classList.contains("hidden"));
  assert.equal(porClase(master, "admin-badge").length, 0);
  const baja = buildAccountRow(doc, { profile: { ...cuentas[4], must_change_password: true }, teamNames: [], route: null, onViewRoute: null, actions: [] });
  assert.deepEqual(porClase(baja, "admin-badge").map(b => b.textContent), ["Desactivado", "Cambio de contraseña pendiente"]);
  assert.equal(porClase(baja, "admin-row-menu").length, 0);
  assert.equal(baja.buscar(n => n.tagName === "SMALL")[0].textContent, "Matrícula T-1003 · Sin equipo");
  assert.equal(ROLE_LABELS.technician, "Técnico");
});

test("«Equipo ▾»: elige equipo, ofrece las acciones del equipo elegido (renombrar, activar o desactivar) y «Crear equipo…»", () => {
  const hechas = [];
  const crear = () => hechas.push("crear");
  const menu = buildTeamMenu(doc, { teams: equipos, selectedId: "t2", onSelect: id => hechas.push("elegir:" + id), onCreate: crear,
    teamActions: team => [{ label: "Editar nombre", run: () => hechas.push("renombrar:" + team.id) }, { label: team.active ? "Desactivar equipo" : "Activar equipo", run: () => hechas.push("estado:" + team.id) }] });
  assert.equal(menu.buscar(n => n.tagName === "SUMMARY")[0].textContent, "Equipo Dos ▾");
  const textos = botonesDe(menu).map(b => b.textContent);
  assert.deepEqual(textos, ["Todos los equipos", "Equipo Uno", "✓ Equipo Dos (inactivo)", "Editar nombre: Equipo Dos", "Activar equipo: Equipo Dos", "Crear equipo…"]);
  botonesDe(menu)[1].click(); botonesDe(menu)[3].click(); botonesDe(menu)[4].click(); botonesDe(menu)[5].click();
  assert.deepEqual(hechas, ["elegir:t1", "renombrar:t2", "estado:t2", "crear"]);
  const sin = buildTeamMenu(doc, { teams: equipos, selectedId: "", onSelect() {}, onCreate() {}, teamActions: () => [] });
  assert.deepEqual(botonesDe(sin).map(b => b.textContent), ["✓ Todos los equipos", "Equipo Uno", "Equipo Dos (inactivo)", "Crear equipo…"]);
});

test("actividad reciente: las 3 últimas con su texto real; sin actividad, se dice", () => {
  const items = [
    { action: "account_created", target: "Ana Técnica", team: "Equipo Uno", created_at: "2026-12-12T09:15:00Z" },
    { action: "team_renamed", target: "", team: "", created_at: "2026-12-11T08:00:00Z" },
    { action: "desconocida", target: "X", created_at: "2026-12-10T08:00:00Z" },
    { action: "account_status_changed", target: "Y", created_at: "2026-12-09T08:00:00Z" },
  ];
  const recientes = recentActivity(items, 3);
  assert.equal(recientes.length, 3);
  assert.deepEqual(recientes[0], { title: "Cuenta creada · Ana Técnica", detail: "Equipo Uno · 12/12 10:15" });
  assert.equal(recientes[2].title, "Operación administrativa · X");
  assert.equal(AUDIT_LABELS.team_created, "Equipo creado");
  const raiz = new Nodo("div");
  renderRecent(doc, raiz, recientes);
  assert.equal(raiz.children.length, 3);
  renderRecent(doc, raiz, []);
  assert.match(raiz.children[0].textContent, /Aún no hay actividad/);
  assert.deepEqual(recentActivity(null), []);
});

// ---------------------------------------------------------------- panel del piloto (estado siempre visible y «Reactivar piloto»)
test("el panel del piloto avisa del estado a la barra y enseña el texto siempre; «Reactivar piloto» solo con piloto parado o en pausa y solo el Administrador", async () => {
  const nodo = () => { const n = { hidden: true, textContent: "", classList: { toggle: (c, on) => { if (c === "hidden") n.hidden = on; } } }; return n; };
  const linea = nodo(), boton = nodo(), resultado = nodo();
  const estados = [];
  let estadoServidor = activo;
  const llamadas = [];
  const crear = rol => createAdminPilotPanel({
    invoke: async (_, { body }) => { llamadas.push(body.operation); return { data: body.operation === "start" ? activo : estadoServidor, error: null }; },
    getUser: () => ({ id: "admin-ficticio" }), role: () => rol, line: () => linea, button: () => boton, result: () => resultado, confirmAction: () => true,
    now: () => AHORA, current: () => 1, alwaysShow: true, onState: (descrito, estado) => estados.push([descrito?.cause ?? null, estado?.stopped ?? null]),
  });
  const admin = crear("admin");
  await admin.refresh();
  assert.equal(linea.hidden, false, "con el piloto activo también se enseña el estado");
  assert.match(linea.textContent, /Piloto disponible/);
  assert.equal(boton.hidden, true);
  estadoServidor = { ...activo, active: false, stopped: true, lastError: "provider_limited", lastRejectionHttp: 401, lastRejectionAt: "2026-12-12T09:15:00Z" };
  await admin.refresh();
  assert.match(linea.textContent, /rechazó la clave/);
  assert.equal(boton.hidden, false);
  await admin.start();
  assert.deepEqual(llamadas, ["status", "status", "start"]);
  assert.equal(estados.at(-1)[1], false, "tras reactivar, el estado nuevo llega a la barra");
  for (const rol of ["master", "technician", undefined]) {
    llamadas.length = 0;
    const otro = crear(rol);
    await otro.refresh(); await otro.start();
    assert.deepEqual(llamadas, [], String(rol));
  }
});

// ---------------------------------------------------------------- integración, permisos, privacidad y publicación
test("la barra y el inicio solo existen para el Administrador; los demás roles conservan su encabezado y sus vistas", () => {
  const app = leer("app.js"), html = leer("index.html");
  assert.match(app, /const adminChrome = allowed && activeProfile\?\.role === "admin";/);
  assert.match(app, /document\.body\.classList\.toggle\("is-admin", adminChrome\);/);
  assert.match(app, /setVisible\("adminBar", adminChrome && !overlay\);/);
  assert.match(leer("admin-home.css"), /body\.is-admin \.header\.hero \{ display:none; \}/);
  assert.match(leer("admin-home.css"), /body\.is-admin #workspaceWelcome \{ display:none; \}/);
  // El encabezado de siempre (Reportar error, Ajustes, Cerrar sesión) sigue ahí para los demás y se alcanza desde «Mi cuenta» para el Administrador.
  for (const id of ["reportError", "settingsToggle", "signOut"]) assert.ok(html.includes(`id="${id}"`), id);
  assert.match(app, /const SETTINGS_VIEW_IDS = \["adminBar", /);
  assert.match(app, /\$\("adminIssuesTab"\)\.addEventListener\("click", \(\) => queueMicrotask\(updateToolVisibility\)\);/);
  assert.match(app, /\$\("adminMenuSettings"\)\.addEventListener\("click", \(\) => \{ \$\("adminAccountMenu"\)\.open = false; \$\("settingsToggle"\)\.click\(\); \}\);/);
  assert.match(app, /\$\("adminMenuSignOut"\)\.addEventListener\("click", \(\) => \{ \$\("adminAccountMenu"\)\.open = false; \$\("signOut"\)\.click\(\); \}\);/);
  // Los paneles de Master y técnico no se han tocado.
  for (const id of ["masterViewTabs", "appointmentsPanel", "masterPanel", "masterTechniciansPanel"]) assert.ok(html.includes(`id="${id}"`), id);
  // Lo que se pide a la base es lo que ya se pedía: ninguna llamada nueva salvo la ruta de hoy de cada técnico (la misma de «Ver ruta»).
  const rpcs = [...new Set([...app.matchAll(/supabase\.rpc\("(cc_admin_[a-z_]+|cc_staff_[a-z_]+|cc_manage_[a-z_]+)"/g)].map(m => m[1]))].sort();
  // 062: la actividad (de gestión y de uso) llega por una sola función nueva, con las comprobaciones en el servidor.
  assert.deepEqual(rpcs, ["cc_admin_global_settings", "cc_admin_team_list", "cc_admin_user_directory", "cc_manage_technician_membership", "cc_staff_technician_route_day"]);
  assert.match(app, /if \(activeProfile\?\.role !== "admin"\) return;\n  const generation = \+\+adminRoutesGeneration;/);
});

test("nada se pierde: cada función del antiguo inicio sigue accesible (lista «antes → ahora»)", () => {
  const html = leer("index.html"), app = leer("app.js");
  const sigue = [
    ["Resumen (equipos, masters, técnicos activos y desactivados, usuarios)", 'id="adminSummary"', /techniciansCard\(teamsForActor, adminAccounts\)/],
    ["Crear equipo", 'id="teamForm"', /create_team/],
    ["Crear cuenta", 'id="accountForm"', /createAccount\(formData, role, teamIds\)/],
    ["Retención central", 'id="retentionForm"', /set_retention_days/],
    ["Lista de equipos: editar nombre y activar o desactivar", 'class="admin-team-host"', /rename_team[\s\S]*set_team_status/],
    ["Cuentas: buscar", 'id="adminAccountSearch"', /filterHomeAccounts\(adminAccounts/],
    ["Regularizar matrícula", 'id="adminAccounts"', /regularize_technician_identifier/],
    ["Desactivar o reactivar cuenta", 'id="adminAccounts"', /label: canReactivate \? "Reactivar cuenta" : "Desactivar cuenta"/],
    ["Restablecer contraseña", 'id="adminAccounts"', /label: "Restablecer contraseña"/],
    ["Asignar o quitar Master de un equipo", 'id="adminAccounts"', /set_master_team/],
    ["Direcciones del técnico", 'id="adminLocationsDialog"', /label: "Direcciones", run: \(\) => adminLocationsUI\.open\(profile\)/],
    ["Ver Mis rutas (botón «Ver ruta»)", 'id="staffRoutesDialog"', /onViewRoute: canView \? \(\) => staffRoutesUI\.open\(profile\) : null/],
    ["Asignar o quitar técnico de un equipo", 'id="adminAccounts"', /setAdminTechnicianTeam\(team\.id, profile\.user_id, !enabled\)/],
    ["Historial de actividad completo (Ver todo)", 'id="adminActivityDialog"', /adminActivityAll"\)\.addEventListener\("click", \(\) => openAdminActivity\(\)\)[\s\S]*loadAdminActivity/],
    ["Rutas de técnicos (vista de citas)", 'id="adminRoutesPanel"', /\$\("adminRoutesTab"\)\.addEventListener\("click", \(\) => setAdminView\("routes"\)\)/],
    ["Reportes de errores (con su número de pendientes)", 'id="adminPendingBadge"', /openAdminInbox/],
    ["Reactivar piloto", 'id="adminRoutesStatusStart"', /adminPilotPanel\.start\(\)/],
    ["Ajustes y Cerrar sesión", 'id="adminMenuSignOut"', /adminMenuSettings/],
  ];
  const issues = leer("issues-ui.mjs");
  for (const [funcion, marca, codigo] of sigue) {
    assert.ok(html.includes(marca), `${funcion}: falta ${marca} en index.html`);
    assert.match(codigo.source.includes("openAdminInbox") ? issues : app, codigo, funcion);
  }
  // Los diálogos conservan los identificadores de sus campos (los manejadores de siempre siguen funcionando).
  for (const id of ["teamName", "newDisplayName", "newPresentationName", "newEmployeeId", "newRole", "teamChoices", "retentionDays", "adminActivity", "adminActivityPrevious", "adminActivityNext", "adminActivityPage"]) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  // Los filtros antiguos (rol, equipo, estado, limpiar) ya no existen: el buscador cubre nombre, matrícula, rol y estado y «Equipo ▾» elige equipo.
  for (const id of ["adminAccountRole", "adminAccountTeam", "adminAccountStatus", "clearAdminAccountFilters", "adminTeams"]) assert.ok(!html.includes(`id="${id}"`), id);
});

test("los cuadros de diálogo se cierran al terminar y las vistas siguen siendo Inicio y Rutas de técnicos", () => {
  const app = leer("app.js"), html = leer("index.html");
  assert.match(app, /\$\("adminTeamDialog"\)\.close\(\);\s+notify\("Equipo creado\."/);
  assert.match(app, /\$\("adminAccountDialog"\)\.close\(\);\s+notify\(result\.message, "success"\)/);
  assert.match(app, /\$\("adminRetentionDialog"\)\.close\(\);\s+notify\("Retención actualizada\."/);
  assert.match(html, /<button id="adminManagementTab" class="button primary" type="button">Inicio<\/button>/);
  assert.match(html, /<button id="adminRoutesTab" class="button secondary" type="button">Rutas de técnicos<\/button>/);
  assert.match(app, /\$\("staffRoutesDialog"\)\.addEventListener\("close", \(\) => refreshAdminHome\(\)\);/);
});

test("móvil: recuadros en columna, filas en tarjetas y sin desbordar; el menú se cierra al tocar fuera", () => {
  const css = leer("admin-home.css"), app = leer("app.js");
  const movil = css.slice(css.indexOf("@media (max-width:680px)"));
  assert.match(movil, /\.admin-cards \{ grid-template-columns:1fr; \}/);
  assert.match(movil, /\.admin-row \{ grid-template-columns:1fr 44px;/);
  assert.match(css, /@media \(max-width:900px\) \{ \.admin-home-main \{ flex-direction:column; \}/);
  assert.match(css, /\.admin-row-text strong \{[^}]*text-overflow:ellipsis/);
  assert.match(css, /\.admin-menu-options \{[^}]*max-width:min\(92vw,320px\)/);
  assert.match(app, /querySelectorAll\("\.admin-row-menu\[open\], \.admin-team-menu\[open\], #adminAccountMenu\[open\]"\)/);
});

test("se publica (módulo, estilos y diálogos) y la versión es 3routes48", () => {
  const flujo = leer(".github/workflows/pages.yml"), html = leer("index.html");
  for (const archivo of ["admin-home.mjs", "admin-home.css"]) assert.match(flujo, new RegExp(`^\\s+${archivo.replace(/[.\-]/g, "\\$&")}$`, "m"), archivo);
  assert.match(html, /<link rel="stylesheet" href="\.\/admin-home\.css\?v=3routes48">/);
  assert.match(html, /<meta name="app-build" content="3routes48">/);
  assert.match(leer("app.js"), /const APP_BUILD = "3routes48";/);
});
