-- =====================================================================================
-- VUELTA ATRÁS de 20261203090000_staff_technician_route_day.sql (CONFIRMAR_CITAS-048). Solo Supabase de la V2.
-- Quita la función nueva (de solo lectura). No toca tablas, datos ni ninguna función del técnico.
-- =====================================================================================
begin;
-- >>> cuerpo
drop function if exists public.cc_staff_technician_route_day(uuid, date);
-- <<< cuerpo
commit;
