-- CONFIRMAR_CITAS-058: el piloto de Mis rutas deja de quedarse parado días por un rechazo puntual de Geoapify.
--   * Guarda el último rechazo (código HTTP 401/403/429, paso y hora; sin direcciones ni claves).
--   * 429 (demasiadas consultas) = PAUSA que vuelve sola, creciente (15 min, 1 h, 2 h, 4 h; sube si el anterior 429 fue hace
--     menos de 12 h): nunca deja el piloto parado.
--   * 401/403 (clave rechazada) = PARADA con aviso, y una sola comprobación al día (`cc_route_pilot_recheck_claim`) por la que la
--     función Edge intenta reactivarlo si la clave vuelve a funcionar.
--   * `cc_route_pilot_resume`: «Reactivar piloto» del Administrador (mismo efecto que `cc_route_pilot_configure(<consumo>, false)`).
--   * `cc_route_pilot_status` añade campos (los de siempre no cambian) y `cc_route_budget_end` ya no acorta una pausa más larga.
-- No cambia ningún límite (1.000 créditos, 200 consultas, 2.500 compartidos). Funciones nuevas solo para service_role.
-- Vuelta atrás: rollback_20261212100000_pilot_rejections_058.sql.
begin;
-- >>> cuerpo
set local lock_timeout = '5s';

alter table confirmar_citas.route_pilot_budget
  add column if not exists last_rejection_http smallint,
  add column if not exists last_rejection_stage text,
  add column if not exists last_rejection_at timestamptz,
  add column if not exists rate_pause_level smallint not null default 0,
  add column if not exists recheck_due_at timestamptz;
alter table confirmar_citas.route_pilot_budget
  add constraint route_pilot_budget_rejection_check check (
    (last_rejection_http is null or last_rejection_http in (401, 403, 429))
    and (last_rejection_stage is null or last_rejection_stage in ('geocoding', 'routing', 'autocomplete'))
    and rate_pause_level between 0 and 4);

create or replace function public.cc_route_pilot_reject(p_actor uuid, p_lease uuid, p_http integer, p_stage text)
returns boolean
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  pilot confirmar_citas.route_pilot_budget%rowtype;
  stamp timestamptz;
  v_level integer;
  v_pause interval;
begin
  if p_actor is null or p_lease is null or p_http is null or p_http not in (401, 403, 429)
    or p_stage is null or p_stage not in ('geocoding', 'routing', 'autocomplete') then
    return false;
  end if;
  -- Same lock order as the other functions: pilot row first, then the shared budget row.
  select * into pilot from confirmar_citas.route_pilot_budget
    where singleton is true and actor = p_actor and lease = p_lease for update;
  if not found then return false; end if;
  stamp := clock_timestamp();
  if p_http = 429 then
    v_level := case when pilot.last_rejection_http = 429 and pilot.last_rejection_at > stamp - interval '12 hours'
      then least(pilot.rate_pause_level + 1, 4) else 1 end;
    v_pause := (array[interval '15 minutes', interval '1 hour', interval '2 hours', interval '4 hours'])[v_level];
    update confirmar_citas.route_pilot_budget
      set last_error = 'provider_limited', last_error_at = stamp, last_rejection_http = 429,
          last_rejection_stage = p_stage, last_rejection_at = stamp, rate_pause_level = v_level
      where singleton is true;
    update confirmar_citas.route_budget_lock
      set paused_until = greatest(coalesce(paused_until, stamp), stamp + v_pause)
      where singleton is true;
  else
    update confirmar_citas.route_pilot_budget
      set last_error = 'provider_limited', last_error_at = stamp, stopped = true, last_rejection_http = p_http,
          last_rejection_stage = p_stage, last_rejection_at = stamp, recheck_due_at = stamp + interval '24 hours'
      where singleton is true;
  end if;
  return true;
end;
$$;

create or replace function public.cc_route_pilot_recheck_claim()
returns integer
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  pilot confirmar_citas.route_pilot_budget%rowtype;
  stamp timestamptz;
begin
  select * into pilot from confirmar_citas.route_pilot_budget where singleton is true for update;
  stamp := clock_timestamp();
  if not found or pilot.stopped is not true or coalesce(pilot.last_rejection_http, 0) not in (401, 403)
    or pilot.recheck_due_at is null or pilot.recheck_due_at > stamp
    or pilot.external_usage is null or pilot.external_usage not between 0 and 2950 then
    return null;
  end if;
  update confirmar_citas.route_pilot_budget set recheck_due_at = stamp + interval '24 hours' where singleton is true;
  return pilot.external_usage;
end;
$$;

create or replace function public.cc_route_pilot_resume()
returns boolean
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_usage integer;
begin
  select external_usage into v_usage from confirmar_citas.route_pilot_budget where singleton is true for update;
  if v_usage is null or v_usage not between 0 and 2950 then return false; end if;
  update confirmar_citas.route_pilot_budget
    set stopped = false, quota_verified_at = clock_timestamp(), rate_pause_level = 0, recheck_due_at = null
    where singleton is true;
  update confirmar_citas.route_budget_lock set paused_until = null where singleton is true;
  return true;
end;
$$;

revoke all on function public.cc_route_pilot_reject(uuid, uuid, integer, text) from public, anon, authenticated;
revoke all on function public.cc_route_pilot_recheck_claim() from public, anon, authenticated;
revoke all on function public.cc_route_pilot_resume() from public, anon, authenticated;
grant execute on function public.cc_route_pilot_reject(uuid, uuid, integer, text) to service_role;
grant execute on function public.cc_route_pilot_recheck_claim() to service_role;
grant execute on function public.cc_route_pilot_resume() to service_role;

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
    'lastErrorAt', p.last_error_at,
    'lastRejectionHttp', p.last_rejection_http,
    'lastRejectionStage', p.last_rejection_stage,
    'lastRejectionAt', p.last_rejection_at,
    'pausedUntil', case when l.paused_until > statement_timestamp() then l.paused_until end,
    'recheckDueAt', p.recheck_due_at
  )
  from confirmar_citas.route_pilot_budget p
  cross join lateral confirmar_citas.route_pilot_usage(statement_timestamp()) usage
  cross join confirmar_citas.route_pilot_limits caps
  cross join confirmar_citas.route_budget_lock l
  where p.singleton is true and caps.singleton is true and l.singleton is true;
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
  -- 058: a longer pause set by cc_route_pilot_reject is never shortened.
  update confirmar_citas.route_budget_lock
    set lease = null, lease_until = null, paused_until = case when p_provider_limited
      then greatest(coalesce(paused_until, clock_timestamp()), clock_timestamp() + interval '15 minutes') else paused_until end
    where lease = p_lease;
end;
$$;

-- <<< cuerpo
commit;
