-- Client answers (20261218001000_approval_flow.sql): the server's "processed" stamp, the notification bell and phone
-- push tokens. Run after the migrations. Any failed check raises an exception.
\set ON_ERROR_STOP on
insert into auth.users (id, email) values ('00000000-0000-0000-0000-000000000af1', 'aowner@example.com'),
                                          ('00000000-0000-0000-0000-000000000af2', 'atech@example.com'),
                                          ('00000000-0000-0000-0000-000000000af3', 'aoffice@example.com'),
                                          ('00000000-0000-0000-0000-000000000af4', 'aoutsider@example.com');

create function pg_temp.as_user(uid text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', uid, false);
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, false);
  perform set_config('request.jwt.claim.role', 'authenticated', false);
end $$;
create function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin
  if not coalesce(ok, false) then raise exception 'APPROVAL FLOW CHECK FAILED: %', what; end if;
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

-- ---------- a company: owner, office admin, technician ----------
select pg_temp.as_user('00000000-0000-0000-0000-000000000af1');
select pg_temp.check(public.create_team('Answers Co', 'Olivia') is not null, 'owner creates a team');
insert into public.team_invites (code, team_id, role, name, email) values ('AFTECH0001', public.my_team_id(), 'tech', 'Tom', null), ('AFOFFICE01', public.my_team_id(), 'admin', 'Ann', 'aoffice@example.com');
select pg_temp.as_user('00000000-0000-0000-0000-000000000af2');
select pg_temp.check(public.accept_team_invite('AFTECH0001', '') ->> 'role' = 'tech', 'tech joins');
select pg_temp.as_user('00000000-0000-0000-0000-000000000af3');
select pg_temp.check(public.accept_team_invite('AFOFFICE01', '') ->> 'role' = 'admin', 'admin joins');

select pg_temp.as_user('00000000-0000-0000-0000-000000000af1');
insert into public.projects (id, client_name, address, status) values ('afp1', 'A Client', '1 Test St', 'estimate');
insert into public.proposals (id, project_id, snapshot, approval_processed_at) values ('afproposal-token-0000001', 'afp1', '{"lines": []}', now());
select pg_temp.check((select approval_processed_at from public.proposals where id = 'afproposal-token-0000001') is null, 'the app can''t create a proposal already processed');
insert into public.sales_documents (id, project_id, kind, approval_processed_at) values ('afdoc1', 'afp1', 'quote', now());
select pg_temp.check((select approval_processed_at from public.sales_documents where id = 'afdoc1') is null, 'the app can''t create a quote already processed');

-- ---------- the server stamps; the apps can't change it ----------
reset role;
update public.sales_documents set approval_processed_at = '2026-12-18T10:00:00Z' where id = 'afdoc1';
update public.proposals set approval_processed_at = '2026-12-18T10:00:00Z' where id = 'afproposal-token-0000001';
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000000af1');
update public.sales_documents set approval_processed_at = null, title = 'Kept' where id = 'afdoc1';
select pg_temp.check((select approval_processed_at from public.sales_documents where id = 'afdoc1') = '2026-12-18T10:00:00Z' and (select title from public.sales_documents where id = 'afdoc1') = 'Kept', 'a device sync keeps the quote''s stamp');
update public.proposals set approval_processed_at = null where id = 'afproposal-token-0000001';
select pg_temp.check((select approval_processed_at from public.proposals where id = 'afproposal-token-0000001') = '2026-12-18T10:00:00Z', 'the proposal''s stamp is kept');

-- ---------- who hears about it ----------
reset role;
select pg_temp.check((select count(*) from public.office_recipients('00000000-0000-0000-0000-000000000af1')) = 2, 'owner and admin are told, not the technician');
select pg_temp.check(not exists (select 1 from public.office_recipients('00000000-0000-0000-0000-000000000af1') r where r = '00000000-0000-0000-0000-000000000af2'), 'the technician is not');
select pg_temp.check((select count(*) from public.office_recipients('00000000-0000-0000-0000-000000000af4')) = 1, 'someone working alone hears themselves');
set role authenticated;
select pg_temp.check(pg_temp.fails($q$select * from public.office_recipients('00000000-0000-0000-0000-000000000af1')$q$), 'the apps can''t list recipients');

-- ---------- notifications ----------
reset role;
insert into public.notifications (user_id, project_id, kind, ref, params) values
  ('00000000-0000-0000-0000-000000000af1', 'afp1', 'client_approved', 'd:afdoc1', '{"client": "A Client"}'),
  ('00000000-0000-0000-0000-000000000af3', 'afp1', 'client_approved', 'd:afdoc1', '{"client": "A Client"}');
select pg_temp.check(pg_temp.fails($q$insert into public.notifications (user_id, kind, ref) values ('00000000-0000-0000-0000-000000000af1', 'client_approved', 'd:afdoc1')$q$), 'one notification per person per answer');
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000000af1');
select pg_temp.check((select count(*) from public.notifications) = 1, 'a person sees only their own notifications');
update public.notifications set read_at = now();
select pg_temp.check((select read_at from public.notifications) is not null, 'they mark it read');
select pg_temp.check(pg_temp.fails($q$update public.notifications set params = '{}'$q$), 'they can''t change what it says');
select pg_temp.check(pg_temp.fails($q$insert into public.notifications (user_id, kind, ref) values ('00000000-0000-0000-0000-000000000af1', 'client_approved', 'x')$q$), 'the apps can''t add notifications');
select pg_temp.check(pg_temp.fails($q$delete from public.notifications$q$), 'or delete them');
select pg_temp.as_user('00000000-0000-0000-0000-000000000af2');
select pg_temp.check((select count(*) from public.notifications) = 0, 'the technician sees none');
update public.notifications set read_at = null;
reset role;
select pg_temp.check((select count(*) from public.notifications where read_at is null) = 1, 'nobody marks someone else''s');
set role authenticated;

-- ---------- push devices ----------
select pg_temp.as_user('00000000-0000-0000-0000-000000000af1');
select public.register_push_device(repeat('ab', 32), 'production');
select pg_temp.check(pg_temp.fails($q$select * from public.push_devices$q$), 'the apps can''t read push tokens');
select pg_temp.check(pg_temp.fails($q$select public.register_push_device('not hex', 'production')$q$), 'a bad token is refused');
select pg_temp.as_user('00000000-0000-0000-0000-000000000af3');
select public.register_push_device(upper(repeat('ab', 32)), 'sandbox');
reset role;
select pg_temp.check((select user_id from public.push_devices) = '00000000-0000-0000-0000-000000000af3' and (select environment from public.push_devices) = 'sandbox', 'a new login on the same iPad takes the token');
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000000af1');
select public.unregister_push_device(repeat('ab', 32));
reset role;
select pg_temp.check((select count(*) from public.push_devices) = 1, 'someone else can''t remove it');
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000000af3');
select public.unregister_push_device(repeat('ab', 32));
reset role;
select pg_temp.check((select count(*) from public.push_devices) = 0, 'signing out removes it');

\i supabase/migrations/20261218001000_approval_flow.sql
select pg_temp.check((select count(*) from pg_trigger where tgname = 'sales_documents_keep_approval_processed') = 1, 'safe to run again');
select pg_temp.check(public.schema_version() >= '20261218001000_approval_flow', 'schema version');

select 'APPROVAL FLOW TESTS PASSED';
