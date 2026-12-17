-- RLS checks: run after supabase_stubs.sql and the migrations. Any failed check raises an exception.
\set ON_ERROR_STOP on
insert into auth.users values ('00000000-0000-0000-0000-00000000000a', 'a@example.com'),
                              ('00000000-0000-0000-0000-00000000000b', 'b@example.com'),
                              ('00000000-0000-0000-0000-00000000000c', 'c@example.com');

create function pg_temp.as_user(uid text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', uid, false);
  perform set_config('request.jwt.claim.role', 'authenticated', false);
end $$;
create function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin
  if not ok then raise exception 'RLS CHECK FAILED: %', what; end if;
  raise notice 'ok: %', what;
end $$;

create function pg_temp.error_of(stmt text) returns text language plpgsql as $$
begin
  execute stmt;
  return '';
exception when others then
  return sqlerrm;
end $$;
grant execute on function pg_temp.error_of(text) to anon, authenticated;
-- User A creates a project with a sheet and a marker.
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
insert into public.projects (id, client_name, address, status) values ('p1', 'Client', '12 Maple Ridge Rd', 'estimate');
insert into public.sheets (id, project_id, name, page_number, sort_order, image_id, width, height) values ('s1', 'p1', 'Attic', 1, 0, 'img1', 1000, 800);
insert into public.markers (id, project_id, sheet_id, device_type_id, x, y, label, room, mount, wire_type, tentative, notes)
  values ('m1', 'p1', 's1', 'cam-indoor', 0.5, 0.5, 'CAM-1-01', '', 'ceiling', 'Cat6', false, '');
select pg_temp.check((select count(*) from public.projects) = 1, 'owner sees own project');
-- The apps save jobs with insert-or-update (upsert); a brand-new job must pass too.
insert into public.projects (id, client_name, address, status) values ('p-upsert', 'Client', 'x', 'estimate')
  on conflict (id) do update set client_name = excluded.client_name;
select pg_temp.check((select count(*) from public.projects where id = 'p-upsert') = 1, 'owner can upsert a new project (sync)');
delete from public.projects where id = 'p-upsert';
select pg_temp.check((select count(*) from public.project_members where project_id = 'p1') = 1, 'owner auto-added as member');
select pg_temp.check((select count(*) from public.markers) = 1, 'owner sees own markers');
-- Estimate line order is a timestamp from the apps (seconds with decimals on iPad, milliseconds on web).
insert into public.estimate_lines (id, project_id, key, sort_order) values ('el-ipad', 'p1', 'custom:a', 1794770916.468972), ('el-web', 'p1', 'custom:b', 1794770916468);
select pg_temp.check((select count(*) from public.estimate_lines where id in ('el-ipad', 'el-web')) = 2, 'estimate line order accepts app timestamps');
delete from public.estimate_lines where id in ('el-ipad', 'el-web');

-- User B sees nothing and cannot write into A's project.
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select pg_temp.check((select count(*) from public.projects) = 0, 'other user cannot see project');
select pg_temp.check((select count(*) from public.markers) = 0, 'other user cannot see markers');
do $$ begin
  insert into public.markers (id, project_id, sheet_id, device_type_id, x, y, label, room, mount, wire_type, tentative, notes)
    values ('m2', 'p1', 's1', 'cam-indoor', 0.1, 0.1, 'X', '', 'ceiling', 'Cat6', false, '');
  raise exception 'RLS CHECK FAILED: other user could insert a marker';
exception when insufficient_privilege then raise notice 'ok: other user cannot insert markers';
end $$;
update public.projects set address = 'hacked' where id = 'p1';
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select pg_temp.check((select address from public.projects where id = 'p1') = '12 Maple Ridge Rd', 'other user cannot update project');

-- The job is shared with C (sharing rows are written by the database / server only); C can now read and add markers.
reset role;
insert into public.project_members (project_id, user_id, role) values ('p1', '00000000-0000-0000-0000-00000000000c', 'editor');
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000c');
select pg_temp.check((select count(*) from public.projects) = 1, 'member sees shared project');
insert into public.markers (id, project_id, sheet_id, device_type_id, x, y, label, room, mount, wire_type, tentative, notes)
  values ('m3', 'p1', 's1', 'wap', 0.2, 0.2, 'WAP-1-01', '', 'ceiling', 'Cat6', false, '');
select pg_temp.check((select count(*) from public.markers) = 2, 'member can add markers');

-- Positions must stay within the sheet.
do $$ begin
  insert into public.markers (id, project_id, sheet_id, device_type_id, x, y, label, room, mount, wire_type, tentative, notes)
    values ('m4', 'p1', 's1', 'wap', 1.5, 0.2, 'BAD', '', 'ceiling', 'Cat6', false, '');
  raise exception 'RLS CHECK FAILED: out-of-range marker accepted';
exception when check_violation then raise notice 'ok: marker x/y constrained to 0..1';
end $$;

-- Storage: member can read plan images under the project folder; non-member can't.
reset role;
insert into storage.objects (bucket_id, name) values ('plans', 'p1/img1');
set role authenticated;
select pg_temp.check((select count(*) from storage.objects) = 1, 'member can read project plan image');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select pg_temp.check((select count(*) from storage.objects) = 0, 'non-member cannot read plan image');

-- Catalog is per owner.
insert into public.device_types (id, name, category, symbol, abbrev, shape, color, unit, unit_price, labor_price, default_wire, default_mount, kind, sort_order)
  values ('cam-indoor', 'Indoor camera', 'security', 'C', 'CAM', 'circle', '#dc2626', 'each', 199, 80, 'Cat6', 'ceiling', 'device', 0);
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select pg_temp.check((select count(*) from public.device_types) = 0, 'catalog rows are private to their owner');

-- Product library is per owner too (same id may exist for each user).
insert into public.products (id, device_type_id, brand, model, unit_price) values ('u7', 'wap', 'Ubiquiti', 'U7 Pro', 189);
select pg_temp.check((select count(*) from public.products) = 1, 'owner sees own products');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select pg_temp.check((select count(*) from public.products) = 0, 'products are private to their owner');
insert into public.products (id, device_type_id, brand, model) values ('u7', 'wap', 'Other', 'Thing');
select pg_temp.check((select count(*) from public.products) = 1, 'another owner can use the same product id');

-- Secrets table is invisible to signed-in users and anon.
do $$ begin
  perform * from public.app_secrets;
  raise exception 'RLS CHECK FAILED: authenticated user can read app_secrets';
exception when insufficient_privilege then raise notice 'ok: app_secrets not readable by users';
end $$;
reset role;
set role service_role;
insert into public.app_secrets (name, payload) values ('billdu', 'enc') on conflict (name) do update set payload = excluded.payload;
select pg_temp.check((select count(*) from public.app_secrets) = 1, 'service role can use app_secrets');
reset role;

-- Proposals: the installer publishes; a client with no account opens and answers only by token.
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
insert into public.proposals (id, project_id, snapshot, valid_until) values ('tok_aaaaaaaaaaaaaaaaaaaaaa', 'p1',
  '{"taxPct": 10, "lines": [{"key": "dev:cam", "total": 1000, "optional": false}, {"key": "opt:spk", "total": 200, "optional": true}, {"key": "opt:tv", "total": 50, "optional": true}]}',
  current_date + 30);
select pg_temp.check((select count(*) from public.proposals) = 1, 'installer sees own proposal');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000c');
select pg_temp.check((select count(*) from public.proposals) = 1, 'team member on the job sees its proposal');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select pg_temp.check((select count(*) from public.proposals) = 0, 'other users cannot list proposals');
reset role;
set role anon;
select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.role', 'anon', false);
select pg_temp.check((select count(*) from public.proposals) = 0, 'anonymous client cannot list proposals');
select pg_temp.check(public.get_proposal('nope_aaaaaaaaaaaaaaaaaaaa') is null, 'unknown link returns nothing');
select pg_temp.check(public.get_proposal('tok_aaaaaaaaaaaaaaaaaaaaaa') ->> 'status' = 'viewed', 'client opens proposal by link (marked viewed)');
do $$ begin
  perform public.respond_proposal('tok_aaaaaaaaaaaaaaaaaaaaaa', true, '', 'data:x', '[]', null);
  raise exception 'should have failed';
exception when others then
  if sqlerrm = 'should have failed' then raise; end if;
end $$;
select pg_temp.check(true, 'accepting needs a name');
select pg_temp.check((public.respond_proposal('tok_aaaaaaaaaaaaaaaaaaaaaa', true, 'Jane Client', 'data:image/png;base64,AAA', '["opt:spk"]', null) ->> 'acceptedTotal')::numeric = 1320,
  'accept stores the total from the frozen lines (base + chosen option + tax)');
do $$ begin
  perform public.respond_proposal('tok_aaaaaaaaaaaaaaaaaaaaaa', false, 'X', null, null, null);
  raise exception 'should have failed';
exception when others then
  if sqlerrm = 'should have failed' then raise; end if;
end $$;
select pg_temp.check(true, 'a proposal can only be answered once');
reset role;
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select pg_temp.check((select status = 'accepted' and client_name = 'Jane Client' from public.proposals where id = 'tok_aaaaaaaaaaaaaaaaaaaaaa'), 'installer sees the acceptance');
update public.proposals set status = 'revoked' where id = 'tok_aaaaaaaaaaaaaaaaaaaaaa';
select pg_temp.check(public.get_proposal('tok_aaaaaaaaaaaaaaaaaaaaaa') is null, 'revoked link stops working');
-- The answer and the snapshot are the client's and the database's (20261125001000_access_guards.sql).
insert into public.proposals (id, project_id, snapshot, status, client_name, signature, accepted_total, responded_at)
  values ('tok_bbbbbbbbbbbbbbbbbbbbbb', 'p1', '{"lines": []}', 'accepted', 'Forged', 'data:x', 1, now());
select pg_temp.check((select status = 'sent' and client_name is null and signature is null and accepted_total is null and responded_at is null
  from public.proposals where id = 'tok_bbbbbbbbbbbbbbbbbbbbbb'), 'a new proposal starts unanswered');
select pg_temp.check(pg_temp.error_of($$update public.proposals set status = 'accepted' where id = 'tok_bbbbbbbbbbbbbbbbbbbbbb'$$) <> '', 'the installer cannot mark a proposal accepted');
update public.proposals set snapshot = '{"lines": [{"key": "dev:x", "total": 1}]}', client_name = 'Forged', accepted_total = 1, status = 'viewed'
  where id = 'tok_bbbbbbbbbbbbbbbbbbbbbb';
select pg_temp.check((select snapshot -> 'lines' = '[]'::jsonb and client_name is null and accepted_total is null and status = 'viewed'
  from public.proposals where id = 'tok_bbbbbbbbbbbbbbbbbbbbbb'), 'the snapshot and answer fields stay; sent -> viewed is fine');
reset role;
set role anon;
select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.role', 'anon', false);
select pg_temp.check(pg_temp.error_of($$select public.respond_proposal('tok_bbbbbbbbbbbbbbbbbbbbbb', true, 'Jane', 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=', '[]', null)$$) like '%PNG%',
  'an SVG signature is refused');
select pg_temp.check(pg_temp.error_of($$select public.respond_proposal('tok_bbbbbbbbbbbbbbbbbbbbbb', true, 'Jane', 'data:image/png;base64,AA==" onload="x', '[]', null)$$) like '%PNG%',
  'a signature with anything after the data is refused');
select pg_temp.check(public.respond_proposal('tok_bbbbbbbbbbbbbbbbbbbbbb', false, repeat('N', 300), null, null, repeat('x', 5000)) ->> 'status' = 'declined',
  'the client declines');
reset role;
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select pg_temp.check((select length(client_name) = 120 and length(client_note) = 4000 from public.proposals where id = 'tok_bbbbbbbbbbbbbbbbbbbbbb'),
  'the client''s name and note are capped');
update public.proposals set status = 'revoked' where id = 'tok_bbbbbbbbbbbbbbbbbbbbbb';
-- Accept and sign: the client says how they'll pay (20261217002000_client_payment_method.sql); the app can't write it.
insert into public.proposals (id, project_id, snapshot, payment_method) values ('tok_cccccccccccccccccccccc', 'p1', '{"lines": []}', 'cash');
select pg_temp.check((select payment_method is null from public.proposals where id = 'tok_cccccccccccccccccccccc'), 'a new proposal has no payment method');
reset role;
set role anon;
select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.role', 'anon', false);
select pg_temp.check(public.respond_proposal('tok_cccccccccccccccccccccc', true, 'Jane', 'data:image/png;base64,AAA', '[]', null, 'check') ->> 'paymentMethod' = 'check',
  'accepting a proposal records how the client will pay');
select pg_temp.check(public.get_proposal('tok_cccccccccccccccccccccc') ->> 'signature' = 'data:image/png;base64,AAA', 'the approved proposal shows the signature');
reset role;
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
update public.proposals set payment_method = 'cash' where id = 'tok_cccccccccccccccccccccc';
select pg_temp.check((select payment_method = 'check' from public.proposals where id = 'tok_cccccccccccccccccccccc'), 'the installer cannot change the client''s payment method');
update public.proposals set status = 'revoked' where id = 'tok_cccccccccccccccccccccc';
select pg_temp.check((select status = 'revoked' and client_name is not null from public.proposals where id = 'tok_bbbbbbbbbbbbbbbbbbbbbb'), 'an answered proposal can still be withdrawn');

-- Field documentation: team members see job photos; outsiders don't; photo reports open only by link.
reset role;
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
insert into public.photos (id, project_id, image_id, width, height, caption, tags) values ('ph1', 'p1', 'img-ph1', 4032, 3024, 'Closet before', '["pre-wire"]');
insert into public.checklists (id, project_id, name, items) values ('cl1', 'p1', 'Pre-wire', '[{"id":"i1","text":"Low-voltage brackets set","requiresPhoto":true}]');
insert into public.photo_reports (id, project_id, snapshot) values ('rep_aaaaaaaaaaaaaaaaaaaaaa', 'p1', '{"title":"Pre-wire photos"}');
select pg_temp.check((select count(*) from public.photos) = 1, 'owner sees job photos');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000c');
select pg_temp.check((select count(*) from public.photos) = 1 and (select count(*) from public.checklists) = 1, 'team member sees job photos and checklists');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select pg_temp.check((select count(*) from public.photos) = 0 and (select count(*) from public.photo_reports) = 0, 'outsider sees no photos or reports');
reset role;
set role anon;
select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.role', 'anon', false);
select pg_temp.check(public.get_photo_report('rep_aaaaaaaaaaaaaaaaaaaaaa') -> 'snapshot' ->> 'title' = 'Pre-wire photos', 'client opens a photo report by link');
select pg_temp.check((select count(*) from public.photos) = 0, 'anonymous visitors cannot list photos');

reset role;
\echo ALL RLS CHECKS PASSED
