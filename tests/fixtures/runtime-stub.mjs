// Doble local de `supabase/functions/_shared/runtime.ts` para probar `my-routes-estimate/index.ts` con Node.
// Todo lo que hace el servidor real contra Supabase se anota en `globalThis.__edge` y lo responde la prueba.
const edge = () => globalThis.__edge;
export const jsonResponse = (_request, body, status = 200) => Response.json(body, { status });
export const preflightOrReject = () => null;
export async function currentUser() {
  if (!edge().user) throw new Error("unauthorized");
  return edge().user;
}
export function serviceClient() {
  return { rpc: async (name, args) => { edge().service.push([name, args]); return edge().serviceAnswer(name, args); } };
}
