-- Employee log links (20261224001000_crew_links.sql): who may make and read them, the server-only "opened" stamps, and
-- crew ticks that an app's older copy of a device can't wipe. Run after the migrations. Any failed check raises.
\set ON_ERROR_STOP on
insert into auth.users (id, email) values ('00000000-0000-0000-0000-000000000c11', 'clowner@example.com'),
                                          ('00000000-0000-0000-0000-000000000c12', 'cltech@example.com'),
                                          ('00000000-0000-0000-0000-000000000c13', 'cloutsider@example.com');

create function pg_temp.as_user(uid text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', uid, false);
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, false);
  perform set_config('request.jwt.claim.role', 'authenticated', false);
end $$;
create function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin
  if not coalesce(ok, false) then raise exception 'CREW LINKS CHECK FAILED: %', what; end if;
  raise notice 'ok: %', what;
end $$;
create function pg_temp.fails(stmt text) returns boolean language plpgsql as $$
begin
  execute stmt;
  return false;
exception when others then
  return true;
end $$;

set role authenticated;

-- ---------- a company: owner and technician; a job with one device ----------
select pg_temp.as_user('00000000-0000-0000-0000-000000000c11');
select pg_temp.check(public.create_team('Crew Co', 'Olga') is not null, 'owner creates a team');
insert into public.team_invites (code, team_id, role, name, email) values ('CLTECH0001', public.my_team_id(), 'tech', 'Tim', null);
select pg_temp.as_user('00000000-0000-0000-0000-000000000c12');
select pg_temp.check(public.accept_team_invite('CLTECH0001', '') ->> 'role' = 'tech', 'tech joins');

select pg_temp.as_user('00000000-0000-0000-0000-000000000c11');
insert into public.projects (id, client_name, address, status) values ('clp1', 'A Client', '1 Test St', 'approved');
insert into public.sheets (id, project_id, name, page_number, sort_order, image_id, width, height) values ('cls1', 'clp1', 'Main', 1, 0, 'climg1', 1000, 800);
insert into public.device_types (id, name, category) values ('clcam', 'Camera', 'security');
insert into public.markers (id, project_id, sheet_id, device_type_id, x, y, label, room, mount, wire_type, tentative, notes, updated_at)
  values ('clm1', 'clp1', 'cls1', 'clcam', 0.5, 0.5, 'CAM-1', 'Hall', 'ceiling', 'Cat6', false, '', '2026-12-01T10:00:00Z');

-- ---------- links: the office makes and reads them; technicians and outsiders don't ----------
insert into public.crew_links (id, project_id, label, opened_at) values ('crewlinktoken000000001', 'clp1', 'Crew', now());
select pg_temp.check((select opened_at from public.crew_links where id = 'crewlinktoken000000001') is null, 'the app can''t set opened_at');
update public.crew_links set last_opened_at = now(), opened_at = now() where id = 'crewlinktoken000000001';
select pg_temp.check((select last_opened_at from public.crew_links where id = 'crewlinktoken000000001') is null, 'the app can''t change the opened stamps');
update public.crew_links set status = 'revoked' where id = 'crewlinktoken000000001';
select pg_temp.check((select status from public.crew_links where id = 'crewlinktoken000000001') = 'revoked', 'the office stops a link');
select pg_temp.check(pg_temp.fails($$insert into public.crew_links (id, project_id) values ('short', 'clp1')$$), 'a short token is refused');

select pg_temp.as_user('00000000-0000-0000-0000-000000000c12');
select pg_temp.check((select count(*) from public.crew_links) = 0, 'a technician doesn''t see crew links');
select pg_temp.check(pg_temp.fails($$insert into public.crew_links (id, project_id) values ('crewlinktoken000000002', 'clp1')$$), 'a technician can''t make one');

select pg_temp.as_user('00000000-0000-0000-0000-000000000c13');
select pg_temp.check((select count(*) from public.crew_links) = 0, 'an outsider sees nothing');
select pg_temp.check(pg_temp.fails($$insert into public.crew_links (id, project_id) values ('crewlinktoken000000003', 'clp1')$$), 'an outsider can''t make one for someone else''s job');

-- ---------- the server (service role) ticks a device for the crew ----------
reset role;
update public.markers set
  install = '{"status":"roughed","by":"Ivan","at":"2026-12-01T12:00:00.000Z","photoIds":[],"history":[{"status":"roughed","by":"Ivan","at":"2026-12-01T12:00:00.000Z","note":"Employee log"}]}',
  updated_at = '2026-12-01T12:00:00Z'
  where id = 'clm1';
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000000c11');

-- An office copy from before the tick (moved pin, no install) keeps the tick and moves updated_at on.
update public.markers set x = 0.6, install = null, updated_at = '2026-12-01T12:05:00Z' where id = 'clm1';
select pg_temp.check((select install ->> 'by' from public.markers where id = 'clm1') = 'Ivan', 'an older copy without the tick keeps it');
select pg_temp.check((select x from public.markers where id = 'clm1') = 0.6, 'the rest of the older copy is saved');
select pg_temp.check((select updated_at from public.markers where id = 'clm1') > '2026-12-01T12:05:00Z', 'updated_at moves on so the sender pulls the kept tick');

-- An older install record (from before the tick) also keeps it.
update public.markers set install = '{"status":"planned","history":[{"status":"planned","by":"Olga","at":"2026-12-01T11:00:00Z"}]}' where id = 'clm1';
select pg_temp.check((select install ->> 'status' from public.markers where id = 'clm1') = 'roughed', 'an older history keeps the tick');

-- A change made after the tick goes through (the office marks it installed, or resets it).
update public.markers set install = '{"status":"installed","by":"Olga","at":"2026-12-01T13:00:00Z","history":[{"status":"roughed","by":"Ivan","at":"2026-12-01T12:00:00.000Z","note":"Employee log"},{"status":"installed","by":"Olga","at":"2026-12-01T13:00:00Z"}]}' where id = 'clm1';
select pg_temp.check((select install ->> 'status' from public.markers where id = 'clm1') = 'installed', 'a later change goes through');
update public.markers set install = '{"status":"planned","photoIds":[],"history":[{"status":"planned","by":"Olga","at":"2026-12-01T14:00:00Z","note":"Reset"}]}' where id = 'clm1';
select pg_temp.check((select install ->> 'status' from public.markers where id = 'clm1') = 'planned', 'an office reset after the tick goes through');
-- With no crew tick left in the history, anything goes (null included).
update public.markers set install = null where id = 'clm1';
select pg_temp.check((select install from public.markers where id = 'clm1') is null, 'no crew tick: the app clears freely');

reset role;
\i supabase/migrations/20261224001000_crew_links.sql
select pg_temp.check((select count(*) from pg_trigger where tgname = 'markers_keep_crew_ticks') = 1, 'safe to run again');
select pg_temp.check(public.schema_version() >= '20261224001000_crew_links', 'schema version');

select 'CREW LINKS TESTS PASSED';
