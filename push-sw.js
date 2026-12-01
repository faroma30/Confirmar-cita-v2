// Versión 2 (CONFIRMAR_CITAS-043): nombre e icono Citafirme. Cambiar este número al cambiar el archivo.
// CONFIRMAR_CITAS-041: service worker mínimo de avisos. Solo recibe el aviso y abre la app. No guarda
// nada en caché ni intercepta peticiones. Su ámbito es la carpeta de Confirmar Citas: las demás páginas
// del mismo origen (github.io de la cuenta) quedan fuera y no se leen ni se enfocan.
const TEXTS = ["Nuevo reporte de Wifi Connect", "Nuevo reporte de Confirmar Citas"];

const appWindows = async () => (await self.clients.matchAll({ type: "window", includeUncontrolled: true }))
  .filter((client) => client.url.startsWith(self.registration.scope));
// Safari (iPhone, iPad, Mac) retira el permiso si un aviso recibido no muestra nada.
const mustAlwaysShow = () => {
  const agent = self.navigator.userAgent;
  return /iPhone|iPad|iPod/.test(agent) || (/AppleWebKit/.test(agent) && !/Chrome|Chromium|Android/.test(agent));
};

async function onPush(event) {
  let received = "";
  try { received = event.data?.text() ?? ""; } catch { /* sin contenido legible */ }
  // Solo se muestran los textos fijos.
  const body = TEXTS.includes(received) ? received : TEXTS[1];
  const visible = (await appWindows()).filter((client) => client.visibilityState === "visible");
  for (const client of visible) client.postMessage({ type: "cc-report-push" });
  // Con la app a la vista manda el aviso de dentro de la app: no se duplica.
  if (visible.length && !mustAlwaysShow()) return;
  await self.registration.showNotification("Citafirme", {
    body,
    tag: body === TEXTS[0] ? "cc-report-wifi" : "cc-report-cc",
    renotify: true,
    lang: "es",
    icon: "./icons/citafirme-192.png",
  });
}

async function onClick() {
  const [open] = await appWindows();
  if (!open) return self.clients.openWindow(self.registration.scope + "#buzon");
  await open.focus();
  open.postMessage({ type: "cc-open-inbox" });
}

self.addEventListener("install", () => { self.skipWaiting(); });
self.addEventListener("push", (event) => { event.waitUntil(onPush(event)); });
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(onClick());
});
