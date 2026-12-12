// CONFIRMAR_CITAS-049: el Administrador calcula (o completa) la ruta de un técnico desde «Ver Mis rutas» (hoy o mañana).
// Hace lo mismo que el técnico en Mis rutas (mismo cálculo en la función `my-routes-estimate`, mismas reglas: actividades
// sin ubicación fuera, solo los tramos que falten o hayan cambiado) y lo guarda como ruta del técnico, de modo que él lo
// ve igual al abrir Mis rutas. Consume del MISMO piloto y de los mismos límites (1.000 créditos y 200 consultas al día).
// Solo el Administrador: la función Edge y la base lo comprueban otra vez (Master y técnicos reciben 403).
import { addressDiagnostics, legDetails, officialAddressData, routeFingerprint, routeSources } from "./my-routes-cloud.mjs?v=3routes44";
import { describeRouteBlock, formatWait } from "./my-routes-pilot.mjs?v=3routes44";
import { keepRecord, pendingRecord, persistableRecord, recordFrom } from "./my-routes-saved.mjs?v=3routes44";

const MENSAJES = {
  401: "La sesión ha caducado. Vuelve a iniciar sesión.",
  403: "Solo el Administrador puede calcular la ruta de un técnico.",
  409: "La agenda cambió. Vuelve a abrir «Ver Mis rutas» e inténtalo de nuevo.",
  500: "El servidor no pudo completar el cálculo de rutas.",
  502: "El proveedor de rutas devolvió un error.",
  503: "El servicio de rutas o el piloto está temporalmente desactivado.",
};

// CONFIRMAR_CITAS-057: el 429 ya no es un «límite o espera» genérico. La función dice el motivo en `code`; aquí se traduce
// para el Administrador (que es quien puede actuar), con la espera en minutos si la hay.
export const ADMIN_BLOCK_MESSAGES = {
  provider_limited: "El piloto de rutas está parado: Geoapify rechazó o limitó una consulta y se paró solo (no es un límite diario). Hay que revisarlo y reactivarlo con «Reactivar piloto».",
  pilot_stopped: "El piloto de rutas está desactivado. Hay que reactivarlo para poder calcular.",
  pilot_unverified: "El piloto de rutas ha caducado (más de 24 horas sin renovarse). Hay que reactivarlo.",
  route_too_long: "El piloto de rutas se paró porque un tramo era demasiado largo. Hay que revisarlo y reactivarlo.",
  external_limit: "No queda margen en la cuota de Geoapify. Revisa el consumo antes de calcular.",
  busy: "Hay otro cálculo en marcha (de otro técnico o tuyo). Vuelve a pulsar en un minuto.",
  budget_refused: "No queda margen suficiente para este cálculo. Revisa el consumo del piloto.",
};
export function adminBlockMessage(body) {
  const block = describeRouteBlock(body);
  // 058: la clave rechazada y la pausa dicen la hora; al Administrador se le indica el botón en lugar de «avisa al administrador».
  if (block.code === "key_rejected") return block.message.replace(" Avisa al administrador.", " Puedes pulsar «Reactivar piloto» en esta pantalla.");
  if (block.code === "rate_paused") return block.message;
  if (block.code === "wait") {
    return block.retryAfterSeconds ? `Hay que esperar ${formatWait(block.retryAfterSeconds)} entre cálculos. Vuelve a pulsar entonces.`
      : "Hay que esperar un par de minutos entre cálculos. Vuelve a pulsar entonces.";
  }
  return ADMIN_BLOCK_MESSAGES[block.code] ?? block.message;
}

/** Índices (en la cadena de tramos) que hay que pedir: con las dos direcciones y sin resultado válido. */
export function legsToRequest(route) {
  return route.legs.flatMap((leg, index) =>
    leg.from.address && leg.to.address && pendingRecord(route.rows[index]) ? [index] : []);
}

/** Cuerpo de la solicitud a `my-routes-estimate`. */
export async function adminRouteBody({ adminId, technicianId, date, route, requested }) {
  const body = { date, fingerprint: await routeFingerprint(route.legs), expectedActor: adminId, technicianId };
  if (route.outside.size) body.edits = [...route.outside];
  if (requested.length < route.legs.length) body.only = requested;
  return body;
}

// Respuesta de la función -> lista de resultados con los mismos campos opcionales que lee `recordFrom`.
export function adminRouteBatch(data, legCount) {
  const estimates = Array.isArray(data?.estimates) ? data.estimates.slice(0, legCount) : [];
  while (estimates.length < legCount) estimates.push(null);
  const list = (value, check) => Array.isArray(value) && value.length === legCount ? value.map(check) : null;
  const details = list(data?.details, (code, index) => !estimates[index] && legDetails.has(code) ? code : null);
  const approx = list(data?.approx, (value, index) => value === true && Boolean(estimates[index]));
  const diagnostics = list(data?.diagnostics, (code, index) =>
    (!estimates[index] || approx?.[index]) && addressDiagnostics.has(code) ? code : null);
  const sources = Array.isArray(data?.sources) && data.sources.length === legCount + 1
    ? data.sources.map(source => routeSources.has(source) ? source : null) : null;
  const reasons = list(data?.reasons, code => typeof code === "string" && /^[a-z_]{1,40}$/.test(code) ? code : null);
  const official = officialAddressData(data, legCount + 1);
  const batch = estimates.map(item => item && Number.isFinite(item.durationSeconds) && item.durationSeconds >= 0
    && Number.isFinite(item.distanceMeters) && item.distanceMeters >= 0
    && typeof item.calculatedAt === "string" && Number.isFinite(Date.parse(item.calculatedAt))
    ? { durationSeconds: item.durationSeconds, distanceMeters: item.distanceMeters, calculatedAt: item.calculatedAt } : null);
  for (const [name, value] of Object.entries({ details, approx, diagnostics, sources, reasons, ...official })) {
    if (value) Object.defineProperty(batch, name, { value });
  }
  return batch;
}

/**
 * Calcula lo que falte de la ruta de un técnico y lo guarda como su ruta.
 * @returns {Promise<{status: "nothing"} | {status: "done", requested: number, calculated: number, retryAfterSeconds: number}
 *   | {status: "error", message: string}>}
 */
export async function calculateStaffRoute({ invoke, rpc, adminId, technicianId, date, route, now = () => new Date() }) {
  if (!adminId || !technicianId) return { status: "error", message: "No se puede calcular esta ruta." };
  const requested = legsToRequest(route);
  if (!requested.length) return { status: "nothing" };
  let data;
  try {
    const body = await adminRouteBody({ adminId, technicianId, date, route, requested });
    const response = await invoke("my-routes-estimate", { body });
    if (response.error) {
      const status = response.error.context?.status ?? response.error.status;
      let detail;
      try { detail = await response.error.context?.clone?.().json(); } catch { /* Mensaje genérico. */ }
      if (status === 429) return { status: "error", message: adminBlockMessage(detail) };
      return { status: "error", message: MENSAJES[status] ?? "No se pudo calcular la ruta." };
    }
    data = response.data;
  } catch { return { status: "error", message: "No se pudo conectar con el servicio de rutas." }; }
  if (!data || typeof data !== "object" || !Array.isArray(data.estimates)) {
    return { status: "error", message: "La respuesta del servicio de rutas no es válida." };
  }
  const batch = adminRouteBatch(data, route.legs.length);
  let calculated = 0;
  for (const index of requested) {
    const record = recordFrom(batch, index, batch[index], route.signatures[index], now());
    if (batch[index]) calculated++;
    if (record) keepRecord(route.records, record, false);
  }
  const keep = [...new Set(route.signatures.map(signature => route.records.get(signature.a)).filter(Boolean))]
    .map(persistableRecord).filter(Boolean);
  let saved;
  try { saved = await rpc("cc_admin_save_technician_route_day", { p_technician_id: technicianId, p_work_date: date, p_legs: keep }); }
  catch { saved = { error: true }; }
  if (saved?.error || saved?.data !== true) {
    return { status: "error", message: "Se calculó la ruta, pero no se pudo guardar. Vuelve a intentarlo." };
  }
  const wait = Number.isInteger(data.retryAfterSeconds) && data.retryAfterSeconds > 0 ? data.retryAfterSeconds : 0;
  return { status: "done", requested: requested.length, calculated, retryAfterSeconds: wait };
}
