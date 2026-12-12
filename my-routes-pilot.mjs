// Estado del piloto de Mis rutas explicado al técnico (CONFIRMAR_CITAS-006).
// Solo interpreta la respuesta de `operation: "status"`; no cambia permisos ni el servidor.
// CONFIRMAR_CITAS-024: con un servidor que renueva solo (`autoRenew: true`), ya no se dice que caduca:
// se muestra la próxima renovación. Con un servidor anterior (sin `autoRenew`), los mensajes de siempre.

const madridParts = new Intl.DateTimeFormat("es-ES", {
  timeZone: "Europe/Madrid", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function parts(value) {
  const date = value instanceof Date ? value : typeof value === "string" ? new Date(value) : null;
  if (!date || !Number.isFinite(date.getTime())) return null;
  const out = Object.fromEntries(madridParts.formatToParts(date).map(({ type, value }) => [type, value]));
  for (const key of ["day", "month", "hour", "minute"]) out[key] = String(out[key] ?? "").padStart(2, "0");
  return out;
}

/** "HH:MM" en hora de Madrid, o "" si la fecha no es válida. */
export function madridClock(value) {
  const p = parts(value);
  return p ? p.hour + ":" + p.minute : "";
}

/** "DD/MM a las HH:MM" en hora de Madrid, o "" si la fecha no es válida. */
export function madridDayTime(value) {
  const p = parts(value);
  return p ? `${p.day}/${p.month} a las ${p.hour}:${p.minute}` : "";
}

export const pilotErrorNames = {
  quota: "cuota alcanzada",
  provider_limited: "Geoapify rechazó la consulta",
  provider_unavailable: "Geoapify no estaba disponible",
  route_estimate_exceeded: "un tramo superó la distancia reservada",
  timeout: "tiempo de espera agotado",
  // CONFIRMAR_CITAS-054: paso y proveedor del fallo (sin direcciones).
  geoapify_geocoding_timeout: "Geoapify tardó demasiado en buscar una dirección",
  geoapify_geocoding_unavailable: "Geoapify no pudo buscar una dirección",
  geoapify_routing_timeout: "Geoapify tardó demasiado en calcular una ruta",
  geoapify_routing_unavailable: "Geoapify no pudo calcular una ruta",
  geoapify_autocomplete_timeout: "Geoapify tardó demasiado en sugerir una calle",
  geoapify_autocomplete_unavailable: "Geoapify no pudo sugerir una calle",
};

const count = value => Math.max(0, Number.isFinite(Number(value)) ? Number(value) : 0);
const limit = (value, fallback) => Number.isInteger(value) && value > 0 ? value : fallback;

/**
 * Traduce el estado del piloto a lo que ve el técnico.
 * @returns {null | { canCalculate: boolean, canStop: boolean, cause: string|null, short: string, message: string, lines: string[] }}
 */
export function describePilot(state, now = new Date()) {
  if (!state || typeof state !== "object") return null;
  const credits = count(state.creditsReserved24h);
  const routes = count(state.routingRequests24h);
  const creditLimit = limit(state.creditsLimit24h, 1000);
  const routeLimit = limit(state.routingRequestsLimit24h, 200);
  const errorAt = madridDayTime(state.lastErrorAt);
  const at = errorAt ? " el " + errorAt : "";
  const verifiedAt = madridDayTime(state.quotaVerifiedAt);
  const verifiedMs = Date.parse(state.quotaVerifiedAt ?? "");
  const verificationExpired = !Number.isFinite(verifiedMs) || verifiedMs <= now.getTime() - 24 * 3600_000;
  const autoRenew = state.autoRenew === true;
  const nextRenewal = autoRenew ? madridDayTime(state.nextRenewalAt) : "";
  let cause = null, short = "", message = "";
  if (!state.enabled) {
    cause = "not_approved";
    short = "el cálculo no está aprobado en el servidor";
    message = "No aprobado: el servidor no tiene habilitado el cálculo con Geoapify. Avisa al administrador.";
  } else if (state.stopped) {
    if (state.lastError === "provider_limited" && [401, 403].includes(state.lastRejectionHttp)) {
      // CONFIRMAR_CITAS-058: clave rechazada (401/403): parado con aviso; el servidor lo comprueba solo una vez al día.
      const rejectedAt = madridDayTime(state.lastRejectionAt) || errorAt;
      cause = "key_rejected";
      short = "piloto parado: Geoapify rechazó la clave";
      message = `Piloto parado: Geoapify rechazó la clave${rejectedAt ? " el " + rejectedAt : ""} (HTTP ${state.lastRejectionHttp}). Se comprueba sola una vez al día; el administrador puede reactivarlo.`;
    } else if (state.lastError === "provider_limited") {
      cause = "provider_limited";
      short = "piloto parado por un rechazo de Geoapify";
      message = `Piloto parado: Geoapify rechazó la consulta${at}. Avisa al administrador.`;
    } else if (state.lastError === "route_estimate_exceeded") {
      cause = "route_estimate_exceeded";
      short = "piloto parado por un tramo demasiado largo";
      message = `Piloto parado: un tramo superó la distancia reservada${at}. Avisa al administrador.`;
    } else {
      cause = "stopped";
      short = "piloto parado";
      message = "Piloto parado: lo desactivó el administrador. Avisa al administrador para reactivarlo.";
    }
  } else if (!state.active) {
    cause = "verification_expired";
    short = verifiedAt ? "verificación de consumo caducada" : "consumo de Geoapify sin verificar";
    message = !verifiedAt
      ? "Consumo de Geoapify sin verificar. El administrador debe verificarlo antes de calcular."
      : autoRenew
      ? `El piloto no se ha podido renovar solo (última renovación: ${verifiedAt}). Avisa al administrador.`
      : `Verificación de consumo caducada (última: ${verifiedAt}). El administrador debe renovarla cada 24 h.`;
    if (autoRenew && verifiedAt) short = "el piloto no se ha podido renovar solo";
  } else if (state.lastRejectionHttp === 429 && Number.isFinite(Date.parse(state.pausedUntil ?? ""))
    && Date.parse(state.pausedUntil) > now.getTime()) {
    // CONFIRMAR_CITAS-058: demasiadas consultas (429) = pausa que vuelve sola, nunca una parada.
    cause = "rate_paused";
    short = "piloto en pausa por un límite de consultas de Geoapify";
    message = `Piloto en pausa: Geoapify limitó las consultas${at}. Vuelve solo hacia las ${madridClock(state.pausedUntil)}.`;
  } else if (credits >= creditLimit) {
    cause = "credits_limit";
    short = "tope diario de créditos alcanzado";
    message = `Tope diario alcanzado: ${credits}/${creditLimit} créditos en las últimas 24 h. Límite diario alcanzado: vuelve a intentarlo mañana.`;
  } else if (routes >= routeLimit) {
    cause = "routes_limit";
    short = "tope diario de consultas de ruta alcanzado";
    message = `Tope diario alcanzado: ${routes}/${routeLimit} consultas de ruta en las últimas 24 h. Límite diario alcanzado: vuelve a intentarlo mañana.`;
  }
  const canCalculate = cause === null;
  const lines = [];
  if (canCalculate) message = "Piloto disponible.";
  if (state.stopped && state.enabled && verificationExpired && !autoRenew) {
    lines.push(verifiedAt ? `Además, la verificación de consumo caducó (última: ${verifiedAt}).`
      : "Además, el consumo de Geoapify está sin verificar.");
  }
  const rejectionStages = { geocoding: "búsqueda de direcciones", routing: "cálculo de ruta", autocomplete: "asistente de direcciones" };
  if ([401, 403, 429].includes(state.lastRejectionHttp) && madridDayTime(state.lastRejectionAt)) {
    lines.push(`Último rechazo de Geoapify: HTTP ${state.lastRejectionHttp}${rejectionStages[state.lastRejectionStage] ? " en la " + rejectionStages[state.lastRejectionStage] : ""} el ${madridDayTime(state.lastRejectionAt)}.`);
  }
  const named = pilotErrorNames[state.lastError];
  if (named && !["provider_limited", "route_estimate_exceeded", "key_rejected", "rate_paused"].includes(cause)) {
    lines.push(`Último error: ${named}${at}.`);
  }
  lines.push(canCalculate
    ? `Quedan ${creditLimit - credits} créditos internos y ${Math.max(0, routeLimit - routes)} consultas de ruta (últimas 24 h: ${credits}/${creditLimit} créditos, ${routes}/${routeLimit} consultas).`
    : `Consumo de las últimas 24 h: ${credits}/${creditLimit} créditos, ${routes}/${routeLimit} consultas de ruta.`);
  if (autoRenew && state.enabled && !state.stopped && state.active && nextRenewal) {
    lines.push(`Se renueva solo cada 24 h mientras esté activado, con el mismo límite (próxima renovación: ${nextRenewal}).`);
  }
  // 058: «Reactivar piloto» se ofrece (solo al Administrador) cuando el piloto está parado o en pausa.
  const canStart = Boolean(state.enabled) && (state.stopped === true || cause === "rate_paused");
  return { canCalculate, canStop: Boolean(state.enabled) && !state.stopped, canStart, cause, short, message, lines };
}

/**
 * CONFIRMAR_CITAS-007: «Desactivar piloto» solo se ofrece al Administrador y solo si tiene efecto.
 * El servidor lo exige igualmente (403 para técnico y Master); ocultarlo no es la barrera de seguridad.
 */
export function canOfferPilotStop(actor, described) {
  return actor?.role === "admin" && Boolean(described?.canStop);
}

export const stopConfirmation = "Desactivar el piloto detiene el cálculo de desplazamientos para todos los técnicos y solo el administrador puede reactivarlo. ¿Quieres continuar?";

// CONFIRMAR_CITAS-026: por qué la función no ha calculado (HTTP 429), en palabras del técnico.
/** Segundos válidos de espera (1–900) o null. La función anterior (v16) no envía ninguno. */
export function waitSeconds(value) {
  return Number.isInteger(value) && value > 0 && value <= 900 ? value : null;
}

/** «1 min 20 s», «2 min» o «40 s». */
export function formatWait(seconds) {
  const total = Math.max(1, Math.ceil(seconds));
  const minutes = Math.floor(total / 60), rest = total % 60;
  return [minutes ? minutes + " min" : "", rest ? rest + " s" : ""].filter(Boolean).join(" ");
}

/** «1:20», para la cuenta atrás del botón. */
export function countdownClock(seconds) {
  const total = Math.max(0, Math.ceil(seconds));
  return Math.floor(total / 60) + ":" + String(total % 60).padStart(2, "0");
}

export const waitMessage = seconds => `Espera ${formatWait(seconds)} y vuelve a pulsar.`;

export const routeBlockMessages = {
  wait: "Espera un momento y vuelve a pulsar.",
  busy: "Hay otro cálculo en marcha. Vuelve a pulsar en un minuto.",
  credits_limit: "Límite diario alcanzado: se han gastado los créditos de las últimas 24 horas. Vuelve a intentarlo mañana.",
  routes_limit: "Límite diario alcanzado: se ha llegado al máximo de cálculos de las últimas 24 horas. Vuelve a intentarlo mañana.",
  shared_limit: "Límite diario alcanzado: el cupo compartido de las últimas 24 horas está agotado. Vuelve a intentarlo mañana.",
  external_limit: "No queda margen en la cuota de Geoapify. Avisa al administrador.",
  provider_limited: "Geoapify ha rechazado o limitado la consulta. Avisa al administrador.",
  route_too_long: "Un tramo era demasiado largo y el cálculo se ha parado. Avisa al administrador.",
  pilot_stopped: "El cálculo está desactivado. Avisa al administrador.",
  pilot_unverified: "El cálculo no está disponible ahora. Avisa al administrador.",
  budget_refused: "No queda margen suficiente para este cálculo. Pulsa «Consultar consumo».",
  // CONFIRMAR_CITAS-058: la hora (`at`) se añade al texto cuando la función la envía.
  key_rejected: "Geoapify rechazó la clave. Se comprueba sola una vez al día. Avisa al administrador.",
  rate_paused: "Geoapify limitó las consultas: el cálculo está en pausa y se reanuda solo en un rato.",
};
export const unknownBlockMessage = "Ahora no se puede calcular. Espera un par de minutos y vuelve a pulsar; si sigue igual, pulsa «Consultar consumo».";

/** Respuesta 429 de my-routes-estimate: texto y, si hay espera conocida, sus segundos. */
export function describeRouteBlock(body) {
  const code = typeof body?.code === "string" && Object.hasOwn(routeBlockMessages, body.code) ? body.code : null;
  const retryAfterSeconds = code ? waitSeconds(body.retryAfterSeconds) : null;
  let message = code === "wait" && retryAfterSeconds ? waitMessage(retryAfterSeconds)
    : code ? routeBlockMessages[code] : unknownBlockMessage;
  const stamp = typeof body?.at === "string" ? madridDayTime(body.at) : "";
  const clock = typeof body?.at === "string" ? madridClock(body.at) : "";
  if (code === "key_rejected" && stamp) message = `Geoapify rechazó la clave el ${stamp}. Se comprueba sola una vez al día. Avisa al administrador.`;
  if (code === "rate_paused" && clock) message = `Geoapify limitó las consultas: el cálculo está en pausa y se reanuda solo hacia las ${clock}.`;
  return { code, retryAfterSeconds, message };
}
