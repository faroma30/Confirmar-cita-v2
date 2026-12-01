// CONFIRMAR_CITAS-043 (bloque B): tarjetas de «Rutas de técnicos». Datos 100 % ficticios, sin red.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createAdminRoutesUI } from "../admin-routes-ui.mjs";
import { agoText, filterVisits, madridInstant, masterTeamSummary, uncontactedWarning, VISIT_FILTERS, visitState,
  visitTimeline, WARN_HOURS } from "../dashboard-insights.mjs";

const now = new Date("2026-11-25T08:00:00Z"); // 09:00 en Madrid
const row = (id, extra = {}) => ({ id, technician_id: "t1", technician: "Técnico Ficticio", work_date: "2026-11-25",
  scheduled_time: "12:00", population: "Villaficticia", status: "pending", contacted_at: null,
  updated_at: "2026-11-25T07:00:00Z", ...extra });
const rows = [row("a"), row("b", { contacted_at: "2026-11-25T07:48:00Z" }),
  row("c", { status: "confirmed", contacted_at: "2026-11-25T06:00:00Z" }), row("d", { status: "cancelled", cancellation_reason: "Motivo ficticio" }),
  row("e", { technician_id: "t2", technician: "Otra Ficticia", status: "confirmed" })];

test("043 B: cada cita cae en una sola casilla y las casillas suman el total", () => {
  assert.deepEqual(rows.map(visitState), ["uncontacted", "contacted", "confirmed", "cancelled", "confirmed"]);
  const { total, technicians } = masterTeamSummary(rows);
  for (const counts of [total, ...technicians]) {
    assert.equal(counts.uncontacted + counts.contacted + counts.confirmed + counts.cancelled, counts.total);
  }
  assert.deepEqual(total, { total: 5, uncontacted: 1, contacted: 1, confirmed: 2, cancelled: 1 });
});

test("043 B: filtros rápidos", () => {
  assert.deepEqual(VISIT_FILTERS.map(([, label]) => label), ["Todas", "Sin contactar", "Contactadas sin respuesta", "Confirmadas", "Canceladas"]);
  assert.deepEqual(VISIT_FILTERS.map(([value]) => filterVisits(rows, value).map(item => item.id).join("")), ["abcde", "a", "b", "ce", "d"]);
});

test("043 B: el aviso solo sale sin contactar, antes de la cita y dentro del umbral, en hora de Madrid", () => {
  assert.equal(WARN_HOURS, 24);
  assert.equal(new Date(madridInstant("2026-11-25", "12:00")).toISOString(), "2026-11-25T11:00:00.000Z");
  assert.equal(new Date(madridInstant("2026-07-25", "12:00")).toISOString(), "2026-07-25T10:00:00.000Z");
  assert.equal(uncontactedWarning(row("a"), now), "Cita en 3 h y aún sin contactar");
  assert.equal(uncontactedWarning(row("a", { scheduled_time: "09:30" }), now), "Cita en menos de 1 h y aún sin contactar");
  assert.equal(uncontactedWarning(row("a", { work_date: "2026-11-26", scheduled_time: "09:00" }), now), "Cita en 24 h y aún sin contactar");
  assert.equal(uncontactedWarning(row("a", { work_date: "2026-11-26", scheduled_time: "09:01" }), now), "");
  assert.equal(uncontactedWarning(row("a", { scheduled_time: "08:00" }), now), "", "una cita pasada no avisa");
  for (const other of rows.slice(1)) assert.equal(uncontactedWarning(other, now), "", other.id);
});

test("043 B: la cronología solo usa datos existentes (2 o 3 líneas)", () => {
  assert.equal(agoText("2026-11-25T07:48:00Z", now), "hace 12 min");
  assert.equal(agoText("2026-11-25T05:45:00Z", now), "hace 2 h 15 min");
  assert.deepEqual(visitTimeline(rows[0], now), ["WhatsApp: sin abrir", "Último cambio de la cita: 25/11, 08:00 · hace 1 h"]);
  assert.deepEqual(visitTimeline(rows[1], now).length, 2);
  assert.match(visitTimeline(rows[1], now)[0], /^WhatsApp abierto: 25\/11, 08:48 · hace 12 min$/);
  const confirmed = visitTimeline(rows[2], now);
  assert.equal(confirmed.length, 3);
  assert.equal(confirmed[1], "Confirmada: hora y autor no disponibles en esta pantalla");
  assert.deepEqual(visitTimeline(row("x", { updated_at: undefined, last_updated_at: undefined }), now), ["WhatsApp: sin abrir"]);
  assert.match(visitTimeline(row("m", { updated_at: undefined, last_updated_at: "2026-11-25T07:30:00Z" }), now)[1], /hace 30 min$/);
});

function element(tag = "") {
  return { tag, children: [], textContent: "", className: "", attributes: {}, events: {}, value: "", options: [],
    classList: { toggle() {} }, setAttribute(name, value) { this.attributes[name] = String(value); },
    addEventListener(name, handler) { this.events[name] = handler; },
    append(...nodes) { this.children.push(...nodes); }, replaceChildren(...nodes) { this.children = [...nodes]; this.textContent = ""; } };
}
const walk = (node, out = []) => { for (const child of node.children) { out.push(child); walk(child, out); } return out; };
const words = node => walk(node).map(item => item.textContent).filter(Boolean).join("\n");

async function admin(data) {
  globalThis.document = { createElement: element };
  const nodes = new Map();
  const $ = id => { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); };
  const calls = [];
  const ui = createAdminRoutesUI({ $, notify() {}, getProfile: () => ({ role: "admin" }), getUser: () => ({ id: "admin-ficticio" }),
    rpc: async (name, args) => { calls.push(name); return { data: name === "cc_admin_routes" ? data : null, error: null }; } });
  await ui.load();
  return { $, ui, calls };
}

test("043 B: Administrador — insignia con texto, resumen por técnico, chips accesibles y botón de detalle", async () => {
  const { $, calls } = await admin(rows);
  const cards = $("adminRouteList").children;
  assert.equal(cards.length, 5);
  const badges = cards.map(card => walk(card).find(node => node.className.startsWith("visit-badge")).textContent);
  assert.deepEqual(badges, ["Sin contactar", "Contactada", "Confirmada", "Cancelada", "Confirmada"]);
  for (const card of cards) assert.ok(walk(card).some(node => node.textContent === "Abrir detalle y corregir" && node.tag === "button"));
  assert.match(words(cards[3]), /Motivo ficticio/);
  assert.equal(words($("adminRouteSummary")), "1\nSin contactar\n1\nContactadas\n2\nConfirmadas\n1\nCanceladas");
  assert.match(words($("adminRouteTechSummary")), /Resumen por técnico\nOtra Ficticia[\s\S]*Técnico Ficticio/);
  const chips = $("adminRouteFilters").children;
  assert.ok(chips.every(chip => chip.tag === "button" && chip.type === "button"));
  assert.deepEqual(chips.map(chip => chip.attributes["aria-pressed"]), ["true", "false", "false", "false", "false"]);
  chips[2].events.click();
  assert.equal($("adminRouteList").children.length, 1);
  assert.equal($("adminRouteFilters").children[2].attributes["aria-pressed"], "true");
  assert.equal(calls.length, 1, "filtrar no vuelve a consultar");
});

test("043 B: reset borra tarjetas, resúmenes y filtros", async () => {
  const { $, ui } = await admin(rows);
  $("adminRouteDetail").open = false;
  $("adminRouteEditForm").reset = () => {};
  ui.reset();
  for (const id of ["adminRouteList", "adminRouteSummary", "adminRouteTechSummary", "adminRouteFilters"]) assert.equal($(id).children.length, 0, id);
});

test("043 B: el jefe de equipo usa las mismas tarjetas y solo la consulta limitada a su equipo", async () => {
  const app = await readFile(new URL("../app.js", import.meta.url), "utf8");
  const master = app.slice(app.indexOf("async function loadMasterAppointments"), app.indexOf("function renderMasterTeamSummary"));
  assert.match(master, /rpc\("cc_master_team_appointments"/);
  assert.doesNotMatch(master, /cc_admin_/);
  assert.match(master, /visitNodes\(document, row\)/);
  assert.match(master, /filterVisits\(masterRouteRows, masterRouteFilter\)/);
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  for (const id of ["adminRouteTechSummary", "adminRouteFilters", "masterRouteFilters"]) assert.match(html, new RegExp('id="' + id + '"'));
});
