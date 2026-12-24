-- Safe to run more than once.
-- A device type can default to several cables (e.g. a TV: three Cat6). default_wires is the list for new pins, in
-- order, repeats allowed; null means the single default_wire as before. default_wire stays the first cable, so app
-- builds that don't know the list still place a sensible cable.
alter table public.device_types add column if not exists default_wires jsonb;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'device_types_default_wires_shape') then
    alter table public.device_types add constraint device_types_default_wires_shape check (
      default_wires is null or (jsonb_typeof(default_wires) = 'array' and jsonb_array_length(default_wires) between 1 and 12
        and pg_column_size(default_wires) <= 2048));
  end if;
end $$;

-- ---------- schema version ----------
create or replace function public.schema_version() returns text
language plpgsql stable security definer set search_path = public as $$
declare
  v text := '20261224002000_default_cables';
  recorded text;
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    begin
      execute 'select version || coalesce(''_'' || name, '''') from supabase_migrations.schema_migrations order by version desc limit 1'
        into recorded;
    exception when others then
      recorded := null;
    end;
    if recorded is not null and left(recorded, 14) > left(v, 14) then v := recorded; end if;
  end if;
  return v;
end $$;
revoke all on function public.schema_version() from public;
grant execute on function public.schema_version() to anon, authenticated, service_role;

notify pgrst, 'reload schema';
