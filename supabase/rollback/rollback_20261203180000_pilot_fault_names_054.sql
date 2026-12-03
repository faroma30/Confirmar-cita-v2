-- Vuelta atrás de 20261203180000_pilot_fault_names_054.sql: `cc_route_pilot_report` como estaba (cinco nombres).
-- Los últimos errores ya guardados con los nombres nuevos se quedan como texto (la aplicación los muestra tal cual).
begin;
-- >>> cuerpo
create or replace function public.cc_route_pilot_report(p_actor uuid, p_lease uuid, p_error text)
returns boolean
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  if p_actor is null or p_lease is null or p_error is null or p_error not in (
    'quota', 'provider_limited', 'provider_unavailable', 'route_estimate_exceeded', 'timeout'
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
