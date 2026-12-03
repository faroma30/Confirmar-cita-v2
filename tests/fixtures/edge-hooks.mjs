// Solo para pruebas: cambia el módulo de ejecución de Supabase de la función Edge por un doble local (sin red ni Deno).
export async function resolve(specifier, context, next) {
  if (specifier.endsWith("_shared/runtime.ts")) {
    return { url: new URL("./runtime-stub.mjs", import.meta.url).href, shortCircuit: true };
  }
  return next(specifier, context);
}
