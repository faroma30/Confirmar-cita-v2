-- CONFIRMAR_CITAS-049: «Ver Mis rutas» con el jefe de equipo (Master) sin que las direcciones PRIVADAS del técnico
-- (domicilio, recogida de llaves, Tourline) salgan de la base, y recálculo de la ruta de un técnico por el Administrador.
-- Cuatro cambios, todos funciones (ninguna tabla, columna ni política RLS, ni función del técnico):
--   1. `cc_staff_technician_route_day` (048): pasa a ser SOLO del Administrador (antes también del Master).
--   2. `cc_master_technician_route_day` (nueva, lectura): para el Master del equipo del técnico. Devuelve las citas con su
--      dirección (sin teléfono, notas, motivo de cancelación ni referencia de prospecto), las actividades guardadas del
--      técnico (solo hora, tipo y dirección: sin nombre ni teléfono) y las ubicaciones privadas SUSTITUIDAS por marcas
--      fijas («Casa privada», «Recogida de llaves privada», «Tourline privada»). Ninguna dirección privada sale de la base
--      (tampoco la que viniera repetida en una cita o en una actividad: se sustituye por la marca). No devuelve huellas.
--   3. `cc_master_route_leg_results` (nueva, lectura): el casado de cada tramo con el cálculo guardado se hace DENTRO de la
--      base. El navegador manda, por tramo, los cuatro textos de su huella (con las marcas fijas donde iría una
--      dirección privada); la base las cambia por las direcciones reales, calcula las huellas SHA-256 con el mismo
--      formato que Mis rutas y devuelve solo el resultado (minutos, kilómetros, hora de cálculo y códigos), sin huellas.
--   4. `cc_admin_save_technician_route_day` (nueva, escritura): el Administrador guarda el cálculo de un técnico (hoy o
--      mañana) en su `route_saved_day`, con las mismas validaciones que `cc_save_my_route_day` del técnico.
-- No registra valores. Vuelta atrás: rollback_20261203130000_staff_route_049.sql.
begin;
-- >>> cuerpo
-- Texto de una ubicación como `formatRouteLocation` de la aplicación (calle y número, código postal, población y provincia).
create function confirmar_citas.route_location_text(p_location jsonb)
returns text
language sql immutable
set search_path = pg_catalog, pg_temp
as $$
  select case when p_location is null or jsonb_typeof(p_location) is distinct from 'object' then ''
    else coalesce((
      select string_agg(v.part, ', ' order by v.ord)
      from (values
        (1, nullif(concat_ws(' ', nullif(p_location ->> 'street', ''), nullif(p_location ->> 'number', '')), '')),
        (2, nullif(p_location ->> 'postalCode', '')),
        (3, nullif(case when coalesce(p_location ->> 'province', '') <> ''
              then (p_location ->> 'municipality') || ' (' || (p_location ->> 'province') || ')'
              else p_location ->> 'municipality' end, ''))
      ) as v(ord, part)
      where v.part is not null), '')
  end;
$$;

-- 1. Solo el Administrador (antes también el Master del equipo: ahora lo hace la función nueva).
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
     or v_role is null or v_role::text <> 'admin'
     or not exists (select 1 from confirmar_citas.profiles p where p.user_id = p_technician_id and p.role = 'technician') then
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
    and a.team_id is not null;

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

-- 2. Master del equipo del técnico: la ruta del día sin direcciones privadas.
create function public.cc_master_technician_route_day(p_technician_id uuid, p_work_date date)
returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog, confirmar_citas, pg_temp
as $$
declare
  v_today date := (statement_timestamp() at time zone 'Europe/Madrid')::date;
  v_pref record;
  v_home text := '';
  v_keys text := '';
  v_tour text := '';
  v_ph_home constant text := 'Casa privada, oculta';
  v_ph_keys constant text := 'Recogida de llaves privada, oculta';
  v_ph_tour constant text := 'Tourline privada, oculta';
  v_appointments jsonb;
  v_ignored jsonb;
  v_raw_ignored jsonb;
  v_locations jsonb;
begin
  if auth.uid() is null or p_technician_id is null or not confirmar_citas.is_active_account()
     or confirmar_citas.current_app_role()::text is distinct from 'master'
     or not exists (select 1 from confirmar_citas.profiles p where p.user_id = p_technician_id and p.role = 'technician')
     or not confirmar_citas.is_technician_in_my_team(p_technician_id) then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if p_work_date is null or p_work_date < v_today or p_work_date > v_today + 1 then
    raise exception 'invalid route day' using errcode = '22023';
  end if;

  select p.home_location, p.key_pickup_location, p.tourline_location, p.margin_minutes into v_pref
  from confirmar_citas.technician_route_preferences p where p.technician_id = p_technician_id;
  v_home := confirmar_citas.route_location_text(v_pref.home_location);
  v_keys := confirmar_citas.route_location_text(v_pref.key_pickup_location);
  v_tour := confirmar_citas.route_location_text(v_pref.tourline_location);

  -- Las ubicaciones privadas no salen: solo una marca fija con la misma forma (calle y población) si existen.
  v_locations := jsonb_build_object(
    'home', case when v_home <> '' then jsonb_build_object('street', 'Casa privada', 'municipality', 'oculta') end,
    'keys', case when v_keys <> '' then jsonb_build_object('street', 'Recogida de llaves privada', 'municipality', 'oculta') end,
    'tourline', case when v_tour <> '' then jsonb_build_object('street', 'Tourline privada', 'municipality', 'oculta') end,
    'margin', coalesce(v_pref.margin_minutes, 10));

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', x.id, 'scheduled_time', x.st, 'scheduled_end_time', x.et,
    'population', case when x.mark is not null then '' else x.population end,
    'status', x.status, 'source_missing', x.source_missing,
    'full_address', coalesce(x.mark, x.fa), 'postal_code', case when x.mark is not null then '' else x.pc end
  ) order by x.sort_time, x.id), '[]'::jsonb)
  into v_appointments
  from (
    select s.*, case
        when s.t <> '' and v_home <> '' and s.t = v_home then v_ph_home
        when s.t <> '' and v_keys <> '' and s.t = v_keys then v_ph_keys
        when s.t <> '' and v_tour <> '' and s.t = v_tour then v_ph_tour end as mark
    from (
      select a.id, a.scheduled_time as sort_time, to_char(a.scheduled_time, 'HH24:MI') as st,
        to_char(d.oracle_end_time, 'HH24:MI') as et, a.population, a.status::text as status, a.source_missing,
        coalesce(d.full_address, '') as fa, coalesce(d.postal_code, '') as pc,
        concat_ws(', ', nullif(btrim(coalesce(d.full_address, '')), ''), nullif(btrim(coalesce(d.postal_code, '')), ''),
          nullif(btrim(coalesce(a.population, '')), '')) as t
      from confirmar_citas.appointments a
      left join confirmar_citas.appointment_private_data d
        on d.appointment_id = a.id and d.technician_id = p_technician_id
      where a.technician_id = p_technician_id and a.work_date = p_work_date
        and a.oracle_released_source_key is null and a.work_date >= confirmar_citas.sync_cutoff()
        and a.team_id is not null and confirmar_citas.is_team_master(a.team_id)
    ) s
  ) x;

  select u.ignored_by_work_date -> p_work_date::text into v_raw_ignored
  from (select 1) as one
  left join confirmar_citas.user_preferences u on u.user_id = p_technician_id;
  if v_raw_ignored is null or jsonb_typeof(v_raw_ignored) is distinct from 'array' then
    v_ignored := '[]'::jsonb;
  else
    -- Solo hora, tipo y dirección de cada actividad (sin nombre ni teléfono del cliente).
    select coalesce(jsonb_agg(jsonb_build_object(
      'type', y.e ->> 'type', 'time', y.e ->> 'time', 'end_time', y.e ->> 'end_time',
      'population', case when y.mark is not null then '' else y.e ->> 'population' end,
      'full_address', coalesce(y.mark, y.e ->> 'full_address'),
      'postal_code', case when y.mark is not null then '' else y.e ->> 'postal_code' end
    ) order by y.n), '[]'::jsonb)
    into v_ignored
    from (
      select s.*, case
          when s.t <> '' and v_home <> '' and s.t = v_home then v_ph_home
          when s.t <> '' and v_keys <> '' and s.t = v_keys then v_ph_keys
          when s.t <> '' and v_tour <> '' and s.t = v_tour then v_ph_tour end as mark
      from (
        select e.item as e, e.n,
          concat_ws(', ', nullif(btrim(coalesce(e.item ->> 'full_address', '')), ''),
            nullif(btrim(coalesce(e.item ->> 'postal_code', '')), ''),
            nullif(btrim(coalesce(e.item ->> 'population', '')), '')) as t
        from jsonb_array_elements(v_raw_ignored) with ordinality as e(item, n)
        where jsonb_typeof(e.item) = 'object'
      ) s
    ) y;
  end if;

  return jsonb_build_object('appointments', v_appointments, 'ignored', v_ignored, 'locations', v_locations);
end;
$$;

-- 3. Casado de cada tramo con el cálculo guardado, dentro de la base (solo Master del equipo; solo hoy y mañana).
create function public.cc_master_route_leg_results(p_technician_id uuid, p_work_date date, p_legs jsonb)
returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog, confirmar_citas, pg_temp
as $$
declare
  v_today date := (statement_timestamp() at time zone 'Europe/Madrid')::date;
  v_pref record;
  v_home text := '';
  v_keys text := '';
  v_tour text := '';
  v_saved jsonb;
  v_leg jsonb;
  v_pos bigint;
  v_f text; v_t text; v_uf text; v_ut text;
  v_a text; v_s text;
  v_item jsonb;
  v_out jsonb := '[]'::jsonb;
  v_tid text := p_technician_id::text;
begin
  if auth.uid() is null or p_technician_id is null or not confirmar_citas.is_active_account()
     or confirmar_citas.current_app_role()::text is distinct from 'master'
     or not exists (select 1 from confirmar_citas.profiles p where p.user_id = p_technician_id and p.role = 'technician')
     or not confirmar_citas.is_technician_in_my_team(p_technician_id) then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if p_work_date is null or p_work_date < v_today or p_work_date > v_today + 1 then
    raise exception 'invalid route day' using errcode = '22023';
  end if;
  if p_legs is null or jsonb_typeof(p_legs) is distinct from 'array' or jsonb_array_length(p_legs) > 101
     or octet_length(p_legs::text) > 120000 then
    raise exception 'invalid route legs' using errcode = '22023';
  end if;

  select p.home_location, p.key_pickup_location, p.tourline_location into v_pref
  from confirmar_citas.technician_route_preferences p where p.technician_id = p_technician_id;
  v_home := confirmar_citas.route_location_text(v_pref.home_location);
  v_keys := confirmar_citas.route_location_text(v_pref.key_pickup_location);
  v_tour := confirmar_citas.route_location_text(v_pref.tourline_location);

  select d.legs into v_saved from confirmar_citas.route_saved_day d
  where d.technician_id = p_technician_id and d.work_date = p_work_date;
  if v_saved is null or jsonb_typeof(v_saved) is distinct from 'array' then v_saved := '[]'::jsonb; end if;

  for v_leg, v_pos in select e.item, e.n from jsonb_array_elements(p_legs) with ordinality as e(item, n) order by e.n loop
    if jsonb_typeof(v_leg) is distinct from 'array' then
      raise exception 'invalid route legs' using errcode = '22023';
    end if;
    if jsonb_array_length(v_leg) <> 4
       or exists (select 1 from jsonb_array_elements(v_leg) as q(x)
         where jsonb_typeof(q.x) is distinct from 'string' or length(q.x #>> '{}') > 700) then
      raise exception 'invalid route legs' using errcode = '22023';
    end if;
    -- Las marcas fijas del navegador se cambian por la dirección privada real (solo aquí, dentro de la base).
    v_f := v_leg ->> 0; v_t := v_leg ->> 1; v_uf := v_leg ->> 2; v_ut := v_leg ->> 3;
    v_f := case when v_f = 'Casa privada, oculta' and v_home <> '' then v_home
      when v_f = 'Recogida de llaves privada, oculta' and v_keys <> '' then v_keys
      when v_f = 'Tourline privada, oculta' and v_tour <> '' then v_tour else v_f end;
    v_t := case when v_t = 'Casa privada, oculta' and v_home <> '' then v_home
      when v_t = 'Recogida de llaves privada, oculta' and v_keys <> '' then v_keys
      when v_t = 'Tourline privada, oculta' and v_tour <> '' then v_tour else v_t end;
    v_uf := case when v_uf = 'Casa privada, oculta' and v_home <> '' then v_home
      when v_uf = 'Recogida de llaves privada, oculta' and v_keys <> '' then v_keys
      when v_uf = 'Tourline privada, oculta' and v_tour <> '' then v_tour else v_uf end;
    v_ut := case when v_ut = 'Casa privada, oculta' and v_home <> '' then v_home
      when v_ut = 'Recogida de llaves privada, oculta' and v_keys <> '' then v_keys
      when v_ut = 'Tourline privada, oculta' and v_tour <> '' then v_tour else v_ut end;
    -- Mismo formato que `signatureParts` de Mis rutas: JSON.stringify(["agenda", técnico, desde, hasta]) en UTF-8.
    v_a := encode(sha256(convert_to('["agenda",' || to_json(v_tid)::text || ',' || to_json(v_f)::text || ','
      || to_json(v_t)::text || ']', 'UTF8')), 'hex');
    v_s := encode(sha256(convert_to('["usada",' || to_json(v_tid)::text || ',' || to_json(v_uf)::text || ','
      || to_json(v_ut)::text || ']', 'UTF8')), 'hex');
    select r.item into v_item
    from jsonb_array_elements(v_saved) as r(item)
    where jsonb_typeof(r.item) = 'object' and r.item ->> 'a' = v_a
    order by r.item ->> 't' desc nulls last limit 1;
    v_out := v_out || jsonb_build_array(case when v_item is null then null
      else (v_item - 'a' - 's') || jsonb_build_object('match', (v_item ->> 's') = v_s) end);
  end loop;
  return v_out;
end;
$$;

-- 4. El Administrador guarda el cálculo de un técnico (hoy o mañana). Mismas comprobaciones que el técnico.
create function public.cc_admin_save_technician_route_day(p_technician_id uuid, p_work_date date, p_legs jsonb)
returns boolean
language plpgsql volatile security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_today date := (statement_timestamp() at time zone 'Europe/Madrid')::date;
  v_leg jsonb;
  v_field record;
begin
  if auth.uid() is null or p_technician_id is null or not confirmar_citas.is_active_account()
     or confirmar_citas.current_app_role()::text is distinct from 'admin'
     or not exists (select 1 from confirmar_citas.profiles p where p.user_id = p_technician_id and p.role = 'technician') then
    raise exception 'not authorized' using errcode = '42501';
  end if;

  delete from confirmar_citas.route_saved_day d where d.work_date < v_today;

  if p_work_date is null or p_work_date < v_today or p_work_date > v_today + 1 then
    return false;
  end if;
  if p_legs is null or jsonb_typeof(p_legs) is distinct from 'array' then
    raise exception 'invalid route day' using errcode = '22023';
  end if;
  if jsonb_array_length(p_legs) > 101 or octet_length(p_legs::text) > 60000 then
    raise exception 'invalid route day' using errcode = '22023';
  end if;

  for v_leg in select e.item from jsonb_array_elements(p_legs) as e(item) loop
    if jsonb_typeof(v_leg) is distinct from 'object' or not (v_leg ?& array['a', 's', 't']) then
      raise exception 'invalid route day' using errcode = '22023';
    end if;
    for v_field in select f.name, f.item from jsonb_each(v_leg) as f(name, item) loop
      if not coalesce(case
        when v_field.name in ('a', 's') then
          jsonb_typeof(v_field.item) = 'string' and (v_field.item #>> '{}') ~ '^[a-f0-9]{64}$'
        when v_field.name in ('d', 'm') then
          case when jsonb_typeof(v_field.item) = 'number'
            then (v_field.item #>> '{}')::numeric between 0 and 10000000 else false end
        when v_field.name = 't' then
          jsonb_typeof(v_field.item) = 'string'
          and (v_field.item #>> '{}') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?Z$'
        when v_field.name in ('r', 'dt', 'dg') then
          jsonb_typeof(v_field.item) = 'string' and (v_field.item #>> '{}') ~ '^[a-z_]{1,40}$'
        when v_field.name = 'ap' then jsonb_typeof(v_field.item) = 'boolean'
        when v_field.name = 'src' then
          case when jsonb_typeof(v_field.item) = 'array' then
            jsonb_array_length(v_field.item) = 2 and not exists (
              select 1 from jsonb_array_elements(v_field.item) as s(item)
              where s.item not in ('null'::jsonb, '"cartociudad"'::jsonb, '"geoapify"'::jsonb))
          else false end
        else false
      end, false) then
        raise exception 'invalid route day' using errcode = '22023';
      end if;
    end loop;
  end loop;

  if jsonb_array_length(p_legs) = 0 then
    delete from confirmar_citas.route_saved_day d where d.technician_id = p_technician_id and d.work_date = p_work_date;
    return true;
  end if;

  insert into confirmar_citas.route_saved_day (technician_id, work_date, legs, updated_at)
  values (p_technician_id, p_work_date, p_legs, statement_timestamp())
  on conflict (technician_id, work_date) do update set legs = excluded.legs, updated_at = excluded.updated_at;
  return true;
end;
$$;

revoke all on function public.cc_master_technician_route_day(uuid, date),
  public.cc_master_route_leg_results(uuid, date, jsonb),
  public.cc_admin_save_technician_route_day(uuid, date, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.cc_master_technician_route_day(uuid, date),
  public.cc_master_route_leg_results(uuid, date, jsonb),
  public.cc_admin_save_technician_route_day(uuid, date, jsonb) to authenticated;
revoke all on function confirmar_citas.route_location_text(jsonb) from public, anon, authenticated, service_role;
-- <<< cuerpo
commit;
