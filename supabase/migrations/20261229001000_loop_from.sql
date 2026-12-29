-- Safe to run more than once.
-- LED loops: one cable feeds several spots. A looped spot names the pin its cable comes from (same job); it has no
-- cable or home run of its own, and the plans draw a line between them. No foreign key: pins sync one by one in any
-- order, and a deleted source simply draws no line.
alter table public.markers add column if not exists loop_from text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'markers_loop_from_shape') then
    alter table public.markers add constraint markers_loop_from_shape check (
      loop_from is null or (length(loop_from) between 1 and 64 and loop_from <> id));
  end if;
end $$;

-- ---------- schema version ----------
create or replace function public.schema_version() returns text
language plpgsql stable security definer set search_path = public as $$
declare
  v text := '20261229001000_loop_from';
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
