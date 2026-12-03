// CONFIRMAR_CITAS-048: el Administrador activo puede usar SOLO el buscador de direcciones (`suggest`, CartoCiudad,
// gratis) para escribir las direcciones de un técnico. Nunca el cálculo de rutas ni Geoapify, nunca Master ni técnicos
// ajenos a la lista. Misma comprobación de rol que `stop` (perfil propio con `cc_my_profile`, leído de la base).
import { canStopPilot } from "./pilot-control.mjs";

export const SUGGEST_DENIED = "Acceso denegado.";

/**
 * Decide si quien pide `suggest` es un Administrador activo, verificado y con sesión vigente.
 * @param {() => Promise<{data: unknown, error: unknown}>} loadProfile llamada a `cc_my_profile` con el cliente del usuario
 * @returns {Promise<null | {status: number, body: {error: string}}>} null si se permite
 */
export async function adminSuggestRejection(loadProfile, claims) {
  let result;
  try { result = await loadProfile(); } catch { result = { data: null, error: true }; }
  if (result?.error) return { status: 503, body: { error: "Servicio de rutas no disponible." } };
  if (!canStopPilot(result?.data, claims)) return { status: 403, body: { error: SUGGEST_DENIED } };
  return null;
}
