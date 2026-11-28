-- =====================================================================================
-- PENDIENTE DE APLICAR (CONFIRMAR_CITAS-041). Escrita y NO ejecutada: no hay base local en este equipo.
-- Solo Supabase de la V2 (no es el de Controla). Aplicar únicamente con el botón autorizado, que antes la
-- ensaya con su vuelta atrás dentro de una transacción que se deshace, y con `supabase db query -f`
-- (nunca `db push`).
-- Vuelta atrás: supabase/rollback/rollback_20261128170000_report_push.sql
-- =====================================================================================
-- Avisos push al Administrador cuando entra un reporte (formulario o Wifi Connect: las dos funciones de
-- alta insertan en confirmar_citas.issue_reports, así que un solo disparador cubre ambas).
--   cc_create_issue_report(text,text,uuid,text,text,text)
--   cc_create_wifi_ocr_report(text,text,uuid,text,text,boolean,boolean,text,text,text,text,text)
-- El disparador solo encola una llamada (pg_net, se envía después de confirmar la transacción) y captura
-- cualquier error: el reporte se guarda siempre, con o sin aviso.
-- No cambia ninguna tabla, función ni permiso existente.
-- =====================================================================================
begin;
-- >>> cuerpo

do $guard$
begin
  if to_regclass('confirmar_citas.push_config') is not null
     or to_regclass('confirmar_citas.push_subscription') is not null
     or to_regclass('confirmar_citas.push_notice') is not null
     or to_regprocedure('public.cc_push_claim(text,uuid)') is not null then
    raise exception 'CONFIRMAR_CITAS-041: ya existe parte de esta migracion; no se cambia nada';
  end if;
  if to_regclass('confirmar_citas.issue_reports') is null
     or to_regclass('confirmar_citas.profiles') is null
     or to_regprocedure('confirmar_citas.is_active_account()') is null
     or to_regprocedure('confirmar_citas.current_app_role()') is null
     or to_regprocedure('public.cc_create_issue_report(text,text,uuid,text,text,text)') is null
     or to_regprocedure('public.cc_create_wifi_ocr_report(text,text,uuid,text,text,boolean,boolean,text,text,text,text,text)') is null then
    raise exception 'CONFIRMAR_CITAS-041: faltan las piezas esperadas de la base; no se cambia nada';
  end if;
  if to_regclass('vault.decrypted_secrets') is null then
    raise exception 'CONFIRMAR_CITAS-041: falta el almacen de secretos de la base; no se cambia nada';
  end if;
  if exists (select 1 from vault.secrets s where s.name = 'cc_push_internal_key') then
    raise exception 'CONFIRMAR_CITAS-041: la clave interna ya existe; no se cambia nada';
  end if;
end
$guard$;

create table confirmar_citas.push_config (
  id boolean primary key default true check (id),
  function_url text check (function_url ~ '^https://[a-z0-9]{20}\.supabase\.co/functions/v1/notify-new-report$'),
  vapid_public_key text check (vapid_public_key ~ '^[A-Za-z0-9_-]{87}$'),
  pg_net_creado boolean not null,
  updated_at timestamptz not null default statement_timestamp()
);
alter table confirmar_citas.push_config enable row level security;

create table confirmar_citas.push_subscription (
  endpoint text primary key check (endpoint ~
    '^https://(([a-z0-9-]+\.)*googleapis\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com)/[^[:space:]]+$'
    and length(endpoint) <= 1000),
  admin_id uuid not null references confirmar_citas.profiles(user_id) on delete cascade,
  p256dh text not null check (p256dh ~ '^[A-Za-z0-9_-]{87}$'),
  auth_key text not null check (auth_key ~ '^[A-Za-z0-9_-]{22}$'),
  updated_at timestamptz not null default statement_timestamp()
);
create index push_subscription_admin on confirmar_citas.push_subscription (admin_id, updated_at desc);
alter table confirmar_citas.push_subscription enable row level security;

-- Marca de «ya avisado»: una fila por reporte con aviso solicitado.
create table confirmar_citas.push_notice (
  report_id uuid primary key references confirmar_citas.issue_reports(id) on delete cascade,
  requested_at timestamptz not null default statement_timestamp(),
  notified_at timestamptz
);
alter table confirmar_citas.push_notice enable row level security;

revoke all on confirmar_citas.push_config, confirmar_citas.push_subscription, confirmar_citas.push_notice
  from public, anon, authenticated, service_role;

-- pg_net (llamadas HTTP encoladas). Se anota si lo ha creado esta migración, para la vuelta atrás.
do $net$
declare v_creado boolean := not exists (select 1 from pg_catalog.pg_extension where extname = 'pg_net');
begin
  if v_creado then
    execute 'create extension pg_net';
  end if;
  insert into confirmar_citas.push_config (id, pg_net_creado) values (true, v_creado);
end
$net$;

-- Clave interna entre el disparador y la función: se genera aquí y solo vive en el almacén de secretos.
do $secret$
begin
  perform vault.create_secret(
    replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
    'cc_push_internal_key',
    'Confirmar Citas: clave interna del disparador de avisos');
end
$secret$;

create function confirmar_citas.push_key_ok(p_key text)
returns boolean
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $f$
  select coalesce(length(p_key) >= 32, false) and exists (
    select 1 from vault.decrypted_secrets d
    where d.name = 'cc_push_internal_key' and d.decrypted_secret = p_key)
$f$;

create function confirmar_citas.push_on_report()
returns trigger
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $f$
declare
  v_url text;
  v_key text;
begin
  begin
    select c.function_url into v_url from confirmar_citas.push_config c where c.id;
    if v_url is not null and exists (select 1 from confirmar_citas.push_subscription) then
      select d.decrypted_secret into v_key from vault.decrypted_secrets d where d.name = 'cc_push_internal_key';
      if v_key is not null then
        insert into confirmar_citas.push_notice (report_id) values (new.id) on conflict (report_id) do nothing;
        perform net.http_post(
          url := v_url,
          body := jsonb_build_object('report', new.id),
          headers := jsonb_build_object('Content-Type', 'application/json', 'x-cc-push-key', v_key),
          timeout_milliseconds := 15000);
      end if;
    end if;
  exception when others then
    -- El aviso nunca impide guardar el reporte. Sin datos en el mensaje.
    raise warning 'cc_push: aviso no solicitado (%)', sqlstate;
  end;
  return null;
end
$f$;

create trigger cc_push_report
  after insert on confirmar_citas.issue_reports
  for each row execute function confirmar_citas.push_on_report();

-- Clave pública VAPID (no es secreta) para que la web del Administrador cree la suscripción.
create function public.cc_push_public_key()
returns text
language plpgsql stable security definer
set search_path = pg_catalog, pg_temp
as $f$
begin
  if not coalesce(confirmar_citas.is_active_account(), false)
     or confirmar_citas.current_app_role() is distinct from 'admin' then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  return (select c.vapid_public_key from confirmar_citas.push_config c where c.id);
end
$f$;

create function public.cc_push_subscribe(p_endpoint text, p_p256dh text, p_auth text)
returns boolean
language plpgsql volatile security definer
set search_path = pg_catalog, pg_temp
as $f$
declare v_actor uuid := auth.uid();
begin
  if not coalesce(confirmar_citas.is_active_account(), false)
     or confirmar_citas.current_app_role() is distinct from 'admin' then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  insert into confirmar_citas.push_subscription (endpoint, admin_id, p256dh, auth_key)
    values (p_endpoint, v_actor, p_p256dh, p_auth)
    on conflict (endpoint) do update
      set admin_id = excluded.admin_id, p256dh = excluded.p256dh, auth_key = excluded.auth_key,
          updated_at = statement_timestamp();
  -- Como máximo 10 dispositivos por Administrador: se quitan los más antiguos.
  delete from confirmar_citas.push_subscription s
    where s.admin_id = v_actor and s.endpoint not in (
      select k.endpoint from confirmar_citas.push_subscription k
      where k.admin_id = v_actor order by k.updated_at desc, k.endpoint limit 10);
  return true;
end
$f$;

create function public.cc_push_unsubscribe(p_endpoint text)
returns boolean
language plpgsql volatile security definer
set search_path = pg_catalog, pg_temp
as $f$
begin
  if not coalesce(confirmar_citas.is_active_account(), false)
     or confirmar_citas.current_app_role() is distinct from 'admin' then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  delete from confirmar_citas.push_subscription s where s.endpoint = p_endpoint and s.admin_id = auth.uid();
  return found;
end
$f$;

-- Solo la función Edge: marca el reporte como avisado (una sola vez) y devuelve categoría y suscripciones.
create function public.cc_push_claim(p_key text, p_report_id uuid)
returns jsonb
language plpgsql volatile security definer
set search_path = pg_catalog, pg_temp
as $f$
declare v_category text;
begin
  if not confirmar_citas.push_key_ok(p_key) then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  update confirmar_citas.push_notice n set notified_at = statement_timestamp()
    where n.report_id = p_report_id and n.notified_at is null;
  if not found then
    return null;
  end if;
  select case when r.category = 'wifi_ocr' then 'wifi' else 'cc' end into v_category
    from confirmar_citas.issue_reports r where r.id = p_report_id;
  return jsonb_build_object(
    'category', v_category,
    'subscriptions', coalesce((
      select jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth_key))
      from confirmar_citas.push_subscription s
      join confirmar_citas.profiles p on p.user_id = s.admin_id
      where p.role = 'admin' and p.status = 'active' and not p.must_change_password), '[]'::jsonb));
end
$f$;

-- Solo la función Edge: borra suscripciones que el servicio de avisos declara caducadas.
create function public.cc_push_prune(p_key text, p_endpoints text[])
returns integer
language plpgsql volatile security definer
set search_path = pg_catalog, pg_temp
as $f$
declare v_count integer;
begin
  if not confirmar_citas.push_key_ok(p_key) then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  delete from confirmar_citas.push_subscription s where s.endpoint = any (p_endpoints);
  get diagnostics v_count = row_count;
  return v_count;
end
$f$;

revoke all on function confirmar_citas.push_key_ok(text),
  confirmar_citas.push_on_report(),
  public.cc_push_public_key(),
  public.cc_push_subscribe(text,text,text),
  public.cc_push_unsubscribe(text),
  public.cc_push_claim(text,uuid),
  public.cc_push_prune(text,text[])
  from public, anon, authenticated, service_role;
grant execute on function public.cc_push_public_key(),
  public.cc_push_subscribe(text,text,text),
  public.cc_push_unsubscribe(text)
  to authenticated;
grant execute on function public.cc_push_claim(text,uuid),
  public.cc_push_prune(text,text[])
  to service_role;

notify pgrst, 'reload schema';
-- <<< cuerpo
commit;
