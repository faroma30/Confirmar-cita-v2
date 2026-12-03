// CONFIRMAR_CITAS-048: «Ver Mis rutas» de un técnico para el Administrador y los jefes de equipo (Master).
// SOLO LECTURA: lee la función `cc_staff_technician_route_day` (hoy y mañana) y pinta lo que el técnico ya calculó
// con las mismas reglas de Mis rutas (cadena de actividades, huellas de cada tramo, hora de salida y de llegada).
// No calcula nada, no llama a ningún proveedor ni gasta créditos, y no guarda nada en el dispositivo.
// Privacidad: el Administrador lo ve todo. El jefe de equipo ve las horas, pero NO las direcciones privadas del
// técnico (domicilio, recogida de llaves, Tourline: salen como «Casa», «Recogida de llaves»…) ni, por ahora, las de
// las citas (hoy un jefe de equipo no las ve en ninguna pantalla: ver MASTER_VE_DIRECCIONES_DE_CITAS).
// Lo cargado se borra de la pantalla al cerrar el cuadro, cambiar de día o cerrar sesión.
import {
  arrivalAfter, buildLegs, combineActivities, formatRouteLocation, homeArrival, locationlessEdits,
  recommendedDeparture, shortAddress, validateRouteLocation,
} from "./my-routes.mjs?v=3routes37";
import { absorbRecord, legSignatures, lookupRecord, madridDay, persistableRecord } from "./my-routes-saved.mjs?v=3routes37";

// El encargo 048 decía que el jefe de equipo ya ve las direcciones de las citas, pero hoy no es así
// (`cc_master_team_appointments` no las devuelve). Hasta que el Director lo confirme, no se enseñan.
export const MASTER_VE_DIRECCIONES_DE_CITAS = false;

const NO_CALCULADO = {
  privacy: "Dirección excluida por privacidad", incomplete: "La dirección está incompleta",
  missing_number: "Falta el número del portal", street_not_found: "No se encuentra la calle",
  portal_not_found: "No se encuentra ese número", ambiguous: "Hay varios sitios con esa dirección",
  other_end: "No se encuentra la otra dirección", other_end_incomplete: "La otra dirección está incompleta",
  pilot_limit: "No se llegó a calcular (límite de cálculos)", no_route: "No hay ruta en coche",
  not_found: "No se encuentra la dirección",
};
const PRIVADAS = { home: "Casa", keys: "Recogida de llaves", tourline: "Tourline / Recogida de material" };
const clock = value => new Date(value).toLocaleTimeString("es-ES", { timeZone: "Europe/Madrid", hour: "2-digit", minute: "2-digit" });
const kilometres = meters => (meters / 1000).toLocaleString("es-ES", { maximumFractionDigits: 1 });
const lista = value => Array.isArray(value) ? value : [];
function ubicacion(value) {
  try { return validateRouteLocation(value ?? null); } catch { return null; }
}
function add(parent, tag, text = "", className = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  parent.append(node);
  return node;
}

/**
 * Construye lo que se enseña a partir de la respuesta de la función (sin tocar el DOM). Es puro y se prueba aparte.
 * @returns {Promise<{activities:object[], outside:Set<string>, legs:object[], estimates:(object|null)[], rows:(object|null)[],
 *   departure:object|null, homecoming:object|null, latest:number, preferences:object}>}
 */
export async function buildStaffRoute(technicianId, data) {
  const locations = data?.locations ?? {};
  const margin = Number.isInteger(locations.margin) && locations.margin >= 0 && locations.margin <= 180 ? locations.margin : 10;
  const preferences = { margin, home: ubicacion(locations.home), keys: ubicacion(locations.keys), tourline: ubicacion(locations.tourline) };
  const appointments = lista(data?.appointments);
  const ignored = lista(data?.ignored);
  const activities = combineActivities(appointments, ignored, preferences);
  // Igual que Mis rutas: la lista muestra todo y la ruta salta lo que no tiene ubicación.
  const outside = locationlessEdits(activities);
  const routed = outside.size ? combineActivities(appointments, ignored, preferences, new Map(outside)) : activities;
  const legs = buildLegs(formatRouteLocation(preferences.home), routed);
  const signatures = await Promise.all(legs.map(leg => legSignatures(technicianId, leg)));
  const records = new Map();
  for (const saved of lista(data?.legs).slice(0, 101).map(persistableRecord).filter(Boolean)) absorbRecord(records, saved);
  const rows = legs.map((_, index) => lookupRecord(records, signatures[index], false));
  const estimates = rows.map(row => row && row.d !== undefined
    ? { durationSeconds: row.d, distanceMeters: row.m, calculatedAt: row.t } : null);
  const firstStop = activities.find(item => !item.skipped && !outside.has(item.key));
  const departure = firstStop?.key === legs[0]?.to.key && estimates[0]
    ? recommendedDeparture(legs[0].to.time, estimates[0].durationSeconds, preferences.margin) : null;
  const homecoming = legs.length ? homeArrival(activities, estimates[legs.length - 1]) : null;
  const latest = Math.max(0, ...rows.filter(Boolean).map(row => Date.parse(row.t)));
  return { activities, outside, legs, estimates, rows, departure, homecoming, latest, preferences };
}

export function createStaffRoutesUI({ $, rpc, getProfile, getUser, notify, now = () => new Date() }) {
  let target = null;
  let day = 0;
  let generation = 0;
  let built = false;
  const role = () => getProfile()?.role;
  const staff = () => ["admin", "master"].includes(role()) && Boolean(getUser()?.id);
  const dateOf = offset => {
    const base = new Date(madridDay(now()) + "T00:00:00Z");
    base.setUTCDate(base.getUTCDate() + offset);
    return base.toISOString().slice(0, 10);
  };

  function renderDays() {
    const holder = $("staffRoutesDays");
    holder.replaceChildren();
    for (const [offset, label] of [[0, "Hoy"], [1, "Mañana"]]) {
      const button = add(holder, "button", label, `button ${day === offset ? "primary" : "secondary"}`);
      button.type = "button";
      button.setAttribute?.("aria-pressed", String(day === offset));
      button.addEventListener("click", () => { if (!target || day === offset) return; day = offset; renderDays(); void load(); });
    }
  }
  function clearView() {
    $("staffRoutesList").replaceChildren();
    $("staffRoutesNotice").textContent = "";
  }
  function cleanup() {
    generation++;
    target = null;
    day = 0;
    clearView();
    $("staffRoutesDays").replaceChildren();
  }
  function close() {
    cleanup();
    const dialog = $("staffRoutesDialog");
    if (dialog.open) dialog.close();
  }

  function render(route, technicianName) {
    const list = $("staffRoutesList");
    list.replaceChildren();
    const isAdmin = role() === "admin";
    const seeVisits = isAdmin || MASTER_VE_DIRECCIONES_DE_CITAS;
    const { activities, outside, legs, estimates, rows, departure, homecoming, latest, preferences } = route;
    const privateLabels = [["home", preferences.home], ["keys", preferences.keys], ["tourline", preferences.tourline]]
      .filter(([, location]) => location).map(([kind, location]) => [formatRouteLocation(location), PRIVADAS[kind]]);
    const labelOf = activity => {
      if (isAdmin) return shortAddress(activity.address);
      const secret = privateLabels.find(([text]) => text === activity.address);
      if (secret) return secret[1];
      return seeVisits ? shortAddress(activity.address) : (activity.address ? "Dirección reservada al técnico y al Administrador" : "");
    };
    const calculated = estimates.filter(Boolean).length;
    const dayText = day === 0 ? "hoy" : "mañana";
    if (!activities.length) { $("staffRoutesNotice").textContent = `${technicianName} no tiene actividades ${dayText}.`; return; }
    $("staffRoutesNotice").textContent = calculated ? "" : "Sin ruta calculada: el técnico aún no ha calculado sus desplazamientos de este día.";
    const homeClock = homecoming && homecoming.time + (homecoming.dayOffset > 0 ? " (día siguiente)" : "");

    const summary = add(list, "article", "", "appointment-card route-summary");
    add(summary, "h3", departure
      ? "Sale de casa a las " + departure.time + (departure.dayOffset < 0 ? " (día anterior)" : "")
      : calculated ? "Hora de salida: sin calcular" : "Sin ruta calculada");
    if (homeClock) add(summary, "h3", "Vuelve a casa hacia las " + homeClock);
    if (calculated) {
      const available = estimates.filter(Boolean);
      const seconds = available.reduce((total, leg) => total + leg.durationSeconds, 0);
      const meters = available.reduce((total, leg) => total + leg.distanceMeters, 0);
      add(summary, "p", "Conducción total: " + Math.ceil(seconds / 60) + " min · " + kilometres(meters) + " km", "route-travel");
      if (calculated !== legs.length) add(summary, "p", `${calculated} de ${legs.length} desplazamientos calculados`);
    }
    if (latest) add(summary, "p", "Actualizado a las " + clock(latest) + " · solo lectura", "fine");

    function leg(card, index) {
      const item = legs[index];
      const estimate = estimates[index];
      if (!estimate) {
        const row = rows[index];
        add(card, "p", row ? (NO_CALCULADO[row.dt] ?? NO_CALCULADO[row.r] ?? "Sin calcular") : "Sin calcular", "route-travel");
        return;
      }
      const last = index === legs.length - 1;
      add(card, "p", "🚗 " + Math.ceil(estimate.durationSeconds / 60) + " min · " + kilometres(estimate.distanceMeters) + " km"
        + (rows[index]?.ap === true ? " (aprox.)" : "")
        + (last ? "" : " desde " + (item.from.key ? "la cita anterior" : "casa")), "route-travel");
      const arrival = last ? homecoming : index === 0
        ? departure && arrivalAfter(departure.time, estimate.durationSeconds)
        : arrivalAfter(item.from.endTime, estimate.durationSeconds);
      if (arrival) {
        const offset = arrival.dayOffset + (index === 0 && departure ? departure.dayOffset : 0);
        add(card, "p", (last ? "Llegada estimada a casa: " : "Llegada estimada: ") + arrival.time
          + (offset ? (offset < 0 ? " (día anterior)" : " (día siguiente)") : ""), "route-travel");
      }
    }

    let legIndex = 0;
    for (const activity of activities) {
      const card = add(list, "article", "", "appointment-card route-card");
      add(card, "h3", [activity.time, activity.type].filter(Boolean).join(" · "));
      if (outside.has(activity.key)) add(card, "p", "Sin ubicación: no entra en el cálculo", "route-travel");
      else if (activity.travel === "pause") add(card, "p", "Sin desplazamiento", "route-travel");
      else {
        add(card, "p", labelOf(activity) || "Sin dirección", "route-address");
        leg(card, legIndex++);
      }
    }
    if (legs.length) {
      const card = add(list, "article", "", "appointment-card route-card");
      add(card, "h3", "Regreso a casa");
      leg(card, legs.length - 1);
    }
  }

  async function load() {
    if (!staff() || !target) return;
    const run = ++generation;
    const technician = target;
    clearView();
    $("staffRoutesNotice").textContent = "Cargando la ruta…";
    const { data, error } = await rpc("cc_staff_technician_route_day", {
      p_technician_id: technician.user_id, p_work_date: dateOf(day),
    });
    if (run !== generation || !staff()) return;
    if (error || !data || typeof data !== "object") {
      $("staffRoutesNotice").textContent = "No se pudo cargar la ruta. Vuelve a intentarlo.";
      return;
    }
    let route;
    try { route = await buildStaffRoute(technician.user_id, data); }
    catch { if (run === generation) $("staffRoutesNotice").textContent = "No se pudo mostrar la ruta."; return; }
    if (run !== generation || !staff()) return;
    render(route, technician.display_name);
  }

  async function open(technician) {
    if (!staff() || !technician?.user_id) return;
    cleanup();
    const run = generation;
    target = { user_id: technician.user_id, display_name: String(technician.display_name ?? "técnico") };
    day = 0;
    $("staffRoutesTitle").textContent = `Mis rutas de ${target.display_name}`;
    renderDays();
    const dialog = $("staffRoutesDialog");
    if (!dialog.open) dialog.showModal();
    if (run === generation) await load();
  }
  return {
    open, close, reset: close,
    bind() {
      if (built) return;
      built = true;
      $("staffRoutesClose").addEventListener("click", close);
      $("staffRoutesDialog").addEventListener("close", cleanup);
    },
  };
}
