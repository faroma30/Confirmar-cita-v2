-- Prueba SQL de 20261213120000_usage_activity_062.sql (CONFIRMAR_CITAS-062). Datos FICTICIOS creados dentro de la transacción.
-- Solo dentro del ensayo deshecho del ayudante de publicación (migración + este bloque + vuelta atrás, siempre en una transacción que
-- termina en ROLLBACK) o contra una base local desechable.
begin;

-- >>> ensayo
do $ensayo$
declare
  v_admin uuid; v_master uuid; v_tec uuid; v_ajeno uuid;
  v_entrar text := 'select set_config(''request.jwt.claim.sub'', %L, true), set_config(''request.jwt.claims'', %L, true)';
  v_hoy date := (statement_timestamp() at time zone 'Europe/Madrid')::date;
  v_r jsonb; v_ok boolean; v_n integer; v_rechazado boolean;
begin
  select user_id into v_admin from confirmar_citas.profiles where role = 'admin' and status = 'active' limit 1;
  -- Un Master con un técnico en su equipo, y un técnico que NO es de ese Master (si existe).
  select m.user_id, t.user_id into v_master, v_tec
    from confirmar_citas.team_members m
    join confirmar_citas.team_members t on t.team_id = m.team_id and t.member_role = 'technician' and t.status = 'active'
    join confirmar_citas.profiles pm on pm.user_id = m.user_id and pm.status = 'active' and pm.must_change_password = false
    join confirmar_citas.profiles pt on pt.user_id = t.user_id and pt.status = 'active' and pt.must_change_password = false
    join confirmar_citas.teams tm on tm.id = m.team_id and tm.active
   where m.member_role = 'master' and m.status = 'active' limit 1;
  select p.user_id into v_ajeno from confirmar_citas.profiles p
   where p.role = 'technician' and p.status = 'active' and p.user_id <> v_tec
     and not exists (select 1 from confirmar_citas.team_members a join confirmar_citas.team_members b on b.team_id = a.team_id
        where a.user_id = v_master and a.member_role = 'master' and a.status = 'active' and b.user_id = p.user_id and b.status = 'active')
   limit 1;
  assert v_admin is not null and v_master is not null and v_tec is not null, 'faltan cuentas para el ensayo';

  -- Privacidad y permisos de la tabla: solo estas columnas y nadie la toca directamente.
  assert (select string_agg(column_name, ',' order by ordinal_position) from information_schema.columns
          where table_schema = 'confirmar_citas' and table_name = 'usage_events') = 'id,created_at,user_id,role,team_ids,kind,quantity,outcome', 'columnas';
  assert not has_table_privilege('authenticated', 'confirmar_citas.usage_events', 'select')
     and not has_table_privilege('anon', 'confirmar_citas.usage_events', 'select')
     and not has_table_privilege('authenticated', 'confirmar_citas.usage_events', 'insert'), 'tabla sin acceso directo';
  assert (select relrowsecurity from pg_class where oid = 'confirmar_citas.usage_events'::regclass), 'RLS activada';
  assert has_function_privilege('authenticated', 'public.cc_log_usage(text,integer,text)', 'execute')
     and not has_function_privilege('anon', 'public.cc_log_usage(text,integer,text)', 'execute')
     and not has_function_privilege('anon', 'public.cc_usage_activity(integer,integer,uuid,text,text,date)', 'execute')
     and not has_function_privilege('anon', 'public.cc_usage_last_entries()', 'execute'), 'permisos de las funciones';
  v_rechazado := false;
  begin insert into confirmar_citas.usage_events(user_id, role, kind) values (v_tec, 'technician', 'telefono');
  exception when check_violation then v_rechazado := true; end;
  assert v_rechazado, 'un tipo no previsto se rechaza';

  -- Sin sesión no se registra nada.
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  assert public.cc_log_usage('entry') is not true, 'sin sesión no registra';

  -- El técnico registra lo suyo; una entrada cada 30 minutos; tipos, cifras y resultados cerrados.
  execute format(v_entrar, v_tec, jsonb_build_object('sub', v_tec, 'role', 'authenticated')::text);
  assert public.cc_log_usage('entry') is true, 'primera entrada';
  assert public.cc_log_usage('entry') is false, 'segunda entrada en 30 min: no';
  assert public.cc_log_usage('route_calc', null, 'calculated') is true, 'cálculo de ruta';
  assert public.cc_log_usage('toa_import', 7) is true, 'importación con número';
  assert public.cc_log_usage('tool_label') is true and public.cc_log_usage('tool_wifi') is true and public.cc_log_usage('addresses') is true
     and public.cc_log_usage('whatsapp', 1) is true and public.cc_log_usage('appointment_status', null, 'confirmed') is true
     and public.cc_log_usage('sign_out') is true, 'resto de tipos';
  assert public.cc_log_usage('telefono') is false and public.cc_log_usage(null) is false, 'tipo no previsto';
  assert public.cc_log_usage('toa_import', 1000) is false and public.cc_log_usage('toa_import', -1) is false, 'cifra fuera de rango';
  assert public.cc_log_usage('route_calc', null, 'Calle Falsa 1') is false, 'un resultado libre se rechaza';
  -- Tope de 400 eventos al día por persona.
  insert into confirmar_citas.usage_events(user_id, role, kind) select v_tec, 'technician', 'tool_wifi' from generate_series(1, 400);
  assert public.cc_log_usage('tool_wifi') is false, 'tope diario';
  delete from confirmar_citas.usage_events where user_id = v_tec and created_at > clock_timestamp() - interval '1 hour' and kind = 'tool_wifi';

  -- El técnico no lee nada de nadie.
  v_rechazado := false;
  begin perform public.cc_usage_activity(); exception when sqlstate '42501' then v_rechazado := true; end;
  assert v_rechazado, 'el técnico no lee actividad';
  v_rechazado := false;
  begin perform public.cc_usage_last_entries(); exception when sqlstate '42501' then v_rechazado := true; end;
  assert v_rechazado, 'el técnico no lee últimas entradas';

  -- El Master registra lo suyo y ve la suya y la de los técnicos de su equipo (nunca la gestión).
  execute format(v_entrar, v_master, jsonb_build_object('sub', v_master, 'role', 'authenticated')::text);
  assert public.cc_log_usage('entry') is true, 'entrada del Master';
  v_r := public.cc_usage_activity(50);
  assert (v_r -> 'total')::int >= 2, 'el Master ve lo suyo y lo del técnico de su equipo';
  assert not exists (select 1 from jsonb_array_elements(v_r -> 'items') i where i ->> 'source' = 'audit'), 'el Master no ve la gestión';
  assert exists (select 1 from jsonb_array_elements(v_r -> 'items') i where (i ->> 'user_id')::uuid = v_tec), 've al técnico de su equipo';
  if v_ajeno is not null then
    execute format(v_entrar, v_ajeno, jsonb_build_object('sub', v_ajeno, 'role', 'authenticated')::text);
    perform public.cc_log_usage('entry');
    execute format(v_entrar, v_master, jsonb_build_object('sub', v_master, 'role', 'authenticated')::text);
    v_r := public.cc_usage_activity(50);
    assert not exists (select 1 from jsonb_array_elements(v_r -> 'items') i where (i ->> 'user_id')::uuid = v_ajeno), 'no ve a un técnico de otro equipo';
    assert not exists (select 1 from jsonb_array_elements(public.cc_usage_last_entries()) i where (i ->> 'user_id')::uuid = v_ajeno), 'ni su última entrada';
  end if;
  v_r := public.cc_usage_activity(50, 0, v_ajeno);
  assert v_ajeno is null or (v_r -> 'total')::int = 0, 'filtrar por un ajeno no revela nada';
  assert public.cc_log_usage('route_calc', null, 'partial') is true;

  -- El Administrador no se registra y lo ve todo, con filtros y paginación.
  execute format(v_entrar, v_admin, jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text);
  assert public.cc_log_usage('entry') is false, 'el Administrador no se registra';
  v_r := public.cc_usage_activity(50);
  assert (v_r -> 'total')::int >= 9, 'el Administrador ve la actividad de todos';
  assert jsonb_array_length(public.cc_usage_activity(2) -> 'items') = 2, 'paginación: límite';
  assert (public.cc_usage_activity(2, 2) -> 'items' -> 0 ->> 'created_at') is not null, 'paginación: desplazamiento';
  assert (public.cc_usage_activity(50, 0, v_tec) -> 'total')::int >= 7, 'filtro por persona';
  assert not exists (select 1 from jsonb_array_elements(public.cc_usage_activity(50, 0, v_tec, 'master') -> 'items')), 'filtro por rol Master no trae al técnico';
  assert not exists (select 1 from jsonb_array_elements(public.cc_usage_activity(50, 0, null, 'technician') -> 'items') i where i ->> 'role' <> 'technician'), 'filtro por rol técnico';
  assert not exists (select 1 from jsonb_array_elements(public.cc_usage_activity(50, 0, null, null, 'entries') -> 'items') i where i ->> 'kind' not in ('entry', 'sign_out')), 'filtro entradas';
  assert not exists (select 1 from jsonb_array_elements(public.cc_usage_activity(50, 0, null, null, 'routes') -> 'items') i where i ->> 'kind' not in ('toa_import', 'route_calc', 'addresses')), 'filtro rutas';
  assert not exists (select 1 from jsonb_array_elements(public.cc_usage_activity(50, 0, null, null, 'appointments') -> 'items') i where i ->> 'kind' not in ('whatsapp', 'appointment_status')), 'filtro citas';
  assert not exists (select 1 from jsonb_array_elements(public.cc_usage_activity(50, 0, null, null, 'tools') -> 'items') i where i ->> 'kind' not in ('tool_wifi', 'tool_label')), 'filtro herramientas';
  assert not exists (select 1 from jsonb_array_elements(public.cc_usage_activity(50, 0, null, null, 'management') -> 'items') i where i ->> 'source' <> 'audit'), 'filtro gestión solo trae gestión';
  assert (public.cc_usage_activity(50, 0, null, null, null, v_hoy) -> 'total')::int >= 9, 'filtro por día (hoy)';
  assert (public.cc_usage_activity(50, 0, null, null, null, v_hoy - 5) -> 'total')::int = (public.cc_usage_activity(50, 0, null, null, null, v_hoy - 5) -> 'total')::int
     and not exists (select 1 from jsonb_array_elements(public.cc_usage_activity(50, 0, null, null, 'entries', v_hoy - 5) -> 'items') i where i ->> 'source' = 'usage'), 'otro día: sin lo de hoy';
  v_rechazado := false;
  begin perform public.cc_usage_activity(10, 0, null, 'admin'); exception when sqlstate '22023' then v_rechazado := true; end;
  assert v_rechazado, 'rol no válido';
  v_rechazado := false;
  begin perform public.cc_usage_activity(10, 0, null, null, 'telefonos'); exception when sqlstate '22023' then v_rechazado := true; end;
  assert v_rechazado, 'tipo no válido';
  assert exists (select 1 from jsonb_array_elements(public.cc_usage_last_entries()) i where (i ->> 'user_id')::uuid = v_tec), 'última entrada del técnico';

  -- Retención de 30 días: lo antiguo no se ve y el siguiente alta lo borra.
  insert into confirmar_citas.usage_events(created_at, user_id, role, kind) values (clock_timestamp() - interval '31 days', v_tec, 'technician', 'entry');
  assert not exists (select 1 from jsonb_array_elements(public.cc_usage_activity(50, 0, v_tec) -> 'items') i where (i ->> 'created_at')::timestamptz < clock_timestamp() - interval '30 days'), 'lo antiguo no se lee';
  execute format(v_entrar, v_tec, jsonb_build_object('sub', v_tec, 'role', 'authenticated')::text);
  perform public.cc_log_usage('tool_label');
  select count(*) into v_n from confirmar_citas.usage_events where created_at < clock_timestamp() - interval '30 days';
  assert v_n = 0, 'la retención borra lo de más de 30 días';
end
$ensayo$;
-- <<< ensayo
rollback;
