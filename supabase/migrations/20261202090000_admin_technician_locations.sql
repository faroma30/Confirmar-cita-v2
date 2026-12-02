-- CONFIRMAR_CITAS-046: el Administrador lee y edita las direcciones guardadas de un técnico en Mis rutas
-- (domicilio, recogida de llaves y Tourline / Recogida de material). Solo rol `admin` activo; Master y técnico
-- (incluido el propio técnico sobre otro) reciben 42501. No toca tablas, columnas, políticas RLS ni las funciones
-- del técnico (`cc_my_route_locations*`, `cc_save_my_route_locations`): solo añade DOS funciones nuevas.
-- El margen de salida no se edita desde aquí. No registra los valores en ningún historial.
begin;
-- >>> cuerpo
create function public.cc_admin_technician_locations(p_technician_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_result jsonb;
begin
  if auth.uid() is null or p_technician_id is null
     or confirmar_citas.current_app_role() is distinct from 'admin'
     or not exists (select 1 from confirmar_citas.profiles p where p.user_id = p_technician_id and p.role = 'technician') then
    raise exception 'not authorized' using errcode = '42501';
  end if;

  select jsonb_build_object('home', p.home_location, 'keys', p.key_pickup_location,
    'tourline', p.tourline_location, 'margin', p.margin_minutes)
    into v_result
    from confirmar_citas.technician_route_preferences p
    where p.technician_id = p_technician_id;
  return coalesce(v_result, '{"home":null,"keys":null,"tourline":null,"margin":10}'::jsonb);
end;
$$;

create function public.cc_admin_save_technician_locations(
  p_technician_id uuid, p_home jsonb, p_keys jsonb, p_tourline jsonb
)
returns void
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_home jsonb;
  v_keys jsonb;
  v_tourline jsonb;
  v_home_text text;
begin
  if auth.uid() is null or p_technician_id is null
     or confirmar_citas.current_app_role() is distinct from 'admin'
     or not exists (select 1 from confirmar_citas.profiles p where p.user_id = p_technician_id and p.role = 'technician') then
    raise exception 'not authorized' using errcode = '42501';
  end if;

  v_home := confirmar_citas.normalize_route_location(p_home);
  v_keys := confirmar_citas.normalize_route_location(p_keys);
  v_tourline := confirmar_citas.normalize_route_location(p_tourline);
  if v_home is not null then
    v_home_text := concat_ws(', ', concat_ws(' ', v_home ->> 'street', nullif(v_home ->> 'number', '')),
      concat_ws(' ', nullif(v_home ->> 'postalCode', ''), v_home ->> 'municipality'));
  end if;

  insert into confirmar_citas.technician_route_preferences
    (technician_id, home, home_location, key_pickup_location, tourline_location)
  values (p_technician_id, v_home_text, v_home, v_keys, v_tourline)
  on conflict (technician_id) do update set
    home = excluded.home,
    home_location = excluded.home_location,
    key_pickup_location = excluded.key_pickup_location,
    tourline_location = excluded.tourline_location;
end;
$$;

revoke all on function public.cc_admin_technician_locations(uuid),
  public.cc_admin_save_technician_locations(uuid, jsonb, jsonb, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.cc_admin_technician_locations(uuid),
  public.cc_admin_save_technician_locations(uuid, jsonb, jsonb, jsonb) to authenticated;
-- <<< cuerpo
commit;
