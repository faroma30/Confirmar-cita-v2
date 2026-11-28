// CONFIRMAR_CITAS-041: «Activar avisos en este dispositivo», solo para el Administrador activo.
// La suscripción se da de baja al cerrar sesión y en cuanto entra otra cuenta en el dispositivo.
const ENABLE = "Activar avisos en este dispositivo";
const DISABLE = "Desactivar avisos en este dispositivo";
const SIGN_OUT_WAIT_MS = 4000;

const keyBytes = (text) => {
  const base = String(text).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base + "=".repeat((4 - base.length % 4) % 4)), (c) => c.charCodeAt(0));
};
const sameKey = (buffer, text) => {
  if (!buffer) return true;
  const a = new Uint8Array(buffer);
  const b = keyBytes(text);
  return a.length === b.length && a.every((value, i) => value === b[i]);
};

export function createPushUI({
  $, rpc, getProfile, openInbox, refreshReports,
  window: view = globalThis.window, navigator: agent = globalThis.navigator,
}) {
  let publicKey = null;
  let enabled = false;
  let busy = false;
  let generation = 0;
  const admin = () => {
    const profile = getProfile();
    return Boolean(profile && profile.role === "admin" && profile.status === "active"
      && profile.activation_verified_at && !profile.must_change_password);
  };
  const workers = () => agent?.serviceWorker;
  const supported = () => Boolean(workers() && view.PushManager && view.Notification);
  const scope = () => new URL("./", view.location.href).href;
  const show = (id, visible) => $(id).classList.toggle("hidden", !visible);
  const status = (text) => { $("issuePushStatus").textContent = text; };
  const paint = () => { $("issuePushToggle").textContent = enabled ? DISABLE : ENABLE; };

  // Solo el service worker de esta app: otro del mismo origen no se toca.
  async function ownSubscription() {
    if (!workers()) return null;
    const registration = await workers().getRegistration("./");
    if (!registration || registration.scope !== scope() || !registration.pushManager) return null;
    return registration.pushManager.getSubscription();
  }
  async function register() {
    await workers().register("./push-sw.js", { scope: "./", updateViaCache: "none" });
    return workers().ready;
  }
  const save = async (subscription) => {
    const data = subscription.toJSON();
    const trim = (value) => String(value ?? "").replace(/=+$/, "");
    const { error } = await rpc("cc_push_subscribe", {
      p_endpoint: data.endpoint, p_p256dh: trim(data.keys?.p256dh), p_auth: trim(data.keys?.auth),
    });
    return !error;
  };

  async function dropLocal() {
    generation += 1;
    enabled = false;
    try { await (await ownSubscription())?.unsubscribe(); } catch { /* sin soporte o sin suscripción */ }
  }
  // Antes de cerrar la sesión: baja en el servidor y en el dispositivo. Nunca bloquea el cierre.
  async function signOut() {
    generation += 1;
    enabled = false;
    show("issuePushBox", false);
    let timer = null;
    const work = (async () => {
      const subscription = await ownSubscription();
      if (!subscription) return;
      try { await rpc("cc_push_unsubscribe", { p_endpoint: subscription.endpoint }); }
      finally { await subscription.unsubscribe(); }
    })().catch(() => {});
    await Promise.race([work, new Promise((resolve) => { timer = view.setTimeout(resolve, SIGN_OUT_WAIT_MS); })]);
    view.clearTimeout(timer);
  }

  const openFromNotice = () => {
    if (view.location.hash !== "#buzon" || !admin()) return;
    const url = new URL(view.location.href);
    url.hash = "";
    view.history.replaceState(view.history.state, "", url.href);
    openInbox();
  };

  async function refresh() {
    if (!admin()) {
      show("issuePushBox", false);
      if (getProfile()) await dropLocal();
      return;
    }
    openFromNotice();
    const token = generation;
    try {
      const { data, error } = await rpc("cc_push_public_key", {});
      if (token !== generation || !admin()) return;
      // Sin la parte del servidor no se ofrece nada.
      if (error || typeof data !== "string" || !data) { show("issuePushBox", false); return; }
      publicKey = data;
      show("issuePushBox", true);
      if (!supported()) {
        show("issuePushToggle", false);
        status("Este dispositivo no admite avisos aquí.");
        return;
      }
      show("issuePushToggle", true);
      const registration = await register();
      let subscription = await registration.pushManager.getSubscription();
      if (subscription && !sameKey(subscription.options?.applicationServerKey, publicKey)) {
        await subscription.unsubscribe();
        subscription = null;
      }
      if (token !== generation || !admin()) return;
      enabled = Boolean(subscription) && view.Notification.permission === "granted" && await save(subscription);
      status(enabled ? "Avisos activados en este dispositivo."
        : view.Notification.permission === "denied" ? "Los avisos están bloqueados: permítelos en los ajustes del navegador." : "");
      paint();
    } catch {
      status("No se pudo preparar el aviso en este dispositivo.");
    }
  }

  async function enable() {
    // El permiso se pide lo primero, dentro del toque del usuario (obligatorio en iPhone).
    const permission = await view.Notification.requestPermission();
    if (permission !== "granted") { status("No has dado permiso para los avisos en este dispositivo."); return; }
    const token = generation;
    const registration = await register();
    let subscription = await registration.pushManager.getSubscription();
    if (subscription && !sameKey(subscription.options?.applicationServerKey, publicKey)) {
      await subscription.unsubscribe();
      subscription = null;
    }
    subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
    if (token !== generation || !admin() || !await save(subscription)) {
      await subscription.unsubscribe();
      throw new Error("alta rechazada");
    }
    enabled = true;
    status("Avisos activados en este dispositivo.");
  }
  async function disable() {
    const subscription = await ownSubscription();
    if (subscription) {
      const { error } = await rpc("cc_push_unsubscribe", { p_endpoint: subscription.endpoint });
      // Aunque falle el servidor, sin suscripción en el dispositivo no llegan avisos (y se limpia solo).
      await subscription.unsubscribe();
      if (error) { enabled = false; status("Avisos desactivados en este dispositivo."); return; }
    }
    enabled = false;
    status("Avisos desactivados en este dispositivo.");
  }
  async function toggle() {
    if (busy || !admin() || !publicKey || !supported()) return;
    busy = true;
    $("issuePushToggle").disabled = true;
    try { await (enabled ? disable() : enable()); }
    catch { enabled = false; status("No se pudo cambiar el aviso. Inténtalo de nuevo."); }
    finally { busy = false; $("issuePushToggle").disabled = false; paint(); }
  }

  function bind() {
    $("issuePushToggle").addEventListener("click", () => { void toggle(); });
    if (!workers()) return;
    workers().addEventListener("message", (event) => {
      if (!admin()) return;
      if (event.data?.type === "cc-report-push") refreshReports();
      else if (event.data?.type === "cc-open-inbox") openInbox();
    });
    workers().startMessages?.();
  }
  return { bind, refresh, signOut, dropLocal };
}
