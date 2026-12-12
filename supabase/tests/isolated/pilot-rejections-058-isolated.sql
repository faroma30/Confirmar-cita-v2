-- Prueba SQL de 20261212100000_pilot_rejections_058.sql (CONFIRMAR_CITAS-058). Datos FICTICIOS.
-- Solo dentro del ensayo deshecho del ayudante de publicación (migración + este bloque + vuelta atrás, siempre en una
-- transacción que termina en ROLLBACK) o contra una base local desechable:
--   psql "$LOCAL_DB_URL" -v ON_ERROR_STOP=1 -f pilot-rejections-058-isolated.sql
begin;

-- >>> ensayo
do $ensayo$
declare
  v_actor uuid := '00000000-0000-4000-8000-000000000058';
  v_lease uuid := '00000000-0000-4000-8000-0000000000a8';
  v_ok boolean; v_n integer; v_pausa interval; v_p confirmar_citas.route_pilot_budget%rowtype; v_estado jsonb;
  v_antes timestamptz; v_creditos integer; v_rutas integer;
begin
  select credits_24h, routing_24h into v_creditos, v_rutas from confirmar_citas.route_pilot_limits where singleton is true;
  update confirmar_citas.route_pilot_budget set actor = v_actor, lease = v_lease, operation = 'route', stopped = false,
    external_usage = 21, quota_verified_at = clock_timestamp(), rate_pause_level = 0, recheck_due_at = null,
    last_rejection_http = null, last_rejection_stage = null, last_rejection_at = null where singleton is true;
  update confirmar_citas.route_budget_lock set lease = null, lease_until = null, paused_until = null where singleton is true;

  -- Entradas no válidas: se rechazan y no cambian nada.
  if public.cc_route_pilot_reject(v_actor, v_lease, 500, 'geocoding') is not false
     or public.cc_route_pilot_reject(v_actor, v_lease, 429, 'otro') is not false
     or public.cc_route_pilot_reject(v_actor, v_lease, null, 'geocoding') is not false
     or public.cc_route_pilot_reject(null, v_lease, 429, 'geocoding') is not false
     or public.cc_route_pilot_reject('00000000-0000-4000-8000-0000000000ff', v_lease, 429, 'geocoding') is not false
     or public.cc_route_pilot_reject(v_actor, '00000000-0000-4000-8000-0000000000fe', 429, 'geocoding') is not false then
    raise exception 'ensayo: una entrada no valida deberia rechazarse';
  end if;
  select * into v_p from confirmar_citas.route_pilot_budget where singleton is true;
  if v_p.last_rejection_http is not null or v_p.stopped then raise exception 'ensayo: un rechazo no valido no deberia cambiar nada'; end if;

  -- 429: pausa creciente 15 min, 1 h, 2 h, 4 h y tope en 4 h; el piloto NUNCA queda parado.
  for v_n in 1..5 loop
    v_ok := public.cc_route_pilot_reject(v_actor, v_lease, 429, 'geocoding');
    if v_ok is not true then raise exception 'ensayo: el 429 numero % deberia anotarse', v_n; end if;
    select * into v_p from confirmar_citas.route_pilot_budget where singleton is true;
    select paused_until - clock_timestamp() into v_pausa from confirmar_citas.route_budget_lock where singleton is true;
    if v_p.stopped or v_p.last_rejection_http <> 429 or v_p.rate_pause_level <> least(v_n, 4) then
      raise exception 'ensayo: 429 numero % mal anotado (stopped=%, nivel=%)', v_n, v_p.stopped, v_p.rate_pause_level;
    end if;
    if v_pausa < (array[interval '14 minutes', interval '59 minutes', interval '119 minutes', interval '239 minutes', interval '239 minutes'])[v_n]
       or v_pausa > (array[interval '16 minutes', interval '61 minutes', interval '121 minutes', interval '241 minutes', interval '241 minutes'])[v_n] then
      raise exception 'ensayo: pausa del 429 numero % fuera de rango (%)', v_n, v_pausa;
    end if;
  end loop;
  -- El cierre normal de la reserva con rechazo del proveedor no acorta la pausa de 4 h.
  update confirmar_citas.route_budget_lock set lease = v_lease, lease_until = clock_timestamp() + interval '1 minute' where singleton is true;
  perform public.cc_route_budget_end(v_lease, true);
  select paused_until - clock_timestamp() into v_pausa from confirmar_citas.route_budget_lock where singleton is true;
  if v_pausa < interval '239 minutes' then raise exception 'ensayo: cc_route_budget_end ha acortado la pausa (%)', v_pausa; end if;
  -- Sin pausa previa, el cierre sigue poniendo 15 minutos como antes.
  update confirmar_citas.route_budget_lock set lease = v_lease, lease_until = clock_timestamp() + interval '1 minute', paused_until = null where singleton is true;
  perform public.cc_route_budget_end(v_lease, true);
  select paused_until - clock_timestamp() into v_pausa from confirmar_citas.route_budget_lock where singleton is true;
  if v_pausa < interval '14 minutes' or v_pausa > interval '16 minutes' then raise exception 'ensayo: cc_route_budget_end deberia poner 15 minutos (%)', v_pausa; end if;

  -- Un 429 antiguo (mas de 12 h) vuelve a empezar en el nivel 1.
  update confirmar_citas.route_pilot_budget set actor = v_actor, lease = v_lease, operation = 'route', rate_pause_level = 4,
    last_rejection_at = clock_timestamp() - interval '13 hours', last_rejection_http = 429 where singleton is true;
  v_ok := public.cc_route_pilot_reject(v_actor, v_lease, 429, 'routing');
  select * into v_p from confirmar_citas.route_pilot_budget where singleton is true;
  if v_ok is not true or v_p.rate_pause_level <> 1 or v_p.last_rejection_stage <> 'routing' then
    raise exception 'ensayo: un 429 de hace mas de 12 h deberia empezar en el nivel 1';
  end if;

  -- 401/403: parada con aviso y comprobacion diaria.
  v_ok := public.cc_route_pilot_reject(v_actor, v_lease, 401, 'geocoding');
  select * into v_p from confirmar_citas.route_pilot_budget where singleton is true;
  if v_ok is not true or v_p.stopped is not true or v_p.last_rejection_http <> 401 or v_p.last_error <> 'provider_limited'
     or v_p.recheck_due_at < clock_timestamp() + interval '23 hours' or v_p.recheck_due_at > clock_timestamp() + interval '25 hours' then
    raise exception 'ensayo: un 401 deberia parar el piloto y programar la comprobacion a 24 h';
  end if;
  -- Aun no toca: no concede ninguna comprobacion.
  if public.cc_route_pilot_recheck_claim() is not null then raise exception 'ensayo: la comprobacion no deberia tocar todavia'; end if;
  -- Ya toca: una sola vez, y la siguiente queda a 24 h.
  update confirmar_citas.route_pilot_budget set recheck_due_at = clock_timestamp() - interval '1 minute' where singleton is true;
  if public.cc_route_pilot_recheck_claim() is distinct from 21 then raise exception 'ensayo: la comprobacion deberia devolver el consumo externo'; end if;
  if public.cc_route_pilot_recheck_claim() is not null then raise exception 'ensayo: solo una comprobacion al dia'; end if;
  select * into v_p from confirmar_citas.route_pilot_budget where singleton is true;
  if v_p.recheck_due_at < clock_timestamp() + interval '23 hours' then raise exception 'ensayo: la siguiente comprobacion deberia quedar a 24 h'; end if;
  -- 403 tambien programa la comprobacion; un consumo externo no valido o un piloto parado por 429/otra causa no la conceden.
  update confirmar_citas.route_pilot_budget set recheck_due_at = clock_timestamp() - interval '1 minute', external_usage = 3000 where singleton is true;
  if public.cc_route_pilot_recheck_claim() is not null then raise exception 'ensayo: un consumo externo no valido no permite reactivar'; end if;
  update confirmar_citas.route_pilot_budget set external_usage = 21, last_rejection_http = 429 where singleton is true;
  if public.cc_route_pilot_recheck_claim() is not null then raise exception 'ensayo: un piloto parado sin 401/403 no se reactiva solo'; end if;
  update confirmar_citas.route_pilot_budget set last_rejection_http = 403 where singleton is true;
  if public.cc_route_pilot_recheck_claim() is distinct from 21 then raise exception 'ensayo: un 403 tambien se comprueba una vez al dia'; end if;

  -- El estado lleva los campos nuevos y los de siempre.
  update confirmar_citas.route_budget_lock set paused_until = clock_timestamp() + interval '20 minutes' where singleton is true;
  v_estado := public.cc_route_pilot_status();
  if v_estado->>'stopped' <> 'true' or (v_estado->>'lastRejectionHttp')::integer <> 403 or v_estado->>'lastRejectionStage' is null
     or v_estado->>'pausedUntil' is null or v_estado->>'recheckDueAt' is null or v_estado->>'lastError' <> 'provider_limited'
     or (v_estado->>'creditsLimit24h')::integer <> v_creditos or (v_estado->>'routingRequestsLimit24h')::integer <> v_rutas
     or v_estado->'externalUsageAtVerification' is null or v_estado->'quotaVerifiedAt' is null or v_estado->'active' is null then
    raise exception 'ensayo: el estado del piloto no es el esperado: %', v_estado;
  end if;
  update confirmar_citas.route_budget_lock set paused_until = clock_timestamp() - interval '1 minute' where singleton is true;
  if public.cc_route_pilot_status()->'pausedUntil' is distinct from 'null'::jsonb then raise exception 'ensayo: una pausa vencida no deberia mostrarse'; end if;

  -- Reactivar (boton del Administrador): activo, sin pausa, nivel 0; con consumo externo no valido, no.
  update confirmar_citas.route_budget_lock set paused_until = clock_timestamp() + interval '2 hours' where singleton is true;
  update confirmar_citas.route_pilot_budget set external_usage = 2999 where singleton is true;
  if public.cc_route_pilot_resume() is not false then raise exception 'ensayo: con consumo externo no valido no se reactiva'; end if;
  update confirmar_citas.route_pilot_budget set external_usage = 21 where singleton is true;
  v_ok := public.cc_route_pilot_resume();
  select * into v_p from confirmar_citas.route_pilot_budget where singleton is true;
  v_estado := public.cc_route_pilot_status();
  if v_ok is not true or v_p.stopped or v_p.rate_pause_level <> 0 or v_p.recheck_due_at is not null
     or (select paused_until from confirmar_citas.route_budget_lock where singleton is true) is not null
     or v_estado->>'active' <> 'true' or (v_estado->>'creditsLimit24h')::integer <> v_creditos
     or (v_estado->>'routingRequestsLimit24h')::integer <> v_rutas then
    raise exception 'ensayo: reactivar deberia dejar el piloto activo, sin pausa y con los mismos limites';
  end if;

  -- Permisos: solo service_role.
  if has_function_privilege('anon', 'public.cc_route_pilot_reject(uuid,uuid,integer,text)', 'execute')
     or has_function_privilege('authenticated', 'public.cc_route_pilot_reject(uuid,uuid,integer,text)', 'execute')
     or has_function_privilege('anon', 'public.cc_route_pilot_recheck_claim()', 'execute')
     or has_function_privilege('authenticated', 'public.cc_route_pilot_recheck_claim()', 'execute')
     or has_function_privilege('anon', 'public.cc_route_pilot_resume()', 'execute')
     or has_function_privilege('authenticated', 'public.cc_route_pilot_resume()', 'execute')
     or not has_function_privilege('service_role', 'public.cc_route_pilot_reject(uuid,uuid,integer,text)', 'execute')
     or not has_function_privilege('service_role', 'public.cc_route_pilot_recheck_claim()', 'execute')
     or not has_function_privilege('service_role', 'public.cc_route_pilot_resume()', 'execute') then
    raise exception 'ensayo: las funciones nuevas solo deben poder ejecutarse con service_role';
  end if;
end
$ensayo$;
-- <<< ensayo
rollback;
