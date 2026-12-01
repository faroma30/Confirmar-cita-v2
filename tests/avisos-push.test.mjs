// CONFIRMAR_CITAS-041: avisos push al Administrador cuando entra un reporte. Sin red y con datos ficticios.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createECDH, createPublicKey, verify as verifySignature } from "node:crypto";
import vm from "node:vm";

const root = new URL("../", import.meta.url);
const read = path => readFileSync(new URL(path, root), "utf8").replace(/\r\n/g, "\n");
const lazy = path => import(new URL(path, root));
const WIFI_TEXT = "Nuevo reporte de Wifi Connect";
const CC_TEXT = "Nuevo reporte de Confirmar Citas";
const SCOPE = "https://ficticio.github.io/Confirmar-cita-v2/";
const KEY = "k".repeat(64);
const REPORT = "00000000-0000-4000-8000-00000000abcd";
const MIGRATION = "supabase/migrations/20261128170000_report_push.sql";
const ROLLBACK = "supabase/rollback/rollback_20261128170000_report_push.sql";
const b64u = bytes => Buffer.from(bytes).toString("base64url");

// ------------------------------------------------------------------ migración
const body = sql => sql.slice(sql.indexOf("-- >>> cuerpo"), sql.indexOf("-- <<< cuerpo"));
const fn = (sql, name) => {
  const start = sql.indexOf(`create function ${name}(`);
  assert.ok(start >= 0, "existe " + name);
  return sql.slice(start, sql.indexOf("$f$;", start));
};

test("el disparador es AFTER INSERT sobre los reportes y no puede impedir el guardado", () => {
  const sql = read(MIGRATION);
  assert.match(sql, /create trigger cc_push_report\s+after insert on confirmar_citas\.issue_reports\s+for each row/);
  const trigger = fn(sql, "confirmar_citas.push_on_report");
  assert.match(trigger, /security definer/);
  // Todo el trabajo va dentro de un bloque que captura cualquier error.
  assert.match(trigger, /\$f\$\s*declare[\s\S]*?begin\s+begin[\s\S]*net\.http_post[\s\S]*exception when others then[\s\S]*end;\s*return null;\s*end/);
  assert.equal((trigger.match(/raise exception/g) ?? []).length, 0);
  assert.doesNotMatch(trigger, /http_get|pg_sleep|net\._await|net\.http_collect/);
});

test("cubre los dos tipos: las dos funciones de alta insertan en la tabla con el disparador", () => {
  const sql = read(MIGRATION);
  assert.doesNotMatch(sql, /after insert[^;]*when \(/i, "sin filtro por categoría");
  assert.match(sql, /cc_create_issue_report\(text,text,uuid,text,text,text\)/);
  assert.match(sql, /cc_create_wifi_ocr_report\(text,text,uuid,text,text,boolean,boolean,text,text,text,text,text\)/);
  assert.match(fn(sql, "public.cc_push_claim"), /case when r\.category = 'wifi_ocr' then 'wifi' else 'cc' end/);
});

test("tablas con RLS y sin acceso directo; funciones solo para quien toca", () => {
  const sql = read(MIGRATION);
  for (const table of ["push_config", "push_subscription", "push_notice"]) {
    assert.match(sql, new RegExp(`create table confirmar_citas\\.${table} \\(`));
    assert.match(sql, new RegExp(`alter table confirmar_citas\\.${table} enable row level security;`));
  }
  assert.doesNotMatch(sql, /create policy/);
  assert.match(sql, /revoke all on confirmar_citas\.push_config, confirmar_citas\.push_subscription, confirmar_citas\.push_notice\s+from public, anon, authenticated, service_role;/);
  for (const name of ["public.cc_push_public_key", "public.cc_push_subscribe", "public.cc_push_unsubscribe"]) {
    const text = fn(sql, name);
    assert.match(text, /security definer/);
    assert.match(text, /if not coalesce\(confirmar_citas\.is_active_account\(\), false\)\s+or confirmar_citas\.current_app_role\(\) is distinct from 'admin' then\s+raise exception 'not authorized'/, name);
  }
  for (const name of ["public.cc_push_claim", "public.cc_push_prune"]) {
    assert.match(fn(sql, name), /if not confirmar_citas\.push_key_ok\(p_key\) then\s+raise exception 'not authorized'/, name);
  }
  const grants = [...sql.matchAll(/grant execute on function ([\s\S]*?)\s+to (\w+);/g)].map(m => [m[2], m[1]]);
  assert.deepEqual(grants.map(g => g[0]).sort(), ["authenticated", "service_role"]);
  const byRole = Object.fromEntries(grants);
  assert.doesNotMatch(byRole.authenticated, /claim|prune|key_ok/);
  assert.doesNotMatch(byRole.service_role, /subscribe|public_key/);
});

test("marca de ya avisado: se reclama una sola vez y solo para el Administrador activo", () => {
  const claim = fn(read(MIGRATION), "public.cc_push_claim");
  assert.match(claim, /set notified_at = statement_timestamp\(\)\s+where n\.report_id = p_report_id and n\.notified_at is null;\s+if not found then\s+return null;/);
  assert.match(claim, /p\.role = 'admin' and p\.status = 'active'/);
});

test("la clave interna se genera dentro de la base, en el almacén, y no está escrita en el archivo", () => {
  const sql = read(MIGRATION);
  assert.match(sql, /vault\.create_secret\(\s*replace\(gen_random_uuid\(\)::text, '-', ''\) \|\| replace\(gen_random_uuid\(\)::text, '-', ''\),\s*'cc_push_internal_key'/);
  assert.doesNotMatch(sql, /[A-Za-z0-9_-]{40,}={0,2}'/);
  assert.match(sql, /create extension pg_net/);
});

test("vuelta atrás: quita disparador, funciones, tablas, secreto y pg_net solo si lo creó", () => {
  const sql = read(MIGRATION);
  const back = read(ROLLBACK);
  for (const text of [sql, back]) {
    assert.match(text, /^begin;$/m);
    assert.match(text, /^commit;$/m);
    assert.equal((text.match(/-- >>> cuerpo/g) ?? []).length, 1);
    assert.equal((text.match(/-- <<< cuerpo/g) ?? []).length, 1);
    assert.doesNotMatch(body(text), /^(begin|commit|rollback);/m);
  }
  for (const [, name] of sql.matchAll(/create function ([\w.]+)\(/g)) assert.match(back, new RegExp(`drop function if exists ${name.replace(".", "\\.")}\\(`), name);
  for (const [, name] of sql.matchAll(/create table ([\w.]+) /g)) assert.ok(back.includes(name), name);
  assert.match(back, /drop trigger if exists cc_push_report on confirmar_citas\.issue_reports;/);
  assert.match(back, /delete from vault\.secrets where name = 'cc_push_internal_key';/);
  assert.match(back, /pg_net_creado[\s\S]*drop extension pg_net/);
  assert.doesNotMatch(back, /cascade|drop table[^;]*issue_|drop schema|truncate/i);
  assert.doesNotMatch(sql, /drop |truncate|alter table confirmar_citas\.issue_/i);
});

// ------------------------------------------------------------------ función Edge
function receiver() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { ecdh, p256dh: b64u(ecdh.getPublicKey()), auth: b64u(Buffer.alloc(16, 7)) };
}
function vapidPair() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const raw = ecdh.getPrivateKey();
  return { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(Buffer.concat([Buffer.alloc(32 - raw.length), raw])), subject: "https://ficticio.example/app/" };
}
async function decrypt(message, ua) {
  const { webcrypto } = await import("node:crypto");
  const bytes = Buffer.from(message);
  const salt = bytes.subarray(0, 16), idlen = bytes[20], serverPublic = bytes.subarray(21, 21 + idlen);
  const secret = ua.ecdh.computeSecret(serverPublic);
  const hkdf = async (s, ikm, info, length) => Buffer.from(await webcrypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: s, info }, await webcrypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]), length * 8));
  const ikm = await hkdf(Buffer.from(ua.auth, "base64url"), secret, Buffer.concat([Buffer.from("WebPush: info\0"), ua.ecdh.getPublicKey(), serverPublic]), 32);
  const cek = await hkdf(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const iv = await hkdf(salt, ikm, Buffer.from("Content-Encoding: nonce\0"), 12);
  const key = await webcrypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
  const plain = Buffer.from(await webcrypto.subtle.decrypt({ name: "AES-GCM", iv }, key, bytes.subarray(21 + idlen)));
  assert.equal(plain.at(-1), 2);
  return plain.subarray(0, -1).toString("utf8");
}

test("cifrado: coincide con el ejemplo publicado del estándar (RFC 8291)", async () => {
  const { encryptPayload } = await lazy("supabase/functions/notify-new-report/core.mjs");
  const out = await encryptPayload(Buffer.from("V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24", "base64url"),
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", "BTBZMqHH6r4Tts7J_aSIgg",
    { salt: "DGv6ra1nlYgDCS1FRnbzlw", serverPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
      serverPublic: "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8" });
  assert.equal(b64u(out), "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
});

async function run({ category = "wifi", subs, statuses = {}, claimed = true, headers = { "x-cc-push-key": KEY }, method = "POST", payload = { report: REPORT }, keyError, vapid } = {}) {
  const { createNotifyHandler } = await lazy("supabase/functions/notify-new-report/core.mjs");
  const ua = receiver();
  const list = subs ?? [{ endpoint: "https://fcm.googleapis.com/fcm/send/ficticio-1", p256dh: ua.p256dh, auth: ua.auth }];
  const calls = [], sent = [], logs = [];
  const keys = vapid ?? vapidPair();
  const handler = createNotifyHandler({
    rpc: async (name, args) => {
      calls.push({ name, args });
      if (name === "cc_push_claim") {
        if (keyError) return { data: null, error: { code: keyError, message: "texto interno" } };
        return { data: claimed ? { category, subscriptions: list, worker: "Persona Ficticia" } : null, error: null };
      }
      return { data: 1, error: null };
    },
    vapid: () => keys,
    fetch: async (url, init) => { sent.push({ url, init }); const status = statuses[url] ?? 201; if (status === 0) throw new Error("sin red " + url); return { status }; },
    log: entry => logs.push(entry),
  });
  const response = await handler(new Request("https://ficticio.example/functions/v1/notify-new-report",
    { method, headers, body: method === "POST" ? JSON.stringify(payload) : undefined }));
  return { response, text: await response.text(), calls, sent, logs, ua, keys };
}

for (const [category, expected] of [["wifi", WIFI_TEXT], ["cc", CC_TEXT], ["otra-cosa", CC_TEXT]]) {
  test(`aviso «${category}»: solo el texto fijo, cifrado y firmado`, async () => {
    const { response, sent, ua, keys } = await run({ category });
    assert.equal(response.status, 200);
    assert.equal(sent.length, 1);
    const { init, url } = sent[0];
    assert.equal(await decrypt(init.body, ua), expected);
    assert.equal(init.headers["Content-Encoding"], "aes128gcm");
    assert.ok(Number(init.headers.TTL) > 0);
    assert.equal(init.redirect, "error");
    const [, token, publicKey] = /^vapid t=([^,]+), k=(.+)$/.exec(init.headers.Authorization);
    assert.equal(publicKey, keys.publicKey);
    const [head, claims, signature] = token.split(".");
    const payload = JSON.parse(Buffer.from(claims, "base64url"));
    assert.deepEqual(Object.keys(payload).sort(), ["aud", "exp", "sub"]);
    assert.equal(payload.aud, new URL(url).origin);
    assert.ok(payload.exp - Date.now() / 1000 <= 24 * 3600);
    const point = Buffer.from(keys.publicKey, "base64url");
    const key = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: b64u(point.subarray(1, 33)), y: b64u(point.subarray(33)) } });
    assert.ok(verifySignature("sha256", Buffer.from(`${head}.${claims}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url")));
    assert.doesNotMatch(JSON.stringify(sent[0].init.headers), new RegExp(`${REPORT}|Persona`));
  });
}

test("suscripciones caducadas (404 y 410) se borran; los demás fallos no", async () => {
  const ua = receiver();
  const subs = [201, 404, 410, 500, 0].map((code, i) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/f${i}`, p256dh: ua.p256dh, auth: ua.auth, code }));
  const statuses = Object.fromEntries(subs.map(s => [s.endpoint, s.code]));
  const { response, calls, text, logs } = await run({ subs, statuses });
  assert.equal(response.status, 200);
  const prune = calls.find(c => c.name === "cc_push_prune");
  assert.deepEqual(prune.args, { p_key: KEY, p_endpoints: [subs[1].endpoint, subs[2].endpoint] });
  assert.deepEqual(JSON.parse(text), { sent: 1, failed: 2, removed: 2 });
  assert.doesNotMatch(JSON.stringify(logs) + text, /fcm|ficticio|Persona|https|p256/i, "sin datos en logs ni respuesta");
});

test("solo envía a servicios de avisos conocidos", async () => {
  const ua = receiver();
  const subs = ["http://fcm.googleapis.com/x", "https://malo.example/x", "https://fcm.googleapis.com.malo.example/x", "https://127.0.0.1/x",
    "https://web.push.apple.com/ok", "https://updates.push.services.mozilla.com/ok", "https://wns2-db5p.notify.windows.com/w/ok"]
    .map(endpoint => ({ endpoint, p256dh: ua.p256dh, auth: ua.auth }));
  const { sent } = await run({ subs });
  assert.deepEqual(sent.map(s => new URL(s.url).host).sort(), ["updates.push.services.mozilla.com", "web.push.apple.com", "wns2-db5p.notify.windows.com"]);
});

test("sin clave interna válida no envía nada", async () => {
  for (const options of [{ headers: {} }, { headers: { "x-cc-push-key": "corta" } }, { keyError: "42501" }]) {
    const { response, sent, text } = await run(options);
    assert.equal(response.status, 403);
    assert.equal(sent.length, 0);
    assert.doesNotMatch(text, /interno/);
  }
  assert.equal((await run({ method: "GET" })).response.status, 405);
  assert.equal((await run({ payload: { report: "no-es-un-id" } })).response.status, 400);
  assert.equal((await run({ keyError: "XX000" })).response.status, 500);
  assert.equal((await run({ vapid: { publicKey: "", privateKey: "", subject: "" } })).response.status, 503);
});

test("un reporte ya avisado no se repite", async () => {
  const { response, sent, text } = await run({ claimed: false });
  assert.equal(response.status, 200);
  assert.equal(sent.length, 0);
  assert.deepEqual(JSON.parse(text), { sent: 0, failed: 0, removed: 0 });
});

test("el index de la función usa variables de entorno y no escribe datos en los logs", () => {
  const source = read("supabase/functions/notify-new-report/index.ts");
  for (const name of ["CC_PUSH_VAPID_PUBLIC", "CC_PUSH_VAPID_PRIVATE", "CC_PUSH_VAPID_SUBJECT"]) assert.ok(source.includes(`"${name}"`), name);
  assert.equal((source.match(/console\./g) ?? []).length, 1);
  assert.doesNotMatch(read("supabase/functions/notify-new-report/core.mjs"), /console\./);
});

// ------------------------------------------------------------------ service worker
function worker({ ua = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36", clients = [] } = {}) {
  const listeners = {}, shown = [], opened = [];
  const self = {
    navigator: { userAgent: ua },
    addEventListener: (type, handler) => { listeners[type] = handler; },
    skipWaiting: async () => {},
    clients: { matchAll: async () => clients, openWindow: async url => { opened.push(url); } },
    registration: { scope: SCOPE, showNotification: async (title, options) => { shown.push({ title, ...options }); } },
  };
  vm.runInNewContext(read("push-sw.js"), { self });
  const emit = async (type, event) => { let wait; listeners[type]({ ...event, waitUntil: p => { wait = p; } }); await wait; };
  return { listeners, shown, opened, emit };
}
const client = (url, visibilityState) => {
  const item = { url, visibilityState, messages: [], focused: 0, postMessage: m => item.messages.push(m), focus: async () => { item.focused += 1; return item; } };
  return item;
};
const pushEvent = text => ({ data: { text: () => text } });

test("service worker: sin caché ni interceptar peticiones", () => {
  const source = read("push-sw.js");
  const app = worker();
  assert.deepEqual(Object.keys(app.listeners).sort(), ["install", "notificationclick", "push"]);
  assert.doesNotMatch(source, /\bfetch\b|caches|importScripts|indexedDB|clients\.claim/);
});

test("service worker: con la app cerrada muestra solo el texto fijo", async () => {
  for (const [received, expected] of [[WIFI_TEXT, WIFI_TEXT], [CC_TEXT, CC_TEXT], ["Persona Ficticia", CC_TEXT], ["", CC_TEXT]]) {
    const app = worker();
    await app.emit("push", pushEvent(received));
    assert.deepEqual(app.shown.map(n => n.body), [expected]);
    assert.equal(app.shown[0].title, "Confirmar Citas");
  }
});

test("service worker: con la app visible gana el aviso interno (en Apple se muestra igualmente)", async () => {
  const open = client(SCOPE + "index.html", "visible");
  const app = worker({ clients: [open] });
  await app.emit("push", pushEvent(WIFI_TEXT));
  assert.equal(app.shown.length, 0);
  assert.equal(open.messages[0].type, "cc-report-push");
  const hidden = worker({ clients: [client(SCOPE, "hidden")] });
  await hidden.emit("push", pushEvent(WIFI_TEXT));
  assert.equal(hidden.shown.length, 1);
  const iphone = worker({ ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148", clients: [client(SCOPE, "visible")] });
  await iphone.emit("push", pushEvent(CC_TEXT));
  assert.equal(iphone.shown.length, 1, "Apple retira el permiso si un push no muestra nada");
});

test("service worker: no cuenta ni toca otras páginas de la misma cuenta", async () => {
  const other = client("https://ficticio.github.io/otra-app/", "visible");
  const app = worker({ clients: [other] });
  await app.emit("push", pushEvent(CC_TEXT));
  assert.equal(app.shown.length, 1);
  await app.emit("notificationclick", { notification: { close() {} } });
  assert.equal(other.messages.length + other.focused, 0);
  assert.deepEqual(app.opened, [SCOPE + "#buzon"]);
});

test("service worker: al tocar el aviso enfoca la app abierta y pide el buzón", async () => {
  const open = client(SCOPE, "hidden");
  const app = worker({ clients: [open] });
  let closed = false;
  await app.emit("notificationclick", { notification: { close() { closed = true; } } });
  assert.ok(closed);
  assert.equal(open.focused, 1);
  assert.equal(open.messages[0].type, "cc-open-inbox");
  assert.deepEqual(app.opened, []);
});

// ------------------------------------------------------------------ web: botón y bajas
const ENDPOINT = "https://fcm.googleapis.com/fcm/send/dispositivo-ficticio";
function element() {
  const classes = new Set(["hidden"]);
  const listeners = {};
  return {
    textContent: "", disabled: false, listeners,
    classList: { contains: n => classes.has(n), toggle: (n, force) => (force ? classes.add(n) : classes.delete(n)) },
    addEventListener: (type, handler) => { listeners[type] = handler; },
  };
}
async function web({ role = "admin", status = "active", supported = true, permission = "default", answer = "granted", subscribed = false, publicKey = vapidPair().publicKey, failSubscribe = false, hash = "", foreign = false } = {}) {
  const { createPushUI } = await lazy("push-ui.mjs");
  const nodes = new Map();
  const $ = id => nodes.get(id) ?? nodes.set(id, element()).get(id);
  const calls = [], registrations = [], messages = {};
  const makeSubscription = key => ({
    options: { applicationServerKey: Uint8Array.from(Buffer.from(key, "base64url")).buffer },
    endpoint: ENDPOINT, unsubscribed: false,
    toJSON: () => ({ endpoint: ENDPOINT, keys: { p256dh: "P".repeat(87), auth: "A".repeat(22) } }),
    async unsubscribe() { this.unsubscribed = true; state.subscription = null; return true; },
  });
  const state = { subscription: null, requested: 0 };
  if (subscribed) state.subscription = makeSubscription(publicKey);
  const registration = {
    scope: foreign ? "https://ficticio.github.io/" : SCOPE,
    pushManager: {
      getSubscription: async () => state.subscription,
      subscribe: async options => { assert.equal(options.userVisibleOnly, true); state.subscription = makeSubscription(b64u(options.applicationServerKey)); return state.subscription; },
    },
  };
  const navigator = supported ? {
    serviceWorker: {
      register: async (url, options) => { registrations.push({ url, options }); registration.scope = SCOPE; return registration; },
      getRegistration: async () => (registrations.length || subscribed || foreign ? registration : undefined),
      addEventListener: (type, handler) => { messages[type] = handler; }, startMessages() {},
      ready: Promise.resolve(registration),
    },
  } : {};
  const history = { state: null, replaced: [], replaceState(s, t, url) { this.replaced.push(url); } };
  const window = {
    location: { href: SCOPE + "index.html" + hash, hash },
    history,
    ...(supported ? { PushManager: class {}, Notification: { permission, requestPermission: async () => { state.requested += 1; window.Notification.permission = answer; return answer; } } } : {}),
    setTimeout, clearTimeout,
  };
  const profile = { role, status, activation_verified_at: "2026-01-01", must_change_password: false };
  const events = { inbox: 0, refresh: 0 };
  const ui = createPushUI({
    $, getProfile: () => profile, navigator, window,
    rpc: async (name, args) => {
      calls.push({ name, args });
      if (name === "cc_push_public_key") return publicKey ? { data: publicKey, error: null } : { data: null, error: { code: "PGRST202" } };
      if (name === "cc_push_subscribe" && failSubscribe) return { data: null, error: { code: "42501" } };
      return { data: true, error: null };
    },
    openInbox: () => { events.inbox += 1; }, refreshReports: () => { events.refresh += 1; },
  });
  ui.bind();
  const visible = id => !$(id).classList.contains("hidden");
  const click = async () => { $("issuePushToggle").listeners.click(); for (let i = 0; i < 30; i += 1) await new Promise(r => setImmediate(r)); };
  return { ui, $, calls, registrations, state, messages, events, history, profile, visible, click, names: () => calls.map(c => c.name) };
}

test("el botón existe en el buzón del Administrador, con los estilos existentes", () => {
  const html = read("index.html");
  const inbox = html.slice(html.indexOf('<section id="issueAdminInbox"'), html.indexOf('<section id="issueDetail"'));
  assert.match(inbox, /id="issuePushBox" class="hidden"/);
  assert.match(inbox, /<button id="issuePushToggle" class="button secondary" type="button">Activar avisos en este dispositivo<\/button>/);
  assert.match(inbox, /iPhone o iPad[^<]*pantalla de inicio[^<]*iOS 16\.4/);
  assert.equal((html.match(/id="issuePushToggle"/g) ?? []).length, 1);
  assert.doesNotMatch(read("push-ui.mjs"), /\.style\.|#[0-9a-f]{6}\b/i);
});

for (const [role, status] of [["technician", "active"], ["master", "active"], ["admin", "disabled"]]) {
  test(`${role} ${status}: sin botón, sin consultas y sin service worker`, async () => {
    const app = await web({ role, status });
    await app.ui.refresh();
    assert.equal(app.visible("issuePushBox"), false);
    assert.deepEqual(app.calls, []);
    assert.deepEqual(app.registrations, []);
    await app.click();
    assert.equal(app.state.requested, 0);
    assert.deepEqual(app.calls, []);
  });
}

test("otra cuenta en un dispositivo con avisos: se da de baja en el dispositivo", async () => {
  const app = await web({ role: "technician", subscribed: true });
  const previous = app.state.subscription;
  await app.ui.refresh();
  assert.equal(previous.unsubscribed, true);
  assert.deepEqual(app.calls, []);
});

test("Administrador: registra el service worker solo en el ámbito de la app", async () => {
  const app = await web();
  await app.ui.refresh();
  assert.equal(app.visible("issuePushBox"), true);
  assert.deepEqual(app.registrations, [{ url: "./push-sw.js", options: { scope: "./", updateViaCache: "none" } }]);
  assert.equal(app.state.requested, 0, "no pide permiso sin tocar el botón");
  assert.match(app.$("issuePushToggle").textContent, /^Activar avisos/);
});

test("sin la parte del servidor (migración sin aplicar) no aparece el botón", async () => {
  const app = await web({ publicKey: "" });
  await app.ui.refresh();
  assert.equal(app.visible("issuePushBox"), false);
  assert.deepEqual(app.registrations, []);
});

test("activar: pide permiso, suscribe y da de alta; desactivar: baja en servidor y dispositivo", async () => {
  const app = await web();
  await app.ui.refresh();
  await app.click();
  assert.equal(app.state.requested, 1);
  const alta = app.calls.find(c => c.name === "cc_push_subscribe");
  assert.deepEqual(alta.args, { p_endpoint: ENDPOINT, p_p256dh: "P".repeat(87), p_auth: "A".repeat(22) });
  assert.match(app.$("issuePushToggle").textContent, /^Desactivar avisos/);
  const previous = app.state.subscription;
  await app.click();
  assert.deepEqual(app.calls.find(c => c.name === "cc_push_unsubscribe").args, { p_endpoint: ENDPOINT });
  assert.equal(previous.unsubscribed, true);
});

test("permiso denegado o alta rechazada: no queda nada activado", async () => {
  const denied = await web({ answer: "denied" });
  await denied.ui.refresh();
  await denied.click();
  assert.ok(!denied.names().includes("cc_push_subscribe"));
  assert.match(denied.$("issuePushStatus").textContent, /permiso/i);
  const rejected = await web({ failSubscribe: true });
  await rejected.ui.refresh();
  await rejected.click();
  assert.equal(rejected.state.subscription, null);
  assert.match(rejected.$("issuePushStatus").textContent, /No se pudo/);
});

test("cerrar sesión da de baja la suscripción y nunca lanza un error", async () => {
  const app = await web({ subscribed: true, permission: "granted" });
  const previous = app.state.subscription;
  await app.ui.signOut();
  assert.deepEqual(app.calls, [{ name: "cc_push_unsubscribe", args: { p_endpoint: ENDPOINT } }]);
  assert.equal(previous.unsubscribed, true);
  const broken = await web({ supported: false });
  await broken.ui.signOut();
  await broken.ui.dropLocal();
});

test("no toca suscripciones de un service worker ajeno (mismo origen)", async () => {
  const app = await web({ role: "technician", subscribed: true, foreign: true });
  await app.ui.refresh();
  await app.ui.signOut();
  assert.equal(app.state.subscription.unsubscribed, false);
});

test("dispositivo sin soporte (iPhone sin instalar): explica por qué y oculta el botón", async () => {
  const app = await web({ supported: false });
  await app.ui.refresh();
  assert.equal(app.visible("issuePushBox"), true);
  assert.equal(app.visible("issuePushToggle"), false);
  assert.match(app.$("issuePushStatus").textContent, /no admite avisos/i);
});

test("mensajes del service worker y apertura desde el aviso", async () => {
  const app = await web({ hash: "#buzon" });
  await app.ui.refresh();
  assert.equal(app.events.inbox, 1);
  assert.equal(app.history.replaced.length, 1);
  app.messages.message({ data: { type: "cc-report-push" } });
  app.messages.message({ data: { type: "cc-open-inbox" } });
  assert.deepEqual(app.events, { inbox: 2, refresh: 1 });
  const tech = await web({ role: "technician", hash: "#buzon" });
  await tech.ui.refresh();
  tech.messages.message({ data: { type: "cc-open-inbox" } });
  assert.deepEqual(tech.events, { inbox: 0, refresh: 0 });
});

test("app.js engancha el alta, la baja al cerrar sesión y la publicación incluye los archivos nuevos", () => {
  const app = read("app.js");
  assert.match(app, /from "\.\/push-ui\.mjs\?v=3routes33"/);
  assert.match(app, /pushUI\.bind\(\)/);
  assert.match(app, /void pushUI\.refresh\(\);/);
  const signOut = app.slice(app.indexOf('$("signOut").addEventListener'), app.indexOf('$("masterOwnTab")'));
  assert.ok(signOut.indexOf("await pushUI.signOut()") > 0 && signOut.indexOf("await pushUI.signOut()") < signOut.indexOf("supabase.auth.signOut()"));
  assert.match(app.slice(app.indexOf('event === "SIGNED_OUT") {')), /void pushUI\.dropLocal\(\);/);
  const pages = read(".github/workflows/pages.yml");
  for (const file of ["push-ui.mjs", "push-sw.js"]) {
    assert.ok(existsSync(new URL(file, root)));
    assert.match(pages, new RegExp(`^\\s+${file.replace(".", "\\.")}$`, "m"));
  }
});
