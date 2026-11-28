-- =====================================================================================
-- VUELTA ATRÁS de 20261128170000_report_push.sql (CONFIRMAR_CITAS-041). Solo Supabase de la V2.
-- Quita el disparador, las funciones, las tres tablas de avisos (suscripciones incluidas), la clave interna
-- y pg_net solo si lo creó la migración. No toca reportes, adjuntos, respuestas ni ninguna otra tabla.
-- Después: borrar la función Edge notify-new-report y sus variables CC_PUSH_* (ver COMO_VOLVER_ATRAS.md).
-- El botón la ensaya junto a la migración antes de aplicar nada.
-- =====================================================================================
begin;
-- >>> cuerpo
drop trigger if exists cc_push_report on confirmar_citas.issue_reports;
drop function if exists public.cc_push_prune(text,text[]);
drop function if exists public.cc_push_claim(text,uuid);
drop function if exists public.cc_push_unsubscribe(text);
drop function if exists public.cc_push_subscribe(text,text,text);
drop function if exists public.cc_push_public_key();
drop function if exists confirmar_citas.push_on_report();
drop function if exists confirmar_citas.push_key_ok(text);

do $net$
declare v_creado boolean := false;
begin
  if to_regclass('confirmar_citas.push_config') is not null then
    select c.pg_net_creado into v_creado from confirmar_citas.push_config c where c.id;
  end if;
  if coalesce(v_creado, false) then
    execute 'drop extension pg_net';
  end if;
end
$net$;

drop table if exists confirmar_citas.push_notice;
drop table if exists confirmar_citas.push_subscription;
drop table if exists confirmar_citas.push_config;
delete from vault.secrets where name = 'cc_push_internal_key';
notify pgrst, 'reload schema';
-- <<< cuerpo
commit;
