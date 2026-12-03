// CONFIRMAR_CITAS-049: el Administrador puede pedir el cálculo de la ruta de UN técnico (hoy o mañana) desde «Ver Mis rutas».
// Mismo cálculo y mismos límites del piloto que el técnico (créditos y consultas al día, plan gratuito de Geoapify).
// Esta parte solo decide QUIÉN puede pedirlo y de dónde salen los datos; el cálculo es el de siempre (core.mjs).
// El camino del técnico no pasa por aquí: sin `technicianId` en la solicitud, nada de este archivo se usa.
import { adminSuggestRejection } from "./admin-suggest.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** `technicianId` válido (UUID en minúsculas) o null. */
export function adminRouteTarget(value) {
  return typeof value === "string" && UUID.test(value) ? value : null;
}

/**
 * Pasa la respuesta de `cc_staff_technician_route_day` (solo Administrador) a lo que usa el cálculo:
 * ubicaciones del técnico, citas y actividades de su agenda. null si la respuesta no tiene la forma esperada.
 */
export function adminRouteInputs(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const { locations, appointments, ignored } = data;
  if (!locations || typeof locations !== "object" || Array.isArray(locations)
    || !Array.isArray(appointments) || !Array.isArray(ignored)) return null;
  const preferences = {
    home: locations.home ?? null, keys: locations.keys ?? null, tourline: locations.tourline ?? null,
    margin: Number.isInteger(locations.margin) ? locations.margin : 10,
  };
  return { preferences, appointments, ignored };
}

/**
 * Decide si quien pide el cálculo de otro técnico es un Administrador activo, verificado y con sesión vigente
 * (misma comprobación que «parar piloto» y que el buscador de direcciones). Master y técnicos: 403.
 * @returns {Promise<null | {status: number, body: {error: string}}>} null si se permite
 */
export function adminRouteRejection(loadProfile, claims) {
  return adminSuggestRejection(loadProfile, claims);
}
