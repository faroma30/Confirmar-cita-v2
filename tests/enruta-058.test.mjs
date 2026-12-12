// CONFIRMAR_CITAS-058: el piloto de Mis rutas no vuelve a quedarse parado días por un rechazo puntual de Geoapify.
// 429 = pausa que vuelve sola; 401/403 = parada con aviso y una comprobación al día; el Administrador ve el estado y reactiva.
// Datos 100 % ficticios, sin red ni Supabase (las funciones de la base se prueban en `pilot-rejections-058-isolated.sql`).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { blockCause, chargeRefusal } from "../supabase/functions/my-routes-estimate/block-cause.mjs";
import { ensureKeyRecheck, KEY_CHECK_URL } from "../supabase/functions/my-routes-estimate/pilot-renewal.mjs";
import { describePilot, describeRouteBlock } from "../my-routes-pilot.mjs";
import { adminBlockMessage } from "../admin-route-calc.mjs";
import { createAdminPilotPanel, startConfirmation } from "../admin-pilot-panel.mjs";

const leer = archivo => fs.readFileSync(new URL("../" + archivo, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const AHORA = new Date("2026-12-12T10:00:00Z");
const base = { enabled: true, active: true, stopped: false, creditsReserved24h: 8, creditsLimit24h: 1000, routingRequests24h: 4,
  routingRequestsLimit24h: 200, externalUsageAtVerification: 21, quotaVerifiedAt: "2026-12-12T08:00:00Z", lastError: null };
const db = status => ({ rpc: async name => name === "cc_route_pilot_status" ? { data: status, error: null }
  : name === "cc_route_budget_wait" ? { data: { waitSeconds: 0, busy: false, paused: false, sharedLimit: false }, error: null } : { data: null, error: true } });
const who = { actor: "00000000-0000-4000-8000-000000000058", operation: "route" };

test("429: pausa con la hora en que vuelve; nunca «parado»", async () => {
  const hasta = new Date(Date.now() + 3600_000).toISOString();
  const causa = await blockCause(db({ ...base, lastError: "provider_limited", lastRejectionHttp: 429, pausedUntil: hasta }), who);
  assert.deepEqual(causa, { code: "rate_paused", at: hasta });
  // Pausa ya vencida: no se bloquea por ese motivo.
  const vencida = await blockCause(db({ ...base, lastRejectionHttp: 429, pausedUntil: new Date(Date.now() - 1000).toISOString() }), who);
  assert.notEqual(vencida.code, "rate_paused");
  assert.deepEqual(await chargeRefusal(db({ ...base, lastRejectionHttp: 429, pausedUntil: hasta }), { ...who, providerLimited: true }), { code: "rate_paused", at: hasta });
});

test("401/403: parado con aviso de clave rechazada y su hora; un parado antiguo sin código sigue como provider_limited", async () => {
  for (const http of [401, 403]) {
    const parado = { ...base, active: false, stopped: true, lastError: "provider_limited", lastRejectionHttp: http, lastRejectionAt: "2026-12-12T09:15:00Z" };
    assert.deepEqual(await blockCause(db(parado), who), { code: "key_rejected", at: "2026-12-12T09:15:00.000Z" });
    assert.deepEqual(await chargeRefusal(db(parado), { ...who, providerLimited: true }), { code: "key_rejected", at: "2026-12-12T09:15:00.000Z" });
  }
  const antiguo = { ...base, active: false, stopped: true, lastError: "provider_limited" };
  assert.deepEqual(await blockCause(db(antiguo), who), { code: "provider_limited" });
  assert.deepEqual(await chargeRefusal(db(base), { ...who, providerLimited: true }), { code: "provider_limited" });
});

test("los avisos dicen el motivo y la hora de Madrid", () => {
  assert.match(describeRouteBlock({ code: "key_rejected", at: "2026-12-12T09:15:00Z" }).message, /rechazó la clave el 12\/12 a las 10:15/);
  assert.match(describeRouteBlock({ code: "rate_paused", at: "2026-12-12T11:30:00Z" }).message, /en pausa.*hacia las 12:30/);
  assert.match(describeRouteBlock({ code: "key_rejected" }).message, /rechazó la clave/);
  assert.match(adminBlockMessage({ code: "key_rejected", at: "2026-12-12T09:15:00Z" }), /Reactivar piloto/);
  assert.match(adminBlockMessage({ code: "rate_paused", at: "2026-12-12T11:30:00Z" }), /hacia las 12:30/);
  assert.match(adminBlockMessage({ code: "provider_limited" }), /Reactivar piloto/);
});

test("estado del piloto: clave rechazada, pausa y reactivación disponible", () => {
  const clave = describePilot({ ...base, active: false, stopped: true, lastError: "provider_limited", lastRejectionHttp: 403,
    lastRejectionStage: "geocoding", lastRejectionAt: "2026-12-12T09:15:00Z", lastErrorAt: "2026-12-12T09:15:00Z" }, AHORA);
  assert.equal(clave.cause, "key_rejected");
  assert.equal(clave.canCalculate, false);
  assert.equal(clave.canStart, true);
  assert.match(clave.message, /rechazó la clave el 12\/12 a las 10:15 \(HTTP 403\).*una vez al día/);
  assert.match(clave.lines.join(" "), /HTTP 403 en la búsqueda de direcciones/);
  const pausa = describePilot({ ...base, lastError: "provider_limited", lastRejectionHttp: 429, lastRejectionStage: "routing",
    lastRejectionAt: "2026-12-12T09:55:00Z", lastErrorAt: "2026-12-12T09:55:00Z", pausedUntil: "2026-12-12T10:10:00Z" }, AHORA);
  assert.equal(pausa.cause, "rate_paused");
  assert.equal(pausa.canStop, true);
  assert.equal(pausa.canStart, true);
  assert.match(pausa.message, /en pausa.*hacia las 11:10/);
  // Pausa vencida o piloto sano: se puede calcular y no se ofrece reactivar.
  for (const estado of [base, { ...base, lastRejectionHttp: 429, pausedUntil: "2026-12-12T09:00:00Z" }]) {
    const vista = describePilot(estado, AHORA);
    assert.equal(vista.canCalculate, true);
    assert.equal(vista.canStart, false);
  }
  // Los topes diarios siguen mostrándose como límite diario, no como parada.
  assert.equal(describePilot({ ...base, creditsReserved24h: 1000 }, AHORA).cause, "credits_limit");
});

test("comprobación diaria de la clave: una consulta barata solo si la base la concede, y reactiva solo si Geoapify responde 200", async () => {
  const llamadas = [];
  const backend = claim => ({ rpc: async name => { llamadas.push(name); return name === "cc_route_pilot_recheck_claim" ? { data: claim, error: null } : { data: true, error: null }; } });
  const fetcher = status => { const urls = []; const f = async url => { urls.push(String(url)); return { status }; }; f.urls = urls; return f; };
  // No toca (la base devuelve null): ninguna consulta a Geoapify.
  let f = fetcher(200);
  assert.deepEqual(await ensureKeyRecheck(backend(null), { apiKey: "clave-ficticia", fetcher: f }), { checked: false, resumed: false });
  assert.equal(f.urls.length, 0);
  // Toca y la clave vuelve a funcionar: una sola consulta y se reactiva.
  llamadas.length = 0; f = fetcher(200);
  assert.deepEqual(await ensureKeyRecheck(backend(21), { apiKey: "clave-ficticia", fetcher: f }), { checked: true, resumed: true });
  assert.equal(f.urls.length, 1);
  assert.ok(f.urls[0].startsWith(KEY_CHECK_URL) && /text=Madrid/.test(f.urls[0]) && /limit=1/.test(f.urls[0]));
  assert.deepEqual(llamadas, ["cc_route_pilot_recheck_claim", "cc_route_pilot_resume"]);
  // Sigue rechazada (401, 403, 429) o falla la red: no se reactiva; la base ya dejó la siguiente comprobación a 24 h.
  for (const status of [401, 403, 429, 500]) {
    llamadas.length = 0; f = fetcher(status);
    assert.deepEqual(await ensureKeyRecheck(backend(21), { apiKey: "clave-ficticia", fetcher: f }), { checked: true, resumed: false }, String(status));
    assert.deepEqual(llamadas, ["cc_route_pilot_recheck_claim"]);
  }
  llamadas.length = 0;
  assert.deepEqual(await ensureKeyRecheck(backend(21), { apiKey: "clave-ficticia", fetcher: async () => { throw new Error("red"); } }), { checked: true, resumed: false });
  // Sin clave, desactivado o con la base sin la función nueva: no hace nada.
  assert.deepEqual(await ensureKeyRecheck(backend(21), { apiKey: "", fetcher: f }), { checked: false, resumed: false });
  assert.deepEqual(await ensureKeyRecheck(backend(21), { apiKey: "clave-ficticia", fetcher: f, enabled: false }), { checked: false, resumed: false });
  assert.deepEqual(await ensureKeyRecheck({ rpc: async () => ({ data: null, error: { code: "42883" } }) }, { apiKey: "clave-ficticia", fetcher: f }), { checked: false, resumed: false });
});

function panel({ rol, estado, confirma = true, respuesta }) {
  const el = () => { const e = { hidden: true, textContent: "", classList: { toggle(c, on) { if (c === "hidden") e.hidden = on; }, add(c) { if (c === "hidden") e.hidden = true; } } }; return e; };
  const linea = el(), boton = el(), resultado = el(), llamadas = [], preguntas = [];
  let generacion = 1;
  const p = createAdminPilotPanel({
    invoke: async (nombre, { body }) => { llamadas.push(body.operation); return { data: body.operation === "start" ? (respuesta ?? { ...base, lastRejectionHttp: null }) : estado, error: null }; },
    getUser: () => ({ id: "admin-ficticio" }), role: () => rol, line: () => linea, button: () => boton, result: () => resultado,
    confirmAction: texto => { preguntas.push(texto); return confirma; }, now: () => AHORA, current: () => generacion,
  });
  return { p, linea, boton, resultado, llamadas, preguntas, subir: () => { generacion++; } };
}
const parado = { ...base, active: false, stopped: true, lastError: "provider_limited", lastRejectionHttp: 401, lastRejectionStage: "geocoding", lastRejectionAt: "2026-12-12T09:15:00Z" };

test("Administrador: ve el piloto parado y lo reactiva con confirmación; técnicos y Master no ven nada ni llaman", async () => {
  const a = panel({ rol: "admin", estado: parado });
  await a.p.refresh();
  assert.equal(a.linea.hidden, false);
  assert.match(a.linea.textContent, /rechazó la clave/);
  assert.equal(a.boton.hidden, false);
  await a.p.start();
  assert.deepEqual(a.llamadas, ["status", "start"]);
  assert.equal(a.preguntas[0], startConfirmation);
  assert.match(startConfirmation, /No cambia ningún límite/);
  assert.equal(a.linea.hidden, true);
  assert.equal(a.boton.hidden, true);
  assert.match(a.resultado.textContent, /Piloto reactivado/);
  for (const rol of ["technician", "master", undefined]) {
    const o = panel({ rol, estado: parado });
    await o.p.refresh();
    await o.p.start();
    assert.deepEqual(o.llamadas, [], String(rol));
    assert.equal(o.boton.hidden, true);
  }
  // Sin confirmar, no se llama a «start»; con el piloto sano, no se ofrece nada.
  const sin = panel({ rol: "admin", estado: parado, confirma: false });
  await sin.p.refresh(); await sin.p.start();
  assert.deepEqual(sin.llamadas, ["status"]);
  const sano = panel({ rol: "admin", estado: base });
  await sano.p.refresh();
  assert.equal(sano.linea.hidden, true);
  assert.equal(sano.boton.hidden, true);
  await sano.p.start();
  assert.deepEqual(sano.llamadas, ["status"]);
});

test("index.ts: el rechazo se anota con su código y paso, un 429 nunca para el piloto, «start» solo para el Administrador", () => {
  const source = leer("supabase/functions/my-routes-estimate/index.ts");
  assert.match(source, /cc_route_pilot_reject/);
  assert.match(source, /if \(failure && !\(rejected && failure === "provider_limited"\)\)/, "si el rechazo se anotó, no se informa también como parada");
  assert.match(source, /p_provider_limited: providerLimited \|\| rejection !== null/);
  const start = source.slice(source.indexOf('if (input.operation === "start") {'), source.indexOf('if (input.operation === "status") {'));
  assert.ok(start.indexOf("pilotStopRejection") < start.indexOf("cc_route_pilot_resume"), "rol comprobado antes de reactivar");
  assert.match(start, /PILOT_START_FORBIDDEN/);
  assert.doesNotMatch(start, /creditsLimit|routingRequestsLimit|cc_route_pilot_configure/);
  assert.match(source, /ensureKeyRecheck\(backend, \{ apiKey, enabled \}\)/);
});

test("base: la migración guarda el rechazo, pausa creciente con tope, comprobación diaria, solo service_role y sin tocar límites", () => {
  const sql = leer("supabase/migrations/20261212100000_pilot_rejections_058.sql");
  const cuerpo = sql.slice(sql.indexOf("-- >>> cuerpo"), sql.indexOf("-- <<< cuerpo"));
  assert.match(cuerpo, /array\[interval '15 minutes', interval '1 hour', interval '2 hours', interval '4 hours'\]/);
  assert.match(cuerpo, /least\(pilot\.rate_pause_level \+ 1, 4\)/);
  assert.match(cuerpo, /pilot\.last_rejection_at > stamp - interval '12 hours'/);
  assert.match(cuerpo, /p_http not in \(401, 403, 429\)/);
  // Solo el 401/403 detiene el piloto; el 429 solo pausa.
  const f429 = cuerpo.slice(cuerpo.indexOf("if p_http = 429 then"), cuerpo.indexOf("else\n    update confirmar_citas.route_pilot_budget"));
  assert.doesNotMatch(f429, /stopped\s*=\s*true/);
  assert.match(cuerpo, /recheck_due_at = stamp \+ interval '24 hours'/);
  assert.match(cuerpo, /coalesce\(pilot\.last_rejection_http, 0\) not in \(401, 403\)/);
  for (const nombre of ["cc_route_pilot_reject(uuid, uuid, integer, text)", "cc_route_pilot_recheck_claim()", "cc_route_pilot_resume()"]) {
    assert.ok(cuerpo.includes(`revoke all on function public.${nombre} from public, anon, authenticated;`), nombre);
    assert.ok(cuerpo.includes(`grant execute on function public.${nombre} to service_role;`), nombre);
  }
  assert.doesNotMatch(cuerpo, /(update|insert into|delete from|alter table)\s+confirmar_citas\.route_pilot_limits|credits_24h\s*=|routing_24h\s*=/);
  assert.match(cuerpo, /greatest\(coalesce\(paused_until, clock_timestamp\(\)\), clock_timestamp\(\) \+ interval '15 minutes'\)/);
  const vuelta = leer("supabase/rollback/rollback_20261212100000_pilot_rejections_058.sql");
  for (const nombre of ["cc_route_pilot_reject", "cc_route_pilot_recheck_claim", "cc_route_pilot_resume"]) assert.match(vuelta, new RegExp("drop function if exists public\\." + nombre));
  assert.match(vuelta, /drop column if exists last_rejection_http/);
  const ensayo = leer("supabase/tests/isolated/pilot-rejections-058-isolated.sql");
  assert.match(ensayo, /-- >>> ensayo/);
  assert.match(ensayo.trim(), /rollback;$/);
});

test("versión 3routes46 y el módulo nuevo se publica", () => {
  assert.match(leer("index.html"), /<meta name="app-build" content="3routes46">/);
  assert.match(leer("app.js"), /const APP_BUILD = "3routes46";/);
  assert.match(leer(".github/workflows/pages.yml"), /admin-pilot-panel\.mjs/);
  assert.match(leer("index.html"), /id="staffRoutesPilotStart"/);
});
