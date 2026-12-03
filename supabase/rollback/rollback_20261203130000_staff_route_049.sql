-- =====================================================================================
-- VUELTA ATRÁS de 20261203130000_staff_route_049.sql (CONFIRMAR_CITAS-049). Solo Supabase de la V2.
-- Quita las tres funciones públicas nuevas y la auxiliar, y deja `cc_staff_technician_route_day` como en el 048
-- (Administrador y Master del equipo). No toca tablas, datos ni ninguna función del técnico. Los cálculos guardados
-- por el Administrador son filas normales de `route_saved_day` (el técnico las ve igual): no se borran.
-- =====================================================================================
begin;
-- >>> cuerpo
drop function if exists public.cc_admin_save_technician_route_day(uuid, date, jsonb);
drop function if exists public.cc_master_route_leg_results(uuid, date, jsonb);
drop function if exists public.cc_master_technician_route_day(uuid, date);
drop function if exists confirmar_citas.route_location_text(jsonb);
create or replace function public.cc_staff_technician_route_day(p_technician_id uuid, p_work_date date)
returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog, confirmar_citas, pg_temp
as $$
declare
  v_role confirmar_citas.app_role;
  v_today date := (statement_timestamp() at time zone 'Europe/Madrid')::date;
  v_appointments jsonb;
  v_ignored jsonb;
  v_legs jsonb;
  v_preferences jsonb;
begin
  v_role := confirmar_citas.current_app_role();
  if auth.uid() is null or p_technician_id is null or not confirmar_citas.is_active_account()
     or v_role is null or v_role::text not in ('admin', 'master')
     or not exists (select 1 from confirmar_citas.profiles p where p.user_id = p_technician_id and p.role = 'technician')
     or (v_role::text = 'master' and not confirmar_citas.is_technician_in_my_team(p_technician_id)) then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if p_work_date is null or p_work_date < v_today or p_work_date > v_today + 1 then
    raise exception 'invalid route day' using errcode = '22023';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', a.id, 'scheduled_time', to_char(a.scheduled_time, 'HH24:MI'),
    'scheduled_end_time', to_char(d.oracle_end_time, 'HH24:MI'), 'population', a.population,
    'status', a.status::text, 'source_missing', a.source_missing,
    'full_address', coalesce(d.full_address, ''), 'postal_code', coalesce(d.postal_code, '')
  ) order by a.scheduled_time, a.id), '[]'::jsonb)
  into v_appointments
  from confirmar_citas.appointments a
  left join confirmar_citas.appointment_private_data d
    on d.appointment_id = a.id and d.technician_id = p_technician_id
  where a.technician_id = p_technician_id and a.work_date = p_work_date
    and a.oracle_released_source_key is null and a.work_date >= confirmar_citas.sync_cutoff()
    and a.team_id is not null
    and (v_role::text = 'admin' or confirmar_citas.is_team_master(a.team_id));

  select coalesce(u.ignored_by_work_date -> p_work_date::text, '[]'::jsonb)
  into v_ignored
  from (select 1) as one
  left join confirmar_citas.user_preferences u on u.user_id = p_technician_id;

  select coalesce(
    (select d.legs from confirmar_citas.route_saved_day d
      where d.technician_id = p_technician_id and d.work_date = p_work_date), '[]'::jsonb)
  into v_legs;

  select jsonb_build_object('home', p.home_location, 'keys', p.key_pickup_location,
    'tourline', p.tourline_location, 'margin', p.margin_minutes)
  into v_preferences
  from confirmar_citas.technician_route_preferences p
  where p.technician_id = p_technician_id;

  return jsonb_build_object(
    'appointments', v_appointments,
    'ignored', coalesce(v_ignored, '[]'::jsonb),
    'legs', v_legs,
    'locations', coalesce(v_preferences, '{"home":null,"keys":null,"tourline":null,"margin":10}'::jsonb));
end;
$$;

-- <<< cuerpo
commit;
