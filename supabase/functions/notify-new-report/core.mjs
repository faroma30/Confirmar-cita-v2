// CONFIRMAR_CITAS-041: envío de avisos Web Push (RFC 8030, 8291 y 8292) solo con Web Crypto.
// El aviso es un texto fijo: nunca lleva nombres, teléfonos, direcciones, matrículas, SSID, fotos ni
// identificadores de reporte. Nada de lo que se anota incluye direcciones de suscripción ni claves.
export const NOTICE_TEXTS = Object.freeze({
  wifi: "Nuevo reporte de Wifi Connect",
  cc: "Nuevo reporte de Confirmar Citas",
});
const PUSH_HOSTS = [/(^|\.)googleapis\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)push\.services\.mozilla\.com$/,
  /(^|\.)notify\.windows\.com$/];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TTL_SECONDS = 86_400;
const encoder = new TextEncoder();

const fromBase64Url = (text) => {
  const base = String(text).replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base + "=".repeat((4 - base.length % 4) % 4));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
};
const toBase64Url = (bytes) => {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
};
// Punto P-256 sin comprimir (65 bytes) y, si es privada, el escalar: formato JWK.
const jwk = (publicKey, privateKey) => {
  const point = fromBase64Url(publicKey);
  if (point.length !== 65 || point[0] !== 4) throw new Error("clave no válida");
  return {
    kty: "EC", crv: "P-256", x: toBase64Url(point.slice(1, 33)), y: toBase64Url(point.slice(33)),
    ...(privateKey ? { d: privateKey } : {}),
  };
};

export function isPushEndpoint(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.port
      && PUSH_HOSTS.some((host) => host.test(url.hostname));
  } catch { return false; }
}

async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}

// Cifrado «aes128gcm» para un único registro. `fixed` solo lo usan las pruebas (ejemplo del estándar).
export async function encryptPayload(plaintext, p256dh, auth, fixed = null) {
  const userPublic = fromBase64Url(p256dh);
  const userKey = await crypto.subtle.importKey("jwk", jwk(p256dh), { name: "ECDH", namedCurve: "P-256" }, false, []);
  let serverPrivate;
  let serverPublic;
  if (fixed) {
    serverPublic = fromBase64Url(fixed.serverPublic);
    serverPrivate = await crypto.subtle.importKey("jwk", jwk(fixed.serverPublic, fixed.serverPrivate),
      { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  } else {
    const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    serverPrivate = pair.privateKey;
    serverPublic = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  }
  const salt = fixed ? fromBase64Url(fixed.salt) : crypto.getRandomValues(new Uint8Array(16));
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: userKey }, serverPrivate, 256));
  const ikm = await hkdf(fromBase64Url(auth), shared,
    concat(encoder.encode("WebPush: info\0"), userPublic, serverPublic), 32);
  const contentKey = await hkdf(salt, ikm, encoder.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, encoder.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", contentKey, "AES-GCM", false, ["encrypt"]);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key,
    concat(new Uint8Array(plaintext), Uint8Array.of(2))));
  return concat(salt, Uint8Array.of(0, 0, 16, 0, serverPublic.length), serverPublic, cipher);
}

export async function vapidHeader(endpoint, vapid, nowSeconds = Math.floor(Date.now() / 1000)) {
  const part = (value) => toBase64Url(encoder.encode(JSON.stringify(value)));
  const unsigned = part({ typ: "JWT", alg: "ES256" }) + "."
    + part({ aud: new URL(endpoint).origin, exp: nowSeconds + 12 * 3600, sub: vapid.subject });
  const key = await crypto.subtle.importKey("jwk", jwk(vapid.publicKey, vapid.privateKey),
    { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, encoder.encode(unsigned));
  return `vapid t=${unsigned}.${toBase64Url(signature)}, k=${vapid.publicKey}`;
}

// Estado HTTP del servicio de avisos; 0 si no se ha podido enviar.
async function sendOne(send, subscription, text, vapid) {
  try {
    const response = await send(subscription.endpoint, {
      method: "POST",
      headers: {
        Authorization: await vapidHeader(subscription.endpoint, vapid),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: String(TTL_SECONDS),
        Urgency: "high",
      },
      body: await encryptPayload(encoder.encode(text), subscription.p256dh, subscription.auth),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    return response.status;
  } catch { return 0; }
}

// rpc(nombre, argumentos) -> {data, error}; vapid() -> {publicKey, privateKey, subject}.
export function createNotifyHandler({ rpc, vapid, fetch: send, log = () => {} }) {
  const reply = (body, status = 200) => new Response(JSON.stringify(body),
    { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
  return async (request) => {
    if (request.method !== "POST") return reply({ error: "método" }, 405);
    const key = request.headers.get("x-cc-push-key") ?? "";
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(key)) return reply({ error: "no autorizado" }, 403);
    let keys;
    try { keys = vapid(); } catch { keys = null; }
    if (!keys?.publicKey || !keys.privateKey || !keys.subject) return reply({ error: "sin configurar" }, 503);
    let report;
    try {
      const text = await request.text();
      report = text.length <= 200 ? JSON.parse(text)?.report : null;
    } catch { report = null; }
    if (typeof report !== "string" || !UUID.test(report)) return reply({ error: "solicitud" }, 400);
    try {
      const claim = await rpc("cc_push_claim", { p_key: key, p_report_id: report });
      if (claim.error) {
        if (claim.error.code === "42501") return reply({ error: "no autorizado" }, 403);
        log({ step: "claim", code: String(claim.error.code ?? "").slice(0, 10) });
        return reply({ error: "no disponible" }, 500);
      }
      const subscriptions = (claim.data?.subscriptions ?? []).filter((item) => isPushEndpoint(item?.endpoint));
      const text = claim.data?.category === "wifi" ? NOTICE_TEXTS.wifi : NOTICE_TEXTS.cc;
      const statuses = await Promise.all(subscriptions.map((item) => sendOne(send, item, text, keys)));
      const gone = subscriptions.filter((_, i) => statuses[i] === 404 || statuses[i] === 410).map((item) => item.endpoint);
      const sent = statuses.filter((status) => status >= 200 && status < 300).length;
      const result = { sent, failed: statuses.length - sent - gone.length, removed: gone.length };
      if (gone.length) await rpc("cc_push_prune", { p_key: key, p_endpoints: gone });
      log({ ...result, statuses });
      return reply(result);
    } catch {
      log({ step: "error" });
      return reply({ error: "no disponible" }, 500);
    }
  };
}
