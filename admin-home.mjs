// CONFIRMAR_CITAS-060: inicio del Administrador ordenado y compacto. Lógica pura y componentes DOM (con `doc` inyectado, se prueban sin
// navegador). Solo muestra datos reales que ya llegan de la base o de la función de rutas: lo que no existe no se inventa.
import { describePilot, madridClock, madridDayTime } from "./my-routes-pilot.mjs?v=3routes48";

export const ROLE_LABELS = { admin: "Administrador", master: "Master", technician: "Técnico" };
export const STATUS_LABELS = { active: "Activo", disabled: "Desactivado", pending: "Pendiente" };

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
/** «12/12 10:15» (hora de Madrid) a partir de una fecha ISO, o "". */
export function compactStamp(value) {
  const text = madridDayTime(value);
  return text ? text.replace(" a las ", " ") : "";
}

// ---------------------------------------------------------------- estado de rutas (barra superior y tarjeta del piloto)
/**
 * Estado del piloto para la barra: «Rutas: activo» (verde), «en pausa hasta HH:MM» (naranja) o «parado — clave rechazada DD/MM HH:MM» (rojo).
 * @returns {{ kind: string, tone: "ok"|"warn"|"error"|"muted", text: string, canStart: boolean } | null}
 */
export function routesPill(state, now = new Date()) {
  const described = describePilot(state, now);
  if (!described) return null;
  const canStart = described.canStart === true;
  if (described.canCalculate) return { kind: "active", tone: "ok", text: "Rutas: activo", canStart };
  switch (described.cause) {
    case "rate_paused": return { kind: "paused", tone: "warn", text: `Rutas: en pausa hasta ${madridClock(state.pausedUntil)}`, canStart };
    case "key_rejected": {
      const stamp = compactStamp(state.lastRejectionAt);
      return { kind: "stopped", tone: "error", text: `Rutas: parado — clave rechazada${stamp ? " " + stamp : ""}`, canStart };
    }
    case "provider_limited": return { kind: "stopped", tone: "error", text: "Rutas: parado — Geoapify rechazó la consulta", canStart };
    case "route_estimate_exceeded": return { kind: "stopped", tone: "error", text: "Rutas: parado — un tramo era demasiado largo", canStart };
    case "stopped": return { kind: "stopped", tone: "error", text: "Rutas: parado", canStart };
    case "credits_limit": case "routes_limit": return { kind: "limit", tone: "warn", text: "Rutas: límite diario alcanzado", canStart };
    default: return { kind: "unavailable", tone: "warn", text: "Rutas: no disponible", canStart };
  }
}

// ---------------------------------------------------------------- las tres tarjetas de «Hoy»
export function techniciansCard(teams, accounts) {
  const people = accounts.filter(item => item.role === "technician" || item.role === "master");
  const active = people.filter(item => item.status === "active");
  const technicians = active.filter(item => item.role === "technician").length;
  const masters = active.filter(item => item.role === "master").length;
  const disabled = people.length - active.length;
  const caption = [plural(technicians, "técnico", "técnicos"), plural(masters, "Master", "Masters"), plural(teams.length, "equipo", "equipos")];
  if (disabled > 0) caption.push(plural(disabled, "desactivado", "desactivados"));
  return { id: "technicians", title: "Técnicos", value: String(active.length), tone: "none", caption: caption.join(" · ") };
}

/** Estado de la ruta de HOY de un técnico a partir de lo que devuelve `buildStaffRoute`. */
export function classifyRoute(route) {
  if (!route || !Array.isArray(route.legs)) return "error";
  if (!route.legs.length) return "none-activity";
  const done = route.estimates.filter(Boolean).length;
  return done === route.legs.length ? "calculated" : done > 0 ? "partial" : "none";
}

export const ROUTE_BADGES = {
  calculated: { text: "Ruta calculada", tone: "ok" }, partial: { text: "Calculada en parte", tone: "warn" },
  none: { text: "Sin calcular", tone: "muted" }, "none-activity": { text: "Sin actividades hoy", tone: "muted" },
  error: { text: "No disponible", tone: "muted" }, loading: { text: "Comprobando…", tone: "muted" },
};

/** @param {Map<string,string>|null} states  userId → estado de `classifyRoute`; null mientras se comprueba. */
export function routesCard(accounts, states) {
  const technicians = accounts.filter(item => item.role === "technician" && item.status === "active");
  if (!states) return { id: "routes", title: "Rutas de hoy", value: "…", tone: "none", caption: "Comprobando las rutas de hoy…" };
  const mine = technicians.map(item => states.get(item.user_id));
  const calculated = mine.filter(state => state === "calculated").length;
  const withoutActivity = mine.filter(state => state === "none-activity").length;
  const failed = mine.filter(state => state === undefined || state === "error").length;
  const notes = ["Toca un técnico para ver o calcular"];
  if (withoutActivity) notes.push(plural(withoutActivity, "sin actividades hoy", "sin actividades hoy"));
  if (failed) notes.push(`no se pudo comprobar ${failed}`);
  return { id: "routes", title: "Rutas de hoy", value: `${calculated} de ${technicians.length}`, tone: "none", caption: notes.join(" · ") };
}

export function pilotCard(state, now = new Date()) {
  const pill = routesPill(state, now);
  if (!pill) return { id: "pilot", title: "Piloto de rutas", value: "Sin datos", tone: "muted", caption: "No se pudo consultar el estado del piloto." };
  const value = { active: "Activo", paused: "En pausa", stopped: "Parado", limit: "Límite diario", unavailable: "No disponible" }[pill.kind];
  const lines = [];
  if (Number.isFinite(state?.creditsLimit24h)) lines.push(`${state.creditsReserved24h ?? 0}/${state.creditsLimit24h} créditos en 24 h`);
  const rejected = compactStamp(state?.lastRejectionAt);
  lines.unshift(rejected && [401, 403, 429].includes(state.lastRejectionHttp)
    ? `Último rechazo de Geoapify: HTTP ${state.lastRejectionHttp} el ${rejected}` : "Sin rechazos de Geoapify registrados");
  return { id: "pilot", title: "Piloto de rutas", value, tone: pill.tone, caption: lines.join(" · ") };
}

// ---------------------------------------------------------------- lista del equipo
const fold = value => String(value ?? "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("es-ES");

/** Un solo buscador: nombre, matrícula, rol («técnico», «master») o estado («desactivado»). El Administrador no figura en la lista. */
export function filterHomeAccounts(accounts, { text = "", teamId = "" } = {}) {
  const query = fold(text).trim();
  return accounts.filter(item => {
    if (item.role === "admin") return false;
    if (teamId && !(Array.isArray(item.teams) && item.teams.some(team => team.team_id === teamId))) return false;
    if (!query) return true;
    return [item.display_name, item.employee_id_display, ROLE_LABELS[item.role], STATUS_LABELS[item.status]].some(value => fold(value).includes(query));
  });
}

export const teamLabel = (teams, selectedId) => teams.find(team => team.id === selectedId)?.name ?? "Todos los equipos";

// ---------------------------------------------------------------- actividad reciente
export const AUDIT_LABELS = Object.freeze({
  account_created: "Cuenta creada", account_status_changed: "Estado de cuenta cambiado",
  credential_reset_started: "Restablecimiento iniciado", credential_reset_completed: "Restablecimiento completado",
  team_created: "Equipo creado", team_renamed: "Equipo renombrado", team_activated: "Equipo activado", team_deactivated: "Equipo desactivado",
  master_team_assigned: "Master asignado", master_team_removed: "Master retirado",
  technician_team_activated: "Técnico activado en equipo", technician_team_deactivated: "Técnico desactivado en equipo",
});

/** Las `limit` últimas entradas del historial (solo lo que llega de la base: acción, objetivo, equipo y fecha). */
export function recentActivity(items, limit = 3) {
  return (Array.isArray(items) ? items : []).slice(0, limit).map(row => ({
    title: `${AUDIT_LABELS[row.action] ?? "Operación administrativa"}${row.target ? " · " + row.target : ""}`,
    detail: [row.team ?? "", compactStamp(row.created_at)].filter(Boolean).join(" · "),
  }));
}

// ---------------------------------------------------------------- actividad de uso (062)
export const USAGE_LABELS = Object.freeze({
  entry: "Entró en la app", sign_out: "Cerró sesión", toa_import: "Importó la ruta", whatsapp: "Abrió WhatsApp", appointment_status: "Cambió el estado de una cita",
  route_calc: "Calculó la ruta", tool_wifi: "Usó Wifi Connect", tool_label: "Usó Etiqueta QR", addresses: "Actualizó sus direcciones",
});
export const OUTCOME_LABELS = Object.freeze({ calculated: "calculada", partial: "en parte", error: "con error", pending: "a pendiente", confirmed: "a confirmada", cancelled: "a cancelada" });
export const ACTIVITY_KINDS = Object.freeze([["", "Todos"], ["entries", "Entradas"], ["routes", "Rutas"], ["appointments", "Citas"], ["tools", "Herramientas"], ["management", "Gestión"]]);

/** Texto de una entrada de la actividad: solo lo que llega de la base (tipo, un número y un resultado cerrado). */
export function activityText(item) {
  if (item.source === "audit") return `${AUDIT_LABELS[item.kind] ?? "Operación administrativa"}${item.user_name ? " · " + item.user_name : ""}`;
  const base = USAGE_LABELS[item.kind] ?? "Actividad";
  const extra = [];
  if (Number.isInteger(item.quantity)) extra.push(item.kind === "toa_import" ? `${item.quantity} actividades` : item.kind === "whatsapp" ? `${item.quantity} cita` : String(item.quantity));
  if (item.outcome && OUTCOME_LABELS[item.outcome]) extra.push(OUTCOME_LABELS[item.outcome]);
  return `${item.user_name ?? "Persona"} · ${base}${extra.length ? " (" + extra.join(", ") + ")" : ""}`;
}

export function activityEntries(items, limit = 50) {
  return (Array.isArray(items) ? items : []).slice(0, limit).map(item => ({
    title: activityText(item),
    detail: [item.source === "usage" ? ROLE_LABELS[item.role] ?? "" : "", Array.isArray(item.teams) ? item.teams.join(" · ") : "", compactStamp(item.created_at)].filter(Boolean).join(" · "),
  }));
}

const madridDay = date => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
/** «Última entrada: hoy 08:12», «ayer 18:03», «hace 3 días» o «sin entradas en 30 días». */
export function lastEntryText(iso, now = new Date()) {
  const when = typeof iso === "string" ? new Date(iso) : null;
  if (!when || !Number.isFinite(when.getTime())) return "Sin entradas en 30 días";
  const clock = madridClock(when);
  const days = Math.round((Date.parse(madridDay(now) + "T00:00:00Z") - Date.parse(madridDay(when) + "T00:00:00Z")) / 86400000);
  if (days <= 0) return `Última entrada: hoy ${clock}`;
  if (days === 1) return `Última entrada: ayer ${clock}`;
  return `Última entrada: hace ${days} días`;
}

// ---------------------------------------------------------------- DOM
function el(doc, tag, props = {}, children = []) {
  const node = doc.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "text") node.textContent = value;
    else if (key === "class") node.className = value;
    else if (key in node && key !== "list") node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children);
  return node;
}

export function renderCards(doc, container, cards) {
  container.replaceChildren(...cards.map(card => el(doc, "div", { class: `admin-card admin-tone-${card.tone}`, "data-card": card.id }, [
    el(doc, "span", { class: "admin-card-title", text: card.title }),
    el(doc, "span", { class: "admin-card-value", text: card.value }),
    el(doc, "span", { class: "admin-card-caption", text: card.caption }),
  ])));
}

/**
 * Una persona de la lista: nombre, rol, estado de su ruta de hoy, «Ver ruta» (solo técnicos y solo si se puede) y el menú «⋯» con TODAS las
 * acciones que antes estaban en «Acciones».
 */
export function buildAccountRow(doc, { profile, teamNames = [], route = null, onViewRoute = null, actions = [], lastEntry = "" }) {
  const initial = String(profile.display_name ?? "?").trim().charAt(0).toLocaleUpperCase("es-ES") || "?";
  const meta = [profile.employee_id_display ? `Matrícula ${profile.employee_id_display}` : "", teamNames.length ? teamNames.join(" · ") : "Sin equipo"].filter(Boolean).join(" · ");
  const state = el(doc, "span", { class: "admin-row-state" });
  if (profile.role === "technician" && profile.status === "active" && route) {
    const badge = ROUTE_BADGES[route] ?? ROUTE_BADGES.error;
    state.append(el(doc, "span", { class: `admin-badge admin-tone-${badge.tone}`, text: badge.text }));
  }
  if (profile.status !== "active") state.append(el(doc, "span", { class: `admin-badge admin-status-${profile.status === "disabled" ? "disabled" : "pending"}`, text: STATUS_LABELS[profile.status] ?? "Pendiente" }));
  if (profile.must_change_password) state.append(el(doc, "span", { class: "admin-badge admin-status-pending", text: "Cambio de contraseña pendiente" }));
  const row = el(doc, "article", { class: `admin-row${profile.status === "disabled" ? " admin-row-disabled" : ""}`, "data-user": profile.user_id ?? "" }, [
    el(doc, "div", { class: "admin-row-id" }, [
      el(doc, "span", { class: "admin-avatar", "aria-hidden": "true", text: initial }),
      el(doc, "span", { class: "admin-row-text" }, [el(doc, "strong", { text: profile.display_name ?? "" }), el(doc, "small", { text: meta }),
        ...(lastEntry ? [el(doc, "small", { class: "admin-row-last", text: lastEntry })] : [])]),
    ]),
    el(doc, "span", { class: "admin-row-role", text: ROLE_LABELS[profile.role] ?? "" }),
    state,
  ]);
  const view = el(doc, "button", { type: "button", class: "admin-row-view", text: "Ver ruta" });
  if (onViewRoute) {
    view.setAttribute("aria-label", `Ver la ruta de ${profile.display_name}`);
    view.addEventListener("click", () => onViewRoute());
  } else view.classList.add("hidden");
  row.append(view);
  if (actions.length) {
    const menu = el(doc, "details", { class: "admin-row-menu" });
    const options = el(doc, "div", { class: "admin-menu-options" });
    for (const action of actions) {
      const button = el(doc, "button", { type: "button", class: "admin-menu-option", text: action.label });
      button.addEventListener("click", () => { menu.open = false; action.run(); });
      options.append(button);
    }
    menu.append(el(doc, "summary", { "aria-label": `Más acciones de ${profile.display_name}`, text: "⋯" }), options);
    menu.addEventListener("keydown", event => { if (event.key === "Escape") menu.open = false; });
    row.append(menu);
  } else row.append(el(doc, "span", { class: "admin-row-menu-empty" }));
  return row;
}

/**
 * «Equipo ▾»: elegir equipo (filtra la lista) y, para el elegido, sus acciones (cambiar nombre, activar o desactivar); también «Crear equipo».
 * @param {{ teams: object[], selectedId: string, onSelect: (id: string) => void, onCreate: () => void, teamActions: (team: object) => {label: string, run: Function}[] }} options
 */
export function buildTeamMenu(doc, { teams, selectedId, onSelect, onCreate, teamActions }) {
  const menu = el(doc, "details", { class: "admin-team-menu" });
  const options = el(doc, "div", { class: "admin-menu-options" });
  const choose = (id, label, selected) => {
    const button = el(doc, "button", { type: "button", class: `admin-menu-option${selected ? " is-selected" : ""}`, text: `${selected ? "✓ " : ""}${label}`, "aria-pressed": String(selected) });
    button.addEventListener("click", () => { menu.open = false; onSelect(id); });
    return button;
  };
  options.append(choose("", "Todos los equipos", !selectedId));
  for (const team of teams) options.append(choose(team.id, `${team.name}${team.active === true ? "" : " (inactivo)"}`, team.id === selectedId));
  const selected = teams.find(team => team.id === selectedId);
  const group = el(doc, "div", { class: "admin-menu-group" });
  if (selected) for (const action of teamActions(selected)) {
    const button = el(doc, "button", { type: "button", class: "admin-menu-option", text: `${action.label}: ${selected.name}` });
    button.addEventListener("click", () => { menu.open = false; action.run(); });
    group.append(button);
  }
  const create = el(doc, "button", { type: "button", class: "admin-menu-option", text: "Crear equipo…" });
  create.addEventListener("click", () => { menu.open = false; onCreate(); });
  group.append(create);
  options.append(group);
  menu.append(el(doc, "summary", { text: `${teamLabel(teams, selectedId)} ▾` }), options);
  menu.addEventListener("keydown", event => { if (event.key === "Escape") menu.open = false; });
  return menu;
}

export function renderRecent(doc, container, entries) {
  if (!entries.length) { container.replaceChildren(el(doc, "p", { class: "admin-empty", text: "Aún no hay actividad registrada." })); return; }
  container.replaceChildren(...entries.map(entry => el(doc, "div", { class: "admin-recent-item" }, [
    el(doc, "span", { class: "admin-recent-title", text: entry.title }), el(doc, "span", { class: "admin-recent-detail", text: entry.detail }),
  ])));
}
