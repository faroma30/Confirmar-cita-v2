-- =====================================================================================
-- VUELTA ATRÁS de 20261213120000_usage_activity_062.sql (CONFIRMAR_CITAS-062). Solo Supabase de la V2.
-- Quita las tres funciones nuevas y la tabla de actividad (con todo lo registrado). No toca nada más.
-- =====================================================================================
begin;
-- >>> cuerpo
drop function if exists public.cc_usage_last_entries();
drop function if exists public.cc_usage_activity(integer, integer, uuid, text, text, date);
drop function if exists public.cc_log_usage(text, integer, text);
drop table if exists confirmar_citas.usage_events;
-- <<< cuerpo
commit;
