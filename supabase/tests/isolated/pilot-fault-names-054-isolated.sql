-- Prueba SQL de 20261203180000_pilot_fault_names_054.sql (CONFIRMAR_CITAS-054). Datos FICTICIOS.
-- Solo dentro del ensayo deshecho del ayudante de publicación (migración + este bloque + vuelta atrás, siempre en una
-- transacción que termina en ROLLBACK) o contra una base local desechable:
--   psql "$LOCAL_DB_URL" -v ON_ERROR_STOP=1 -f pilot-fault-names-054-isolated.sql
begin;

-- >>> ensayo
do $ensayo$
declare
  v_actor uuid := '00000000-0000-4000-8000-000000000054';
  v_lease uuid := '00000000-0000-4000-8000-0000000000a4';
  v_parado boolean; v_ultimo text; v_nombre text; v_ok boolean;
begin
  update confirmar_citas.route_pilot_budget set actor = v_actor, lease = v_lease, operation = 'route', stopped = false where singleton is true;
  foreach v_nombre in array array['geoapify_geocoding_timeout', 'geoapify_geocoding_unavailable', 'geoapify_routing_timeout',
      'geoapify_routing_unavailable', 'geoapify_autocomplete_timeout', 'geoapify_autocomplete_unavailable', 'timeout', 'quota'] loop
    if public.cc_route_pilot_report(v_actor, v_lease, v_nombre) is not true then
      raise exception 'ensayo: % deberia aceptarse', v_nombre;
    end if;
    select last_error, stopped into v_ultimo, v_parado from confirmar_citas.route_pilot_budget where singleton is true;
    if v_ultimo is distinct from v_nombre or v_parado then
      raise exception 'ensayo: % deberia guardarse sin detener el piloto', v_nombre;
    end if;
  end loop;
  -- Nombres que no son de la lista, vacíos o con datos: se rechazan y no cambian nada.
  foreach v_nombre in array array['geoapify_geocoding_otro', 'Calle Ficticia 1', '', 'GEOAPIFY_GEOCODING_TIMEOUT'] loop
    if public.cc_route_pilot_report(v_actor, v_lease, v_nombre) is not false then
      raise exception 'ensayo: % deberia rechazarse', v_nombre;
    end if;
  end loop;
  if public.cc_route_pilot_report(v_actor, v_lease, null) is not false then raise exception 'ensayo: null deberia rechazarse'; end if;
  -- Otro actor u otra reserva: no anota nada.
  if public.cc_route_pilot_report('00000000-0000-4000-8000-0000000000ff', v_lease, 'timeout') is not false
     or public.cc_route_pilot_report(v_actor, '00000000-0000-4000-8000-0000000000fe', 'timeout') is not false then
    raise exception 'ensayo: otro actor u otra reserva no deberian poder anotar';
  end if;
  -- Los dos nombres que detienen el piloto lo siguen deteniendo.
  -- La llamada y la lectura de `stopped` van en sentencias separadas: en una sola, la lectura usa la foto anterior a la llamada.
  v_ok := public.cc_route_pilot_report(v_actor, v_lease, 'provider_limited');
  select stopped into v_parado from confirmar_citas.route_pilot_budget where singleton is true;
  if v_ok is not true or v_parado is not true then
    raise exception 'ensayo: provider_limited deberia detener el piloto';
  end if;
end
$ensayo$;
-- <<< ensayo
rollback;
