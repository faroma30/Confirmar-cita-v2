export function adminCounts(teams, accounts) {
  return {
    teams: teams.length,
    activeMasters: accounts.filter((item) => item.role === "master" && item.status === "active").length,
    activeTechnicians: accounts.filter((item) => item.role === "technician" && item.status === "active").length,
    disabledTechnicians: accounts.filter((item) => item.role === "technician" && item.status === "disabled").length,
    users: accounts.length,
  };
}

export function filterAdminAccounts(accounts, filters = {}) {
  const text = String(filters.text ?? "").trim().toLocaleLowerCase("es-ES");
  return accounts.filter((item) => {
    if (text && ![item.display_name, item.employee_id_display].some((value) =>
      String(value ?? "").toLocaleLowerCase("es-ES").includes(text))) return false;
    if (filters.role && item.role !== filters.role) return false;
    if (filters.status && item.status !== filters.status) return false;
    if (filters.teamId && !(Array.isArray(item.teams) && item.teams.some((team) =>
      team.team_id === filters.teamId))) return false;
    return true;
  });
}

// CONFIRMAR_CITAS-043: tarjetas de «Rutas de técnicos». Cada cita está en UNA sola casilla; solo se muestra lo
// que ya llega de la base (apertura de WhatsApp, estado y último cambio): ninguna hora ni autor inventados.
export const WARN_HOURS = 24;
export const VISIT_LABELS = { uncontacted: "Sin contactar", contacted: "Contactada", confirmed: "Confirmada", cancelled: "Cancelada" };
export const VISIT_FILTERS = [["all", "Todas"], ["uncontacted", "Sin contactar"],
  ["contacted", "Contactadas sin respuesta"], ["confirmed", "Confirmadas"], ["cancelled", "Canceladas"]];
export const VISIT_COUNTERS = [["uncontacted", "Sin contactar"], ["contacted", "Contactadas"],
  ["confirmed", "Confirmadas"], ["cancelled", "Canceladas"]];

export function visitState(row) {
  if (row.status === "confirmed" || row.status === "cancelled") return row.status;
  return row.contacted_at ? "contacted" : "uncontacted";
}

export const filterVisits = (rows, filter) => filter === "all" ? [...rows] : rows.filter((row) => visitState(row) === filter);

const madridClockParts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid", hourCycle: "h23",
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
const madridWall = (instant) => {
  const part = Object.fromEntries(madridClockParts.formatToParts(instant).map((item) => [item.type, item.value]));
  return Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute);
};

// Instante de una cita: `date` (AAAA-MM-DD) y `time` (HH:MM) en hora de Madrid. null si no son válidos.
export function madridInstant(date, time) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date ?? "");
  const clock = /^([01]\d|2[0-3]):([0-5]\d)/.exec(time ?? "");
  if (!match || !clock) return null;
  const wall = Date.UTC(match[1], match[2] - 1, match[3], clock[1], clock[2]);
  const first = wall - (madridWall(wall) - wall);
  return wall - (madridWall(first) - first);
}

export function uncontactedWarning(row, now = new Date()) {
  if (visitState(row) !== "uncontacted") return "";
  const instant = madridInstant(row.work_date, row.scheduled_time);
  if (instant === null) return "";
  const left = instant - now.getTime();
  if (left <= 0 || left > WARN_HOURS * 3600000) return "";
  const hours = Math.floor(left / 3600000);
  return `Cita en ${hours < 1 ? "menos de 1" : hours} h y aún sin contactar`;
}

export function agoText(value, now = new Date()) {
  const minutes = Math.floor((now.getTime() - Date.parse(value)) / 60000);
  if (!Number.isFinite(minutes)) return "";
  if (minutes < 1) return "hace menos de 1 min";
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `hace ${hours} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
  return `hace ${Math.floor(hours / 24)} días`;
}

const momentFormat = new Intl.DateTimeFormat("es-ES", { timeZone: "Europe/Madrid", day: "2-digit", month: "2-digit",
  hour: "2-digit", minute: "2-digit" });
const moment = (value, now) => value && Number.isFinite(Date.parse(value))
  ? `${momentFormat.format(new Date(value))} · ${agoText(value, now)}` : "";

// Cronología de 2 o 3 líneas. La base no entrega todavía la hora ni el autor de la confirmación o cancelación.
export function visitTimeline(row, now = new Date()) {
  const opened = moment(row.contacted_at, now);
  const lines = [opened ? `WhatsApp abierto: ${opened}` : "WhatsApp: sin abrir"];
  if (row.status === "confirmed" || row.status === "cancelled") {
    lines.push(`${VISIT_LABELS[row.status]}: hora y autor no disponibles en esta pantalla`);
  }
  const changed = moment(row.updated_at ?? row.last_updated_at, now);
  if (changed) lines.push(`Último cambio de la cita: ${changed}`);
  return lines;
}

// Insignia, cronología y aviso de una tarjeta (los usan el Administrador y el jefe de equipo).
export function visitNodes(document, row, now = new Date()) {
  const node = (tag, text, className) => {
    const item = document.createElement(tag);
    item.textContent = text;
    item.className = className;
    return item;
  };
  const state = visitState(row);
  const nodes = [node("span", VISIT_LABELS[state], `visit-badge ${state}`)];
  const warning = uncontactedWarning(row, now);
  if (warning) nodes.push(node("span", `⚠ ${warning}`, "visit-warning"));
  const timeline = node("ul", "", "visit-timeline");
  timeline.append(...visitTimeline(row, now).map((line) => node("li", line, "")));
  nodes.push(timeline);
  return nodes;
}

// Chips de filtro: botones reales con `aria-pressed`.
export function renderVisitFilters(document, target, active, choose) {
  target.replaceChildren();
  for (const [value, label] of VISIT_FILTERS) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `button ${active === value ? "primary" : "secondary"} visit-chip`;
    button.textContent = label;
    button.setAttribute("aria-pressed", String(active === value));
    button.addEventListener("click", () => choose(value));
    target.append(button);
  }
}

export function renderVisitCounters(document, target, counts) {
  for (const [kind, label] of VISIT_COUNTERS) {
    const card = document.createElement("div");
    card.className = `dashboard-stat ${kind}`;
    const number = document.createElement("strong"); number.textContent = String(counts[kind]);
    const caption = document.createElement("span"); caption.textContent = label;
    card.append(number, caption); target.append(card);
  }
}

function emptySummary() {
  return { total: 0, uncontacted: 0, contacted: 0, confirmed: 0, cancelled: 0 };
}

export function masterTeamSummary(rows) {
  const total = emptySummary();
  const technicians = new Map();
  for (const row of rows) {
    const key = String(row.technician_id ?? "");
    if (!key) continue;
    if (!technicians.has(key)) technicians.set(key, {
      technicianId: key, name: String(row.technician ?? ""), ...emptySummary(),
    });
    for (const counts of [total, technicians.get(key)]) {
      counts.total += 1;
      counts[visitState(row)] += 1;
    }
  }
  return {
    total,
    technicians: [...technicians.values()].sort((a, b) => a.name.localeCompare(b.name, "es")),
  };
}

