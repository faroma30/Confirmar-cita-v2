// CONFIRMAR_CITAS-062: registro de la actividad de uso (quién entra y qué hace). SOLO hechos: tipo, hora (la pone el servidor) y, si acaso,
// un número o un resultado cerrado. Nunca datos de clientes, direcciones, teléfonos, redes, contraseñas, números de serie ni fotos.
// Registrar NUNCA frena ni rompe la app: todo es «disparar y olvidar», con límite de tiempo, y un fallo se pierde sin avisar.

export const USAGE_KINDS = Object.freeze(["entry", "sign_out", "toa_import", "whatsapp", "appointment_status", "route_calc", "tool_wifi", "tool_label", "addresses"]);
export const USAGE_OUTCOMES = Object.freeze(["calculated", "partial", "error", "pending", "confirmed", "cancelled"]);
export const USAGE_ROLES = Object.freeze(["technician", "master"]);
export const ENTRY_EVERY_MS = 30 * 60 * 1000;
export const USAGE_TIMEOUT_MS = 4000;
const THROTTLED = new Set(["entry", "tool_wifi", "tool_label"]);
export const entryKey = userId => `cc-v2-usage-${userId}`;

/**
 * @param {{ rpc: (name: string, args: object) => Promise<any>, getProfile: () => any, getUserId: () => string|undefined, storage?: Storage|null,
 *   now?: () => number }} deps
 */
export function createUsageLogger({ rpc, getProfile, getUserId, storage = null, now = () => Date.now() }) {
  const memory = new Map();
  const lastOf = (userId, kind) => {
    const key = `${entryKey(userId)}-${kind}`;
    let value = memory.get(key);
    if (value === undefined && storage) { try { const saved = Number(storage.getItem(key)); value = Number.isFinite(saved) && saved > 0 ? saved : undefined; } catch { value = undefined; } }
    return value;
  };
  const remember = (userId, kind, at) => {
    const key = `${entryKey(userId)}-${kind}`;
    memory.set(key, at);
    if (storage) { try { storage.setItem(key, String(at)); } catch { /* sin almacenamiento */ } }
  };
  /** @returns {Promise<boolean>} true si se envió; nunca rechaza. */
  async function log(kind, { quantity = null, outcome = null } = {}) {
    try {
      const profile = getProfile();
      const userId = getUserId();
      if (!userId || !profile || profile.status !== "active" || !USAGE_ROLES.includes(profile.role)) return false;
      if (!USAGE_KINDS.includes(kind)) return false;
      const count = Number.isInteger(quantity) && quantity >= 0 && quantity <= 999 ? quantity : null;
      const result = USAGE_OUTCOMES.includes(outcome) ? outcome : null;
      const at = now();
      if (THROTTLED.has(kind)) {
        const previous = lastOf(userId, kind);
        if (previous !== undefined && at - previous < ENTRY_EVERY_MS) return false;
        remember(userId, kind, at);
      }
      const sent = rpc("cc_log_usage", { p_kind: kind, p_quantity: count, p_outcome: result });
      await Promise.race([Promise.resolve(sent).catch(() => null), new Promise(resolve => setTimeout(resolve, USAGE_TIMEOUT_MS))]);
      return true;
    } catch { return false; }
  }
  return { log };
}
