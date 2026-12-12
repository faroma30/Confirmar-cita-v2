// CONFIRMAR_CITAS-048/049: «Ver Mis rutas» de un técnico para el Administrador y los jefes de equipo (Master).
// Lee (hoy y mañana) y pinta lo que el técnico ya calculó con las mismas reglas de Mis rutas (cadena de actividades,
// huellas de cada tramo, hora de salida y de llegada). No guarda nada en el dispositivo.
// Privacidad: el Administrador lo ve todo (función `cc_staff_technician_route_day`). El jefe de equipo ve las citas con su
// dirección y los tiempos de cada tramo, pero las direcciones PRIVADAS del técnico (domicilio, recogida de llaves, Tourline)
// no salen de la base: su función (`cc_master_technician_route_day`) solo le da marcas fijas («Casa», «Recogida de llaves»…)
// y el casado de cada tramo con el cálculo guardado lo hace la base (`cc_master_route_leg_results`).
// Solo el Administrador tiene «Calcular ruta» (049): hace el cálculo del técnico con los mismos límites del piloto.
// Lo cargado se borra de la pantalla al cerrar el cuadro, cambiar de día o cerrar sesión.
import {
  arrivalAfter, buildLegs, combineActivities, formatRouteLocation, homeArrival, locationlessEdits,
  recommendedDeparture, shortAddress, validateRouteLocation,
} from "./my-routes.mjs?v=3routes45";
import { absorbRecord, legSignatures, lookupRecord, madridDay, persistableRecord, signatureTexts } from "./my-routes-saved.mjs?v=3routes45";
import { calculateStaffRoute, legsToRequest } from "./admin-route-calc.mjs?v=3routes45";
import { createAdminPilotPanel } from "./admin-pilot-panel.mjs?v=3routes45";

// Decisión del Director (nota 1 del encargo 049, 03/12/2026 10:06): el jefe de equipo ve las direcciones de las citas igual
// que el Administrador (solo de su equipo, hoy y mañana). Lo que no ve nunca son las direcciones privadas del técnico.
export const MASTER_VE_DIRECCIONES_DE_CITAS = true;

const NO_CALCULADO = {
  privacy: "Dirección excluida por privacidad", incomplete: "La dirección está incompleta",
  missing_number: "Falta el número del portal", street_not_found: "No se encuentra la calle",
  portal_not_found: "No se encuentra ese número", ambiguous: "Hay varios sitios con esa dirección",
  other_end: "No se encuentra la otra dirección", other_end_incomplete: "La otra dirección está incompleta",
  pilot_limit: "No se llegó a calcular (límite de cálculos)", provider_paused: "No se llegó a calcular (el proveedor limitó las consultas)", no_route: "No hay ruta en coche",
  search_failed: "El buscador tardó demasiado: vuelve a calcular", other_end_search_failed: "El buscador tardó con la otra dirección: vuelve a calcular",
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
export async function buildStaffRoute(technicianId, data, { resolve = null } = {}) {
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
  const records = new Map();
  let signatures = [];
  let rows;
  if (resolve) {
    // Jefe de equipo: la base casa cada tramo con lo guardado (sin enviarle huellas ni direcciones privadas).
    const answers = legs.length ? await resolve(legs.map(signatureTexts)) : [];
    if (!Array.isArray(answers) || answers.length !== legs.length) throw new Error("respuesta no válida");
    rows = answers.map(answer => {
      if (!answer || typeof answer !== "object") return null;
      const { match, ...rest } = answer;
      const record = persistableRecord({ a: "0".repeat(64), s: "0".repeat(64), ...rest });
      if (!record) return null;
      const { a, s, ...visible } = record;
      return match === true ? visible : visible.d !== undefined ? { ...visible, corrected: true } : null;
    });
  } else {
    signatures = await Promise.all(legs.map(leg => legSignatures(technicianId, leg)));
    for (const saved of lista(data?.legs).slice(0, 101).map(persistableRecord).filter(Boolean)) absorbRecord(records, saved);
    rows = legs.map((_, index) => lookupRecord(records, signatures[index], false));
  }
  const estimates = rows.map(row => row && row.d !== undefined
    ? { durationSeconds: row.d, distanceMeters: row.m, calculatedAt: row.t } : null);
  const firstStop = activities.find(item => !item.skipped && !outside.has(item.key));
  const departure = firstStop?.key === legs[0]?.to.key && estimates[0]
    ? recommendedDeparture(legs[0].to.time, estimates[0].durationSeconds, preferences.margin) : null;
  const homecoming = legs.length ? homeArrival(activities, estimates[legs.length - 1]) : null;
  const latest = Math.max(0, ...rows.filter(Boolean).map(row => Date.parse(row.t)));
  return { activities, outside, legs, estimates, rows, departure, homecoming, latest, preferences, signatures, records };
}

export function createStaffRoutesUI({ $, rpc, getProfile, getUser, notify, invoke = null, confirmAction = null, now = () => new Date() }) {
  let target = null;
  let current = null;
  let calculating = false;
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
  // CONFIRMAR_CITAS-058: estado del piloto y «Reactivar piloto» (solo Administrador); vive en su propio módulo.
  const pilotPanel = createAdminPilotPanel({
    invoke, getUser, role, confirmAction, now, current: () => generation, busy: () => calculating,
    line: () => $("staffRoutesPilot"), button: () => $("staffRoutesPilotStart"), result: () => $("staffRoutesResult"),
  });
  function clearView() {
    $("staffRoutesList").replaceChildren();
    $("staffRoutesNotice").textContent = "";
    $("staffRoutesResult").textContent = "";
    current = null;
    $("staffRoutesCalculate").classList.add("hidden");
  }
  function cleanup() {
    generation++;
    target = null;
    calculating = false;
    day = 0;
    clearView();
    $("staffRoutesDays").replaceChildren();
    pilotPanel.reset();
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
    // Solo el Administrador puede recalcular la ruta del técnico (Master y técnicos, nunca).
    $("staffRoutesCalculate").classList.toggle("hidden", !(isAdmin && legs.length && invoke));
    $("staffRoutesCalculate").disabled = calculating;
    if (!activities.length) { $("staffRoutesNotice").textContent = `${technicianName} no tiene actividades ${dayText}.`; return; }
    $("staffRoutesNotice").textContent = calculated ? ""
      : isAdmin ? "Sin ruta calculada: puedes calcularla con «Calcular ruta»."
        : "Sin ruta calculada: el técnico aún no ha calculado sus desplazamientos de este día.";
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
        // CONFIRMAR_CITAS-054: qué actividad tiene la dirección que el buscador no pudo buscar.
        if (row?.dt === "search_failed") add(card, "p", "Dirección que no se pudo buscar: " + [item.to.type, item.to.time].filter(Boolean).join(" · "), "fine");
        else if (row?.dt === "other_end_search_failed") add(card, "p", "Dirección que no se pudo buscar: " + (item.from.key ? [item.from.type, item.from.time].filter(Boolean).join(" · ") : "casa"), "fine");
        return;
      }
      const last = index === legs.length - 1;
      add(card, "p", "🚗 " + Math.ceil(estimate.durationSeconds / 60) + " min · " + kilometres(estimate.distanceMeters) + " km"
        + (rows[index]?.ap === true ? " (aprox.)" : "")
        + (last ? "" : " desde " + (item.from.key ? "la cita anterior" : "casa")), "route-travel");
      if (rows[index]?.ap === true && rows[index]?.dg === "no_number") add(card, "p", "Calculado con la calle (sin número).", "fine");
      if (rows[index]?.ap === true && rows[index]?.dg === "town_center") add(card, "p", "Aproximado: se usa el centro de la población (calle no encontrada).", "fine");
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

  async function load(message = "") {
    if (!staff() || !target) return;
    const run = ++generation;
    const technician = target;
    clearView();
    $("staffRoutesNotice").textContent = "Cargando la ruta…";
    const date = dateOf(day);
    const master = role() === "master";
    const { data, error } = await rpc(master ? "cc_master_technician_route_day" : "cc_staff_technician_route_day", {
      p_technician_id: technician.user_id, p_work_date: date,
    });
    if (run !== generation || !staff()) return;
    if (error || !data || typeof data !== "object") {
      $("staffRoutesNotice").textContent = "No se pudo cargar la ruta. Vuelve a intentarlo.";
      return;
    }
    let route;
    try {
      route = await buildStaffRoute(technician.user_id, data, master ? {
        resolve: async texts => {
          const { data: results, error: failed } = await rpc("cc_master_route_leg_results",
            { p_technician_id: technician.user_id, p_work_date: date, p_legs: texts });
          if (failed) throw new Error("sin casado");
          return results;
        },
      } : {});
    }
    catch { if (run === generation) $("staffRoutesNotice").textContent = "No se pudo mostrar la ruta."; return; }
    if (run !== generation || !staff()) return;
    current = { route, date, technicianId: technician.user_id, name: technician.display_name };
    render(route, technician.display_name);
    if (message) $("staffRoutesResult").textContent = message;
  }

  async function calculate() {
    if (role() !== "admin" || !staff() || !target || !current || calculating || !invoke) return;
    const { route, date, technicianId, name } = current;
    const requested = legsToRequest(route);
    if (!requested.length) {
      $("staffRoutesResult").textContent = "La ruta de este día ya está calculada: no hay nada que recalcular.";
      return;
    }
    const dayText = day === 0 ? "hoy" : "mañana";
    if (confirmAction && !confirmAction(`Se calcularán ${requested.length} tramos de la ruta de ${name} (${dayText}). `
      + "Consume créditos del piloto de rutas (límites: 1.000 créditos y 200 consultas al día, plan gratuito). ¿Continuar?")) return;
    const run = generation;
    calculating = true;
    $("staffRoutesCalculate").disabled = true;
    $("staffRoutesResult").textContent = "Calculando la ruta…";
    const result = await calculateStaffRoute({ invoke, rpc, adminId: getUser()?.id, technicianId, date, route, now });
    if (run !== generation) return;
    calculating = false;
    $("staffRoutesCalculate").disabled = false;
    if (result.status === "error") { $("staffRoutesResult").textContent = result.message; void pilotPanel.refresh(); return; }
    const wait = result.retryAfterSeconds ? ` Espera ${Math.ceil(result.retryAfterSeconds / 60)} min para el siguiente cálculo.` : "";
    await load(`Ruta calculada: ${result.calculated} de ${result.requested} tramos pedidos. El técnico la verá al abrir Mis rutas.${wait}`);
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
    if (run === generation) { void pilotPanel.refresh(); await load(); }
  }
  return {
    open, close, reset: close,
    bind() {
      if (built) return;
      built = true;
      $("staffRoutesClose").addEventListener("click", close);
      $("staffRoutesCalculate").addEventListener("click", () => void calculate());
      $("staffRoutesPilotStart")?.addEventListener("click", () => void pilotPanel.start());
      $("staffRoutesDialog").addEventListener("close", cleanup);
    },
  };
}
