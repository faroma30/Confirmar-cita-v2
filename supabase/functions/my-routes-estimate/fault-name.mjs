// CONFIRMAR_CITAS-054: nombre estable (sin direcciones ni datos) del último error del piloto cuando falla una llamada
// al proveedor: paso (geocoding / routing / autocomplete) y proveedor (Geoapify) en el propio nombre. La base solo
// acepta los nombres de la lista de `cc_route_pilot_report` (migración 20261203180000).
export const FAULT_STAGES = ["geocoding", "routing", "autocomplete"];
export const FAULT_NAMES = FAULT_STAGES.flatMap(stage => [`geoapify_${stage}_timeout`, `geoapify_${stage}_unavailable`]);

/** Nombre del error del piloto para un fallo `{ stage, kind }` del proveedor, o null si no es de esos pasos. */
export function faultName(fault) {
  if (!fault || typeof fault !== "object" || !FAULT_STAGES.includes(fault.stage)) return null;
  return `geoapify_${fault.stage}_${fault.kind === "timeout" || fault.kind === "deadline" ? "timeout" : "unavailable"}`;
}
