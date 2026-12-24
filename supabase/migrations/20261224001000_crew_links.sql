-- Safe to run more than once.
-- Employee log (docs/crew-links.md): a no-login link the office sends the install crew. It shows one job's plans and
-- each device's cable (no prices, no client contact) and lets the crew tick what they have run. The crew page talks
-- only to /api/crew, which reads and writes with the service role by the link's token; anon never touches the table.
-- A tick is saved on the device itself (markers.install: status, who, when, history), so the office sees it in the
-- app's install progress like any other.

create table if not exists public.crew_links (
  -- The link token (random, 24+ chars). Knowing it is what lets the crew open the job.
  id text primary key check (length(id) >= 20),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id text not null references public.projects (id) on delete cascade,
  -- What the office calls this link ("Attic crew", a worker's name). Shown in the office's list only.
  label text not null default '' check (length(label) <= 80),
  status text not null default 'active' check (status in ('active', 'revoked')),
  -- First and latest time the crew opened it (set by the server).
  opened_at timestamptz,
  last_opened_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists crew_links_project_idx on public.crew_links (project_id);

alter table public.crew_links enable row level security;
-- The office makes, lists and stops links for its own jobs (like client links). Technicians don't.
drop policy if exists crew_links_select on public.crew_links;
drop policy if exists crew_links_insert on public.crew_links;
drop policy if exists crew_links_update on public.crew_links;
drop policy if exists crew_links_delete on public.crew_links;
create policy crew_links_select on public.crew_links for select to authenticated
  using ((owner_id = auth.uid() or public.is_project_member(project_id)) and not public.is_tech());
create policy crew_links_insert on public.crew_links for insert to authenticated
  with check (owner_id = auth.uid() and public.is_project_member(project_id) and not public.is_tech());
create policy crew_links_update on public.crew_links for update to authenticated
  using ((owner_id = auth.uid() or public.is_project_member(project_id)) and not public.is_tech())
  with check (public.is_project_member(project_id) and not public.is_tech() and public.same_team(owner_id));
create policy crew_links_delete on public.crew_links for delete to authenticated
  using ((owner_id = auth.uid() or public.is_project_member(project_id)) and not public.is_tech());

-- The apps can't set the server's "opened" stamps (they say when the crew really opened the link).
create or replace function public.crew_links_keep_opened() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if tg_op = 'INSERT' then
    new.opened_at := null;
    new.last_opened_at := null;
  else
    new.opened_at := old.opened_at;
    new.last_opened_at := old.last_opened_at;
    new.created_at := old.created_at;
  end if;
  return new;
end $$;
revoke all on function public.crew_links_keep_opened() from public, anon, authenticated;
drop trigger if exists crew_links_keep_opened on public.crew_links;
create trigger crew_links_keep_opened before insert or update on public.crew_links
  for each row execute function public.crew_links_keep_opened();

-- ---------- crew ticks are never lost to an older copy ----------
-- The apps sync a device row whole (last write wins). An office iPad that changed a pin before it pulled the crew's tick
-- would push its older copy and wipe the tick, and the tick's time is what the office relies on later. So a save from
-- the apps that would replace a crew tick with an install record no newer than that tick keeps the tick instead, and
-- moves updated_at on so the device that sent the older copy pulls the kept one. A deliberate change made after the
-- tick (office reset, verified, a later status) carries a newer history entry and goes through.
-- A history time as a timestamp (apps write ISO 8601 with or without fractions); null when it isn't one.
create or replace function public.crew_try_ts(p text) returns timestamptz
language plpgsql immutable set search_path = public as $$
begin
  return p::timestamptz;
exception when others then
  return null;
end $$;
revoke all on function public.crew_try_ts(text) from public, anon;
grant execute on function public.crew_try_ts(text) to authenticated;

create or replace function public.markers_keep_crew_ticks() returns trigger
language plpgsql set search_path = public as $$
declare
  crew_at timestamptz;
  new_at timestamptz;
begin
  if current_user <> 'authenticated' or new.install is not distinct from old.install then return new; end if;
  select max(public.crew_try_ts(h ->> 'at')) into crew_at
    from jsonb_array_elements(case when jsonb_typeof(old.install -> 'history') = 'array' then old.install -> 'history' else '[]'::jsonb end) h
    where h ->> 'note' like 'Employee log%';
  if crew_at is null then return new; end if;
  select max(public.crew_try_ts(h ->> 'at')) into new_at
    from jsonb_array_elements(case when jsonb_typeof(new.install -> 'history') = 'array' then new.install -> 'history' else '[]'::jsonb end) h;
  if new_at is null or new_at < crew_at then
    new.install := old.install;
    new.updated_at := greatest(new.updated_at, now()) + interval '1 millisecond';
  end if;
  return new;
end $$;
revoke all on function public.markers_keep_crew_ticks() from public, anon, authenticated;
drop trigger if exists markers_keep_crew_ticks on public.markers;
create trigger markers_keep_crew_ticks before update on public.markers
  for each row execute function public.markers_keep_crew_ticks();

-- ---------- schema version ----------
create or replace function public.schema_version() returns text
language plpgsql stable security definer set search_path = public as $$
declare
  v text := '20261224001000_crew_links';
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
