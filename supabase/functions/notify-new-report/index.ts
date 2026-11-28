import { env, serviceClient } from "../_shared/runtime.ts";
import { createNotifyHandler } from "./core.mjs";

// CONFIRMAR_CITAS-041. Se despliega con --no-verify-jwt: la llama el disparador de la base (pg_net), sin
// sesión de usuario. La autorización es la clave interna del almacén de secretos de la base, que comprueba
// cc_push_claim. Los logs solo llevan recuentos y códigos de estado.
Deno.serve(createNotifyHandler({
  rpc: (name: string, args: Record<string, unknown>) => serviceClient().rpc(name, args),
  vapid: () => ({
    publicKey: env("CC_PUSH_VAPID_PUBLIC"),
    privateKey: env("CC_PUSH_VAPID_PRIVATE"),
    subject: env("CC_PUSH_VAPID_SUBJECT"),
  }),
  fetch: (url: string, init: RequestInit) => fetch(url, init),
  log: (entry: Record<string, unknown>) => console.log("notify-new-report", JSON.stringify(entry)),
}));
