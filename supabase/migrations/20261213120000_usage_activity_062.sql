-- CONFIRMAR_CITAS-062: actividad de uso de técnicos y Masters (quién entra y qué hace), con filtros, para el Administrador.
--   * Tabla `confirmar_citas.usage_events`: SOLO hechos (persona, rol, equipos, tipo, hora y, si acaso, un número o un resultado).
--     Sin teléfonos, nombres de clientes, direcciones, ubicaciones, matrículas, contraseñas, números de serie ni fotos.
--     RLS activada y sin permisos para anon/authenticated: solo se toca por las funciones de abajo.
--   * `cc_log_usage`: la persona registra lo suyo (técnico o Master activo; el Administrador no se registra). Una entrada cada 30 min
--     por persona, tope de 400 eventos al día por persona, tipos y resultados cerrados. Devuelve false (sin error) si no registra.
--   * `cc_usage_activity`: lectura paginada con filtros (persona, rol, tipo, día Europe/Madrid) y, para el Administrador, junto con el
--     historial de gestión que ya existe (`audit_logs`). Administrador: todo; Master: la suya y la de los técnicos de SUS equipos (sin
--     historial de gestión); técnico y cualquier otro: 42501. Solo los últimos 30 días.
--   * `cc_usage_last_entries`: última entrada de cada persona visible (mismas reglas de visibilidad).
--   * Retención de 30 días: cada alta borra hasta 200 eventos más antiguos y las lecturas solo ven los últimos 30 días.
-- No toca ninguna tabla, función ni política existente; no cambia la retención de 3 días de las citas ni el historial de gestión.
-- Vuelta atrás: rollback_20261213120000_usage_activity_062.sql.
begin;
-- >>> cuerpo
set local lock_timeout = '5s';

create table confirmar_citas.usage_events (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default clock_timestamp(),
  user_id uuid not null references confirmar_citas.profiles(user_id) on delete cascade,
  role confirmar_citas.app_role not null,
  team_ids uuid[] not null default '{}',
  kind text not null,
  quantity smallint,
  outcome text,
  constraint usage_events_kind_check check (kind in ('entry', 'sign_out', 'toa_import', 'whatsapp', 'appointment_status',
    'route_calc', 'tool_wifi', 'tool_label', 'addresses')),
  constraint usage_events_quantity_check check (quantity is null or quantity between 0 and 999),
  constraint usage_events_outcome_check check (outcome is null or outcome in ('calculated', 'partial', 'error', 'pending', 'confirmed', 'cancelled')),
  constraint usage_events_role_check check (role::text in ('master', 'technician'))
);
create index usage_events_created_idx on confirmar_citas.usage_events (created_at desc, id desc);
create index usage_events_user_idx on confirmar_citas.usage_events (user_id, created_at desc);
create index usage_events_entry_idx on confirmar_citas.usage_events (user_id, created_at desc) where kind = 'entry';
alter table confirmar_citas.usage_events enable row level security;
revoke all on table confirmar_citas.usage_events from public, anon, authenticated, service_role;

create function public.cc_log_usage(p_kind text, p_quantity integer default null, p_outcome text default null)
returns boolean
language plpgsql security definer
set search_path = pg_catalog, confirmar_citas, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_role confirmar_citas.app_role;
  v_teams uuid[];
  v_now timestamptz := clock_timestamp();
begin
  if v_uid is null or not confirmar_citas.is_active_account() then return false; end if;
  v_role := confirmar_citas.current_app_role();
  if v_role is null or v_role::text not in ('master', 'technician') then return false; end if;
  if p_kind is null or p_kind not in ('entry', 'sign_out', 'toa_import', 'whatsapp', 'appointment_status',
      'route_calc', 'tool_wifi', 'tool_label', 'addresses') then return false; end if;
  if p_quantity is not null and p_quantity not between 0 and 999 then return false; end if;
  if p_outcome is not null and p_outcome not in ('calculated', 'partial', 'error', 'pending', 'confirmed', 'cancelled') then return false; end if;
  -- Una entrada cada 30 minutos por persona y como mucho 400 eventos al día: la actividad nunca crece sin control.
  if p_kind = 'entry' and exists (select 1 from confirmar_citas.usage_events e
      where e.user_id = v_uid and e.kind = 'entry' and e.created_at > v_now - interval '30 minutes') then return false; end if;
  if (select count(*) from confirmar_citas.usage_events e where e.user_id = v_uid and e.created_at > v_now - interval '24 hours') >= 400 then
    return false;
  end if;
  select coalesce(array_agg(m.team_id order by m.team_id), '{}') into v_teams
    from confirmar_citas.team_members m where m.user_id = v_uid and m.status = 'active';
  insert into confirmar_citas.usage_events(created_at, user_id, role, team_ids, kind, quantity, outcome)
    values (v_now, v_uid, v_role, v_teams, p_kind, p_quantity::smallint, p_outcome);
  -- Retención: 30 días. Cada alta limpia un lote de lo antiguo (nunca hace esperar: como mucho 200 filas).
  delete from confirmar_citas.usage_events where id in (
    select e.id from confirmar_citas.usage_events e where e.created_at < v_now - interval '30 days' order by e.id limit 200);
  return true;
end;
$$;

create function public.cc_usage_activity(p_limit integer default 20, p_offset integer default 0, p_user_id uuid default null,
  p_role text default null, p_kind text default null, p_day date default null)
returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog, confirmar_citas, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_role confirmar_citas.app_role;
  v_limit integer := greatest(1, least(coalesce(p_limit, 20), 50));
  v_offset integer := greatest(0, least(coalesce(p_offset, 0), 10000));
  v_since timestamptz := clock_timestamp() - interval '30 days';
  v_result jsonb;
begin
  v_role := confirmar_citas.current_app_role();
  if v_uid is null or not confirmar_citas.is_active_account() or v_role is null or v_role::text not in ('admin', 'master') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if p_role is not null and p_role not in ('master', 'technician') then
    raise exception 'invalid role' using errcode = '22023';
  end if;
  if p_kind is not null and p_kind not in ('entries', 'routes', 'appointments', 'tools', 'management') then
    raise exception 'invalid kind' using errcode = '22023';
  end if;

  with usage_rows as (
    select 'u' || e.id::text as rid, 'usage'::text as source, e.created_at, e.kind as what, e.user_id as subject_id,
           e.role::text as subject_role, e.quantity, e.outcome, null::uuid as actor_id, e.team_ids,
           case e.kind when 'entry' then 'entries' when 'sign_out' then 'entries'
                       when 'toa_import' then 'routes' when 'route_calc' then 'routes' when 'addresses' then 'routes'
                       when 'whatsapp' then 'appointments' when 'appointment_status' then 'appointments'
                       else 'tools' end as grp
    from confirmar_citas.usage_events e
    where e.created_at >= v_since
      and (v_role::text = 'admin' or e.user_id = v_uid or confirmar_citas.is_technician_in_my_team(e.user_id))
  ), audit_rows as (
    select 'a' || l.id::text as rid, 'audit'::text as source, l.created_at, l.action as what,
           case when l.target_type = 'team' then null::uuid else l.target_id end as subject_id,
           (select p.role::text from confirmar_citas.profiles p where p.user_id = case when l.target_type = 'team' then null else l.target_id end) as subject_role,
           null::smallint as quantity, null::text as outcome, l.actor_id,
           case when coalesce(case when l.target_type = 'team' then l.target_id else l.team_id end, null) is null then '{}'::uuid[]
                else array[case when l.target_type = 'team' then l.target_id else l.team_id end] end as team_ids,
           'management'::text as grp
    from confirmar_citas.audit_logs l
    where v_role::text = 'admin' and l.created_at >= v_since
      and l.action in ('account_created', 'account_status_changed', 'credential_reset_started', 'credential_reset_completed', 'team_created',
        'team_renamed', 'team_activated', 'team_deactivated', 'master_team_assigned', 'master_team_removed',
        'technician_team_activated', 'technician_team_deactivated')
  ), feed as (
    select * from usage_rows union all select * from audit_rows
  ), filtered as (
    select f.* from feed f
    where (p_user_id is null or f.subject_id = p_user_id or (f.source = 'audit' and f.actor_id = p_user_id))
      and (p_role is null or f.subject_role = p_role)
      and (p_kind is null or f.grp = p_kind)
      and (p_day is null or (f.created_at at time zone 'Europe/Madrid')::date = p_day)
  ), page as (
    select * from filtered order by created_at desc, rid desc limit v_limit offset v_offset
  )
  select jsonb_build_object(
    'total', (select count(*) from filtered),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'source', g.source, 'created_at', g.created_at, 'kind', g.what, 'user_id', g.subject_id,
        'user_name', s.display_name, 'role', g.subject_role, 'quantity', g.quantity, 'outcome', g.outcome,
        'actor', actor.display_name,
        'teams', coalesce((select jsonb_agg(t.name order by t.name) from confirmar_citas.teams t where t.id = any(g.team_ids)), '[]'::jsonb)
      ) order by g.created_at desc, g.rid desc)
      from page g
      left join confirmar_citas.profiles s on s.user_id = g.subject_id
      left join confirmar_citas.profiles actor on actor.user_id = g.actor_id
    ), '[]'::jsonb))
  into v_result;
  return v_result;
end;
$$;

create function public.cc_usage_last_entries()
returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog, confirmar_citas, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_role confirmar_citas.app_role;
  v_since timestamptz := clock_timestamp() - interval '30 days';
begin
  v_role := confirmar_citas.current_app_role();
  if v_uid is null or not confirmar_citas.is_active_account() or v_role is null or v_role::text not in ('admin', 'master') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('user_id', x.user_id, 'last_entry_at', x.last_at))
    from (
      select e.user_id, max(e.created_at) as last_at
      from confirmar_citas.usage_events e
      where e.kind = 'entry' and e.created_at >= v_since
        and (v_role::text = 'admin' or e.user_id = v_uid or confirmar_citas.is_technician_in_my_team(e.user_id))
      group by e.user_id
    ) x
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.cc_log_usage(text, integer, text) from public, anon, authenticated, service_role;
revoke all on function public.cc_usage_activity(integer, integer, uuid, text, text, date) from public, anon, authenticated, service_role;
revoke all on function public.cc_usage_last_entries() from public, anon, authenticated, service_role;
grant execute on function public.cc_log_usage(text, integer, text) to authenticated;
grant execute on function public.cc_usage_activity(integer, integer, uuid, text, text, date) to authenticated;
grant execute on function public.cc_usage_last_entries() to authenticated;

-- <<< cuerpo
commit;
