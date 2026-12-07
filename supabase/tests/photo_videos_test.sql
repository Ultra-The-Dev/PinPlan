-- Job video checks (20261207001000_photo_videos.sql): run after the migrations. Any failed check raises an exception.
\set ON_ERROR_STOP on
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000f1d01', 'vowner@example.com'),
                                          ('00000000-0000-0000-0000-0000000f1d02', 'vother@example.com');

create function pg_temp.as_user(uid text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', uid, false);
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, false);
  perform set_config('request.jwt.claim.role', 'authenticated', false);
end $$;
create function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin
  if not coalesce(ok, false) then raise exception 'PHOTO VIDEOS CHECK FAILED: %', what; end if;
  raise notice 'ok: %', what;
end $$;
create function pg_temp.error_of(stmt text) returns text language plpgsql as $$
begin
  execute stmt;
  return '';
exception when others then
  return sqlerrm;
end $$;
grant execute on function pg_temp.check(boolean, text) to anon, authenticated, service_role;
grant execute on function pg_temp.error_of(text) to anon, authenticated, service_role;

select pg_temp.check(public.schema_version() >= '20261207001000_photo_videos', 'schema_version reports the photo videos migration');

-- ---------- 1. columns and checks ----------
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000f1d01');
select pg_temp.check(public.create_team('Video Co', 'Val') is not null, 'owner creates a team');
insert into public.projects (id, client_name, address, status) values ('vp1', 'Sample Client', '1 Video St', 'estimate');
insert into public.photos (id, project_id, image_id, width, height) values ('vph0', 'vp1', 'still1', 4, 3);
select pg_temp.check((select kind is null and video_id is null from public.photos where id = 'vph0'), 'a photo has no video fields');
select pg_temp.check(pg_temp.error_of($$insert into public.photos (id, project_id, image_id, kind, video_id, video_mime, duration_sec, video_bytes, tags, marker_id)
  values ('vph1', 'vp1', 'poster1', 'video', 'clip1', 'video/mp4', 119.8, 45000000, '["Pre-wire"]', 'm1')$$) = '', 'a 2-minute 45 MB clip goes in');
select pg_temp.check(pg_temp.error_of($$insert into public.photos (id, project_id, image_id, kind, video_id) values ('vbad1', 'vp1', 'p', 'video', null)$$) like '%photos_video_named%',
  'a video must name its clip');
select pg_temp.check(pg_temp.error_of($$insert into public.photos (id, project_id, image_id, kind) values ('vbad2', 'vp1', 'p', 'film')$$) like '%photos_kind_check%',
  'only photo or video');
select pg_temp.check(pg_temp.error_of($$insert into public.photos (id, project_id, image_id, kind, video_id) values ('vbad3', 'vp1', 'p', 'video', '../vp2/x')$$) like '%photos_video_id_format%',
  'a clip id is a plain name');
select pg_temp.check(pg_temp.error_of($$insert into public.photos (id, project_id, image_id, kind, video_id, duration_sec) values ('vbad4', 'vp1', 'p', 'video', 'c4', 3600)$$) like '%photos_duration_check%',
  'clips of more than about 2 minutes are refused');
select pg_temp.check(pg_temp.error_of($$insert into public.photos (id, project_id, image_id, kind, video_id, video_bytes) values ('vbad5', 'vp1', 'p', 'video', 'c5', 52428801)$$) like '%photos_video_bytes_check%',
  'clips over 50 MB are refused');
select pg_temp.check(pg_temp.error_of($$insert into public.photos (id, project_id, image_id, kind, video_id, video_mime) values ('vbad6', 'vp1', 'p', 'video', 'c6', 'text/html')$$) like '%photos_video_mime_check%',
  'only clip types');
select pg_temp.check(pg_temp.error_of($$update public.photos set caption = 'Den pre-wire', updated_at = now() + interval '1 second' where id = 'vph1'$$) = '', 'a video''s caption can be edited');
-- An older app (or a device that pulled the row before the columns existed) saves the row without the video fields.
update public.photos set kind = null, video_id = null, video_mime = null, duration_sec = null, video_bytes = null, tags = '["Pre-wire", "Den"]',
  updated_at = now() + interval '2 seconds' where id = 'vph1';
select pg_temp.check((select kind = 'video' and video_id = 'clip1' and video_mime = 'video/mp4' and duration_sec = 119.8 and video_bytes = 45000000
  and tags = '["Pre-wire", "Den"]'::jsonb from public.photos where id = 'vph1'), 'an edit without the video fields keeps the video and takes the edit');
insert into public.photos (id, project_id, image_id, width, height, kind, video_id, updated_at) values ('vph1', 'vp1', 'poster1', 4, 3, null, null, now() + interval '3 seconds')
  on conflict (id) do update set kind = excluded.kind, video_id = excluded.video_id, caption = 'Synced again', updated_at = excluded.updated_at;
select pg_temp.check((select kind = 'video' and video_id = 'clip1' and caption = 'Synced again' from public.photos where id = 'vph1'), 'a sync upsert without the video fields keeps the video');

-- ---------- 2. the report link's video ----------
insert into public.photos (id, project_id, image_id, kind, video_id) values ('vph2', 'vp1', 'poster2', 'video', 'clip2');
insert into public.photo_reports (id, project_id, snapshot) values ('vtok_rep_live_000000000001', 'vp1',
  '{"photos": [{"url": "x", "video": {"id": "vph1", "durationSec": 120}}, {"url": "y"}, {"url": "z", "video": {"id": "vph0"}}]}');
insert into public.photo_reports (id, project_id, snapshot, expires_at) values ('vtok_rep_expired_000000001', 'vp1',
  '{"photos": [{"video": {"id": "vph1"}}]}', now() - interval '1 minute');
insert into public.photo_reports (id, project_id, snapshot) values ('vtok_rep_revoked_000000001', 'vp1', '{"photos": [{"video": {"id": "vph1"}}]}');
update public.photo_reports set revoked = true where id = 'vtok_rep_revoked_000000001';

-- Apps can't call it: only the server route (service role).
select pg_temp.check(pg_temp.error_of($$select public.photo_report_video_path('vtok_rep_live_000000000001', 'vph1')$$) like 'permission denied%',
  'a signed-in member can''t call the video path function');
set role anon;
select pg_temp.check(pg_temp.error_of($$select public.photo_report_video_path('vtok_rep_live_000000000001', 'vph1')$$) like 'permission denied%',
  'anon can''t call the video path function');

-- A second company's job and report naming the first company's video.
reset role;
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000f1d02');
select pg_temp.check(public.create_team('Other Co', 'Ola') is not null, 'second owner creates a team');
insert into public.projects (id, client_name, address, status) values ('vp2', 'Other Client', '2 Video St', 'estimate');
insert into public.photo_reports (id, project_id, snapshot) values ('vtok_rep_foreign_000000001', 'vp2', '{"photos": [{"video": {"id": "vph1"}}]}');
select pg_temp.check((select count(*) from public.photos where id = 'vph1') = 0, 'the other company can''t see the video row');

reset role;
set role service_role;
select pg_temp.check(public.photo_report_video_path('vtok_rep_live_000000000001', 'vph1') = 'vp1/clip1', 'a live report gives its video''s path');
select pg_temp.check(public.photo_report_video_path('vtok_rep_live_000000000001', 'vph2') is null, 'a video the report doesn''t list: nothing');
select pg_temp.check(public.photo_report_video_path('vtok_rep_live_000000000001', 'vph0') is null, 'a still photo listed as a video: nothing');
select pg_temp.check(public.photo_report_video_path('vtok_rep_expired_000000001', 'vph1') is null, 'an expired link: nothing');
select pg_temp.check(public.photo_report_video_path('vtok_rep_revoked_000000001', 'vph1') is null, 'a withdrawn link: nothing');
select pg_temp.check(public.photo_report_video_path('vtok_rep_foreign_000000001', 'vph1') is null, 'another company''s report can''t reach the video');
select pg_temp.check(public.photo_report_video_path('nope', 'vph1') is null, 'an unknown token: nothing');
reset role;
update public.photos set deleted = true, updated_at = now() + interval '2 seconds' where id = 'vph1';
set role service_role;
select pg_temp.check(public.photo_report_video_path('vtok_rep_live_000000000001', 'vph1') is null, 'a deleted video: nothing');
reset role;

-- Running the migration again changes nothing.
\ir ../migrations/20261207001000_photo_videos.sql
select pg_temp.check((select count(*) from pg_constraint where conrelid = 'public.photos'::regclass and conname like 'photos_video%') = 4, 'checks not doubled on a rerun');
select pg_temp.check((select count(*) from pg_trigger where tgrelid = 'public.photos'::regclass and tgname = 'photos_keep_video') = 1, 'one keep-video trigger after a rerun');

select 'PHOTO VIDEOS TESTS PASSED';
