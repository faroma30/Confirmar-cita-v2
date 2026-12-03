-- CONFIRMAR_CITAS-054: el último error del piloto de Mis rutas dice el PASO y el PROVEEDOR que falló (por ejemplo,
-- `geoapify_geocoding_timeout`), sin direcciones ni datos. Dos cambios en el mismo sitio:
--   1. `cc_route_pilot_report` acepta, además de sus cinco nombres de siempre, estos seis (Geoapify; búsqueda de dirección, ruta
--      y asistente de direcciones; tiempo de espera o no disponible). Ninguno de los nuevos detiene el piloto (solo
--      `provider_limited` y `route_estimate_exceeded` lo detienen, como antes).
--   2. La restricción `route_pilot_budget_last_error_check` de la fila única del piloto admite esos mismos seis nombres
--      (sin ella la base rechazaría el nombre nuevo). Los valores guardados ahora ('timeout', etc.) siguen siendo válidos.
-- Sin tablas, columnas ni políticas nuevas: `create or replace` conserva los permisos de la función. Si otra operación tiene
-- bloqueada la fila del piloto más de 5 s, la migración se aborta entera sin cambiar nada.
-- Vuelta atrás: rollback_20261203180000_pilot_fault_names_054.sql.
begin;
-- >>> cuerpo
set local lock_timeout = '5s';

alter table confirmar_citas.route_pilot_budget drop constraint route_pilot_budget_last_error_check;
alter table confirmar_citas.route_pilot_budget add constraint route_pilot_budget_last_error_check check (last_error = any (array[
  'quota', 'provider_limited', 'provider_unavailable', 'route_estimate_exceeded', 'timeout',
  'geoapify_geocoding_timeout', 'geoapify_geocoding_unavailable',
  'geoapify_routing_timeout', 'geoapify_routing_unavailable',
  'geoapify_autocomplete_timeout', 'geoapify_autocomplete_unavailable'
]));

create or replace function public.cc_route_pilot_report(p_actor uuid, p_lease uuid, p_error text)
returns boolean
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  if p_actor is null or p_lease is null or p_error is null or p_error not in (
    'quota', 'provider_limited', 'provider_unavailable', 'route_estimate_exceeded', 'timeout',
    'geoapify_geocoding_timeout', 'geoapify_geocoding_unavailable',
    'geoapify_routing_timeout', 'geoapify_routing_unavailable',
    'geoapify_autocomplete_timeout', 'geoapify_autocomplete_unavailable'
  ) then return false; end if;
  update confirmar_citas.route_pilot_budget
    set last_error = p_error, last_error_at = clock_timestamp(),
        stopped = stopped or p_error in ('provider_limited', 'route_estimate_exceeded')
    where singleton is true and actor = p_actor and lease = p_lease;
  return found;
end;
$$;

-- <<< cuerpo
commit;
