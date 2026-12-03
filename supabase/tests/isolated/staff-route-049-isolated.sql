-- Prueba SQL de 20261203130000_staff_route_049.sql (CONFIRMAR_CITAS-049). Datos FICTICIOS.
-- Nunca contra el proyecto real fuera del ensayo deshecho del ayudante de publicación (que ejecuta este mismo bloque entre
-- la migración y su vuelta atrás, siempre dentro de una transacción que termina en ROLLBACK).
-- Requisitos: la migración aplicada, un Administrador, un técnico activo y un Master de un equipo de ese técnico
-- (el resto de comprobaciones se hacen solo si existen: Master de otro equipo, segundo técnico).
--   psql "$LOCAL_DB_URL" -v ON_ERROR_STOP=1 -f staff-route-049-isolated.sql
begin;

-- >>> ensayo
do $ensayo$
declare
  v_admin uuid; v_master uuid; v_ajeno uuid; v_tec uuid; v_otro uuid;
  v_hoy date := (statement_timestamp() at time zone 'Europe/Madrid')::date;
  v_casa text := 'Calle Casa Ficticia 1, 00001, Villaficticia';
  v_llaves text := 'Calle Llaves Ficticia 2, 00002, Villaficticia';
  v_a text; v_s text; v_leido jsonb; v_res jsonb; v_hash text; v_ok boolean;
begin
  -- Las huellas de la base son las de Mis rutas: dos vectores calculados con el navegador (JSON.stringify + SHA-256).
  v_hash := encode(sha256(convert_to('["agenda",' || to_json('11111111-2222-3333-4444-555555555555'::text)::text || ','
    || to_json('Calle Ñandú "3", 1º' || chr(92) || '2 / ✓ ' || chr(128512))::text || ',' || to_json('Av. España 5, 28001, Madrid (Madrid)'::text)::text || ']', 'UTF8')), 'hex');
  if v_hash is distinct from '809f22e6577752204a4b3860825c4582be3f1c55b8bc0429ddc59f27de38e6be' then
    raise exception 'ensayo: la huella de la base no coincide con la del navegador (vector 1)';
  end if;
  v_hash := encode(sha256(convert_to('["agenda",' || to_json('11111111-2222-3333-4444-555555555555'::text)::text || ','
    || to_json('a' || chr(9) || 'b' || chr(1) || 'c' || chr(127) || chr(10))::text || ',' || to_json('x'::text)::text || ']', 'UTF8')), 'hex');
  if v_hash is distinct from 'adb9ce0312b5d25f2b7069c47c8e3fcdacf00bbe80eac86a3af60224b5248c5e' then
    raise exception 'ensayo: la huella de la base no coincide con la del navegador (vector 2)';
  end if;
  select p.user_id into v_admin from confirmar_citas.profiles p
    where p.role = 'admin' and p.status = 'active' and not p.must_change_password limit 1;
  select p.user_id into v_tec from confirmar_citas.profiles p
    where p.role = 'technician' and p.status = 'active' and not p.must_change_password order by p.user_id limit 1;
  select p.user_id into v_otro from confirmar_citas.profiles p
    where p.role = 'technician' and p.status = 'active' and not p.must_change_password and p.user_id <> v_tec
    order by p.user_id limit 1;
  if v_admin is null or v_tec is null then raise exception 'ensayo: faltan un Administrador y un tecnico activos'; end if;
  select m.user_id into v_master from confirmar_citas.team_members m
    join confirmar_citas.team_members t on t.team_id = m.team_id and t.user_id = v_tec and t.member_role = 'technician' and t.status = 'active'
    join confirmar_citas.teams e on e.id = m.team_id and e.active
    join confirmar_citas.profiles p on p.user_id = m.user_id and p.role = 'master' and p.status = 'active'
    where m.member_role = 'master' and m.status = 'active' limit 1;
  select p.user_id into v_ajeno from confirmar_citas.profiles p
    where p.role = 'master' and p.status = 'active' and p.user_id is distinct from v_master
      and not exists (select 1 from confirmar_citas.team_members m
        join confirmar_citas.team_members t on t.team_id = m.team_id and t.user_id = v_tec and t.member_role = 'technician' and t.status = 'active'
        where m.user_id = p.user_id and m.member_role = 'master' and m.status = 'active')
    limit 1;

  -- Datos ficticios del técnico (solo dentro de esta transacción, que se deshace): domicilio, llaves y un cálculo guardado.
  insert into confirmar_citas.technician_route_preferences (technician_id, home, home_location, key_pickup_location, margin_minutes)
  values (v_tec, v_casa,
    '{"street":"Calle Casa Ficticia","number":"1","municipality":"Villaficticia","postalCode":"00001"}'::jsonb,
    '{"street":"Calle Llaves Ficticia","number":"2","municipality":"Villaficticia","postalCode":"00002"}'::jsonb, 10)
  on conflict (technician_id) do update set home = excluded.home, home_location = excluded.home_location,
    key_pickup_location = excluded.key_pickup_location, tourline_location = null, margin_minutes = 10;
  -- Misma huella que `signatureParts` de Mis rutas (["agenda", técnico, desde, hasta]).
  v_a := encode(sha256(convert_to('["agenda",' || to_json(v_tec::text)::text || ',' || to_json(v_casa)::text || ',' || to_json(v_llaves)::text || ']', 'UTF8')), 'hex');
  v_s := encode(sha256(convert_to('["usada",' || to_json(v_tec::text)::text || ',' || to_json(v_casa)::text || ',' || to_json(v_llaves)::text || ']', 'UTF8')), 'hex');
  delete from confirmar_citas.route_saved_day where technician_id = v_tec and work_date = v_hoy;
  insert into confirmar_citas.route_saved_day (technician_id, work_date, legs)
  values (v_tec, v_hoy, jsonb_build_array(jsonb_build_object('a', v_a, 's', v_s, 't', '2026-12-03T06:30:00.000Z', 'd', 600, 'm', 5000)));

  if v_master is not null then
    perform set_config('request.jwt.claim.sub', v_master::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', v_master, 'role', 'authenticated')::text, true);
    v_leido := public.cc_master_technician_route_day(v_tec, v_hoy);
    if not (v_leido ?& array['appointments', 'ignored', 'locations']) or v_leido ? 'legs' then
      raise exception 'ensayo: la respuesta del Master no tiene la forma esperada';
    end if;
    if v_leido::text like '%Calle Casa Ficticia%' or v_leido::text like '%Calle Llaves Ficticia%'
       or v_leido::text like '%00002%' then
      raise exception 'ensayo: la respuesta del Master contiene una direccion privada del tecnico';
    end if;
    if v_leido -> 'locations' -> 'home' ->> 'street' is distinct from 'Casa privada'
       or v_leido -> 'locations' -> 'keys' ->> 'street' is distinct from 'Recogida de llaves privada'
       or v_leido -> 'locations' -> 'tourline' is distinct from 'null'::jsonb then
      raise exception 'ensayo: las marcas de las ubicaciones privadas no son las esperadas';
    end if;
    -- El casado se hace dentro de la base: las marcas se cambian por las reales y se devuelve solo el resultado.
    v_res := public.cc_master_route_leg_results(v_tec, v_hoy, jsonb_build_array(jsonb_build_array(
      'Casa privada, oculta', 'Recogida de llaves privada, oculta', 'Casa privada, oculta', 'Recogida de llaves privada, oculta')));
    if jsonb_array_length(v_res) <> 1 or (v_res -> 0 ->> 'd') is distinct from '600' or (v_res -> 0 ->> 'm') is distinct from '5000'
       or (v_res -> 0 -> 'match') is distinct from 'true'::jsonb or v_res -> 0 ? 'a' or v_res -> 0 ? 's' then
      raise exception 'ensayo: el casado dentro de la base no ha dado el resultado esperado (%)', v_res;
    end if;
    if v_res::text like '%Calle Casa Ficticia%' or v_res::text like '%Calle Llaves Ficticia%' then
      raise exception 'ensayo: el casado devuelve una direccion privada';
    end if;
    -- Con otra direccion (un tramo distinto) no hay resultado; con la «usada» distinta, hay resultado pero sin coincidencia.
    v_res := public.cc_master_route_leg_results(v_tec, v_hoy, jsonb_build_array(
      jsonb_build_array('Otra calle 5, Villaficticia', 'Recogida de llaves privada, oculta', 'x', 'y'),
      jsonb_build_array('Casa privada, oculta', 'Recogida de llaves privada, oculta', 'Casa privada, oculta', 'Otra calle')));
    if v_res -> 0 is distinct from 'null'::jsonb or (v_res -> 1 -> 'match') is distinct from 'false'::jsonb then
      raise exception 'ensayo: el casado de tramos distintos no es el esperado (%)', v_res;
    end if;
    -- Lo que no es del Master (la del Administrador, ayer, pasado manana, un no tecnico, datos mal formados).
    v_ok := false; begin perform public.cc_staff_technician_route_day(v_tec, v_hoy); exception when insufficient_privilege then v_ok := true; end;
    if not v_ok then raise exception 'ensayo: un Master ha usado la funcion del Administrador'; end if;
    v_ok := false; begin perform public.cc_master_technician_route_day(v_tec, v_hoy - 1); exception when sqlstate '22023' then v_ok := true; end;
    if not v_ok then raise exception 'ensayo: el Master ha leido ayer'; end if;
    v_ok := false; begin perform public.cc_master_technician_route_day(v_tec, v_hoy + 2); exception when sqlstate '22023' then v_ok := true; end;
    if not v_ok then raise exception 'ensayo: el Master ha leido pasado manana'; end if;
    v_ok := false; begin perform public.cc_master_technician_route_day(v_admin, v_hoy); exception when insufficient_privilege then v_ok := true; end;
    if not v_ok then raise exception 'ensayo: el Master ha leido a un no tecnico'; end if;
    v_ok := false; begin perform public.cc_master_route_leg_results(v_tec, v_hoy, '{"a":1}'::jsonb); exception when sqlstate '22023' then v_ok := true; end;
    if not v_ok then raise exception 'ensayo: se han aceptado tramos mal formados'; end if;
    v_ok := false; begin perform public.cc_admin_save_technician_route_day(v_tec, v_hoy, '[]'::jsonb); exception when insufficient_privilege then v_ok := true; end;
    if not v_ok then raise exception 'ensayo: un Master ha guardado una ruta'; end if;
  end if;
  if v_ajeno is not null then
    perform set_config('request.jwt.claim.sub', v_ajeno::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', v_ajeno, 'role', 'authenticated')::text, true);
    v_ok := false; begin perform public.cc_master_technician_route_day(v_tec, v_hoy); exception when insufficient_privilege then v_ok := true; end;
    if not v_ok then raise exception 'ensayo: un Master de otro equipo ha leido la ruta'; end if;
    v_ok := false; begin perform public.cc_master_route_leg_results(v_tec, v_hoy, '[]'::jsonb); exception when insufficient_privilege then v_ok := true; end;
    if not v_ok then raise exception 'ensayo: un Master de otro equipo ha casado tramos'; end if;
  end if;

  -- El tecnico no usa ninguna de las nuevas.
  perform set_config('request.jwt.claim.sub', v_tec::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_tec, 'role', 'authenticated')::text, true);
  v_ok := false; begin perform public.cc_master_technician_route_day(v_tec, v_hoy); exception when insufficient_privilege then v_ok := true; end;
  if not v_ok then raise exception 'ensayo: un tecnico ha usado la funcion del Master'; end if;
  v_ok := false; begin perform public.cc_admin_save_technician_route_day(v_tec, v_hoy, '[]'::jsonb); exception when insufficient_privilege then v_ok := true; end;
  if not v_ok then raise exception 'ensayo: un tecnico ha guardado con la funcion del Administrador'; end if;

  -- Administrador: lee todo (con direcciones privadas), guarda hoy, rechaza datos malos y otros dias.
  perform set_config('request.jwt.claim.sub', v_admin::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_leido := public.cc_staff_technician_route_day(v_tec, v_hoy);
  if not (v_leido ?& array['appointments', 'ignored', 'legs', 'locations']) or v_leido::text not like '%Calle Casa Ficticia%' then
    raise exception 'ensayo: el Administrador no recibe la respuesta completa';
  end if;
  v_ok := false; begin perform public.cc_master_technician_route_day(v_tec, v_hoy); exception when insufficient_privilege then v_ok := true; end;
  if not v_ok then raise exception 'ensayo: el Administrador ha usado la funcion del Master'; end if;
  v_hash := repeat('a', 64);
  if public.cc_admin_save_technician_route_day(v_tec, v_hoy,
       jsonb_build_array(jsonb_build_object('a', v_hash, 's', v_hash, 't', '2026-12-03T08:00:00.000Z', 'd', 700, 'm', 7000))) is distinct from true then
    raise exception 'ensayo: el Administrador no ha podido guardar la ruta de hoy';
  end if;
  if (select d.legs -> 0 ->> 'd' from confirmar_citas.route_saved_day d where d.technician_id = v_tec and d.work_date = v_hoy) is distinct from '700' then
    raise exception 'ensayo: la ruta guardada por el Administrador no esta';
  end if;
  if public.cc_admin_save_technician_route_day(v_tec, v_hoy + 2, '[]'::jsonb) is distinct from false then
    raise exception 'ensayo: se ha guardado un dia que no es hoy ni manana';
  end if;
  foreach v_hash in array array['[{"a":"x","s":"y","t":"z"}]', '[{"a":"' || repeat('a', 64) || '","s":"' || repeat('a', 64) || '","t":"2026-12-03T08:00:00.000Z","extra":1}]',
      '{"a":1}', '[1]'] loop
    v_ok := false;
    begin perform public.cc_admin_save_technician_route_day(v_tec, v_hoy, v_hash::jsonb); exception when sqlstate '22023' then v_ok := true; end;
    if not v_ok then raise exception 'ensayo: se ha aceptado una ruta mal formada'; end if;
  end loop;
  v_ok := false; begin perform public.cc_admin_save_technician_route_day(v_admin, v_hoy, '[]'::jsonb); exception when insufficient_privilege then v_ok := true; end;
  if not v_ok then raise exception 'ensayo: se ha guardado una ruta para un no tecnico'; end if;

  -- Sin sesion: nada.
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  v_ok := false; begin perform public.cc_master_technician_route_day(v_tec, v_hoy); exception when insufficient_privilege then v_ok := true; end;
  if not v_ok then raise exception 'ensayo: se ha leido sin sesion'; end if;
  v_ok := false; begin perform public.cc_admin_save_technician_route_day(v_tec, v_hoy, '[]'::jsonb); exception when insufficient_privilege then v_ok := true; end;
  if not v_ok then raise exception 'ensayo: se ha guardado sin sesion'; end if;
end
$ensayo$;
-- <<< ensayo

rollback;
