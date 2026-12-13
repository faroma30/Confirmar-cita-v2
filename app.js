import { setupReleaseUpdate } from "./release-update.mjs?v=3routes48";
import { saveCancellationDraft, readCancellationDraft, clearCancellationDraft } from "./cancellation-draft.mjs?v=3routes48";
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.117.1/+esm";
import { mountMyRoutes } from "./my-routes-ui.mjs?v=3routes48";
import { createRpcRouteLocations } from "./my-routes.mjs?v=3routes48";
import { decodeToaFragment, parseToaRoute, toaPasteAllowed, toaPasteAllowedUser, toaSummary } from "./toa-import.mjs?v=3routes48";
import { createCloudAddressSuggest, createCloudRoutes } from "./my-routes-cloud.mjs?v=3routes48";
import { createRpcRouteDays } from "./my-routes-saved.mjs?v=3routes48";
import { captureSubmittedForm } from "./form-events.mjs?v=3routes48";
import { createSettingsNavigation } from "./settings-navigation.mjs?v=3routes48";
import { createIssuesUI } from "./issues-ui.mjs?v=3routes48";
import { createPushUI } from "./push-ui.mjs?v=3routes48";
import { isActiveAdminProfile } from "./admin-wifi-ocr-source.mjs?v=3routes48";
import { createAdminRoutesUI } from "./admin-routes-ui.mjs?v=3routes48";
import { createAdminLocationsUI } from "./admin-locations-ui.mjs?v=3routes48";
import { buildStaffRoute, createStaffRoutesUI } from "./staff-routes-ui.mjs?v=3routes48";
import { createUsageLogger } from "./usage-log.mjs?v=3routes48";
import { createAdminPilotPanel } from "./admin-pilot-panel.mjs?v=3routes48";
import { activityEntries, buildAccountRow, buildTeamMenu, classifyRoute, filterHomeAccounts, lastEntryText, pilotCard, renderCards, renderRecent, routesCard, routesPill, techniciansCard } from "./admin-home.mjs?v=3routes48";
import { createMasterNavigationStorage } from "./master-navigation.mjs?v=3routes48";
import { appendCancellationReason } from "./cancellation-reason.mjs?v=3routes48";
import { buildCancellationMailto, CANCELLATION_RECIPIENT_LIMITS, createCancellationRecipientEditor } from "./cancellation-recipients.mjs?v=3routes48";
import { filterVisits, masterTeamSummary, renderVisitCounters, renderVisitFilters, visitNodes } from "./dashboard-insights.mjs?v=3routes48";
import { agendaFromActivities, cleanMapAddress, normalizePhoneForCall, normalizePhoneForWhatsApp, parseOracleInstallations, stableSourceKey } from "./agenda-parser.mjs?v=3routes48";
import { derivePresentationName, fillAppointmentTemplate } from "./message-template.mjs?v=3routes48";
import { appointmentDateLabels, buildMapsUrl, buildWhatsAppUrl, compareImportedAppointment, dateOffset, madridDate } from "./agenda-parity.mjs?v=3routes48";
import { createIgnoredWorkCard } from "./ignored-work.mjs?v=3routes48";

const $ = (id) => document.getElementById(id);
// CONFIRMAR_CITAS-046/049: «Enviar a EnRuta» del script de TOA abre la app con la ruta en el fragmento (#toa=…).
// Se lee UNA vez, se borra de la dirección y del historial de la pestaña al instante y solo se guarda en memoria
// (15 minutos como máximo). El fragmento nunca viaja a ningún servidor.
let pendingToaText = null;
let pendingToaUntil = 0;
try {
  const text = decodeToaFragment(window.location.hash);
  if (window.location.hash.startsWith("#toa=")) {
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
  }
  if (text) { pendingToaText = text; pendingToaUntil = Date.now() + 15 * 60 * 1000; }
} catch { /* Sin ruta pendiente. */ }
const takePendingToa = () => {
  const text = Date.now() < pendingToaUntil ? pendingToaText : null;
  pendingToaText = null;
  return text;
};
// El código de matrícula no está en el perfil del servidor: solo se recuerda, en este dispositivo y para esta
// cuenta, que el último inicio de sesión se hizo con un código de la lista de «TOA · Texto» y «TOA · Script» (Confirmar).
const toaCodeKey = (userId) => `cc-v2-toa-code-${userId}`;
function rememberToaCode(userId, loginId) {
  if (!userId) return;
  try {
    if (toaPasteAllowed(loginId)) window.localStorage.setItem(toaCodeKey(userId), String(loginId).trim().replace(/[\s-]+/g, "").toUpperCase());
    else window.localStorage.removeItem(toaCodeKey(userId));
  } catch { /* Sin almacenamiento: el botón simplemente no aparece. */ }
}
function readToaCode(userId) {
  if (!userId) return "";
  try { return window.localStorage.getItem(toaCodeKey(userId)) ?? ""; } catch { return ""; }
}
// Keep the existing V2 workspace DOM intact while switching the two top-level tools.
const confirmarToolContent = $("confirmarToolContent");
for (const child of [...$("workspace").children]) {
  // CONFIRMAR_CITAS-059: «labelQrPanel» también es un panel propio de herramienta: si no está aquí, se movería dentro de EnRuta y quedaría oculto.
  if (!["adminBar", "toolCategories", "wifiConnectPanel", "labelQrPanel", "confirmarToolContent"].includes(child.id)) confirmarToolContent.append(child);
}
const SETTINGS_VIEW_IDS = ["adminBar", "workspaceWelcome", "adminViewTabs", "adminPanel", "adminRoutesPanel", "masterViewTabs", "appointmentsPanel", "masterSummaryPanel", "masterPanel", "masterTechniciansPanel", "masterCreatePanel", "issuesPanel"];
const config = window.CONFIRMAR_CITAS_CONFIG ?? {};
const configured = typeof config.url === "string"
  && config.url.startsWith("https://")
  && typeof config.publishableKey === "string"
  && config.publishableKey.length > 20
  && !config.publishableKey.startsWith("REEMPLAZAR_");

let supabase = null;
let activeUser = null;
let activeProfile = null;
let teamsForActor = [];
let adminAccounts = [];
let adminActivityOffset = 0;
// CONFIRMAR_CITAS-060: inicio del Administrador (equipo elegido, rutas de hoy por técnico, estado del piloto).
let adminHomeTeamId = "";
let adminHomeRoutes = null;
let adminRoutesGeneration = 0;
let adminPilotState = null;
let adminPilotGeneration = 1;
const ADMIN_ACTIVITY_PAGE_SIZE = 20;
let appointmentTeams = [];
let selectedAppointmentTeam = "";
let currentAppointments = [];
let ownAppointmentsRequestSequence = 0;
let masterAppointmentsRequestSequence = 0;
let ignoredAppointments = [];
let appointmentFilter = "Todas";
let appointmentDate = addLocalDays(todayMadrid(), 1);
let appointmentDayOffset = 1;
let masterRouteDate = addLocalDays(todayMadrid(), 1);
let masterRouteDayOffset = 1;
let previousMadridDate = todayMadrid();
let activeEditAppointment = null;
let previewAppointment = null;
let appointmentPreferences = {};
let importChangesBySource = new Map();
let undoTimer = null;
let sharedTextConsumed = false;
let initializedWorkspaceUserId = null;
let initializedWorkspaceRole = null;
let masterSelectedTechnicianId = "";
let masterTeamTechnicians = new Map();
// CONFIRMAR_CITAS-043: citas del técnico elegido y filtro de la vista «Rutas del equipo».
let masterRouteRows = [];
let masterRouteFilter = "all";
let selectedMasterView = "appointments";
let activeLoginAttempt = null;
const masterNavigation = createMasterNavigationStorage(window.localStorage);
const APP_BUILD = "3routes48";
let selectedTool = "confirmar";
let wifiInstance = null;
let wifiLoadPromise = null;
let wifiMountGeneration = 0;
let wifiMountQueue = Promise.resolve();
// CONFIRMAR_CITAS-059: tercera herramienta «Etiqueta QR» (se carga al tocar su pestaña; nunca arranca abierta).
let labelInstance = null;
let labelLoadPromise = null;
let labelMountGeneration = 0;
const toolScroll = { confirmar: 0, wifi: 0, label: 0 };
const toolStorageKey = (userId) => `cc-v2-tool-${userId}`;

function toolOverlayOpen() { return settingsNavigation.isOpen() || issuesNavigation.isOpen(); }
function updateToolVisibility() {
  const allowed = Boolean(activeUser?.id && activeProfile?.status === "active" && activeProfile?.activation_verified_at && !activeProfile?.must_change_password);
  const overlay = toolOverlayOpen();
  // CONFIRMAR_CITAS-060: la barra del Administrador sustituye al encabezado grande (solo para él; los demás roles no cambian).
  const adminChrome = allowed && activeProfile?.role === "admin";
  document.body.classList.toggle("is-admin", adminChrome);
  setVisible("adminBar", adminChrome && !overlay);
  setVisible("toolCategories", allowed && !overlay);
  $("workspace").classList.toggle("wifi-active", allowed && !overlay && selectedTool === "wifi");
  setVisible("wifiConnectPanel", allowed && !overlay && selectedTool === "wifi");
  $("workspace").classList.toggle("label-active", allowed && !overlay && selectedTool === "label");
  setVisible("labelQrPanel", allowed && !overlay && selectedTool === "label");
  $("confirmarToolTab").setAttribute("aria-pressed", String(selectedTool === "confirmar"));
  $("wifiToolTab").setAttribute("aria-pressed", String(selectedTool === "wifi"));
  $("labelToolTab").setAttribute("aria-pressed", String(selectedTool === "label"));
  if (!allowed || overlay || selectedTool !== "wifi") wifiInstance?.suspend();
  if (!allowed || overlay || selectedTool !== "label") labelInstance?.suspend();
}

async function selectTool(tool, { push = true } = {}) {
  if (!activeUser?.id || activeProfile?.status !== "active" || !activeProfile.activation_verified_at || activeProfile.must_change_password) return;
  if (tool !== "confirmar" && tool !== "wifi" && tool !== "label") return;
  if (tool === "label" && !labelInstance) {
    const userId = activeUser.id;
    const generation = labelMountGeneration;
    $("labelQrPanel").textContent = "Preparando Etiqueta QR…";
    try {
      if (!labelLoadPromise) {
        labelLoadPromise = import("./label-qr-ui.mjs?v=3routes48").then(module => module.mountLabelQr($("labelQrPanel"), userId));
        labelLoadPromise.catch(() => {});
      }
      const instance = await labelLoadPromise;
      if (generation !== labelMountGeneration || activeUser?.id !== userId || activeProfile?.status !== "active") { instance.dispose(); labelLoadPromise = null; return; }
      labelInstance = instance;
    } catch {
      if (generation !== labelMountGeneration) return;
      labelLoadPromise = null;
      $("labelQrPanel").textContent = "No se pudo cargar Etiqueta QR. Vuelve a intentarlo.";
      selectedTool = "confirmar";
      updateToolVisibility();
      notify("No se pudo cargar Etiqueta QR. Comprueba la conexión y vuelve a intentarlo.", "error");
      return;
    }
  }
  if (tool === "wifi" && !wifiInstance) {
    const userId = activeUser.id;
    const generation = wifiMountGeneration;
    $("wifiConnectPanel").textContent = "Preparando Wifi Connect…";
    try {
      if (!wifiLoadPromise) {
        let wifiLoadStage = "import";
        const mount = wifiMountQueue.then(async () => {
          if (generation !== wifiMountGeneration || activeUser?.id !== userId) throw new Error("La sesión ha cambiado.");
          const module = await import("./wifi-connect/entry.mjs?v=3wl3");
          if (generation !== wifiMountGeneration || activeUser?.id !== userId) throw new Error("La sesión ha cambiado.");
          wifiLoadStage = "mount";
          const instance = await module.mountWifiConnect($("wifiConnectPanel"), userId, {
            submitReport: (payload) => issuesUI.submitWifiOcrReport(payload),
            canRunAdminOcrDiagnostics: isActiveAdminProfile(activeProfile),
            listAdminWifiOcrPhotos: () => issuesUI.listAdminWifiOcrPhotos(),
            loadAdminWifiOcrPhoto: (id) => issuesUI.loadAdminWifiOcrPhoto(id),
          });
          if (generation !== wifiMountGeneration || activeUser?.id !== userId) { instance.dispose(); throw new Error("La sesión ha cambiado."); }
          return instance;
        });
        wifiMountQueue = mount.catch(() => {});
        mount.catch((error) => {
          const message = String(error?.message || "").replace(/https?:\/\/\S+/g, "[url]").slice(0, 180);
          console.error("[Wifi Connect] Error al cargar el módulo", {
            stage: wifiLoadStage,
            name: String(error?.name || "Error").slice(0, 40),
            message,
          });
        });
        wifiLoadPromise = mount;
      }
      const instance = await wifiLoadPromise;
      if (generation !== wifiMountGeneration || activeUser?.id !== userId || activeProfile?.status !== "active") { instance.dispose(); wifiLoadPromise = null; return; }
      if (wifiInstance === instance && selectedTool === "wifi") return;
      wifiInstance = instance;
    } catch {
      if (generation !== wifiMountGeneration) return;
      wifiLoadPromise = null;
      $("wifiConnectPanel").textContent = "No se pudo cargar Wifi Connect. Vuelve a intentarlo.";
      selectedTool = "confirmar";
      updateToolVisibility();
      notify("No se pudo cargar Wifi Connect. Comprueba la conexión y vuelve a intentarlo.", "error");
      return;
    }
  }
  const previousTool = selectedTool;
  if (previousTool !== tool) toolScroll[previousTool] = window.scrollY;
  if (selectedTool === "wifi" && tool !== "wifi") wifiInstance?.suspend();
  if (selectedTool === "label" && tool !== "label") labelInstance?.suspend();
  selectedTool = tool;
  if (tool === "wifi") wifiInstance?.resume();
  if (tool === "label") labelInstance?.resume();
  if (tool === "wifi") void usage.log("tool_wifi");
  if (tool === "label") void usage.log("tool_label");
  try { localStorage.setItem(toolStorageKey(activeUser.id), tool); } catch {}
  if (push) {
    try { history.pushState({ ...(history.state ?? {}), ccTool: tool }, "", location.href); } catch {}
  } else {
    try { history.replaceState({ ...(history.state ?? {}), ccTool: tool }, "", location.href); } catch {}
  }
  updateToolVisibility();
  if (previousTool !== tool) requestAnimationFrame(() => window.scrollTo({ top: toolScroll[tool], behavior: "auto" }));
}

// CONFIRMAR_CITAS-044: al arrancar o reabrir siempre se empieza en la herramienta principal; Wifi Connect
// solo se abre y se carga cuando el usuario toca su pestaña (la elección guardada ya no se usa para arrancar).
function restoreToolSelection() {
  void selectTool("confirmar", { push: false });
}

function disposeWifiAccess(userId, { clearChoice = false } = {}) {
  wifiMountGeneration++;
  wifiInstance?.dispose(); wifiInstance = null; wifiLoadPromise = null;
  labelMountGeneration++;
  labelInstance?.dispose(); labelInstance = null; labelLoadPromise = null;
  selectedTool = "confirmar";
  toolScroll.confirmar = 0; toolScroll.wifi = 0; toolScroll.label = 0;
  if (clearChoice && userId) { try { localStorage.removeItem(toolStorageKey(userId)); } catch {} }
  updateToolVisibility();
}
const DEFAULT_CANCEL_TO = "toa.alianzas@verisure.es";
const DEFAULT_CANCEL_CC = "angel.garciaestevez@verisure.es";
const cancellationRecipients = {
  to: createCancellationRecipientEditor($("cancelEmailTo"), $("addCancelEmailTo"), { label: "Para", maxLength: CANCELLATION_RECIPIENT_LIMITS.to }),
  cc: createCancellationRecipientEditor($("cancelEmailCc"), $("addCancelEmailCc"), { label: "CC", maxLength: CANCELLATION_RECIPIENT_LIMITS.cc }),
};

const DEFAULT_INSTALLATION_TEMPLATE = `Buenas, soy {TECNICO}, el *técnico de la alarma de Verisure* para hacer la instalación de la alarma.\n\nMañana estaré en *{POBLACION}* a las *{HORA}*.\n\n📍 Dirección: *{DIRECCION}*\n\nPor favor, comprueba que la dirección es correcta.\n\nImportante que tenga el *DNI* (físico) y el *número de cuenta*.\n\nRecuerda que el inmueble debe tener:\n- Luz\n- No estar en obras\n- Internet (si se quiere instalar la cámara de vídeo)\n\nTe avisaré cuando esté de camino. Cualquier cosa, házmela saber.\n\n*Si necesitas CANCELAR la instalación avísame antes de las 00:00 de hoy para evitar penalizaciones.*`;
const DEFAULT_MAINTENANCE_TEMPLATE = `Buenas, soy {TECNICO}, el *técnico de la alarma de Verisure* para hacer el mantenimiento de la alarma.\n\nMañana estaré en *{POBLACION}* a las *{HORA}*.\n\n📍 Dirección: *{DIRECCION}*\n\nPor favor, comprueba que la dirección es correcta.\n\n*Si necesitas CANCELAR el mantenimiento avísame antes de las 00:00 de hoy para evitar penalizaciones.*`;
const DEFAULT_CANCELLATION_TEMPLATE = `Buenos días,\n\nEl cliente correspondiente al prospecto {MTO} solicita cancelar la cita prevista a las {HORA}.\n\nTipo de intervención: {TIPO}\nPoblación: {POBLACION}\nTeléfono: {TELEFONO}\nDirección: {DIRECCION}\n\nMotivo indicado por el cliente: {MOTIVO}\n\nUn saludo,\n{TECNICO}`;

const settingsNavigation = createSettingsNavigation({
  getElement: $,
  viewIds: SETTINGS_VIEW_IDS,
  settingsId: "personalSettingsPanel",
  titleId: "settingsTitle",
  window,
  history,
  location,
  document,
});
const issuesNavigation = createSettingsNavigation({
  getElement: $, viewIds: [...SETTINGS_VIEW_IDS.filter((id) => id !== "issuesPanel"), "personalSettingsPanel"],
  settingsId: "issuesPanel", titleId: "issuesTitle", historyStateKey: "ccIssuesKey",
  triggerId: "reportError", window, history, location, document,
});
const issuesUI = createIssuesUI({
  $, getSupabase: () => supabase, getProfile: () => activeProfile,
  navigation: issuesNavigation, notify, appVersion: APP_BUILD,
});
// CONFIRMAR_CITAS-041: avisos del sistema para el Administrador, con la app cerrada o en segundo plano.
const pushUI = createPushUI({
  $, rpc: (name, args) => supabase.rpc(name, args), getProfile: () => activeProfile,
  openInbox: () => $("reportError").click(), refreshReports: () => { void issuesUI.refreshIndicator(); },
});
const adminRoutesUI = createAdminRoutesUI({
  $, rpc: (name, args) => supabase.rpc(name, args),
  getProfile: () => activeProfile, getUser: () => activeUser, notify,
});
// CONFIRMAR_CITAS-046: direcciones guardadas de un técnico, solo para el Administrador.
const adminLocationsUI = createAdminLocationsUI({
  $, rpc: (name, args) => supabase.rpc(name, args),
  getProfile: () => activeProfile, getUser: () => activeUser, notify,
  // CONFIRMAR_CITAS-048: el mismo asistente de direcciones que Mis rutas (CartoCiudad vía `suggest`, solo Administrador).
  autocomplete: config.myRoutesGeoapifyEnabled === true ? (query, signal) => adminAddressSuggest(query, signal) : null,
});
// CONFIRMAR_CITAS-048: Administrador y jefes de equipo ven «Mis rutas» de un técnico (solo lectura).
const staffRoutesUI = createStaffRoutesUI({
  $, rpc: (name, args) => supabase.rpc(name, args),
  getProfile: () => activeProfile, getUser: () => activeUser, notify,
  // CONFIRMAR_CITAS-049: solo el Administrador calcula la ruta de un técnico (misma función y mismo piloto).
  invoke: config.myRoutesGeoapifyEnabled === true ? (...args) => supabase.functions.invoke(...args) : null,
  confirmAction: message => window.confirm(message),
});
// CONFIRMAR_CITAS-060: estado del piloto de rutas siempre visible en la barra del Administrador (el del 058) y «Reactivar piloto».
const adminPilotPanel = createAdminPilotPanel({
  invoke: config.myRoutesGeoapifyEnabled === true ? (...args) => supabase.functions.invoke(...args) : null,
  getUser: () => activeUser, role: () => activeProfile?.role,
  line: () => $("adminRoutesStatusText"), button: () => $("adminRoutesStatusStart"), result: () => $("adminRoutesStatusResult"),
  confirmAction: message => window.confirm(message), current: () => adminPilotGeneration, alwaysShow: true,
  onState: (_, state) => { adminPilotState = state ?? null; updateAdminRoutesPill(); renderAdminHomeCards(); },
});
// CONFIRMAR_CITAS-062: actividad de uso de técnicos y Masters (solo hechos, sin datos de clientes; no frena nunca la app).
const usage = createUsageLogger({
  rpc: (name, args) => supabase.rpc(name, args), getProfile: () => activeProfile, getUserId: () => activeUser?.id,
  storage: (() => { try { return window.localStorage; } catch { return null; } })(),
});
function updateAdminRoutesPill() {
  const pill = $("adminRoutesStatus");
  const info = adminPilotState ? routesPill(adminPilotState, new Date()) : null;
  const available = config.myRoutesGeoapifyEnabled === true && activeProfile?.role === "admin";
  pill.classList.toggle("hidden", !available);
  if (!available) return;
  pill.textContent = info ? info.text : "Rutas: comprobando…";
  pill.className = `admin-pill admin-tone-${info ? info.tone : "muted"}`;
}
function renderAdminHomeCards() {
  if (activeProfile?.role !== "admin") return;
  renderCards(document, $("adminSummary"), [
    techniciansCard(teamsForActor, adminAccounts), routesCard(adminAccounts, adminHomeRoutes),
    config.myRoutesGeoapifyEnabled === true ? pilotCard(adminPilotState, new Date())
      : { id: "pilot", title: "Piloto de rutas", value: "No activado", tone: "muted", caption: "El cálculo de rutas no está activado en esta versión." },
  ]);
}
async function refreshAdminPilot() {
  if (activeProfile?.role !== "admin" || config.myRoutesGeoapifyEnabled !== true) return;
  await adminPilotPanel.refresh();
}
/** Ruta de HOY de cada técnico activo: un cálculo por técnico (como «Ver Mis rutas»), de tres en tres; lo que falla queda «No disponible». */
async function refreshAdminRoutes() {
  if (activeProfile?.role !== "admin") return;
  const generation = ++adminRoutesGeneration;
  const technicians = adminAccounts.filter((item) => item.role === "technician" && item.status === "active");
  adminHomeRoutes = null;
  renderAdminHomeCards();
  renderAdminAccounts();
  const states = new Map();
  const today = todayMadrid();
  let next = 0;
  const worker = async () => {
    while (next < technicians.length) {
      const technician = technicians[next++];
      try {
        const { data, error } = await supabase.rpc("cc_staff_technician_route_day", { p_technician_id: technician.user_id, p_work_date: today });
        if (error) throw error;
        states.set(technician.user_id, classifyRoute(await buildStaffRoute(technician.user_id, data)));
      } catch { states.set(technician.user_id, "error"); }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  if (generation !== adminRoutesGeneration || activeProfile?.role !== "admin") return;
  adminHomeRoutes = states;
  renderAdminHomeCards();
  renderAdminAccounts();
}
function refreshAdminHome() {
  if (activeProfile?.role !== "admin" || selectedAdminView !== "management") return;
  void loadAdminLastEntries();
  void loadAdminRecent();
  void refreshAdminPilot();
  void refreshAdminRoutes();
}
let selectedAdminView = "management";
function setAdminView(view) {
  if (activeProfile?.role !== "admin") return;
  const previousView = selectedAdminView;
  selectedAdminView = view === "routes" ? "routes" : "management";
  setVisible("adminPanel", selectedAdminView === "management");
  setVisible("adminRoutesPanel", selectedAdminView === "routes");
  $("adminManagementTab").className = `button ${selectedAdminView === "management" ? "primary" : "secondary"}`;
  $("adminRoutesTab").className = `button ${selectedAdminView === "routes" ? "primary" : "secondary"}`;
  if (selectedAdminView === "routes") void adminRoutesUI.load();
  else if (previousView === "routes") refreshAdminHome();
}

function addLocalDays(date, days) {
  return dateOffset(date, days);
}
function todayMadrid() { return madridDate(new Date()); }
function formatDateTitle(date) { return appointmentDateLabels(date).title; }
function formatDateChip(date) { return appointmentDateLabels(date).chip; }

function notify(message, type = "") {
  const node = $("notice");
  node.textContent = message;
  node.className = `notice${type ? ` ${type}` : ""}`;
  node.classList.remove("hidden");
}

function clearNotice() { $("notice").classList.add("hidden"); }
function setVisible(id, visible) { $(id).classList.toggle("hidden", !visible); }
function normalizeEmployeeId(value) {
  return String(value ?? "").normalize("NFKC").trim().toUpperCase().replace(/[\s-]/g, "");
}
function normalizeLoginId(value) {
  const normalized = String(value ?? "").normalize("NFKC").trim().toUpperCase().replace(/[\s-]/g, "");
  return normalized === "ADMIN" ? "ADMIN" : normalizeEmployeeId(normalized);
}
function passwordOkay(password, employeeId) {
  return password.length >= 6 && password.length <= 128
    && normalizeLoginId(password) !== normalizeLoginId(employeeId);
}

function createSupabaseClient() {
  supabase = createClient(config.url, config.publishableKey, {
    auth: {
      persistSession: true,
      // Supabase Auth owns this session storage. Application code never stores passwords.
      storage: window.localStorage,
      storageKey: "confirmar-citas-v2-auth-session",
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });
}

function hideWorkspacePanels() {
  wifiInstance?.suspend();
  $("workspace").classList.remove("wifi-active");
  setVisible("wifiConnectPanel", false);
  setVisible("toolCategories", false);
  ["authPanel", "authDisabled", "activationPanel", "workspace", "adminPanel", "masterPanel",
    "masterSummaryPanel", "masterTechniciansPanel", "masterCreatePanel", "appointmentsPanel", "masterViewTabs", "personalSettingsPanel", "issuesPanel", "adminViewTabs", "adminRoutesPanel", "workspaceLoading", "adminPanelLoading"].forEach((id) => setVisible(id, false));
  setVisible("signOut", false);
  setVisible("settingsToggle", false);
  setVisible("reportError", false);
}

function finishStartup() {
  window.__CC_APP_READY__ = true;
  setVisible("startupStatus", false);
}

function publishLoginDiagnostic(diagnostic, roleDataMs = null, stageReached = roleDataMs == null ? "verified_shell" : "role_panel_ready") {
  if (!diagnostic) return;
  const now = performance.now();
  window.__CC_LOGIN_DIAGNOSTICS__ = Object.freeze({
    source: diagnostic.source,
    edgeRequestMs: diagnostic.edgeRequestMs,
    sessionInstallMs: diagnostic.sessionInstallMs,
    getSessionMs: diagnostic.getSessionMs ?? null,
    getUserMs: diagnostic.getUserMs ?? null,
    profileReadMs: diagnostic.profileReadMs ?? null,
    permissionValidationMs: diagnostic.permissionValidationMs ?? null,
    profileAuthorizationMs: diagnostic.profileAuthorizationMs ?? null,
    verifiedShellMs: diagnostic.verifiedShellMs ?? null,
    panelShellMs: diagnostic.panelShellMs ?? null,
    roleDataMs,
    totalMs: now - diagnostic.startedAt,
    stageReached,
  });
}

function finishWorkspaceLoading(diagnostic) {
  setVisible("workspaceLoading", false);
  setVisible("adminPanelLoading", false);
  setVisible("settingsToggle", ["admin", "master", "technician"].includes(activeProfile?.role));
  setVisible("reportError", ["admin", "master", "technician"].includes(activeProfile?.role));
  if (activeProfile?.role === "admin") {
    setVisible("adminViewTabs", true);
    setAdminView(selectedAdminView);
  }
  else if (activeProfile?.role === "master") {
    setVisible("masterViewTabs", true);
    setMasterView(selectedMasterView, { persist: false });
  } else if (activeProfile?.role === "technician") setVisible("appointmentsPanel", true);
  diagnostic.panelShellMs ??= performance.now() - diagnostic.startedAt;
  publishLoginDiagnostic(diagnostic, null, "panel_shell_ready");
  void issuesUI.refreshIndicator();
  void usage.log("entry");
  restoreToolSelection();
  void pushUI.refresh();
}

function clearWorkspaceAgendaResults() {
  myRoutes?.reset();
  toaScriptClose();
  currentAppointments = [];
  appointmentIdentityIndex = [];
  ignoredAppointments = [];
  $("appointmentList").replaceChildren();
  $("appointmentStats").replaceChildren();
  $("appointmentFilters").replaceChildren();
  $("appointmentIgnored").textContent = "";
  masterRouteRows = [];
  masterRouteFilter = "all";
  $("masterRouteFilters").replaceChildren();
  $("masterAppointmentList").replaceChildren();
  $("masterSummaryTotals").replaceChildren();
  $("masterSummaryTechnicians").replaceChildren();
  setVisible("appointmentNotice", false);
}

function clearRolePanelResults() {
  adminAccounts = [];
  adminActivityOffset = 0;
  masterTeamTechnicians = new Map();
  masterRouteRows = [];
  $("masterRouteFilters").replaceChildren();
  adminHomeRoutes = null; adminPilotState = null; adminHomeTeamId = ""; adminLastEntries = null; adminRoutesGeneration++; adminPilotGeneration++;
  for (const id of ["adminSummary", "adminRecent", "adminAccounts", "adminActivity",
    "masterSummaryTotals", "masterSummaryTechnicians"]) {
    $(id).replaceChildren();
  }
}

function showWorkspaceLoadFailure(message) {
  setVisible("adminPanelLoading", false);
  setVisible("workspaceLoading", true);
  $("workspaceLoadingMessage").textContent = message;
  $("workspaceLoadingRetry").classList.remove("hidden");
}

async function fetchOwnProfile() {
  const { data, error } = await supabase.rpc("cc_my_profile");
  if (error) throw error;
  return data;
}

let workspaceSessionExpiry = null;
let workspaceRevalidation;
const workspaceResumeKey = "cc-workspace-navigation";
function rememberWorkspaceNavigation() {
  if (!activeUser?.id || initializedWorkspaceUserId !== activeUser.id) return;
  try {
    sessionStorage.setItem(workspaceResumeKey, JSON.stringify({
      owner: activeUser.id,
      date: appointmentDate,
      dayOffset: appointmentDayOffset,
      routes: $("myRoutesTab").getAttribute("aria-pressed") === "true",
      routeDate: $("myRoutesDate").value,
      settings: settingsNavigation.isOpen(),
      top: Math.max(0, window.scrollY),
    }));
  } catch { /* Session storage can be disabled. */ }
}

function takeWorkspaceNavigation(owner) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(workspaceResumeKey));
    sessionStorage.removeItem(workspaceResumeKey);
    return saved?.owner === owner ? saved : null;
  } catch { return null; }
}

function restoreWorkspaceNavigation(saved) {
  if (!saved) return;
  if (saved.routes && activeProfile.role === "technician") {
    $("myRoutesTab").click();
    if (/^\d{4}-\d{2}-\d{2}$/.test(saved.routeDate)) {
      $("myRoutesDate").value = saved.routeDate;
      $("myRoutesDate").dispatchEvent(new Event("change"));
    }
  }
  if (saved.settings) $("settingsToggle").click();
  if (Number.isFinite(saved.top)) requestAnimationFrame(() => window.scrollTo(0, saved.top));
}

async function routeSession({ preserveWorkspace = false } = {}) {
  if (preserveWorkspace && initializedWorkspaceUserId) {
    const owner = initializedWorkspaceUserId;
    const role = initializedWorkspaceRole;
    const { data, error } = await supabase.auth.getUser();
    if (!error && data?.user?.id === owner && activeUser?.id === owner) {
      const profile = await fetchOwnProfile().catch(() => null);
      if (profile?.status === "active" && profile.activation_verified_at && !profile.must_change_password
          && profile.role === role && activeUser?.id === owner) {
        document.body.style.visibility = "";
        window.__CC_APP_READY__ = true;
        return;
      }
    }
  }
  $("cancelAppointmentDialog").close();
  document.body.style.visibility = "";
  const routeStartedAt = performance.now();
  if (activeLoginAttempt?.sessionInstallStartedAt && activeLoginAttempt.sessionInstallMs == null) {
    activeLoginAttempt.sessionInstallMs = routeStartedAt - activeLoginAttempt.sessionInstallStartedAt;
  }
  const diagnostic = activeLoginAttempt ?? {
    source: "session_restore", startedAt: routeStartedAt, edgeRequestMs: null, sessionInstallMs: null,
  };
  activeLoginAttempt = null;
  const previousUserId = activeUser?.id ?? null;
  clearNotice();
  settingsNavigation.abandon();
  issuesNavigation.abandon();
  hideWorkspacePanels();
  myRoutes?.reset();
  toaScriptClose();
  const sessionReadStartedAt = performance.now();
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  diagnostic.getSessionMs = performance.now() - sessionReadStartedAt;
  if (sessionError) {
    issuesUI.reset(); adminRoutesUI.reset(); adminLocationsUI.reset(); staffRoutesUI.reset();
    finishStartup();
    notify("La sesión no está disponible. Vuelve a iniciar sesión.", "error");
    setVisible("authPanel", true);
    return;
  }
  const session = sessionData.session;
  workspaceSessionExpiry = session?.expires_at ?? null;
  if (!session) {
    void pushUI.dropLocal();
    clearCancellationDraft();
    disposeWifiAccess(previousUserId, { clearChoice: true });
    issuesUI.reset(); adminRoutesUI.reset(); adminLocationsUI.reset(); staffRoutesUI.reset();
    selectedAdminView = "management";
    if (previousUserId) masterNavigation.clear(previousUserId);
    activeUser = null;
    activeProfile = null;
    clearRolePanelResults();
    initializedWorkspaceUserId = null;
    initializedWorkspaceRole = null;
    masterSelectedTechnicianId = "";
    selectedMasterView = "appointments";
    appointmentDayOffset = 1;
    masterRouteDayOffset = 1;
    finishStartup();
    setVisible("authPanel", true);
    return;
  }
  const identityCheckStartedAt = performance.now();
  const { data: verifiedUser, error: userError } = await supabase.auth.getUser();
  diagnostic.getUserMs = performance.now() - identityCheckStartedAt;
  if (userError || !verifiedUser?.user || verifiedUser.user.id !== session.user.id) {
    disposeWifiAccess(previousUserId, { clearChoice: true });
    issuesUI.reset(); adminRoutesUI.reset(); adminLocationsUI.reset(); staffRoutesUI.reset();
    if (userError && (userError.name === "AuthRetryableFetchError" || userError.status === 0 || userError.status >= 500 || navigator.onLine === false)) {
      finishStartup();
      setVisible("startupError", true);
      return;
    }
    if (previousUserId) masterNavigation.clear(previousUserId);
    activeUser = null;
    activeProfile = null;
    initializedWorkspaceUserId = null;
    initializedWorkspaceRole = null;
    await supabase.auth.signOut({ scope: "local" });
    finishStartup();
    setVisible("authPanel", true);
    notify("La sesión ya no es válida. Inicia sesión de nuevo.", "error");
    return;
  }
  if (previousUserId && previousUserId !== verifiedUser.user.id) {
    clearCancellationDraft();
    disposeWifiAccess(previousUserId, { clearChoice: true });
    issuesUI.reset(); adminRoutesUI.reset(); adminLocationsUI.reset(); staffRoutesUI.reset();
    masterNavigation.clear(previousUserId);
    clearRolePanelResults();
    initializedWorkspaceUserId = null;
    initializedWorkspaceRole = null;
  }
  activeUser = verifiedUser.user;
  const profileCheckStartedAt = performance.now();
  const profileReadStartedAt = performance.now();
  try {
    activeProfile = await fetchOwnProfile();
  } catch {
    finishStartup();
    notify("Esta identidad no tiene acceso al módulo. Contacta con el administrador.", "error");
    setVisible("signOut", true);
    return;
  }
  diagnostic.profileReadMs = performance.now() - profileReadStartedAt;
  const permissionValidationStartedAt = performance.now();
  if (!activeProfile) {
    finishStartup();
    notify("Esta identidad no tiene acceso al módulo. Contacta con el administrador.", "error");
    setVisible("signOut", true);
    return;
  }
  if (activeProfile.status === "pending_activation" || activeProfile.must_change_password) {
    disposeWifiAccess(activeUser.id);
    initializedWorkspaceUserId = null;
    finishStartup();
    setVisible("activationPanel", true);
    setVisible("signOut", true);
    return;
  }
  if (!activeProfile.activation_verified_at) {
    disposeWifiAccess(activeUser.id);
    initializedWorkspaceUserId = null;
    finishStartup();
    notify("La cuenta aún no está habilitada para este módulo. Contacta con el administrador.", "error");
    setVisible("signOut", true);
    return;
  }
  if (activeProfile.status !== "active") {
    disposeWifiAccess(activeUser.id);
    masterNavigation.clear(activeUser.id);
    initializedWorkspaceUserId = null;
    finishStartup();
    notify("La cuenta está desactivada. Contacta con el administrador.", "error");
    setVisible("signOut", true);
    return;
  }
  updateToolVisibility();
  diagnostic.permissionValidationMs = performance.now() - permissionValidationStartedAt;
  diagnostic.profileAuthorizationMs = performance.now() - profileCheckStartedAt;
  const resumeLoadedWorkspace = preserveWorkspace
    && initializedWorkspaceUserId === activeUser.id
    && initializedWorkspaceRole === activeProfile.role;
  setVisible("workspace", true);
  setVisible("signOut", true);
  if (!resumeLoadedWorkspace) clearWorkspaceAgendaResults();
  setVisible("workspaceLoading", true);
  $("workspaceLoadingMessage").textContent = "Tu acceso está verificado. Estamos preparando tu espacio.";
  $("workspaceLoadingRetry").classList.add("hidden");
  $("welcomeName").textContent = activeProfile.display_name;
  const changeLogin = $("changeEmployeeId");
  const changeLoginLabel = changeLogin.closest("label");
  if (activeProfile.role === "admin") {
    changeLogin.value = "admin";
    changeLogin.readOnly = true;
    changeLoginLabel.firstChild.textContent = "Usuario";
  } else {
    changeLogin.value = "";
    changeLogin.readOnly = false;
    changeLoginLabel.firstChild.textContent = "Matrícula";
  }
  if ($("presentationName")) $("presentationName").value = activeProfile.presentation_name ?? derivePresentationName(activeProfile.display_name);
  const rolePill = $("rolePill");
  rolePill.textContent = activeProfile.role === "admin" ? "Administrador" : activeProfile.role === "master" ? "Master" : "Técnico";
  rolePill.className = `pill ${activeProfile.role}`;
  $("roleDescription").textContent = activeProfile.role === "admin"
    ? "Panel de administración. Esta cuenta no abre agendas ni instalaciones."
    : "";
  setVisible("roleDescription", activeProfile.role === "admin");
  diagnostic.verifiedShellMs = performance.now() - diagnostic.startedAt;
  finishStartup();
  const savedNavigation = takeWorkspaceNavigation(activeUser.id);
  if (Number.isInteger(savedNavigation?.dayOffset) && Math.abs(savedNavigation.dayOffset) <= 7) {
    appointmentDayOffset = savedNavigation.dayOffset;
  }
  const roleDataStartedAt = performance.now();
  if (activeProfile.role === "admin") {
    setVisible("agendaSettingsGroup", false);
    if (!resumeLoadedWorkspace) {
      setVisible("workspaceLoading", false);
      setVisible("adminPanelLoading", true);
      diagnostic.panelShellMs = performance.now() - diagnostic.startedAt;
      publishLoginDiagnostic(diagnostic, null, "panel_shell_ready");
      const loaded = await loadAdminPanel();
      if (!loaded) {
        showWorkspaceLoadFailure("No se pudo cargar el panel. Comprueba la conexión e inténtalo de nuevo.");
        publishLoginDiagnostic(diagnostic, performance.now() - roleDataStartedAt, "role_data_failed");
        return;
      }
      initializedWorkspaceUserId = activeUser.id;
      initializedWorkspaceRole = activeProfile.role;
    }
    adminRoutesUI.setDirectory(teamsForActor, adminAccounts);
    finishWorkspaceLoading(diagnostic);
    publishLoginDiagnostic(diagnostic, performance.now() - roleDataStartedAt);
  } else if (activeProfile.role === "master") {
    const navigation = masterNavigation.read(activeUser.id);
    selectedMasterView = navigation.view;
    masterSelectedTechnicianId = navigation.technicianId;
    masterRouteDayOffset = navigation.dayOffset;
    masterRouteDate = addLocalDays(todayMadrid(), masterRouteDayOffset);
    setVisible("agendaSettingsGroup", true);
    appointmentDate = /^\d{4}-\d{2}-\d{2}$/.test(savedNavigation?.date)
      ? savedNavigation.date : addLocalDays(todayMadrid(), appointmentDayOffset);
    renderAgendaDateNavigation();
    setVisible("appointmentsLoading", !resumeLoadedWorkspace);
    setVisible("masterAppointmentsLoading", !resumeLoadedWorkspace);
    if (resumeLoadedWorkspace) {
      finishWorkspaceLoading(diagnostic);
      publishLoginDiagnostic(diagnostic, 0);
      return;
    }
    try {
      const ownAppointmentsPromise = loadOwnAppointments(appointmentDate).catch(() => false);
      const [masterLoaded] = await Promise.all([
        loadMasterPanel(), loadAppointmentTeams(), loadAppointmentPreferences(),
      ]);
      if (!masterLoaded) throw new Error("workspace data unavailable");
      initializedWorkspaceUserId = activeUser.id;
      initializedWorkspaceRole = activeProfile.role;
      finishWorkspaceLoading(diagnostic);
      const [ownAppointmentsLoaded, masterAppointmentsLoaded] = await Promise.all([
        ownAppointmentsPromise, loadMasterAppointments(),
      ]);
      setVisible("appointmentsLoading", false);
      setVisible("masterAppointmentsLoading", false);
      if (!ownAppointmentsLoaded || !masterAppointmentsLoaded) throw new Error("appointment data unavailable");
      publishLoginDiagnostic(diagnostic, performance.now() - roleDataStartedAt);
    } catch {
      appointmentNotice("No se pudo cargar tu agenda o el equipo. Actualiza la página e inténtalo de nuevo.", "error");
      setVisible("appointmentsLoading", false);
      setVisible("masterAppointmentsLoading", false);
      if (!initializedWorkspaceUserId) showWorkspaceLoadFailure("No se pudo cargar el equipo. Vuelve a intentarlo.");
      publishLoginDiagnostic(diagnostic, performance.now() - roleDataStartedAt, "role_data_failed");
    }
  } else {
    setVisible("agendaSettingsGroup", true);
    setVisible("masterViewTabs", false);
    appointmentDate = /^\d{4}-\d{2}-\d{2}$/.test(savedNavigation?.date)
      ? savedNavigation.date : addLocalDays(todayMadrid(), appointmentDayOffset);
    renderAgendaDateNavigation();
    setVisible("appointmentsLoading", !resumeLoadedWorkspace);
    if (resumeLoadedWorkspace) {
      finishWorkspaceLoading(diagnostic);
      publishLoginDiagnostic(diagnostic, 0);
      return;
    }
    try {
      const ownAppointmentsPromise = loadOwnAppointments(appointmentDate).catch(() => false);
      await Promise.all([loadAppointmentTeams(), loadAppointmentPreferences()]);
      initializedWorkspaceUserId = activeUser.id;
      initializedWorkspaceRole = activeProfile.role;
      finishWorkspaceLoading(diagnostic);
      const ownAppointmentsLoaded = await ownAppointmentsPromise;
      setVisible("appointmentsLoading", false);
      if (!ownAppointmentsLoaded) throw new Error("appointment data unavailable");
      publishLoginDiagnostic(diagnostic, performance.now() - roleDataStartedAt);
    } catch {
      appointmentNotice("No se pudo cargar la agenda. Actualiza la página e inténtalo de nuevo.", "error");
      setVisible("appointmentsLoading", false);
      if (!initializedWorkspaceUserId) showWorkspaceLoadFailure("No se pudo cargar el equipo. Vuelve a intentarlo.");
      publishLoginDiagnostic(diagnostic, performance.now() - roleDataStartedAt, "role_data_failed");
    }
  }
  if (initializedWorkspaceUserId === activeUser?.id) {
    restoreWorkspaceNavigation(savedNavigation);
    if (savedNavigation && activeProfile.role !== "admin") {
      const owner = activeUser.id;
      const draft = await readCancellationDraft(owner);
      const row = owner === activeUser?.id && draft && currentAppointments.find(item => item.id === draft.id
        && !item.source_missing && item.status !== "cancelled");
      if (row) void changeAppointmentStatus(row, "cancelled", draft.reason);
      else clearCancellationDraft();
    }
  }
}

function persistMasterNavigation() {
  if (activeProfile?.role !== "master" || !activeUser?.id) return;
  masterNavigation.save(activeUser.id, {
    view: selectedMasterView,
    technicianId: $("masterTechnicianSelect")?.value || masterSelectedTechnicianId,
    dayOffset: masterRouteDayOffset,
  });
}

function setMasterView(view, { persist = true } = {}) {
  const panels = {
    appointments: "appointmentsPanel",
    summary: "masterSummaryPanel",
    routes: "masterPanel",
    technicians: "masterTechniciansPanel",
    create: "masterCreatePanel",
  };
  if (!Object.hasOwn(panels, view)) view = "appointments";
  selectedMasterView = view;
  for (const [key, id] of Object.entries(panels)) setVisible(id, key === view);
  for (const [key, id] of Object.entries({
    appointments: "masterOwnTab", summary: "masterSummaryTab", routes: "masterRouteTab",
    technicians: "masterTechniciansTab", create: "masterCreateTab",
  })) {
    $(id).className = `button ${key === view ? "primary" : "secondary"}`;
    $(id).setAttribute("aria-current", key === view ? "page" : "false");
  }
  if (persist) persistMasterNavigation();
}

function addTeamOption(container, team, checked = false, radio = false) {
  const label = document.createElement("label");
  const input = document.createElement("input");
  input.type = radio ? "radio" : "checkbox";
  input.name = radio ? "masterTeam" : "teamIds";
  input.value = team.id;
  input.checked = checked;
  const text = document.createElement("span");
  text.textContent = team.name;
  label.append(input, text);
  container.append(label);
}

function makeMasterTechnicianCard(profile, teamName, actions = []) {
  const card = document.createElement("article");
  card.className = "account-card master-technician-card";
  const details = document.createElement("div");
  const name = document.createElement("h4");
  name.textContent = profile.display_name;
  const employeeId = document.createElement("p");
  employeeId.textContent = `Matrícula: ${profile.employee_id || "—"}`;
  const team = document.createElement("p");
  team.textContent = `Equipo: ${teamName}`;
  const status = document.createElement("p");
  status.className = profile.account_status === "Activo" ? "account-status active"
    : profile.account_status === "Desactivado en este equipo" || profile.account_status === "Cuenta desactivada por Administración"
      ? "account-status disabled" : "account-status pending";
  status.textContent = `Estado: ${profile.account_status || "Desconocido"}`;
  details.append(name, employeeId, team, status);
  if (!profile.employee_id) {
    const hint = document.createElement("p");
    hint.className = "muted";
    hint.textContent = "La matrícula requiere regularización por Administración.";
    details.append(hint);
  }
  card.append(details);
  if (actions.length) {
    const menu = document.createElement("details");
    menu.className = "master-technician-actions";
    const summary = document.createElement("summary");
    summary.textContent = "Acciones";
    const buttonBox = document.createElement("div");
    buttonBox.className = "account-actions";
    for (const action of actions) {
      const button = document.createElement("button");
      button.className = "button secondary";
      button.type = "button";
      button.textContent = action.label;
      button.addEventListener("click", action.run);
      buttonBox.append(button);
    }
    menu.append(summary, buttonBox);
    card.append(menu);
  }
  return card;
}

function appointmentNotice(message, type = "") {
  const node = $("appointmentNotice");
  node.textContent = message;
  node.className = `notice${type ? ` ${type}` : ""}`;
  node.classList.remove("hidden");
}

async function loadAppointmentTeams() {
  const { data, error } = await supabase.rpc("cc_my_appointment_teams");
  if (error || !Array.isArray(data)) throw new Error("team list unavailable");
  appointmentTeams = data;
  const select = $("appointmentTeam");
  select.replaceChildren();
  for (const team of appointmentTeams) {
    const option = document.createElement("option");
    option.value = team.id;
    option.textContent = team.name;
    select.append(option);
  }
  const current = appointmentTeams.some((team) => team.id === selectedAppointmentTeam)
    ? selectedAppointmentTeam : appointmentTeams[0]?.id ?? "";
  selectedAppointmentTeam = current;
  select.value = current;
  $("appointmentTeamLabel").classList.toggle("hidden", appointmentTeams.length < 2);
  select.classList.toggle("hidden", appointmentTeams.length < 2);
  if (!appointmentTeams.length) appointmentNotice("No tienes un equipo activo para importar agendas.", "error");
}

const defaultAppointmentPreferences = () => ({
  installation_keywords: ["kit hogar", "kit básico", "kit basico", "kit negocio", "kit premium"],
  installation_template: DEFAULT_INSTALLATION_TEMPLATE,
  maintenance_template: DEFAULT_MAINTENANCE_TEMPLATE,
  cancellation_template: DEFAULT_CANCELLATION_TEMPLATE,
  cancellation_email_to: DEFAULT_CANCEL_TO,
  cancellation_email_cc: DEFAULT_CANCEL_CC,
  cancellation_email_subject: "Cliente cancela - Prospecto {MTO}",
});

async function loadAppointmentPreferences() {
  const { data, error } = await supabase.rpc("cc_my_appointment_preferences");
  if (error) throw new Error("preferences unavailable");
  appointmentPreferences = { ...defaultAppointmentPreferences(), ...(data ?? {}) };
  for (const [field, fallback] of [["cancellation_email_to", DEFAULT_CANCEL_TO], ["cancellation_email_cc", DEFAULT_CANCEL_CC]]) {
    if (data?.[field] == null) appointmentPreferences[field] = fallback;
  }
  renderAgendaDateNavigation();
  $("installationKeywords").value = (appointmentPreferences.installation_keywords ?? []).join("\n");
  $("installationTemplate").value = appointmentPreferences.installation_template ?? DEFAULT_INSTALLATION_TEMPLATE;
  $("maintenanceTemplate").value = appointmentPreferences.maintenance_template ?? DEFAULT_MAINTENANCE_TEMPLATE;
  $("cancellationTemplate").value = appointmentPreferences.cancellation_template ?? DEFAULT_CANCELLATION_TEMPLATE;
  cancellationRecipients.to.setValue(appointmentPreferences.cancellation_email_to);
  cancellationRecipients.cc.setValue(appointmentPreferences.cancellation_email_cc);
  $("cancelEmailStatus").textContent = "";
  $("cancelEmailSubject").value = appointmentPreferences.cancellation_email_subject ?? "";
}

async function loadOwnAppointments(date = appointmentDate) {
  const requestSequence = ++ownAppointmentsRequestSequence;
  appointmentDate = date || addLocalDays(todayMadrid(), 1);
  const [dayResult, indexResult, ignoredResult] = await Promise.all([
    supabase.rpc("cc_my_appointments", { p_work_date: appointmentDate }),
    supabase.rpc("cc_my_appointment_identity_index"),
    supabase.rpc("cc_my_ignored_interventions", { p_work_date: appointmentDate }),
  ]);
  if (dayResult.error || indexResult.error || ignoredResult.error || !Array.isArray(dayResult.data) || !Array.isArray(indexResult.data)) {
    if (requestSequence !== ownAppointmentsRequestSequence) return true;
    appointmentNotice("No se pudo recuperar la agenda. Comprueba la conexión e inténtalo de nuevo.", "error");
    return false;
  }
  if (requestSequence !== ownAppointmentsRequestSequence) return true;
  currentAppointments = dayResult.data.map((row) => ({
    ...row,
    last_changes: importChangesBySource.get(row.source_key) ?? [],
    issues: validateParsedRow(row),
  }));
  appointmentIdentityIndex = indexResult.data;
  ignoredAppointments = Array.isArray(ignoredResult.data) ? ignoredResult.data : [];
  renderAppointments();
  consumeSharedAppointmentText();
  return true;
}

function validateParsedRow(row) {
  const issues = [];
  const digits = String(row.phone ?? "").replace(/\D/g, "");
  if (digits.length < 9 || digits.length > 15) issues.push("Teléfono no válido");
  if (!String(row.population ?? "").trim()) issues.push("Población no detectada");
  if (!String(row.full_address ?? "").trim()) issues.push("Dirección no detectada");
  return issues;
}

function consumeSharedAppointmentText() {
  if (sharedTextConsumed) return;
  const query = new URLSearchParams(window.location.search);
  const shared = query.get("text") || [query.get("title"), query.get("url")].filter(Boolean).join("\n");
  if (!shared) return;
  sharedTextConsumed = true;
  $("oracleText").value = shared;
  setVisible("manualImport", true);
  appointmentNotice("Texto compartido cargado. Revísalo y pulsa Procesar instalaciones para importar.", "success");
  window.history.replaceState({}, "", window.location.pathname);
}

let appointmentIdentityIndex = [];

function setAgendaFilter(filter) {
  appointmentFilter = filter;
  renderAppointments();
}

function renderAgendaDateNavigation() {
  const target = $("agendaDateNav");
  renderThreeDaySelector(target, appointmentDate, appointmentDayOffset, (date, offset) => {
    appointmentDayOffset = offset;
    void selectAppointmentDate(date);
  });
  $("appointmentDateTitle").textContent = formatDateTitle(appointmentDate);
}

function renderThreeDaySelector(target, selectedDate, selectedOffset, onSelect) {
  target.replaceChildren();
  const today = todayMadrid();
  for (const { offset, label: dayLabel } of [
    { offset: -1, label: "Ayer" }, { offset: 0, label: "Hoy" }, { offset: 1, label: "Mañana" },
  ]) {
    const date = addLocalDays(today, offset);
    const button = document.createElement("button");
    button.type = "button";
    button.className = `button secondary datechip date-option${date === selectedDate ? " on" : ""}${offset === 0 ? " today" : ""}`;
    const label = document.createElement("span"); label.className = "date-option-label"; label.textContent = dayLabel;
    const value = document.createElement("span"); value.className = "date-option-value"; value.textContent = formatDateChip(date);
    button.append(label, value);
    button.setAttribute("aria-label", `${dayLabel}, ${formatDateTitle(date)}`);
    button.setAttribute("aria-pressed", String(offset === selectedOffset));
    button.addEventListener("click", () => onSelect(date, offset));
    target.append(button);
  }
}

async function selectAppointmentDate(date) {
  if (!date) return;
  if (appointmentDate !== date) { importChangesBySource.clear(); ignoredAppointments = []; }
  await loadOwnAppointments(date);
}

function renderAppointments() {
  myRoutes?.sync();
  syncToaButtons();
  offerPendingToa();
  renderAgendaDateNavigation();
  const rows = [...currentAppointments].sort((a, b) => String(a.scheduled_time).localeCompare(String(b.scheduled_time)));
  const next = rows.find((row) => row.status === "pending" && !(row.issues ?? []).length && !row.source_missing && !row.contacted_at);
  const nextButton = $("nextAppointment");
  nextButton.disabled = !next;
  nextButton.textContent = next ? "📲 WhatsApp · siguiente pendiente" : "No hay pendientes disponibles";
  nextButton.onclick = () => { if (next) void openAppointmentWhatsApp(next); };
  const visible = rows.filter((row) => appointmentFilter === "Todas"
    || (appointmentFilter === "Contactadas" ? Boolean(row.contacted_at)
      : appointmentFilter === "Ignoradas" ? false : row.status === appointmentFilter.toLowerCase()));
  const counts = {
    Instalaciones: rows.filter((row) => !row.source_missing).length,
    Contactadas: rows.filter((row) => row.contacted_at).length,
    Pendientes: rows.filter((row) => row.status === "pending").length,
    Confirmadas: rows.filter((row) => row.status === "confirmed").length,
    Canceladas: rows.filter((row) => row.status === "cancelled").length,
  };
  const statTarget = $("appointmentStats");
  statTarget.replaceChildren();
  for (const [label, count] of Object.entries(counts)) {
    const stat = document.createElement("div");
    stat.className = "agenda-stat";
    const number = document.createElement("strong");
    number.textContent = String(count);
    const caption = document.createElement("span");
    caption.textContent = label;
    stat.append(number, caption);
    statTarget.append(stat);
  }
  const filters = $("appointmentFilters");
  filters.replaceChildren();
  for (const label of ["Todas", "pending", "confirmed", "cancelled", "Contactadas", "Ignoradas"]) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `button ${appointmentFilter === label ? "primary" : "secondary"}`;
    button.textContent = ({ pending: "Pendientes", confirmed: "Confirmadas", cancelled: "Canceladas" })[label] ?? label;
    button.addEventListener("click", () => setAgendaFilter(label));
    filters.append(button);
  }
  const ignoredTarget = $("appointmentIgnored");
  ignoredTarget.replaceChildren();
  if (ignoredAppointments.length) {
    const summary = document.createElement("details");
    const heading = document.createElement("summary");
    heading.textContent = `Se omitieron ${ignoredAppointments.length} intervenciones que no son instalaciones`;
    summary.append(heading);
    for (const item of ignoredAppointments) {
      const line = document.createElement("p");
      line.className = "fine";
      line.textContent = `${item.time} · ${item.type || "Tipo no detectado"}`;
      summary.append(line);
    }
    ignoredTarget.append(summary);
  }
  const list = $("appointmentList");
  list.replaceChildren();
  if (appointmentFilter === "Ignoradas") {
    if (!ignoredAppointments.length) {
      const empty = document.createElement("div"); empty.className = "agenda-empty";
      empty.textContent = "No hay intervenciones omitidas en la última importación."; list.append(empty);
    } else {
      for (const item of ignoredAppointments) {
        list.append(createIgnoredWorkCard(item, document, navigator.userAgent));
      }
    }
    return;
  }
  if (!visible.length) {
    const empty = document.createElement("div");
    empty.className = "agenda-empty";
    empty.textContent = rows.length ? "No hay instalaciones en este filtro." : "No hay instalaciones guardadas para esta fecha.";
    list.append(empty);
    return;
  }
  const actionable = visible.filter((row) => !row.source_missing);
  if (actionable.length && actionable.every((row) => row.status !== "pending")) {
    const ready = document.createElement("div"); ready.className = "notice success";
    ready.textContent = "✓ Agenda preparada · no quedan citas pendientes"; list.append(ready);
  }
  for (const row of visible) list.append(renderAppointmentCard(row));
}

function humanStatus(status) {
  return ({ pending: "Pendiente", confirmed: "Confirmada", cancelled: "Cancelada" })[status] ?? "Pendiente";
}

function appointmentMessage(template, row, reason = "") {
  const presentationName = activeProfile?.presentation_name || derivePresentationName(activeProfile?.display_name);
  return fillAppointmentTemplate(template, row, presentationName, reason);
}

function renderAppointmentCard(row) {
  const card = document.createElement("article");
  card.className = `appointment-card${row.source_missing ? " missing" : ""}`;
  const head = document.createElement("div");
  head.className = "appt-head";
  const title = document.createElement("h3");
  title.textContent = `${row.scheduled_time} · ${row.population || "Población pendiente"}`;
  const status = document.createElement("span");
  status.className = `state-badge ${row.status}`;
  status.textContent = humanStatus(row.status);
  head.append(title, status);
  card.append(head);
  const type = document.createElement("p");
  type.className = "appt-meta";
  type.textContent = `${row.installation_type || "Instalación"} · Prospecto: ${row.prospect_ref || "—"}`;
  card.append(type);
  const phone = document.createElement("p");
  phone.textContent = row.phone ? `Teléfono: ${row.phone}` : "Teléfono no detectado";
  const address = document.createElement("p");
  address.textContent = `📍 ${[row.full_address, row.postal_code].filter(Boolean).join(" ") || "Dirección no detectada"}`;
  card.append(phone, address);
  if (row.contacted_at) {
    const contact = document.createElement("div");
    contact.className = "contact-badge";
    contact.textContent = `WhatsApp abierto · ${new Date(row.contacted_at).toLocaleString("es-ES", { timeZone: "Europe/Madrid" })}`;
    card.append(contact);
  }
  if (row.private_note) {
    const note = document.createElement("p");
    note.className = "private-note";
    note.textContent = `Nota privada: ${row.private_note}`;
    card.append(note);
  }
  for (const issue of row.issues ?? []) {
    const warning = document.createElement("p");
    warning.className = "fine validation-warning";
    warning.textContent = `⚠ ${issue}`;
    card.append(warning);
  }
  if (row.last_changes?.length) {
    const change = document.createElement("div"); change.className = "notice changes";
    const text = document.createElement("span"); text.textContent = `Cambios detectados: ${row.last_changes.join(" · ")}`;
    const acknowledge = document.createElement("button"); acknowledge.className = "button secondary"; acknowledge.type = "button";
    acknowledge.textContent = "Entendido"; acknowledge.addEventListener("click", () => {
      importChangesBySource.delete(row.source_key); row.last_changes = []; renderAppointments();
    });
    change.append(text, acknowledge); card.append(change);
  }
  if (row.source_missing) {
    const missing = document.createElement("p");
    missing.className = "fine";
    missing.textContent = "Esta cita ya no aparece en la última importación de Oracle.";
    card.append(missing);
  }
  const actions = document.createElement("div");
  actions.className = "appointment-actions";
  const addAction = (label, handler, style = "secondary") => {
    const button = document.createElement("button");
    button.className = `button ${style}`;
    button.type = "button";
    button.textContent = label;
    button.addEventListener("click", handler);
    actions.append(button);
  };
  addAction("WhatsApp", () => void openAppointmentWhatsApp(row), "primary");
  addAction("Llamar", () => callAppointment(row));
  addAction("Maps", () => openAppointmentMaps(row));
  addAction("Editar", () => editAppointment(row));
  addAction("Revisar mensaje", () => reviewWhatsApp(row));
  addAction("Pendiente", () => changeAppointmentStatus(row, "pending"));
  addAction("Confirmar", () => changeAppointmentStatus(row, "confirmed"), "primary");
  addAction("Cancelar", () => changeAppointmentStatus(row, "cancelled"), "danger");
  addAction("Nota", () => editAppointmentNote(row));
  addAction("Copiar dirección", () => copyAppointmentAddress(row));
  if (row.source_missing) addAction("Eliminar", () => removeAppointment(row), "danger");
  card.append(actions);
  const updated = document.createElement("p");
  updated.className = "appt-meta";
  updated.textContent = `Actualizada: ${new Date(row.updated_at).toLocaleString("es-ES")}`;
  card.append(updated);
  return card;
}

async function openAppointmentWhatsApp(row, customMessage = "") {
  if (!row.phone) { appointmentNotice("No hay teléfono válido para abrir WhatsApp.", "error"); return; }
  if (row.issues?.length) { appointmentNotice(`Revisa primero: ${row.issues.join(", ")}.`, "error"); return; }
  if (row.contacted_at) {
    const time = new Date(row.contacted_at).toLocaleTimeString("es-ES", { timeZone: "Europe/Madrid", hour: "2-digit", minute: "2-digit" });
    if (!window.confirm(`Ya abriste WhatsApp para esta cita a las ${time}. ¿Abrirlo de nuevo?`)) return;
  }
  const template = appointmentPreferences.installation_template || DEFAULT_INSTALLATION_TEMPLATE;
  const message = customMessage || appointmentMessage(template, row);
  const phone = normalizePhoneForWhatsApp(row.phone);
  if (!phone) { appointmentNotice("No hay teléfono válido para abrir WhatsApp.", "error"); return; }
  let openedWindow;
  try {
    openedWindow = window.open(buildWhatsAppUrl(phone, message, navigator.userAgent), "_blank");
    if (openedWindow) openedWindow.opener = null;
  } catch {
    openedWindow = null;
  }
  if (!openedWindow) {
    appointmentNotice("El navegador bloqueó la apertura de WhatsApp. Permite las ventanas emergentes e inténtalo de nuevo.", "error");
    return;
  }
  const { data, error } = await supabase.rpc("cc_record_whatsapp_open", { p_appointment_id: row.id });
  if (error || !data) {
    appointmentNotice("WhatsApp se abrió, pero no se pudo guardar el contacto. El mensaje no consta como enviado.", "error");
    return;
  }
  row.contacted_at = data;
  void usage.log("whatsapp", { quantity: 1 });
  renderAppointments();
  appointmentNotice("WhatsApp abierto. El registro no confirma que se haya enviado el mensaje.", "success");
}

function callAppointment(row) {
  const phone = normalizePhoneForCall(row.phone);
  if (!phone) { appointmentNotice("No hay teléfono válido para llamar.", "error"); return; }
  window.location.href = `tel:${phone}`;
}

function openAppointmentMaps(row) {
  const query = [cleanMapAddress(row.full_address, row.population), row.postal_code].filter(Boolean).join(", ");
  if (!query.trim()) { appointmentNotice("No hay dirección para abrir Maps.", "error"); return; }
  window.location.assign(buildMapsUrl(query, navigator.userAgent));
}

async function copyAppointmentAddress(row) {
  const address = [row.full_address, row.postal_code, row.population].filter(Boolean).join(", ");
  if (!address) { appointmentNotice("No hay dirección para copiar.", "error"); return; }
  try { await navigator.clipboard.writeText(address); appointmentNotice("Dirección copiada.", "success"); }
  catch { window.prompt("Copia la dirección:", address); }
}

function reviewWhatsApp(row) {
  const template = appointmentPreferences.installation_template || DEFAULT_INSTALLATION_TEMPLATE;
  previewAppointment = row;
  $("messagePreviewText").value = appointmentMessage(template, row);
  $("messagePreviewDialog").showModal();
}

async function editAppointment(row) {
  activeEditAppointment = row;
  $("editScheduledTime").value = String(row.scheduled_time ?? "").slice(0, 5);
  $("editPopulation").value = row.population ?? "";
  $("editPhone").value = row.phone ?? "";
  $("editAddress").value = row.full_address ?? "";
  $("editPostalCode").value = row.postal_code ?? "";
  $("editAppointmentDialog").showModal();
}

async function saveAppointmentDetails(event) {
  event.preventDefault();
  const row = activeEditAppointment;
  if (!row) return;
  const { error } = await supabase.rpc("cc_edit_appointment_details", {
    p_appointment_id: row.id, p_scheduled_time: $("editScheduledTime").value,
    p_population: $("editPopulation").value.trim(), p_phone: $("editPhone").value,
    p_full_address: $("editAddress").value, p_postal_code: $("editPostalCode").value,
  });
  if (error) { appointmentNotice("No se pudieron guardar los cambios privados.", "error"); return; }
  $("editAppointmentDialog").close();
  activeEditAppointment = null;
  appointmentNotice("Información actualizada.", "success");
  await loadOwnAppointments(appointmentDate);
}

async function editAppointmentNote(row) {
  const note = window.prompt("Nota privada (solo visible para ti)", row.private_note ?? "");
  if (note === null) return;
  const { error } = await supabase.rpc("cc_save_appointment_private", {
    p_appointment_id: row.id, p_phone: row.phone ?? "", p_full_address: row.full_address ?? "",
    p_postal_code: row.postal_code ?? "", p_private_note: note,
    p_cancellation_reason: row.cancellation_reason ?? "",
  });
  if (error) appointmentNotice("No se pudo guardar la nota privada.", "error");
  else { appointmentNotice("Nota guardada.", "success"); await loadOwnAppointments(appointmentDate); }
}

const pendingCancellations = new Set();

function requestCancellationReason(row, initialReason = "") {
  const dialog = $("cancelAppointmentDialog");
  if (dialog.open) return Promise.resolve(null);
  const reason = $("cancelAppointmentReason");
  reason.value = initialReason;
  const owner = activeUser.id;
  const save = () => {
    if (activeUser?.id === owner) void saveCancellationDraft(owner, { id: row.id, reason: reason.value });
  };
  reason.addEventListener("input", save);
  save();
  dialog.returnValue = "";
  dialog.showModal();
  return new Promise(resolve => dialog.addEventListener("close", () => {
    reason.removeEventListener("input", save);
    const submitted = dialog.returnValue === "submit" ? reason.value.trim() : null;
    if (submitted === null) clearCancellationDraft();
    reason.value = "";
    resolve(submitted);
  }, { once: true }));
}

async function changeAppointmentStatus(row, status, initialReason = "") {
  const oldStatus = row.status;
  const oldReason = row.cancellation_reason ?? "";
  let emailToOpen = "";
  if (oldStatus === status) return;
  if (status === "cancelled") {
    const owner = activeUser?.id;
    if (!owner || pendingCancellations.has(row.id)) return;
    pendingCancellations.add(row.id);
    try {
      const saved = initialReason ? null : await readCancellationDraft(owner);
      if (activeUser?.id !== owner) return;
      const reason = await requestCancellationReason(row, initialReason || (saved?.id === row.id ? saved.reason : ""));
      if (reason === null || activeUser?.id !== owner) return;
      if (!reason) { appointmentNotice("Indica el motivo de cancelación.", "error"); return; }
      const { error } = await supabase.rpc("cc_cancel_appointment", { p_appointment_id: row.id, p_reason: reason });
      if (activeUser?.id !== owner) return;
      if (error) { appointmentNotice("No se pudo registrar la cancelación.", "error"); return; }
      clearCancellationDraft();
      row.status = "cancelled";
      row.cancellation_reason = reason;
      emailToOpen = buildCancellationEmail(row, reason);
    } catch {
      if (activeUser?.id === owner) appointmentNotice("No se pudo comprobar la cancelación. Actualiza la agenda antes de reintentar.", "error");
      return;
    } finally {
      pendingCancellations.delete(row.id);
    }
  } else {
    const { error } = await supabase.rpc("cc_set_appointment_status", { p_appointment_id: row.id, p_new_status: status });
    if (error) { appointmentNotice("No se pudo cambiar el estado.", "error"); return; }
  }
  void usage.log("appointment_status", { outcome: status });
  appointmentNotice(`Cita actualizada: ${humanStatus(status)}.`, "success");
  await loadOwnAppointments(appointmentDate);
  showUndoToast(`Marcada como ${humanStatus(status).toLowerCase()}`, async () => {
    const restoreStatus = oldStatus;
    if (restoreStatus !== "cancelled") {
      const { error } = await supabase.rpc("cc_set_appointment_status", { p_appointment_id: row.id, p_new_status: restoreStatus });
      if (error) throw error;
    } else {
      const { error } = await supabase.rpc("cc_cancel_appointment", { p_appointment_id: row.id, p_reason: oldReason || "Motivo previamente registrado" });
      if (error) throw error;
    }
    const { error: privateError } = await supabase.rpc("cc_save_appointment_private", {
      p_appointment_id: row.id, p_phone: row.phone ?? "", p_full_address: row.full_address ?? "",
      p_postal_code: row.postal_code ?? "", p_private_note: row.private_note ?? "",
      p_cancellation_reason: oldReason,
    });
    if (privateError) throw privateError;
    await loadOwnAppointments(appointmentDate);
    appointmentNotice("Se deshizo el cambio de estado.", "success");
  });
  if (emailToOpen) window.location.href = emailToOpen;
}

function showUndoToast(message, undo) {
  document.getElementById("agendaUndoToast")?.remove();
  const toast = document.createElement("div"); toast.id = "agendaUndoToast"; toast.className = "undo-toast";
  const label = document.createElement("span"); label.textContent = message;
  const button = document.createElement("button"); button.className = "button secondary"; button.type = "button"; button.textContent = "DESHACER";
  button.addEventListener("click", async () => {
    button.disabled = true;
    try { await undo(); toast.remove(); }
    catch { appointmentNotice("No se pudo deshacer el cambio; actualiza la agenda para comprobar su estado.", "error"); }
  });
  toast.append(label, button); document.body.append(toast);
  clearTimeout(undoTimer); undoTimer = setTimeout(() => toast.remove(), 6000);
}

function buildCancellationEmail(row, reason) {
  const template = appointmentPreferences.cancellation_template || DEFAULT_CANCELLATION_TEMPLATE;
  const subject = fillAppointmentTemplate(appointmentPreferences.cancellation_email_subject || "Cliente cancela - Prospecto {MTO}", row, activeProfile?.display_name, reason);
  const body = fillAppointmentTemplate(template, row, activeProfile?.display_name, reason);
  return buildCancellationMailto({
    to: appointmentPreferences.cancellation_email_to,
    cc: appointmentPreferences.cancellation_email_cc,
    subject,
    body,
  });
}

async function removeAppointment(row) {
  if (!window.confirm("¿Eliminar esta cita de tu agenda?")) return;
  const { error } = await supabase.rpc("cc_delete_appointment", { p_appointment_id: row.id });
  if (error) appointmentNotice("No se pudo eliminar la cita.", "error");
  else { appointmentNotice("Cita eliminada.", "success"); await loadOwnAppointments(appointmentDate); }
}

async function makeStableSourceKey(row, occurrence = 0) {
  const identity = row.prospect_ref
    ? `prospect:${String(row.prospect_ref).trim().toUpperCase()}`
    : `fallback:${appointmentDate}:${row.time}:${row.population.toLocaleLowerCase("es-ES")}:${row.type.toLocaleLowerCase("es-ES")}:${occurrence}`;
  const bytes = new TextEncoder().encode(`${activeUser.id}:${identity}`);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  let hex = [...digest.slice(0, 16)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  hex = `${hex.slice(0, 12)}5${hex.slice(13, 16)}${(parseInt(hex[16], 16) & 3 | 8).toString(16)}${hex.slice(17)}`;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function matchesAppointment(existing, parsed) {
  if (parsed.prospect_ref && existing.prospect_ref) return parsed.prospect_ref === existing.prospect_ref;
  if (parsed.prospect_ref || existing.prospect_ref) return false;
  const samePrivateIdentity = parsed.phone && parsed.full_address
    && existing.phone === parsed.phone && existing.full_address === parsed.full_address
    && (existing.installation_type ?? "") === parsed.type;
  return samePrivateIdentity || (existing.work_date === appointmentDate
    && existing.scheduled_time === parsed.time && existing.population === parsed.population
    && (existing.installation_type ?? "") === parsed.type
    && (existing.phone ?? "") === parsed.phone && (existing.full_address ?? "") === parsed.full_address);
}

const oracleImportErrors = new Map([
  ["not authorized", "El servidor no autorizó la importación para esta cuenta o equipo."],
  ["appointment team ownership conflict", "Una instalación ya pertenece a otro equipo."],
  ["invalid import size", "La agenda está vacía o supera el tamaño admitido."],
  ["invalid import", "El servidor rechazó los datos o la fecha de la importación."],
  ["invalid installation import", "El servidor rechazó el tipo o el formato de una instalación."],
  ["invalid import date or time format", "Una actividad contiene una fecha u hora inválida."],
  ["invalid private field size", "Un dato de una instalación supera el tamaño admitido."],
  ["duplicate source_key in import", "La agenda contiene dos registros con la misma identidad."],
  ["duplicate prospect_ref in import", "La agenda contiene referencias de prospecto duplicadas."],
  ["invalid ignored intervention", "El servidor rechazó el formato de una actividad no confirmable."],
  ["expired appointment", "La fecha o una referencia anterior quedó fuera del periodo de retención."],
  ["source key reuse", "Una instalación entra en conflicto con una referencia anterior."],
]);

function oracleImportFailure(operation, response) {
  const error = response.error;
  const fields = [];
  if (Number.isInteger(response.status) && response.status >= 100 && response.status <= 599) {
    fields.push(`HTTP ${response.status}`);
  }
  if (typeof error?.code === "string" && /^(?:[0-9][0-9A-Z]{4}|PGRST[0-9]{3})$/.test(error.code)) {
    fields.push(error.code);
  }
  // Only predefined messages are displayable. Server details and hints may contain row values.
  const reason = oracleImportErrors.get(error?.message) ?? "No se pudo guardar la agenda.";
  const context = fields.length ? ` (${fields.join(" · ")})` : "";
  setVisible("manualImport", true);
  appointmentNotice(`${operation}${context}: ${reason} El texto se conserva para reintentar.`, "error");
}

let oracleImportInProgress = false;

async function processOracleText() {
  if (oracleImportInProgress) return;
  oracleImportInProgress = true;
  try {
    await saveOracleText();
  } catch {
    oracleImportFailure("Importar agenda", {});
  } finally {
    oracleImportInProgress = false;
  }
}

async function saveOracleText() {
  const text = $("oracleText").value;
  if (!text.trim()) { appointmentNotice("Pega primero el texto de Oracle.", "error"); return; }
  if (!selectedAppointmentTeam || !appointmentTeams.some((team) => team.id === selectedAppointmentTeam)) {
    appointmentNotice("No hay un equipo autorizado para esta importación.", "error"); return;
  }
  const parsed = parseOracleInstallations(text, appointmentPreferences.installation_keywords);
  if (parsed.installations.length + parsed.ignored.length === 0) {
    appointmentNotice("No se detectaron actividades. Revisa el texto de Oracle antes de importar.", "error");
    return;
  }
  await saveParsedAgenda(parsed, () => { if ($("oracleText").value === text) $("oracleText").value = ""; });
  // CONFIRMAR_CITAS-054: tras «TOA · Texto» se cierra el cuadro y se lleva la pantalla a la agenda importada.
  if (toaImportAllowed() && $("oracleText").value === "") { setVisible("manualImport", false); showImportedAgenda(); }
}

// Guarda lo leído (de Oracle o del script de TOA) por el mismo camino: misma función atómica de agenda y mismas reglas.
async function saveParsedAgenda(parsed, afterSaved) {
  const date = appointmentDate;
  const team = selectedAppointmentTeam;
  const actor = activeUser?.id;
  if (!actor) { oracleImportFailure("Importar agenda", {}); return; }
  const changesBySource = new Map(importChangesBySource);
  const occurrences = new Map();
  const usedSources = new Set();
  const rows = [];
  for (const item of parsed.installations) {
    const old = appointmentIdentityIndex.find((candidate) => !usedSources.has(candidate.source_key) && matchesAppointment(candidate, item));
    if (old) usedSources.add(old.source_key);
    const base = item.prospect_ref ? `p:${item.prospect_ref}` : `n:${date}|${item.time}|${item.population}|${item.type}`;
    const occurrence = occurrences.get(base) ?? 0;
    occurrences.set(base, occurrence + 1);
    const sourceKey = old?.source_key ?? await stableSourceKey(actor, date, item, occurrence);
    const changes = compareImportedAppointment(old, item);
    if (changes.length) changesBySource.set(sourceKey, changes);
    else changesBySource.delete(sourceKey);
    rows.push({
      source_key: sourceKey, work_date: date, scheduled_time: item.time,
      population: item.population || "Población pendiente", prospect_ref: item.prospect_ref,
      kind: "installation", type: item.type, phone: item.phone,
      ...(item.end_time && { end_time: item.end_time }),
      full_address: item.full_address, postal_code: item.postal_code,
    });
  }
  for (const old of appointmentIdentityIndex.filter((candidate) => candidate.work_date === date && !usedSources.has(candidate.source_key))) {
    changesBySource.set(old.source_key, ["Una cita ya no aparece en Oracle"]);
  }
  const duplicateProspects = rows.filter((row, index) => row.prospect_ref && rows.findIndex((other) => other.prospect_ref === row.prospect_ref) !== index);
  if (duplicateProspects.length) { appointmentNotice("Oracle contiene referencias de prospecto duplicadas; revisa el texto antes de importar.", "error"); return; }
  if (activeUser?.id !== actor) return;
  const result = await supabase.rpc("cc_import_oracle_agenda", {
    p_team_id: team, p_work_date: date, p_installations: rows, p_ignored: parsed.ignored,
  });
  // CONFIRMAR_CITAS-035: tras guardar la importación, Mis rutas calcula sola (hoy o mañana y solo el propio
  // técnico). No se espera ni puede estropear la importación.
  if (!result.error && activeUser?.id === actor) void myRoutes.imported(date);
  if (activeUser?.id !== actor || appointmentDate !== date) return;
  if (result.error) { oracleImportFailure("Importar agenda", result); return; }
  importChangesBySource.clear();
  for (const [key, changes] of changesBySource) importChangesBySource.set(key, changes);
  void usage.log("toa_import", { quantity: rows.length + parsed.ignored.length });
  afterSaved();
  if (await loadOwnAppointments(date) && activeUser?.id === actor && appointmentDate === date) {
    appointmentNotice(`Importación guardada: ${Number(result.data) || 0} instalaciones y ${parsed.ignored.length} actividades no confirmables.`, "success");
  }
}

// CONFIRMAR_CITAS-049/054: «TOA · Texto» (el importador de Oracle de siempre) y «TOA · Script» (JSON del script de TOA),
// solo para los códigos de la lista de toa-import.mjs. El resto de usuarios sigue viendo «Importar desde Oracle».
// Desde el 054 se importa DIRECTAMENTE (sin resumen ni «Importar») y, en el iPhone, no se lee el portapapeles (iOS
// enseña el globo «Pegar/Buscar» y no devuelve nada): se abre el cuadro grande para «Mantener pulsado → Pegar».
const toaImportAllowed = () => activeProfile?.role === "technician"
  && (toaPasteAllowed(readToaCode(activeUser?.id)) || toaPasteAllowedUser(activeUser?.id));
const isIos = () => /iP(?:hone|ad|od)/.test(navigator.userAgent ?? "")
  || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
let toaScriptRoute = null; // ruta leída SIN fecha, a la espera de que el técnico elija el día
function toaScriptClose() {
  toaScriptRoute = null;
  $("toaScriptText").value = "";
  $("toaScriptSummary").textContent = "";
  $("toaScriptIntro").textContent = toaScriptPasteHelp;
  setVisible("toaScriptDayBox", false);
  setVisible("toaScriptImport", false);
  setVisible("toaScriptLoad", true);
  setVisible("toaScriptBox", false);
}
const toaScriptPasteHelp = "Mantén pulsado en el cuadro y elige «Pegar»: la ruta del script de TOA se importa sola al pegarla.";
function syncToaButtons() {
  const allowed = toaImportAllowed();
  setVisible("importClipboard", !allowed);
  setVisible("importToaText", allowed);
  setVisible("importToaScript", allowed);
  if (!allowed && toaScriptRoute !== null) toaScriptClose();
}
// Lleva la pantalla al principio de la agenda del día importado, con el aviso «Importación guardada» a la vista.
function showImportedAgenda() {
  try { ($("appointmentDateTitle") ?? $("appointmentNotice")).scrollIntoView({ block: "start" }); } catch { /* Sin scroll. */ }
}
// Abre el cuadro grande de pegado del script con el foco puesto (sin tocar el portapapeles) y a la vista.
function toaScriptOpenPaste(message = "") {
  toaScriptRoute = null;
  $("toaScriptIntro").textContent = toaScriptPasteHelp;
  $("toaScriptSummary").textContent = message;
  setVisible("toaScriptDayBox", false);
  setVisible("toaScriptImport", false);
  setVisible("toaScriptLoad", true);
  setVisible("toaScriptBox", true);
  $("toaScriptText").focus();
  try { $("toaScriptBox").scrollIntoView({ block: "center" }); } catch { /* Sin scroll. */ }
}
// Lee la ruta y la importa al momento. Sin fecha en la ruta no se importa a ciegas: el técnico elige el día.
function toaScriptLoad(text) {
  if (!toaImportAllowed()) return false;
  let route;
  try { route = parseToaRoute(text); }
  catch (error) {
    toaScriptOpenPaste(error.message);
    return false;
  }
  if (route.date) { void saveToaScript(route); return true; }
  toaScriptRoute = route;
  $("toaScriptDay").value = appointmentDate;
  $("toaScriptSummary").textContent = `${toaSummary(route)}. La ruta no trae fecha: elige el día y pulsa «Importar en este día».`;
  setVisible("toaScriptDayBox", true);
  setVisible("toaScriptImport", true);
  setVisible("toaScriptLoad", false);
  setVisible("toaScriptBox", true);
  try { $("toaScriptBox").scrollIntoView({ block: "center" }); } catch { /* Sin scroll. */ }
  return true;
}
// «Enviar a EnRuta» del script: la ruta llega en el fragmento (#toa=…), ya borrado de la dirección; se importa al
// momento, solo para un técnico de la lista.
let toaPendingHandled = false;
function offerPendingToa() {
  if (toaPendingHandled || !toaImportAllowed()) return;
  toaPendingHandled = true;
  const text = takePendingToa();
  if (!text) return;
  if (!toaScriptLoad(text)) appointmentNotice("El enlace de TOA no traía una ruta válida.", "error");
}
async function importToaScript() {
  if (!toaImportAllowed()) return;
  let text = "";
  // En iOS no se llama a readText (globo «Pegar/Buscar»): cuadro de pegado directo.
  if (!isIos()) { try { text = await navigator.clipboard.readText(); } catch { text = ""; } }
  if (text.trim()) { toaScriptLoad(text); return; }
  toaScriptOpenPaste();
}
// «TOA · Texto»: en iOS, cuadro de pegado directo (el texto se importa solo al pegarlo); en el resto, como siempre.
function importToaTextBox() {
  if (!toaImportAllowed()) return;
  $("oracleText").value = "";
  $("manualImportIntro").textContent = "Mantén pulsado en el cuadro y elige «Pegar»: la agenda se importa sola al pegar el texto.";
  setVisible("manualImport", true);
  $("oracleText").focus();
  try { $("manualImport").scrollIntoView({ block: "center" }); } catch { /* Sin scroll. */ }
}
async function saveToaScript(route = toaScriptRoute) {
  if (!route || !toaImportAllowed() || oracleImportInProgress) return;
  const date = route.date || $("toaScriptDay").value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { appointmentNotice("Elige el día de la ruta antes de importar.", "error"); return; }
  oracleImportInProgress = true;
  try {
    if (!selectedAppointmentTeam || !appointmentTeams.some((team) => team.id === selectedAppointmentTeam)) {
      appointmentNotice("No hay un equipo autorizado para esta importación.", "error"); return;
    }
    if (date !== appointmentDate) await selectAppointmentDate(date);
    const parsed = agendaFromActivities(route.rows, appointmentPreferences.installation_keywords);
    if (parsed.installations.length + parsed.ignored.length === 0) {
      appointmentNotice("No se detectaron actividades en la ruta de TOA.", "error"); return;
    }
    await saveParsedAgenda(parsed, toaScriptClose);
    showImportedAgenda();
  } catch {
    oracleImportFailure("Importar agenda", {});
  } finally {
    oracleImportInProgress = false;
  }
}

async function loadMasterAppointments() {
  const requestSequence = ++masterAppointmentsRequestSequence;
  const date = masterRouteDate || addLocalDays(todayMadrid(), masterRouteDayOffset);
  masterRouteDate = date;
  renderThreeDaySelector($("masterDateNav"), date, masterRouteDayOffset, (selected, offset) => {
    masterRouteDayOffset = offset;
    masterRouteDate = selected;
    persistMasterNavigation();
    void loadMasterAppointments();
  });
  renderThreeDaySelector($("masterSummaryDateNav"), date, masterRouteDayOffset, (selected, offset) => {
    masterRouteDayOffset = offset;
    masterRouteDate = selected;
    persistMasterNavigation();
    void loadMasterAppointments();
  });
  const technicianId = $("masterTechnicianSelect").value;
  masterSelectedTechnicianId = technicianId || "";
  persistMasterNavigation();
  const { data, error } = await supabase.rpc("cc_master_team_appointments", { p_work_date: date });
  if (requestSequence !== masterAppointmentsRequestSequence) return true;
  const target = $("masterAppointmentList");
  target.replaceChildren();
  if (error || !Array.isArray(data)) {
    masterRouteRows = [];
    $("masterRouteFilters").replaceChildren();
    target.textContent = "No se pudo consultar la supervisión.";
    $("masterSummaryTotals").textContent = "No se pudo cargar el resumen.";
    $("masterSummaryTechnicians").replaceChildren();
    return false;
  }
  renderMasterTeamSummary(data);
  masterRouteRows = data.filter((row) => technicianId && row.technician_id === technicianId);
  renderMasterRouteList();
  return true;
}

function renderMasterRouteList() {
  const technicianId = masterSelectedTechnicianId;
  const target = $("masterAppointmentList");
  target.replaceChildren();
  const empty = (text) => { const box = document.createElement("div"); box.className = "agenda-empty"; box.textContent = text; target.append(box); };
  if (!masterRouteRows.length) {
    $("masterRouteFilters").replaceChildren();
    empty(technicianId ? "Este técnico no tiene citas para esta fecha." : "Selecciona un técnico de tus equipos para consultar su ruta.");
    return;
  }
  renderVisitFilters(document, $("masterRouteFilters"), masterRouteFilter, (value) => { masterRouteFilter = value; renderMasterRouteList(); });
  const shown = filterVisits(masterRouteRows, masterRouteFilter);
  if (!shown.length) { empty("No hay citas con este filtro."); return; }
  for (const row of shown) {
    const item = document.createElement("article"); item.className = "master-appointment-row visit-card";
    const content = document.createElement("div");
    const title = document.createElement("strong"); title.textContent = `${row.scheduled_time} · ${row.population} · ${row.technician}`;
    const meta = document.createElement("span"); meta.textContent = "Fecha: " + formatDateTitle(row.work_date) + " · Prospecto: " + (row.prospect_ref || "—");
    content.append(title, meta);
    appendCancellationReason(content, row.status, row.cancellation_reason, "master-cancellation-reason");
    const side = document.createElement("div");
    side.className = "master-route-indicators";
    side.append(...visitNodes(document, row));
    item.append(content, side); target.append(item);
  }
}

function appendSummaryCounts(target, counts) {
  const card = document.createElement("div");
  card.className = "dashboard-stat total";
  const number = document.createElement("strong"); number.textContent = String(counts.total);
  const caption = document.createElement("span"); caption.textContent = "Instalaciones";
  card.append(number, caption); target.append(card);
  renderVisitCounters(document, target, counts);
}

function renderMasterTeamSummary(rows) {
  const summary = masterTeamSummary(rows);
  const totals = $("masterSummaryTotals");
  totals.replaceChildren();
  appendSummaryCounts(totals, summary.total);
  const byTechnician = new Map(summary.technicians.map((item) => [item.technicianId, item]));
  const target = $("masterSummaryTechnicians");
  target.replaceChildren();
  for (const [technicianId, name] of masterTeamTechnicians) {
    const counts = byTechnician.get(technicianId) ?? {
      total: 0, uncontacted: 0, contacted: 0, confirmed: 0, cancelled: 0,
    };
    const card = document.createElement("article"); card.className = "dashboard-technician";
    const heading = document.createElement("h4"); heading.textContent = name;
    const stats = document.createElement("div"); stats.className = "dashboard-summary";
    appendSummaryCounts(stats, counts);
    const open = document.createElement("button");
    open.type = "button"; open.className = "button secondary"; open.textContent = "Abrir ruta";
    open.addEventListener("click", () => {
      $("masterTechnicianSelect").value = technicianId;
      masterSelectedTechnicianId = technicianId;
      setMasterView("routes");
      void loadMasterAppointments();
    });
    // CONFIRMAR_CITAS-048: el jefe de equipo ve las horas de Mis rutas de los técnicos de su equipo (solo lectura).
    const routes = document.createElement("button");
    routes.type = "button"; routes.className = "button secondary"; routes.textContent = "Ver Mis rutas";
    routes.addEventListener("click", () => staffRoutesUI.open({ user_id: technicianId, display_name: name }));
    card.append(heading, stats, open, routes); target.append(card);
  }
  if (!target.childElementCount) target.textContent = "No hay técnicos activos en tus equipos.";
}

async function saveAppointmentPreferences(event) {
  event.preventDefault();
  const recipientStatus = $("cancelEmailStatus");
  recipientStatus.textContent = "";
  const to = cancellationRecipients.to.read();
  const cc = cancellationRecipients.cc.read();
  if (!to.valid || !cc.valid) {
    const group = to.valid ? "CC" : "Para";
    recipientStatus.textContent = `Revisa los correos del grupo ${group}. Comprueba su formato y el límite total de caracteres.`;
    return;
  }
  const keywords = $("installationKeywords").value.split(/\r?\n/).map((item) => item.trim().toLocaleLowerCase("es-ES")).filter(Boolean);
  const { error } = await supabase.rpc("cc_save_my_appointment_preferences", {
    p_installation_keywords: keywords,
    p_installation_template: $("installationTemplate").value,
    p_maintenance_template: $("maintenanceTemplate").value,
    p_cancellation_template: $("cancellationTemplate").value,
    p_email_to: to.value,
    p_email_cc: cc.value,
    p_email_subject: $("cancelEmailSubject").value.trim(),
  });
  if (error) { appointmentNotice("No se pudieron guardar los ajustes.", "error"); return; }
  await loadAppointmentPreferences();
  appointmentNotice("Ajustes personales guardados.", "success");
}

function restoreV1Defaults() {
  if (!window.confirm("Se restaurarán la plantilla de instalación, la de mantenimiento y la de cancelación, además de los destinatarios y el asunto. ¿Continuar?")) return;
  $("installationTemplate").value = DEFAULT_INSTALLATION_TEMPLATE;
  $("maintenanceTemplate").value = DEFAULT_MAINTENANCE_TEMPLATE;
  $("cancellationTemplate").value = DEFAULT_CANCELLATION_TEMPLATE;
  cancellationRecipients.to.setValue(DEFAULT_CANCEL_TO);
  cancellationRecipients.cc.setValue(DEFAULT_CANCEL_CC);
  $("cancelEmailSubject").value = "Cliente cancela - Prospecto {MTO}";
  $("appointmentPreferences").requestSubmit();
}

async function deleteAppointmentDay() {
  if (!window.confirm(`¿Borrar todo el historial de ${formatDateTitle(appointmentDate)}? Se eliminarán citas, estados, contactos, teléfonos, direcciones, notas y motivos de cancelación de ese día.`)) return;
  const { data, error } = await supabase.rpc("cc_delete_my_appointment_day", { p_work_date: appointmentDate });
  if (error) { appointmentNotice("No se pudo borrar la agenda de ese día.", "error"); return; }
  importChangesBySource.clear();
  appointmentNotice(`Se eliminaron ${Number(data) || 0} citas de tu agenda.`, "success");
  await loadOwnAppointments(appointmentDate);
}

async function savePresentationName(event) {
  event.preventDefault();
  const presentationName = $("presentationName").value.trim();
  if (!presentationName || presentationName.length > 120) {
    appointmentNotice("Escribe un nombre de presentación de 1 a 120 caracteres.", "error");
    return;
  }
  const { error } = await supabase.rpc("cc_set_my_presentation_name", { p_presentation_name: presentationName });
  if (error) { appointmentNotice("No se pudo guardar el nombre para los mensajes.", "error"); return; }
  activeProfile.presentation_name = presentationName;
  $("presentationName").value = presentationName;
  appointmentNotice("Nombre para los mensajes actualizado.", "success");
}

async function invokeAdmin(body) {
  const { data, error } = await supabase.functions.invoke("admin-management", { body });
  if (error || data?.error) throw new Error("admin operation failed");
  return data;
}

async function resetAccountPassword(userId, displayName) {
  const { data, error } = await supabase.functions.invoke("reset-account-password", {
    body: { target_id: userId },
  });
  if (error || data?.error || !data?.temporary_password) throw new Error("reset failed");
  const password = data.temporary_password;
  data.temporary_password = "";
  window.alert(`Contraseña inicial para ${displayName}: ${password}\n\nSe ha restablecido a la matrícula normalizada. Entrégala personalmente. La persona deberá cambiarla antes de acceder a sus citas.`);
}

async function loadAdminPanel() {
  const [teamsResult, accountsResult, settingsResult] = await Promise.all([
    supabase.rpc("cc_admin_team_list"),
    supabase.rpc("cc_admin_user_directory"),
    supabase.rpc("cc_admin_global_settings"),
  ]);
  if (teamsResult.error || accountsResult.error || settingsResult.error) {
    notify("No se pudo cargar la información administrativa.", "error");
    return false;
  }
  teamsForActor = Array.isArray(teamsResult.data) ? teamsResult.data : [];
  adminAccounts = Array.isArray(accountsResult.data) ? accountsResult.data : [];
  adminRoutesUI.setDirectory(teamsForActor, adminAccounts);
  if (adminHomeTeamId && !teamsForActor.some((team) => team.id === adminHomeTeamId)) adminHomeTeamId = "";
  $("adminAccountName").textContent = `${activeProfile?.display_name ?? "Administrador"} · Administrador`;
  $("adminBuild").textContent = APP_BUILD;
  const choices = $("teamChoices");
  choices.replaceChildren();
  const legend = document.createElement("legend");
  legend.textContent = "Equipos";
  choices.append(legend);
  const choiceList = document.createElement("div");
  choiceList.className = "team-choices";
  for (const team of teamsForActor.filter((item) => item.active)) addTeamOption(choiceList, team);
  if (!choiceList.childElementCount) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "Crea primero un equipo.";
    choiceList.append(empty);
  }
  choices.append(choiceList);
  if (settingsResult.data?.retention_days != null) {
    $("retentionDays").value = String(settingsResult.data.retention_days);
  }
  renderAdminHomeCards();
  renderAdminAccounts();
  void loadAdminRecent();
  void loadAdminLastEntries();
  refreshAdminHome();
  return true;
}

/** Acciones del equipo elegido (las de la antigua lista «Equipos»). */
function adminTeamActions(team) {
  const active = team.active === true;
  return [
    {
      label: "Editar nombre",
      run: async () => {
        const name = window.prompt("Nombre del equipo", team.name);
        if (name === null || !name.trim() || name.trim() === team.name) return;
        try {
          await invokeAdmin({ action: "rename_team", team_id: team.id, name: name.trim() });
          notify("Nombre del equipo actualizado.", "success");
          await loadAdminPanel();
        } catch { notify("No se pudo cambiar el nombre del equipo.", "error"); }
      },
    },
    {
      label: active ? "Desactivar equipo" : "Activar equipo",
      run: () => invokeAdmin({ action: "set_team_status", team_id: team.id, active: !active })
        .then(loadAdminPanel).catch(() => notify("No se pudo cambiar el estado del equipo.", "error")),
    },
  ];
}

function renderAdminAccounts() {
  const target = $("adminAccounts");
  target.replaceChildren();
  const host = $("adminTeamMenuHost");
  host.replaceChildren(buildTeamMenu(document, {
    teams: teamsForActor, selectedId: adminHomeTeamId,
    onSelect: (id) => { adminHomeTeamId = id; renderAdminAccounts(); },
    onCreate: () => $("adminTeamDialog").showModal(),
    teamActions: adminTeamActions,
  }));
  const accounts = filterHomeAccounts(adminAccounts, { text: $("adminAccountSearch").value, teamId: adminHomeTeamId });
  for (const profile of accounts) {
    const memberships = Array.isArray(profile.teams) ? profile.teams : [];
    const names = memberships.map((membership) => `${membership.team_name}${membership.membership_status === "active" ? "" : " (desactivado)"}`);
    const actions = [];
    if (profile.role === "technician" && !profile.employee_id_display) {
      actions.push({
        label: "Regularizar matrícula",
        run: async () => {
          const employeeId = window.prompt(`Introduce la matrícula oficial de ${profile.display_name}. No se puede recuperar desde su hash.`);
          if (employeeId === null || !employeeId.trim()) return;
          try {
            await invokeAdmin({ action: "regularize_technician_identifier", target_id: profile.user_id, employee_id: employeeId });
            notify("Matrícula regularizada.", "success");
            await loadAdminPanel();
          } catch { notify("No se pudo regularizar la matrícula. Comprueba que coincide con la cuenta.", "error"); }
        },
      });
    }
    if (profile.role !== "admin") {
      const isDisabled = profile.status === "disabled";
      const canReactivate = isDisabled && !profile.must_change_password && Boolean(profile.activation_verified_at);
      if (!isDisabled || canReactivate) {
        actions.push({
          label: canReactivate ? "Reactivar cuenta" : "Desactivar cuenta",
          run: () => setAdminAccountStatus(profile.user_id, isDisabled ? "active" : "disabled"),
        });
      }
      if (!isDisabled && ["master", "technician"].includes(profile.role)) {
        actions.push({
          label: "Restablecer contraseña",
          run: () => resetAccountPassword(profile.user_id, profile.display_name)
            .then(() => loadAdminPanel())
            .catch(() => notify("No se pudo restablecer la contraseña.", "error")),
        });
      }
    }
    if (profile.role === "master" && profile.status === "active" && !profile.must_change_password) {
      for (const team of teamsForActor.filter((item) => item.active)) {
        const member = memberships.find((item) => item.team_id === team.id);
        const enabled = member?.membership_status === "active";
        actions.push({
          label: `${enabled ? "Quitar" : "Asignar"}: ${team.name}`,
          run: () => invokeAdmin({ action: "set_master_team", master_id: profile.user_id, team_id: team.id, active: !enabled })
            .then(loadAdminPanel).catch(() => notify("No se pudo cambiar la asignación del Master.", "error")),
        });
      }
    }
    // CONFIRMAR_CITAS-046: solo el Administrador ve y edita las direcciones de un técnico (esta lista es solo suya).
    if (profile.role === "technician" && activeProfile?.role === "admin") {
      actions.push({ label: "Direcciones", run: () => adminLocationsUI.open(profile) });
    }
    if (profile.role === "technician" && profile.status !== "disabled") {
      for (const team of teamsForActor.filter((item) => item.active)) {
        const membership = memberships.find((item) => item.team_id === team.id);
        const enabled = membership?.membership_status === "active";
        actions.push({
          label: membership ? `${enabled ? "Quitar" : "Asignar"}: ${team.name}` : `Asignar: ${team.name}`,
          run: () => setAdminTechnicianTeam(team.id, profile.user_id, !enabled),
        });
      }
    }
    if (profile.role === "technician" || profile.role === "master") {
      actions.push({ label: "Ver actividad", run: () => openAdminActivity({ userId: profile.user_id }) });
    }
    // «Ver Mis rutas» ya no está en el menú: es el botón «Ver ruta» de la fila (solo técnicos, solo el Administrador).
    const canView = profile.role === "technician" && activeProfile?.role === "admin";
    const routeState = profile.role === "technician" && profile.status === "active"
      ? (adminHomeRoutes ? adminHomeRoutes.get(profile.user_id) ?? "error" : "loading") : null;
    target.append(buildAccountRow(document, {
      profile, teamNames: names, route: routeState, actions,
      lastEntry: adminLastEntries && (profile.role === "technician" || profile.role === "master") && profile.status === "active"
        ? lastEntryText(adminLastEntries.get(profile.user_id) ?? null, new Date()) : "",
      onViewRoute: canView ? () => staffRoutesUI.open(profile) : null,
    }));
  }
  if (!accounts.length) {
    const empty = document.createElement("p");
    empty.className = "admin-empty admin-empty-list";
    empty.textContent = adminAccounts.some((item) => item.role !== "admin")
      ? "No hay cuentas que coincidan con la búsqueda." : "Aún no hay cuentas de equipo.";
    target.append(empty);
  }
}

// CONFIRMAR_CITAS-062: actividad de técnicos y Masters (y la de gestión de siempre) con filtros; «Última entrada» de cada persona.
let adminLastEntries = null;
async function loadAdminLastEntries() {
  if (activeProfile?.role !== "admin") return;
  try {
    const { data, error } = await supabase.rpc("cc_usage_last_entries");
    if (error || !Array.isArray(data)) return;
    adminLastEntries = new Map(data.map((item) => [item.user_id, item.last_entry_at]));
    renderAdminAccounts();
  } catch { /* sin datos: la lista sigue sin «Última entrada» */ }
}
async function loadAdminRecent() {
  const target = $("adminRecent");
  const { data, error } = await supabase.rpc("cc_usage_activity", { p_limit: 5, p_offset: 0 });
  if (activeProfile?.role !== "admin") return;
  if (error || !data || !Array.isArray(data.items)) {
    const note = document.createElement("p"); note.className = "admin-empty"; note.textContent = "No se pudo cargar la actividad.";
    target.replaceChildren(note);
    return;
  }
  renderRecent(document, target, activityEntries(data.items, 5));
}
function fillActivityPeople() {
  const select = $("adminActivityUser");
  const keep = select.value;
  select.replaceChildren(new Option("Todas", ""), ...adminAccounts.filter((item) => item.role === "technician" || item.role === "master")
    .sort((a, b) => String(a.display_name).localeCompare(String(b.display_name), "es")).map((item) => new Option(item.display_name, item.user_id)));
  if (adminAccounts.some((item) => item.user_id === keep)) select.value = keep;
}
function openAdminActivity({ userId = "" } = {}) {
  fillActivityPeople();
  for (const id of ["adminActivityUser", "adminActivityRole", "adminActivityKind", "adminActivityDay"]) $(id).value = "";
  if (userId) $("adminActivityUser").value = userId;
  adminActivityOffset = 0;
  $("adminActivityDialog").showModal();
  void loadAdminActivity();
}
async function loadAdminActivity() {
  const target = $("adminActivity");
  target.textContent = "Cargando actividad…";
  const { data, error } = await supabase.rpc("cc_usage_activity", {
    p_limit: ADMIN_ACTIVITY_PAGE_SIZE, p_offset: adminActivityOffset,
    p_user_id: $("adminActivityUser").value || null, p_role: $("adminActivityRole").value || null,
    p_kind: $("adminActivityKind").value || null, p_day: $("adminActivityDay").value || null,
  });
  if (activeProfile?.role !== "admin") return;
  target.replaceChildren();
  if (error || !data || !Array.isArray(data.items)) {
    target.textContent = "No se pudo cargar la actividad.";
    $("adminActivityPage").textContent = "";
    $("adminActivityPrevious").disabled = true;
    $("adminActivityNext").disabled = true;
    return;
  }
  const total = Math.max(0, Number(data.total) || 0);
  for (const entry of activityEntries(data.items, ADMIN_ACTIVITY_PAGE_SIZE)) {
    const card = document.createElement("article"); card.className = "dashboard-activity";
    const heading = document.createElement("strong"); heading.textContent = entry.title;
    const detail = document.createElement("span"); detail.textContent = entry.detail;
    card.append(heading, detail); target.append(card);
  }
  if (!target.childElementCount) target.textContent = "No hay actividad con esos filtros.";
  $("adminActivityPage").textContent = total
    ? `${adminActivityOffset + 1}–${Math.min(adminActivityOffset + data.items.length, total)} de ${total}`
    : "0 registros";
  $("adminActivityPrevious").disabled = adminActivityOffset === 0;
  $("adminActivityNext").disabled = adminActivityOffset + data.items.length >= total;
}

async function setAdminAccountStatus(userId, status) {
  try {
    await invokeAdmin({ action: "set_account_status", target_id: userId, status });
    notify("Estado de la cuenta actualizado.", "success");
    await loadAdminPanel();
  } catch {
    notify("No se pudo cambiar el estado de la cuenta.", "error");
  }
}

async function setAdminTechnicianTeam(teamId, technicianId, active) {
  const { error } = await supabase.rpc("cc_manage_technician_membership", {
    p_team_id: teamId, p_technician_id: technicianId, p_active: active,
  });
  if (error) notify("No se pudo cambiar la asignación del técnico.", "error");
  else {
    notify("Asignación del técnico actualizada.", "success");
    await loadAdminPanel();
  }
}

async function loadMasterPanel() {
  const [teamsResult, accountsResult] = await Promise.all([
    supabase.rpc("cc_master_team_list"),
    supabase.rpc("cc_master_team_accounts"),
  ]);
  if (teamsResult.error || accountsResult.error) {
    notify("No se pudo cargar la información de tu equipo.", "error");
    return false;
  }
  teamsForActor = Array.isArray(teamsResult.data) ? teamsResult.data : [];
  const chips = $("masterTeams");
  chips.replaceChildren();
  for (const team of teamsForActor) {
    const chip = document.createElement("span");
    chip.className = "team-chip";
    chip.textContent = team.name;
    chips.append(chip);
  }
  const select = $("masterTeamSelect");
  select.replaceChildren();
  for (const team of teamsForActor) {
    const option = document.createElement("option");
    option.value = team.id;
    option.textContent = team.name;
    select.append(option);
  }
  const routeSelect = $("masterTechnicianSelect");
  const previousTechnician = routeSelect.value || masterSelectedTechnicianId;
  routeSelect.replaceChildren();
  const technicianProfiles = new Map();
  for (const profile of (Array.isArray(accountsResult.data) ? accountsResult.data : [])) {
    if (profile.account_status !== "active" || profile.membership_status !== "active" || profile.must_change_password) continue;
    if (!technicianProfiles.has(profile.technician_id)) technicianProfiles.set(profile.technician_id, profile.display_name);
  }
  masterTeamTechnicians = new Map([...technicianProfiles].sort((a, b) => a[1].localeCompare(b[1], "es")));
  const placeholder = document.createElement("option"); placeholder.value = ""; placeholder.textContent = "Selecciona un técnico"; placeholder.disabled = true;
  routeSelect.append(placeholder);
  for (const [technicianId, name] of [...technicianProfiles].sort((a, b) => a[1].localeCompare(b[1], "es"))) {
    const option = document.createElement("option"); option.value = technicianId; option.textContent = name;
    routeSelect.append(option);
  }
  if ([...routeSelect.options].some((option) => option.value === previousTechnician && previousTechnician)) {
    routeSelect.value = previousTechnician;
    masterSelectedTechnicianId = previousTechnician;
  } else {
    routeSelect.value = "";
    masterSelectedTechnicianId = "";
  }
  const accountTarget = $("masterAccounts");
  accountTarget.replaceChildren();
  const teamNames = new Map(teamsForActor.map((team) => [team.id, team.name]));
  for (const profile of (Array.isArray(accountsResult.data) ? accountsResult.data : [])) {
    const teamName = teamNames.get(profile.team_id) ?? "Equipo";
    const actions = [];
    const membershipActive = profile.membership_status === "active";
    const accountDisabled = profile.account_status === "disabled";
    const effectiveStatus = accountDisabled
      ? "Cuenta desactivada por Administración"
      : membershipActive
        ? (profile.must_change_password ? "Pendiente de cambio de contraseña" : "Activo")
        : "Desactivado en este equipo";
    if (profile.account_status !== "disabled") {
      actions.push({
        label: membershipActive ? "Desactivar en el equipo" : "Activar en el equipo",
        run: () => setMasterMembership(profile.team_id, profile.technician_id, !membershipActive),
      });
      if (membershipActive && profile.employee_id_display) {
        actions.push({
          label: "Restablecer contraseña",
          run: () => resetAccountPassword(profile.technician_id, profile.display_name)
            .then(() => loadMasterPanel())
            .catch(() => notify("No se pudo restablecer la contraseña.", "error")),
        });
      }
    }
    accountTarget.append(makeMasterTechnicianCard({
      display_name: profile.display_name,
      role: "technician",
      employee_id: profile.employee_id_display,
      account_status: effectiveStatus,
    }, teamName, actions));
  }
  if (!accountTarget.childElementCount) accountTarget.textContent = "No hay técnicos asignados todavía.";
  renderThreeDaySelector($("masterDateNav"), masterRouteDate, masterRouteDayOffset, (date, offset) => {
    masterRouteDate = date; masterRouteDayOffset = offset; void loadMasterAppointments();
  });
  renderThreeDaySelector($("masterSummaryDateNav"), masterRouteDate, masterRouteDayOffset, (date, offset) => {
    masterRouteDate = date; masterRouteDayOffset = offset;
    persistMasterNavigation();
    void loadMasterAppointments();
  });
  return true;
}

async function setMasterMembership(teamId, technicianId, active) {
  const { error } = await supabase.rpc("cc_manage_technician_membership", {
    p_team_id: teamId, p_technician_id: technicianId, p_active: active,
  });
  if (error) notify("No se pudo cambiar el acceso del técnico al equipo.", "error");
  else {
    notify("Acceso del técnico actualizado.", "success");
    await loadMasterPanel();
  }
}

async function createAccount(formData, role, teamIds) {
  const payload = {
    employee_id: formData.employee_id,
    display_name: formData.display_name,
    presentation_name: formData.presentation_name,
    role,
    team_ids: teamIds,
  };
  const { data, error } = await supabase.functions.invoke("provision-account", { body: payload });
  if (error || data?.error) throw new Error("provision failed");
  return data;
}

const myRoutesActor = () => activeProfile?.status === "active" && !activeProfile.must_change_password
  ? { id: activeUser?.id, role: activeProfile.role } : null;

const myRoutesGeoapify = config.myRoutesGeoapifyEnabled === true
  ? { invoke: (...args) => supabase.functions.invoke(...args), getActor: myRoutesActor }
  : null;
// CONFIRMAR_CITAS-048: buscador de direcciones del Administrador (misma función, solo la acción `suggest`).
const adminAddressSuggest = myRoutesGeoapify ? createCloudAddressSuggest(myRoutesGeoapify, { role: "admin" }) : null;
const myRoutes = mountMyRoutes({
  // CONFIRMAR_CITAS-062: solo «se calculó la ruta» (resultado) y «direcciones actualizadas», sin ningún dato de la ruta.
  onUsage: (kind, details) => { void usage.log(kind, details); },
  provider: myRoutesGeoapify ? createCloudRoutes(myRoutesGeoapify) : null,
  // CONFIRMAR_CITAS-022: asistente de direcciones con CartoCiudad (modo `suggest` de la función; sin créditos de Geoapify).
  autocomplete: myRoutesGeoapify ? createCloudAddressSuggest(myRoutesGeoapify) : null,
  panel: $("appointmentsPanel"),
  agenda: $("myRoutesAgenda"),
  getActor: myRoutesActor,
  getDate: () => appointmentDate,
  // CONFIRMAR_CITAS-035: cálculo automático de hoy y mañana, un intento por día y versión de la agenda.
  autoCalculation: true,
  autoStorage: (() => { try { return window.localStorage; } catch { return null; } })(),
  confirmAction: message => window.confirm(message),
  preferencesStore: createRpcRouteLocations({ rpc: (...args) => supabase.rpc(...args), getActor: myRoutesActor }),
  // CONFIRMAR_CITAS-031: cálculo de hoy y mañana guardado por técnico (sin la migración, no hace nada).
  savedDays: createRpcRouteDays({ rpc: (...args) => supabase.rpc(...args), getActor: myRoutesActor }),
  // CONFIRMAR_CITAS-022: el domicilio guardado se usa siempre (ya no hay casilla «Usar mi domicilio»).
  async loadActivities(date) {
    const args = { p_work_date: date };
    const [appointments, ignored] = await Promise.all([
      supabase.rpc("cc_my_appointments", args),
      supabase.rpc("cc_my_ignored_interventions", args),
    ]);
    if (appointments.error || ignored.error || !Array.isArray(appointments.data) || !Array.isArray(ignored.data)) {
      throw new Error("Actividades no disponibles.");
    }
    return { appointments: appointments.data, ignored: ignored.data };
  },
});

function bindEvents() {
  issuesUI.bind(); adminRoutesUI.bind(); adminLocationsUI.bind(); staffRoutesUI.bind(); pushUI.bind();
  $("adminManagementTab").addEventListener("click", () => setAdminView("management"));
  $("adminRoutesTab").addEventListener("click", () => setAdminView("routes"));
  $("loginForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    clearNotice();
    const employeeId = $("employeeId").value;
    const password = $("password").value;
    const attempt = {
      source: "interactive_login", startedAt: performance.now(), edgeRequestMs: null, sessionInstallMs: null,
    };
    activeLoginAttempt = attempt;
    const edgeRequestStartedAt = performance.now();
    const { data, error } = await supabase.functions.invoke("login-by-matricula", {
      body: { login_id: employeeId, password },
    });
    attempt.edgeRequestMs = performance.now() - edgeRequestStartedAt;
    $("password").value = "";
    if (error || data?.error || !data?.session) {
      activeLoginAttempt = null;
      publishLoginDiagnostic(attempt, null, "edge_request_failed");
      notify("No se pudo iniciar sesión. Comprueba los datos o contacta con el administrador.", "error");
      return;
    }
    attempt.sessionInstallStartedAt = performance.now();
    const { error: sessionError } = await supabase.auth.setSession(data.session);
    if (!sessionError) rememberToaCode(data.session?.user?.id, employeeId);
    attempt.sessionInstallMs = performance.now() - attempt.sessionInstallStartedAt;
    delete attempt.sessionInstallStartedAt;
    if (sessionError) {
      activeLoginAttempt = null;
      publishLoginDiagnostic(attempt, null, "session_install_failed");
      notify("No se pudo iniciar sesión. Comprueba los datos o contacta con el administrador.", "error");
    }
  });
  $("activationForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const employeeId = $("activationEmployeeId").value;
    const password = $("activationPassword").value;
    if (password !== $("activationPassword2").value || !passwordOkay(password, employeeId)) {
      notify("Usa una contraseña personal de al menos 6 caracteres, distinta del usuario, y repítela correctamente.", "error");
      return;
    }
    const { data, error } = await supabase.functions.invoke("complete-account-activation", {
      body: { employee_id: employeeId, password },
    });
    $("activationPassword").value = "";
    $("activationPassword2").value = "";
    if (error || data?.error || !data?.activated) {
      notify("La cuenta sigue bloqueada. Comprueba la matrícula y vuelve a completar la activación.", "error");
      return;
    }
    if (data.session) await supabase.auth.setSession(data.session);
    else await supabase.auth.signOut();
    await routeSession();
    notify(data.requiresLogin ? "Contraseña actualizada. Inicia sesión de nuevo." : "Contraseña actualizada.", "success");
  });
  $("changePasswordForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const employeeId = activeProfile?.role === "admin" ? "admin" : $("changeEmployeeId").value;
    const currentPassword = $("currentPassword").value;
    const newPassword = $("newPassword").value;
    if (newPassword !== $("newPassword2").value || !passwordOkay(newPassword, employeeId)) {
      notify("La contraseña nueva debe tener al menos 6 caracteres, ser distinta del usuario y coincidir en ambos campos.", "error");
      return;
    }
    const { data, error: updateError } = await supabase.functions.invoke("account-password", {
      body: {
        mode: "change", login_id: activeProfile?.role === "admin" ? "admin" : employeeId,
        current_password: currentPassword, new_password: newPassword,
      },
    });
    $("currentPassword").value = "";
    $("newPassword").value = "";
    $("newPassword2").value = "";
    if (updateError) notify("No se pudo actualizar la contraseña.", "error");
    else if (data?.session) {
      await supabase.auth.setSession(data.session);
      notify("Contraseña actualizada.", "success");
    } else {
      await supabase.auth.signOut();
      notify("Contraseña actualizada. Inicia sesión de nuevo.", "success");
    }
  });
  $("settingsToggle").addEventListener("click", () => { settingsNavigation.open(); updateToolVisibility(); });
  $("settingsClose").addEventListener("click", () => { settingsNavigation.close(); queueMicrotask(updateToolVisibility); });
  $("reportError").addEventListener("click", () => queueMicrotask(updateToolVisibility));
  // 060: «Reportes» ahora está en la barra del Administrador: al abrir el buzón la barra se oculta como el resto y vuelve al cerrarlo.
  $("adminIssuesTab").addEventListener("click", () => queueMicrotask(updateToolVisibility));
  $("issuesClose").addEventListener("click", () => queueMicrotask(updateToolVisibility));
  $("confirmarToolTab").addEventListener("click", () => { void selectTool("confirmar"); });
  $("wifiToolTab").addEventListener("click", () => { void selectTool("wifi"); });
  $("labelToolTab").addEventListener("click", () => { void selectTool("label"); });
  window.addEventListener("popstate", (event) => {
    queueMicrotask(() => {
      if (toolOverlayOpen()) { updateToolVisibility(); return; }
      if (!activeUser?.id || activeProfile?.status !== "active") return;
      void selectTool(["wifi", "label"].includes(event.state?.ccTool) ? event.state.ccTool : "confirmar", { push: false });
    });
  });
  $("workspaceLoadingRetry").addEventListener("click", () => {
    window.__CC_APP_READY__ = false;
    setVisible("startupStatus", true);
    void routeSession().catch(() => window.__CC_SHOW_INIT_ERROR__?.());
  });
  $("signOut").addEventListener("click", async () => {
    await usage.log("sign_out");
    disposeWifiAccess(activeUser?.id, { clearChoice: true });
    hideWorkspacePanels();
    issuesUI.reset(); adminRoutesUI.reset(); adminLocationsUI.reset(); staffRoutesUI.reset();
    clearRolePanelResults();
    setVisible("startupStatus", true);
    // La baja del aviso necesita la sesión todavía abierta.
    await pushUI.signOut();
    const { error } = await supabase.auth.signOut();
    if (error) await supabase.auth.signOut({ scope: "local" });
    await routeSession();
    if (error) notify("Sesión local cerrada. Comprueba la conexión para confirmar el cierre remoto.", "error");
  });
  $("masterOwnTab").addEventListener("click", () => setMasterView("appointments"));
  $("masterSummaryTab").addEventListener("click", () => {
    setMasterView("summary");
    void loadMasterAppointments();
  });
  $("masterRouteTab").addEventListener("click", () => {
    setMasterView("routes");
    void loadMasterAppointments();
  });
  $("masterTechniciansTab").addEventListener("click", () => setMasterView("technicians"));
  $("masterCreateTab").addEventListener("click", () => setMasterView("create"));
  // CONFIRMAR_CITAS-060: inicio del Administrador (un solo buscador, menús ⋯ y «Equipo ▾», barra superior y cuadros de diálogo).
  $("adminAccountSearch").addEventListener("input", renderAdminAccounts);
  document.addEventListener("click", (event) => {
    for (const menu of document.querySelectorAll(".admin-row-menu[open], .admin-team-menu[open], #adminAccountMenu[open]")) {
      if (!menu.contains(event.target)) menu.open = false;
    }
  });
  $("adminNewAccount").addEventListener("click", () => $("adminAccountDialog").showModal());
  $("adminActivityAll").addEventListener("click", () => openAdminActivity());
  for (const id of ["adminActivityUser", "adminActivityRole", "adminActivityKind", "adminActivityDay"]) {
    $(id).addEventListener("change", () => { adminActivityOffset = 0; void loadAdminActivity(); });
  }
  $("adminActivityClear").addEventListener("click", () => {
    for (const id of ["adminActivityUser", "adminActivityRole", "adminActivityKind", "adminActivityDay"]) $(id).value = "";
    adminActivityOffset = 0;
    void loadAdminActivity();
  });
  for (const [button, dialog] of [["adminTeamDialogClose", "adminTeamDialog"], ["adminAccountDialogClose", "adminAccountDialog"],
    ["adminRetentionClose", "adminRetentionDialog"], ["adminActivityClose", "adminActivityDialog"]]) {
    $(button).addEventListener("click", () => $(dialog).close());
  }
  $("adminRoutesStatus").addEventListener("click", () => {
    const box = $("adminRoutesStatusBox");
    const open = box.classList.contains("hidden");
    box.classList.toggle("hidden", !open);
    $("adminRoutesStatus").setAttribute("aria-expanded", String(open));
    if (open) void refreshAdminPilot();
  });
  $("adminRoutesStatusStart").addEventListener("click", () => { void adminPilotPanel.start().then(() => refreshAdminHome()); });
  $("adminMenuSettings").addEventListener("click", () => { $("adminAccountMenu").open = false; $("settingsToggle").click(); });
  $("adminMenuRetention").addEventListener("click", () => { $("adminAccountMenu").open = false; $("adminRetentionDialog").showModal(); });
  $("adminMenuSignOut").addEventListener("click", () => { $("adminAccountMenu").open = false; $("signOut").click(); });
  // Al cerrar «Ver ruta» (se pudo calcular o reactivar el piloto) el inicio se actualiza solo.
  $("staffRoutesDialog").addEventListener("close", () => refreshAdminHome());
  $("adminActivityPrevious").addEventListener("click", () => {
    adminActivityOffset = Math.max(0, adminActivityOffset - ADMIN_ACTIVITY_PAGE_SIZE);
    void loadAdminActivity();
  });
  $("adminActivityNext").addEventListener("click", () => {
    adminActivityOffset += ADMIN_ACTIVITY_PAGE_SIZE;
    void loadAdminActivity();
  });
  $("appointmentTeam").addEventListener("change", () => { selectedAppointmentTeam = $("appointmentTeam").value; });
  const importFromClipboard = async () => {
    let text;
    try {
      text = await navigator.clipboard.readText();
    } catch {
      setVisible("manualImport", true);
      appointmentNotice("El navegador no permitió leer el portapapeles. Pega el texto manualmente.", "error");
      $("oracleText").focus();
      return;
    }
    if (!text.trim()) {
      setVisible("manualImport", true);
      appointmentNotice("El portapapeles está vacío. Pega el texto de Oracle en el cuadro inferior.", "error");
      $("oracleText").focus();
      return;
    }
    $("oracleText").value = text;
    await processOracleText();
  };
  $("importClipboard").addEventListener("click", importFromClipboard);
  $("importToaText").addEventListener("click", () => { if (isIos()) importToaTextBox(); else void importFromClipboard(); });
  $("importToaScript").addEventListener("click", () => void importToaScript());
  $("toaScriptLoad").addEventListener("click", () => { toaScriptLoad($("toaScriptText").value); });
  $("toaScriptImport").addEventListener("click", () => void saveToaScript());
  // Al pegar (también con «Mantener pulsado → Pegar» del iPhone) la ruta se importa sola, sin otro botón.
  $("toaScriptText").addEventListener("paste", (event) => {
    const text = event.clipboardData?.getData("text") ?? "";
    if (!text.trim() || !toaImportAllowed()) return;
    event.preventDefault();
    $("toaScriptText").value = text;
    toaScriptLoad(text);
  });
  $("oracleText").addEventListener("paste", (event) => {
    const text = event.clipboardData?.getData("text") ?? "";
    if (!text.trim() || !toaImportAllowed()) return;
    event.preventDefault();
    $("oracleText").value = text;
    void processOracleText();
  });
  $("toaScriptCancel").addEventListener("click", toaScriptClose);
  $("processOracle").addEventListener("click", () => void processOracleText());
  $("pasteOracle").addEventListener("click", async () => {
    try { $("oracleText").value = await navigator.clipboard.readText(); }
    catch { appointmentNotice("No se pudo leer el portapapeles. Mantén pulsado en el cuadro y elige Pegar.", "error"); }
  });
  $("appointmentPreferences").addEventListener("submit", saveAppointmentPreferences);
  $("restoreCancellationDefaults").addEventListener("click", restoreV1Defaults);
  $("deleteAgendaDay").addEventListener("click", () => void deleteAppointmentDay());
  $("presentationNameForm").addEventListener("submit", savePresentationName);
  $("editAppointmentForm").addEventListener("submit", saveAppointmentDetails);
  $("cancelEditAppointment").addEventListener("click", () => { $("editAppointmentDialog").close(); activeEditAppointment = null; });
  $("closePreviewDialog").addEventListener("click", () => { $("messagePreviewDialog").close(); previewAppointment = null; });
  $("copyPreviewMessage").addEventListener("click", async () => {
    const message = $("messagePreviewText").value;
    try { await navigator.clipboard.writeText(message); appointmentNotice("Mensaje copiado. WhatsApp no se ha abierto.", "success"); }
    catch { window.prompt("Copia el mensaje completo:", message); }
  });
  $("openPreviewWhatsApp").addEventListener("click", () => {
    if (!previewAppointment) return;
    const row = previewAppointment;
    const message = $("messagePreviewText").value;
    $("messagePreviewDialog").close(); previewAppointment = null;
    void openAppointmentWhatsApp(row, message);
  });
  $("messagePreviewDialog").addEventListener("click", (event) => {
    if (event.target === $("messagePreviewDialog")) $("messagePreviewDialog").close();
  });
  for (const [fullNameId, presentationNameId] of [["newDisplayName", "newPresentationName"], ["masterDisplayName", "masterPresentationName"]]) {
    const fullName = $(fullNameId);
    const presentationName = $(presentationNameId);
    let previousAutomatic = "";
    fullName.addEventListener("input", () => {
      const current = presentationName.value.trim();
      if (!current || current === previousAutomatic) {
        previousAutomatic = derivePresentationName(fullName.value);
        presentationName.value = previousAutomatic;
      }
    });
  }
  $("masterTechnicianSelect").addEventListener("change", () => {
    masterSelectedTechnicianId = $("masterTechnicianSelect").value;
    persistMasterNavigation();
    void loadMasterAppointments();
  });
  $("refreshMasterRoute").addEventListener("click", () => void loadMasterAppointments());
  $("teamForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await invokeAdmin({ action: "create_team", name: $("teamName").value });
      $("teamName").value = "";
      $("adminTeamDialog").close();
      notify("Equipo creado.", "success");
      await loadAdminPanel();
    } catch { notify("No se pudo crear el equipo.", "error"); }
  });
  $("accountForm").addEventListener("submit", async (event) => {
    const form = captureSubmittedForm(event);
    event.preventDefault();
    const formData = {
      display_name: $("newDisplayName").value,
      presentation_name: $("newPresentationName").value,
      employee_id: $("newEmployeeId").value,
    };
    const teamIds = [...document.querySelectorAll('#teamChoices input[name="teamIds"]:checked')].map((input) => input.value);
    const role = $("newRole").value;
    if (teamIds.length < 1 || (role === "technician" && teamIds.length !== 1)) {
      notify(role === "technician"
        ? "Selecciona exactamente un equipo para el técnico."
        : "Selecciona al menos un equipo para el Master.", "error");
      return;
    }
    try {
      const result = await createAccount(formData, role, teamIds);
      form.reset();
      $("adminAccountDialog").close();
      notify(result.message, "success");
      try {
        const refreshed = await loadAdminPanel();
        if (!refreshed) notify("La cuenta se creó, pero no se pudo actualizar el panel. Recarga la página; no repitas el alta.", "error");
      } catch {
        notify("La cuenta se creó, pero no se pudo actualizar el panel. Recarga la página; no repitas el alta.", "error");
      }
    } catch { notify("No se pudo crear la cuenta. Comprueba el rol, la matrícula y los permisos.", "error"); }
  });
  $("masterAccountForm").addEventListener("submit", async (event) => {
    const form = captureSubmittedForm(event);
    event.preventDefault();
    const teamId = $("masterTeamSelect").value;
    if (!teamId) { notify("No tienes un equipo activo para asignar.", "error"); return; }
    try {
      const result = await createAccount({
        display_name: $("masterDisplayName").value,
        presentation_name: $("masterPresentationName").value,
        employee_id: $("masterEmployeeId").value,
      }, "technician", [teamId]);
      form.reset();
      notify(result.message, "success");
      try {
        const refreshed = await loadMasterPanel();
        if (!refreshed) notify("La cuenta se creó, pero no se pudo actualizar el panel. Recarga la página; no repitas el alta.", "error");
      } catch {
        notify("La cuenta se creó, pero no se pudo actualizar el panel. Recarga la página; no repitas el alta.", "error");
      }
    } catch { notify("No se pudo crear la cuenta. Comprueba los datos y los permisos del equipo.", "error"); }
  });
  $("retentionForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await invokeAdmin({ action: "set_retention_days", days: Number($("retentionDays").value) });
      $("adminRetentionDialog").close();
      notify("Retención actualizada.", "success");
    } catch { notify("No se pudo cambiar la retención.", "error"); }
  });
}

function refreshMadridDates() {
  if (document.visibilityState === "hidden" || $("cancelAppointmentDialog").open
      || settingsNavigation.isOpen() || $("myRoutesTab").getAttribute("aria-pressed") === "true") return;
  const today = todayMadrid();
  if (today === previousMadridDate) return;
  previousMadridDate = today;
  appointmentDate = addLocalDays(today, appointmentDayOffset);
  masterRouteDate = addLocalDays(today, masterRouteDayOffset);
  renderAgendaDateNavigation();
  renderThreeDaySelector($("masterDateNav"), masterRouteDate, masterRouteDayOffset, (date, offset) => {
    masterRouteDate = date; masterRouteDayOffset = offset; void loadMasterAppointments();
  });
  renderThreeDaySelector($("masterSummaryDateNav"), masterRouteDate, masterRouteDayOffset, (date, offset) => {
    masterRouteDate = date; masterRouteDayOffset = offset;
    persistMasterNavigation();
    void loadMasterAppointments();
  });
  if (!activeProfile || activeProfile.role === "admin") return;
  if (activeProfile.role === "technician" || $("appointmentsPanel").classList.contains("hidden") === false) {
    importChangesBySource.clear(); ignoredAppointments = [];
    void loadOwnAppointments(appointmentDate);
  }
  if (activeProfile.role === "master" &&
      (!$("masterPanel").classList.contains("hidden") || !$("masterSummaryPanel").classList.contains("hidden"))) void loadMasterAppointments();
}

async function start() {
  hideWorkspacePanels();
  if (!configured) {
    finishStartup();
    setVisible("configWarning", true);
    return;
  }
  if (config.authEnabled !== true) {
    finishStartup();
    setVisible("authDisabled", true);
    return;
  }
  bindEvents();
  createSupabaseClient();
  supabase.auth.onAuthStateChange((event, session) => {
    if (session?.user?.id === activeUser?.id) workspaceSessionExpiry = session?.expires_at ?? null;
    if (event === "SIGNED_IN" && session?.user?.id === initializedWorkspaceUserId) return;
    if (["SIGNED_IN", "SIGNED_OUT", "USER_UPDATED", "PASSWORD_RECOVERY"].includes(event)) {
      if (event === "SIGNED_OUT") {
        void pushUI.dropLocal();
        clearCancellationDraft();
        $("cancelAppointmentDialog").close();
        try { sessionStorage.removeItem(workspaceResumeKey); } catch { /* Storage is optional. */ }
        issuesUI.reset(); adminRoutesUI.reset(); adminLocationsUI.reset(); staffRoutesUI.reset();
        if (activeUser?.id) masterNavigation.clear(activeUser.id);
        activeUser = null;
        activeProfile = null;
        initializedWorkspaceUserId = null;
        initializedWorkspaceRole = null;
        masterSelectedTechnicianId = "";
        selectedMasterView = "appointments";
        appointmentDayOffset = 1;
        masterRouteDayOffset = 1;
      }
      const preserveWorkspace = event !== "SIGNED_OUT"
        && Boolean(activeUser?.id
          && initializedWorkspaceUserId === activeUser.id
          && initializedWorkspaceRole === activeProfile?.role);
      queueMicrotask(() => { void routeSession({ preserveWorkspace }).catch(() => window.__CC_SHOW_INIT_ERROR__?.()); });
    }
  });
  const revalidateVisibleWorkspace = () => {
    if (workspaceRevalidation) return;
    document.body.style.visibility = "hidden";
    window.__CC_APP_READY__ = false;
    workspaceRevalidation = routeSession({ preserveWorkspace: true }).catch(() => {
      $("cancelAppointmentDialog").close();
      hideWorkspacePanels();
      document.body.style.visibility = "";
      window.__CC_SHOW_INIT_ERROR__?.();
    }).finally(() => { workspaceRevalidation = null; });
  };
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) revalidateVisibleWorkspace();
  });
  window.addEventListener("pagehide", () => {
    rememberWorkspaceNavigation();
    // Mask the DOM without losing form fields, dialog or scroll state in the back/forward cache.
    document.body.style.visibility = "hidden";
    window.__CC_APP_READY__ = false;
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      if (activeUser && workspaceSessionExpiry && workspaceSessionExpiry <= Date.now() / 1000) {
        revalidateVisibleWorkspace();
      } else refreshMadridDates();
    }
    else rememberWorkspaceNavigation();
  });
  window.setInterval(refreshMadridDates, 30_000);
  await routeSession();
}

const releaseMatches = setupReleaseUpdate(APP_BUILD, document, window);
(releaseMatches ? start() : Promise.reject(new Error("CC_BUILD_MISMATCH"))).catch(() => {
  if (typeof window.__CC_SHOW_INIT_ERROR__ === "function") window.__CC_SHOW_INIT_ERROR__();
  else {
    setVisible("startupStatus", false);
    setVisible("startupError", true);
    console.error("[Confirmar Citas] Error de inicialización (CC_INIT_FAILED)");
  }
});
