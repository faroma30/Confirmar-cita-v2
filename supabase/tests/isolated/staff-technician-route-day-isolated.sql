-- Prueba SQL aislada de 20261203090000_staff_technician_route_day.sql (CONFIRMAR_CITAS-048).
-- ESCRITA Y NO EJECUTADA. Nunca contra el proyecto real.
-- Requisitos: base local o desechable con el esquema de la V2, un Administrador, un Master (de un equipo con el
-- técnico `uno`), un Master de OTRO equipo y dos técnicos FICTICIOS activos, y la migración recién aplicada.
--   psql "$LOCAL_DB_URL" -v ON_ERROR_STOP=1 -f staff-technician-route-day-isolated.sql
-- Todo ocurre dentro de una transacción que termina en ROLLBACK.

begin;

do $test$
declare
  adm uuid; mst uuid; ajeno uuid; uno uuid; otro uuid;
  entrar text := 'select set_config(''request.jwt.claim.sub'', %L, true), set_config(''request.jwt.claims'', %L, true)';
  hoy date := (statement_timestamp() at time zone 'Europe/Madrid')::date;
  leido jsonb; rechazado boolean;
begin
  select user_id into adm from confirmar_citas.profiles where role = 'admin' and status = 'active' limit 1;
  select (array_agg(user_id order by user_id))[1], (array_agg(user_id order by user_id))[2] into mst, ajeno
    from confirmar_citas.profiles where role = 'master' and status = 'active';
  select (array_agg(user_id order by user_id))[1], (array_agg(user_id order by user_id))[2] into uno, otro
    from confirmar_citas.profiles where role = 'technician' and status = 'active' and not must_change_password;
  assert adm is not null and mst is not null and uno is not null and otro is not null, 'faltan cuentas ficticias';

  -- El Administrador lee a cualquier técnico, hoy y mañana; la respuesta tiene las cuatro partes.
  execute format(entrar, adm, jsonb_build_object('sub', adm, 'role', 'authenticated', 'iat', extract(epoch from statement_timestamp())::bigint)::text);
  leido := public.cc_staff_technician_route_day(uno, hoy);
  assert leido ?& array['appointments', 'ignored', 'legs', 'locations'], 'respuesta completa';
  assert jsonb_typeof(leido -> 'appointments') = 'array' and jsonb_typeof(leido -> 'legs') = 'array', 'listas';
  perform public.cc_staff_technician_route_day(otro, hoy + 1);
  assert not (leido -> 'appointments' -> 0 ? 'phone') or jsonb_array_length(leido -> 'appointments') = 0, 'sin teléfono';
  rechazado := false;
  begin perform public.cc_staff_technician_route_day(uno, hoy - 1);
  exception when sqlstate '22023' then rechazado := true; end;
  assert rechazado, 'ayer se rechaza';
  rechazado := false;
  begin perform public.cc_staff_technician_route_day(uno, hoy + 2);
  exception when sqlstate '22023' then rechazado := true; end;
  assert rechazado, 'pasado mañana se rechaza';
  rechazado := false;
  begin perform public.cc_staff_technician_route_day(adm, hoy);
  exception when insufficient_privilege then rechazado := true; end;
  assert rechazado, 'una cuenta que no es de técnico se rechaza';

  -- Un Master solo ve a los técnicos de su equipo.
  execute format(entrar, mst, jsonb_build_object('sub', mst, 'role', 'authenticated', 'iat', extract(epoch from statement_timestamp())::bigint)::text);
  if confirmar_citas.is_technician_in_my_team(uno) then
    perform public.cc_staff_technician_route_day(uno, hoy);
  end if;
  if ajeno is not null then
    execute format(entrar, ajeno, jsonb_build_object('sub', ajeno, 'role', 'authenticated', 'iat', extract(epoch from statement_timestamp())::bigint)::text);
    if not confirmar_citas.is_technician_in_my_team(uno) then
      rechazado := false;
      begin perform public.cc_staff_technician_route_day(uno, hoy);
      exception when insufficient_privilege then rechazado := true; end;
      assert rechazado, 'un Master de otro equipo se rechaza';
    end if;
  end if;

  -- Un técnico (también sobre otro técnico y sobre sí mismo) y sin sesión: rechazado.
  execute format(entrar, uno, jsonb_build_object('sub', uno, 'role', 'authenticated', 'iat', extract(epoch from statement_timestamp())::bigint)::text);
  rechazado := false;
  begin perform public.cc_staff_technician_route_day(otro, hoy);
  exception when insufficient_privilege then rechazado := true; end;
  assert rechazado, 'un técnico no ve a otro';
  rechazado := false;
  begin perform public.cc_staff_technician_route_day(uno, hoy);
  exception when insufficient_privilege then rechazado := true; end;
  assert rechazado, 'un técnico usa su propia función, no esta';
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  rechazado := false;
  begin perform public.cc_staff_technician_route_day(uno, hoy);
  exception when insufficient_privilege then rechazado := true; end;
  assert rechazado, 'sin sesión se rechaza';
end
$test$;

rollback;
