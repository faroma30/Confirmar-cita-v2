-- Prueba SQL aislada de 20261202090000_admin_technician_locations.sql (CONFIRMAR_CITAS-046).
-- ESCRITA Y NO EJECUTADA. Nunca contra el proyecto real.
-- Requisitos: base local o desechable con el esquema de la V2, un Administrador, un Master y dos técnicos
-- FICTICIOS activos, y la migración recién aplicada.
--   psql "$LOCAL_DB_URL" -v ON_ERROR_STOP=1 -f admin-technician-locations-isolated.sql
-- Todo ocurre dentro de una transacción que termina en ROLLBACK.

begin;

do $test$
declare
  adm uuid; mst uuid; uno uuid; otro uuid;
  entrar text := 'select set_config(''request.jwt.claim.sub'', %L, true), set_config(''request.jwt.claims'', %L, true)';
  casa jsonb := '{"street":"Calle Ficticia","number":"1","municipality":"Vilaficticia","postalCode":"17000"}';
  llaves jsonb := '{"street":"Avenida de Prueba","number":"S/N","municipality":"Vilaficticia","postalCode":"","province":"Girona"}';
  leido jsonb; rechazado boolean;
begin
  select user_id into adm from confirmar_citas.profiles where role = 'admin' and status = 'active' limit 1;
  select user_id into mst from confirmar_citas.profiles where role = 'master' and status = 'active' limit 1;
  select (array_agg(user_id order by user_id))[1], (array_agg(user_id order by user_id))[2] into uno, otro
    from confirmar_citas.profiles where role = 'technician' and status = 'active' and not must_change_password;
  assert adm is not null and mst is not null and uno is not null and otro is not null, 'faltan cuentas ficticias';

  -- El técnico guarda lo suyo como siempre.
  execute format(entrar, uno, jsonb_build_object('sub', uno, 'role', 'authenticated', 'iat', extract(epoch from statement_timestamp())::bigint)::text);
  perform public.cc_save_my_route_locations(uno, casa, null, null, 25);

  -- El Administrador lo lee y lo edita; el margen no cambia.
  execute format(entrar, adm, jsonb_build_object('sub', adm, 'role', 'authenticated', 'iat', extract(epoch from statement_timestamp())::bigint)::text);
  leido := public.cc_admin_technician_locations(uno);
  assert leido -> 'home' ->> 'street' = 'Calle Ficticia', 'el administrador lee el domicilio';
  assert (leido ->> 'margin')::int = 25, 'lee el margen';
  perform public.cc_admin_save_technician_locations(uno, casa, llaves, null);
  leido := public.cc_admin_technician_locations(uno);
  assert leido -> 'keys' ->> 'province' = 'Girona' and (leido ->> 'margin')::int = 25, 'guarda llaves y conserva el margen';
  perform public.cc_admin_save_technician_locations(otro, casa, null, null);
  assert public.cc_admin_technician_locations(otro) -> 'home' ->> 'street' = 'Calle Ficticia', 'crea la fila de un técnico sin ajustes';
  rechazado := false;
  begin perform public.cc_admin_save_technician_locations(uno, '{"street":"x","municipality":"y","extra":"z"}', null, null);
  exception when sqlstate '22023' then rechazado := true; end;
  assert rechazado, 'valida la forma de la ubicación';
  rechazado := false;
  begin perform public.cc_admin_technician_locations(adm);
  exception when insufficient_privilege then rechazado := true; end;
  assert rechazado, 'solo sobre técnicos';

  -- El técnico ve el cambio con su función de siempre.
  execute format(entrar, uno, jsonb_build_object('sub', uno, 'role', 'authenticated', 'iat', extract(epoch from statement_timestamp())::bigint)::text);
  assert public.cc_my_route_locations_v2(uno) -> 'keys' ->> 'street' = 'Avenida de Prueba', 'el técnico ve lo que editó el administrador';

  -- Ni un técnico ni un Master pueden leer o escribir direcciones ajenas.
  rechazado := false;
  begin perform public.cc_admin_technician_locations(otro); exception when insufficient_privilege then rechazado := true; end;
  assert rechazado, 'un técnico no lee direcciones ajenas';
  rechazado := false;
  begin perform public.cc_admin_save_technician_locations(otro, casa, null, null); exception when insufficient_privilege then rechazado := true; end;
  assert rechazado, 'un técnico no escribe direcciones ajenas';
  execute format(entrar, mst, jsonb_build_object('sub', mst, 'role', 'authenticated', 'iat', extract(epoch from statement_timestamp())::bigint)::text);
  rechazado := false;
  begin perform public.cc_admin_technician_locations(uno); exception when insufficient_privilege then rechazado := true; end;
  assert rechazado, 'un Master no lee direcciones';
  rechazado := false;
  begin perform public.cc_admin_save_technician_locations(uno, casa, null, null); exception when insufficient_privilege then rechazado := true; end;
  assert rechazado, 'un Master no escribe direcciones';

  assert not has_function_privilege('anon', 'public.cc_admin_technician_locations(uuid)', 'execute'), 'anon no lee';
  assert not has_function_privilege('anon', 'public.cc_admin_save_technician_locations(uuid,jsonb,jsonb,jsonb)', 'execute'), 'anon no escribe';
end
$test$;

rollback;
