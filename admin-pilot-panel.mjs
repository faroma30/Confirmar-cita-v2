// CONFIRMAR_CITAS-058: el Administrador ve si el piloto de rutas está parado o en pausa (y por qué) y puede reactivarlo.
// Solo lo OFRECE: la función Edge y la base vuelven a exigir el rol (403 para técnicos y Master). No toca ningún límite.
import { describePilot } from "./my-routes-pilot.mjs?v=3routes48";

export const startConfirmation = "Reactivar el piloto permite calcular rutas otra vez a todos los técnicos. No cambia ningún límite "
  + "(1.000 créditos y 200 consultas al día). ¿Continuar?";

/**
 * @param {{ invoke: Function|null, getUser: Function, role: () => string, line: () => any, button: () => any,
 *   result: () => any, confirmAction?: Function|null, now?: () => Date, current: () => number, busy?: () => boolean }} deps
 */
export function createAdminPilotPanel({ invoke, getUser, role, line, button, result, confirmAction = null, now = () => new Date(), current, busy = () => false,
  onState = null, alwaysShow = false }) {
  let state = null;
  function show(data) {
    const text = line(), action = button();
    if (!text || !action) return;
    const described = role() === "admin" ? describePilot(data, now()) : null;
    state = described;
    const problem = Boolean(described) && !described.canCalculate;
    // 060: en el inicio del Administrador el texto se enseña siempre (también con el piloto activo) y avisa del estado a quien lo pida.
    const visible = alwaysShow ? Boolean(described) : problem;
    text.classList.toggle("hidden", !visible);
    text.textContent = visible ? (alwaysShow ? [described.message, ...described.lines] : [described.message, ...described.lines.slice(0, 1)]).join(" ") : "";
    action.classList.toggle("hidden", !(problem && described.canStart));
    onState?.(described, data);
  }
  async function call(operation) {
    try {
      const response = await invoke("my-routes-estimate", { body: { operation, expectedActor: getUser().id } });
      return response?.error ? null : response?.data ?? null;
    } catch { return null; }
  }
  return {
    reset() { state = null; line()?.classList.add("hidden"); button()?.classList.add("hidden"); },
    async refresh() {
      if (role() !== "admin" || !invoke || !getUser()?.id || !line()) return;
      const run = current();
      const data = await call("status");
      if (run === current()) show(data);
    },
    async start() {
      if (role() !== "admin" || !invoke || !state?.canStart || busy()) return;
      if (confirmAction && !confirmAction(startConfirmation)) return;
      const run = current();
      result().textContent = "Reactivando el piloto…";
      const data = await call("start");
      if (run !== current()) return;
      if (!data) { result().textContent = "No se pudo reactivar el piloto. Vuelve a intentarlo."; return; }
      show(data);
      result().textContent = describePilot(data, now())?.canCalculate
        ? "Piloto reactivado: ya se puede calcular." : "Se intentó reactivar el piloto, pero sigue sin poder calcular.";
    },
  };
}
