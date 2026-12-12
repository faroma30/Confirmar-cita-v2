-- Vuelta atrás de 20261212100000_pilot_rejections_058.sql: deja `cc_route_pilot_status` y `cc_route_budget_end` como estaban
-- (las que dejó 20261120050000), borra las tres funciones nuevas y las columnas y la restricción añadidas.
begin;
-- >>> cuerpo
set local lock_timeout = '5s';

create or replace function public.cc_route_pilot_status()
returns jsonb
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $$
  select jsonb_build_object(
    'active', not p.stopped and coalesce(p.quota_verified_at > statement_timestamp() - interval '24 hours', false),
    'stopped', p.stopped,
    'creditsReserved24h', usage.credits,
    'creditsLimit24h', caps.credits_24h,
    'routingRequests24h', usage.routing_requests,
    'routingRequestsLimit24h', caps.routing_24h,
    'externalUsageAtVerification', p.external_usage,
    'quotaVerifiedAt', p.quota_verified_at,
    'lastError', p.last_error,
    'lastErrorAt', p.last_error_at
  )
  from confirmar_citas.route_pilot_budget p
  cross join lateral confirmar_citas.route_pilot_usage(statement_timestamp()) usage
  cross join confirmar_citas.route_pilot_limits caps
  where p.singleton is true and caps.singleton is true;
$$;

create or replace function public.cc_route_budget_end(p_lease uuid, p_provider_limited boolean default false)
returns void
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  if p_lease is null then return; end if;
  -- Same lock order as cc_route_pilot_begin/charge: pilot row first, then the shared budget row.
  update confirmar_citas.route_pilot_budget
    set actor = null, lease = null, operation = null
    where singleton is true and lease = p_lease;
  update confirmar_citas.route_budget_lock
    set lease = null, lease_until = null, paused_until = case when p_provider_limited
      then clock_timestamp() + interval '15 minutes' else paused_until end
    where lease = p_lease;
end;
$$;

drop function if exists public.cc_route_pilot_reject(uuid, uuid, integer, text);
drop function if exists public.cc_route_pilot_recheck_claim();
drop function if exists public.cc_route_pilot_resume();
alter table confirmar_citas.route_pilot_budget drop constraint if exists route_pilot_budget_rejection_check;
alter table confirmar_citas.route_pilot_budget
  drop column if exists last_rejection_http,
  drop column if exists last_rejection_stage,
  drop column if exists last_rejection_at,
  drop column if exists rate_pause_level,
  drop column if exists recheck_due_at;

-- <<< cuerpo
commit;
