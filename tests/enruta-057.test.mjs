// CONFIRMAR_CITAS-057: el 429 del Administrador al calcular la ruta de un técnico dice el motivo real (antes: «límite o espera»
// genérico, aunque el piloto estuviera parado). Datos ficticios, sin red ni Supabase.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { ADMIN_BLOCK_MESSAGES, adminBlockMessage, calculateStaffRoute } from "../admin-route-calc.mjs";
import { routeBlockMessages } from "../my-routes-pilot.mjs";

const leer = archivo => fs.readFileSync(new URL("../" + archivo, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const ruta = { legs: [{ from: { address: "Calle A 1, Vilaficticia" }, to: { address: "Calle B 2, Vilaficticia" } }],
  rows: [null], signatures: [{ a: "a" }], records: new Map(), outside: new Set() };
const llamar = (status, body) => calculateStaffRoute({
  invoke: async () => ({ data: null, error: { context: { status, clone: () => ({ json: async () => body }) } } }),
  rpc: async () => assert.fail("no se guarda nada"), adminId: "admin-ficticio", technicianId: "tecnico-ficticio", date: "2026-12-12", route: ruta });

test("cada motivo de bloqueo (429) tiene su texto y ninguno es el genérico de «límite o espera»", async () => {
  const esperados = {
    provider_limited: /parado.*Geoapify.*no es un límite diario/, pilot_stopped: /desactivado/, pilot_unverified: /caducado/,
    route_too_long: /tramo.*largo/, external_limit: /cuota de Geoapify/, busy: /otro cálculo en marcha/,
    budget_refused: /margen suficiente/, credits_limit: /Límite diario.*créditos/, routes_limit: /Límite diario.*máximo de cálculos/,
    shared_limit: /cupo compartido/,
  };
  for (const [code, texto] of Object.entries(esperados)) {
    const salida = await llamar(429, { error: "Cuota temporal alcanzada.", code });
    assert.equal(salida.status, "error", code);
    assert.match(salida.message, texto, code);
    assert.doesNotMatch(salida.message, /límite o hay que esperar/, code);
  }
  assert.equal(Object.keys(esperados).filter(c => !(c in ADMIN_BLOCK_MESSAGES) && !(c in routeBlockMessages)).length, 0);
});

test("la espera entre cálculos dice los minutos y segundos reales", async () => {
  assert.match((await llamar(429, { code: "wait", retryAfterSeconds: 90 })).message, /esperar 1 min 30 s/);
  assert.match((await llamar(429, { code: "wait", retryAfterSeconds: 120 })).message, /esperar 2 min /);
  assert.match((await llamar(429, { code: "wait" })).message, /esperar un par de minutos/);
});

test("un 429 sin motivo conocido (función antigua o cuerpo ilegible) dice que no se puede calcular, sin inventar un límite", async () => {
  for (const cuerpo of [undefined, {}, { code: "inventado" }]) {
    const texto = adminBlockMessage(cuerpo);
    assert.match(texto, /no se puede calcular/i);
    assert.doesNotMatch(texto, /límite diario/i);
  }
});

test("los demás errores no cambian y la versión es 3routes46", async () => {
  assert.match((await llamar(403, null)).message, /Solo el Administrador/);
  assert.match((await llamar(503, null)).message, /desactivado/);
  assert.doesNotMatch(leer("admin-route-calc.mjs"), /límite o hay que esperar/);
  assert.match(leer("index.html"), /<meta name="app-build" content="3routes46">/);
  assert.match(leer("app.js"), /const APP_BUILD = "3routes46";/);
});

import { homeArrival } from "../my-routes.mjs";
test("la llegada a casa cuenta desde el fin de la última instalación, no desde un «Desplazamiento» excluido", () => {
  const actividades = [
    { type: "Instalación", time: "16:08", endTime: "17:30" },
    { type: "Desplazamiento Alianzas", time: "18:30", endTime: "18:35", skipped: true },
  ];
  assert.deepEqual(homeArrival(actividades, { durationSeconds: 21 * 60 }), { dayOffset: 0, time: "17:51" });
  assert.deepEqual(homeArrival(actividades.slice(0, 1), { durationSeconds: 21 * 60 }), { dayOffset: 0, time: "17:51" });
  assert.deepEqual(homeArrival([{ type: "Instalación", endTime: "17:30" }, { type: "Otra", endTime: "18:35" }], { durationSeconds: 1260 }), { dayOffset: 0, time: "18:56" });
});
