// CONFIRMAR_CITAS-046: el Administrador ve y edita las direcciones guardadas de un técnico (domicilio, recogida de
// llaves y Tourline / Recogida de material). Solo el rol Administrador: lo comprueban este módulo y, sobre todo, las
// dos funciones de la base (`cc_admin_technician_locations` y `cc_admin_save_technician_locations`), que rechazan
// a cualquier otro rol. CONFIRMAR_CITAS-048: con el mismo asistente de direcciones que Mis rutas (sugerencias de
// CartoCiudad con su pueblo; al elegir, rellena calle, número, población, provincia y código postal). La búsqueda
// pasa por la función `my-routes-estimate`, que solo admite al Administrador activo en esa acción (`suggest`). Los
// campos escritos a mano siguen funcionando, con las mismas validaciones que Mis rutas.
import { routeLocationFields, routeLocationKinds, validateRouteLocation } from "./my-routes.mjs?v=3routes38";
import { bindAddressAssistant } from "./my-routes-autocomplete.mjs?v=3routes38";

const KIND_LABELS = { home: "Domicilio", keys: "Recogida de llaves (MRW)", tourline: "Tourline / Recogida de material" };
const FIELD_LABELS = { street: "Calle o vía", number: "Número o S/N", municipality: "Población o municipio", province: "Provincia (opcional)", postalCode: "Código postal (opcional)" };

export function createAdminLocationsUI({ $, rpc, getProfile, getUser, notify, autocomplete = null }) {
  let target = null;
  let generation = 0;
  let saving = false;
  let built = false;
  const admin = () => getProfile()?.role === "admin" && Boolean(getUser()?.id);
  const inputs = Object.fromEntries(routeLocationKinds.map(kind => [kind, {}]));
  const assistants = new Map();
  const clearAssistants = () => { for (const clear of assistants.values()) clear(); };

  function build() {
    if (built) return;
    built = true;
    const holder = $("adminLocationsFields");
    for (const kind of routeLocationKinds) {
      const set = document.createElement("fieldset");
      set.className = "subpanel";
      const legend = document.createElement("legend");
      legend.textContent = KIND_LABELS[kind];
      set.append(legend);
      for (const field of Object.keys(routeLocationFields)) {
        const label = document.createElement("label");
        label.textContent = FIELD_LABELS[field];
        const input = document.createElement("input");
        input.type = "text";
        input.id = `adminLoc-${kind}-${field}`;
        input.maxLength = routeLocationFields[field];
        input.autocomplete = "off";
        if (field === "postalCode") { input.inputMode = "numeric"; input.pattern = "[0-9]{5}"; }
        label.append(input);
        set.append(label);
        inputs[kind][field] = input;
      }
      const clear = document.createElement("button");
      clear.type = "button";
      clear.className = "button secondary";
      clear.textContent = "Limpiar ubicación";
      clear.addEventListener("click", () => {
        if (saving) return;
        clearAssistants();
        fill(kind, null);
        message("Guarda los cambios para eliminar esta ubicación.");
      });
      set.append(clear);
      holder.append(set);
      if (autocomplete) {
        assistants.set(kind, bindAddressAssistant({
          fields: inputs[kind],
          search: (query, signal) => autocomplete(query, signal),
          eligible: () => Boolean(admin() && target && !saving && $("adminLocationsDialog").open && !$("adminLocationsForm").hidden),
          cancelOthers: () => { for (const [other, close] of assistants) if (other !== kind) close(); },
          document,
        }));
      }
    }
  }
  function fill(kind, location) {
    for (const [field, input] of Object.entries(inputs[kind])) input.value = location?.[field] ?? "";
  }
  function message(text) { $("adminLocationsNotice").textContent = text; }
  // Las direcciones privadas no se quedan en la página al cerrar (botón, Escape o cierre de sesión).
  function cleanup() {
    generation++;
    clearAssistants();
    target = null;
    saving = false;
    for (const kind of routeLocationKinds) fill(kind, null);
    $("adminLocationsForm").hidden = true;
    message("");
  }
  function close() {
    cleanup();
    const dialog = $("adminLocationsDialog");
    if (dialog.open) dialog.close();
  }
  async function open(technician) {
    if (!admin() || !technician?.user_id) return;
    build();
    const run = ++generation;
    target = technician.user_id;
    for (const kind of routeLocationKinds) fill(kind, null);
    $("adminLocationsTitle").textContent = `Direcciones de ${technician.display_name}`;
    $("adminLocationsForm").hidden = true;
    message("Cargando direcciones…");
    const dialog = $("adminLocationsDialog");
    if (!dialog.open) dialog.showModal();
    const { data, error } = await rpc("cc_admin_technician_locations", { p_technician_id: technician.user_id });
    if (run !== generation || !admin()) return;
    let locations;
    try {
      if (error || !data || typeof data !== "object") throw new Error();
      locations = Object.fromEntries(routeLocationKinds.map(kind => [kind, validateRouteLocation(data[kind] ?? null)]));
    } catch {
      message("No se pudieron cargar las direcciones. Vuelve a intentarlo.");
      return;
    }
    for (const kind of routeLocationKinds) fill(kind, locations[kind]);
    $("adminLocationsForm").hidden = false;
    message("");
  }
  async function save(event) {
    event.preventDefault();
    if (saving || !admin() || !target) return;
    const run = generation;
    const technician = target;
    const value = {};
    try {
      for (const kind of routeLocationKinds) {
        const location = Object.fromEntries(Object.entries(inputs[kind]).map(([field, input]) => [field, input.value.trim()]));
        value[kind] = Object.values(location).some(Boolean) ? validateRouteLocation(location) : null;
      }
    } catch (error) { message(error.message); return; }
    saving = true;
    $("adminLocationsSave").disabled = true;
    message("Guardando direcciones…");
    try {
      const { error } = await rpc("cc_admin_save_technician_locations", {
        p_technician_id: technician, p_home: value.home, p_keys: value.keys, p_tourline: value.tourline,
      });
      if (run !== generation || !admin()) return;
      if (error) throw new Error();
      notify("Direcciones guardadas. El técnico las verá al abrir Mis rutas.", "success");
      close();
    } catch {
      if (run === generation) message("No se pudieron guardar las direcciones. Vuelve a intentarlo.");
    } finally {
      saving = false;
      $("adminLocationsSave").disabled = false;
    }
  }
  return {
    open,
    close,
    reset: close,
    bind() {
      $("adminLocationsForm").addEventListener("submit", save);
      $("adminLocationsClose").addEventListener("click", close);
      $("adminLocationsDialog").addEventListener("close", cleanup);
    },
  };
}
