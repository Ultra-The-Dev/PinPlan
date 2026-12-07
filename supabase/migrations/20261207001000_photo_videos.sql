-- Job videos. Safe to run more than once.
-- Crews record the cabling they installed (pre-wire) as short clips. A video is a row of public.photos with
-- kind = 'video': image_id / width / height hold a poster frame made on the recording device (so every grid, report
-- and older app build still shows a picture), and the clip itself is a file at <project_id>/<video_id> in the private
-- "plans" bucket, which already takes video/mp4, video/quicktime and video/x-m4v up to 50 MB
-- (20261125001000_access_guards.sql section 4). Row-level security, the bucket and its policies are unchanged.
--   1. photos: kind, video_id, video_mime, duration_sec, video_bytes, with checks (clips of at most about 2 minutes and
--      50 MB, a plain file id, a known clip type; a video always names its clip).
--   2. A video stays a video: an update without video_id (an app build from before videos, or a device that pulled the
--      row before it had these columns, saving a tag or a caption) keeps the row's video columns.
--   3. photo_report_video_path(token, photo id): the storage path of a video in a live photo report link, for the
--      server route that hands the client page a short-lived signed URL (/api/photos/report-video). Only a video the
--      report lists, of the report's own job, not deleted. Service role only.

-- ---------- 1. photos: video columns ----------
alter table public.photos add column if not exists kind text;
alter table public.photos add column if not exists video_id text;
alter table public.photos add column if not exists video_mime text;
alter table public.photos add column if not exists duration_sec double precision;
alter table public.photos add column if not exists video_bytes bigint;

-- Added NOT VALID, then validated (the rows already there have none of these columns set, so they pass).
do $$
declare c record;
begin
  for c in select * from (values
      ('photos_kind_check', $c$kind is null or kind in ('photo', 'video')$c$),
      ('photos_video_id_format', $c$video_id is null or video_id ~ '^[A-Za-z0-9_-]{1,64}$'$c$),
      ('photos_video_named', $c$kind is distinct from 'video' or video_id is not null$c$),
      ('photos_video_mime_check', $c$video_mime is null or video_mime in ('video/mp4', 'video/quicktime', 'video/x-m4v')$c$),
      ('photos_duration_check', $c$duration_sec is null or (duration_sec >= 0 and duration_sec <= 125)$c$),
      ('photos_video_bytes_check', $c$video_bytes is null or (video_bytes >= 0 and video_bytes <= 52428800)$c$)
    ) as v(name, expr) loop
    execute format('alter table public.photos drop constraint if exists %I', c.name);
    execute format('alter table public.photos add constraint %I check (%s) not valid', c.name, c.expr);
    begin
      execute format('alter table public.photos validate constraint %I', c.name);
    exception when check_violation then
      raise notice '% on photos left NOT VALID: some existing rows don''t pass (new and changed rows are checked)', c.name;
    end;
  end loop;
end $$;

-- ---------- 2. a video stays a video ----------
create or replace function public.photos_keep_video() returns trigger
language plpgsql set search_path = public as $$
begin
  if old.video_id is not null and new.video_id is null then
    new.kind := old.kind;
    new.video_id := old.video_id;
    new.video_mime := old.video_mime;
    new.duration_sec := old.duration_sec;
    new.video_bytes := old.video_bytes;
  end if;
  return new;
end $$;
revoke all on function public.photos_keep_video() from public, anon, authenticated;
drop trigger if exists photos_keep_video on public.photos;
create trigger photos_keep_video before update on public.photos
  for each row execute function public.photos_keep_video();

-- ---------- 3. a report link's video ----------
-- Same liveness rule as get_photo_report (20261125000500_link_expiry.sql): not withdrawn, not expired. The snapshot is
-- written by the app, so the path never comes from it: the snapshot only says which photo ids it shows as videos, and
-- the clip's path is read from that photo's own row, which must belong to the report's job.
create or replace function public.photo_report_video_path(p_token text, p_photo_id text) returns text
language sql stable security definer set search_path = public as $$
  select f.project_id || '/' || f.video_id
  from public.photo_reports r
  join public.photos f on f.id = p_photo_id and f.project_id = r.project_id
  where r.id = p_token
    and not coalesce(r.revoked, false)
    and (r.expires_at is null or r.expires_at > now())
    and f.kind = 'video' and f.video_id is not null and not f.deleted
    and jsonb_typeof(r.snapshot -> 'photos') = 'array'
    and exists (
      select 1 from jsonb_array_elements(r.snapshot -> 'photos') e
      where jsonb_typeof(e) = 'object' and e -> 'video' ->> 'id' = p_photo_id
    )
$$;
revoke all on function public.photo_report_video_path(text, text) from public, anon, authenticated;
grant execute on function public.photo_report_video_path(text, text) to service_role;

-- ---------- schema version ----------
create or replace function public.schema_version() returns text
language plpgsql stable security definer set search_path = public as $$
declare
  v text := '20261207001000_photo_videos';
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
