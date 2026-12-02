-- =====================================================================================
-- VUELTA ATRÁS de 20261202090000_admin_technician_locations.sql (CONFIRMAR_CITAS-046). Solo Supabase de la V2.
-- Quita las dos funciones nuevas. No toca tablas, direcciones guardadas ni ninguna función del técnico.
-- Las direcciones que el Administrador haya editado se quedan como están (son datos del técnico).
-- =====================================================================================
begin;
-- >>> cuerpo
drop function if exists public.cc_admin_save_technician_locations(uuid, jsonb, jsonb, jsonb);
drop function if exists public.cc_admin_technician_locations(uuid);
-- <<< fin del cuerpo
commit;
