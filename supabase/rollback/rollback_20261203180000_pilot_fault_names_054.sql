-- Vuelta atrás de 20261203180000_pilot_fault_names_054.sql: la restricción y `cc_route_pilot_report` como estaban (cinco nombres).
-- Un último error ya guardado con un nombre nuevo se cambia antes a su equivalente de siempre ('timeout' o 'provider_unavailable').
begin;
-- >>> cuerpo
set local lock_timeout = '5s';

update confirmar_citas.route_pilot_budget
  set last_error = case when last_error like '%\_timeout' then 'timeout' else 'provider_unavailable' end
  where last_error like 'geoapify\_%';

alter table confirmar_citas.route_pilot_budget drop constraint route_pilot_budget_last_error_check;
alter table confirmar_citas.route_pilot_budget add constraint route_pilot_budget_last_error_check check (last_error = any (array[
  'quota', 'provider_limited', 'provider_unavailable', 'route_estimate_exceeded', 'timeout'
]));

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
