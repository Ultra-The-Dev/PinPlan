-- Read-only: a company's recent app error reports and whether one job's recent files reached storage.
-- Placeholders: :JOB (a job of that company), :HOURS. Shows ids, times and error text only: no names, no row values
-- (Postgres "Failing row contains (...)" detail is cut), since workflow logs can be public.
with own as (
  select coalesce(t.owner_id, p.owner_id) as owner_id
  from public.projects p
  left join public.team_members m on m.user_id = p.owner_id
  left join public.teams t on t.id = m.team_id
  where p.id = ':JOB'
),
people as (
  select owner_id as user_id from own
  union
  select m.user_id from public.team_members m join public.teams t on t.id = m.team_id where t.owner_id = (select owner_id from own)
),
errs as (
  select e.created_at, e.platform, e.app_version, e.context ->> 'area' as area, e.context ->> 'kind' as kind,
         e.context ->> 'failures' as failures, e.context ->> 'pending' as pending,
         left(regexp_replace(e.message, '(Failing row contains|DETAIL:|Key \().*$', '\1 …'), 400) as message
  from public.app_errors e
  where e.user_id in (select user_id from people) and e.created_at > now() - interval ':HOURS hours'
  order by e.created_at desc limit 40
),
files as (
  select d.id, d.mime, d.size, d.created_at, d.updated_at, d.deleted,
         exists (select 1 from storage.objects o where o.bucket_id = 'plans' and o.name = d.project_id || '/' || d.file_id) as file_stored
  from public.job_documents d
  where d.project_id = ':JOB' and d.created_at > now() - interval ':HOURS hours'
  order by d.created_at desc
),
projs as (select p.id from public.projects p where p.owner_id in (select user_id from people)),
ups as (
  select o.created_at from storage.objects o
  where o.bucket_id = 'plans' and (storage.foldername(o.name))[1] in (select id from projs) and o.created_at > now() - interval '72 hours'
)
select (select count(*) from people) as company_people,
       (select jsonb_build_object('file_size_limit', b.file_size_limit, 'pdf_allowed', 'application/pdf' = any (b.allowed_mime_types), 'public', b.public)
          from storage.buckets b where b.id = 'plans') as plans_bucket,
       (select jsonb_build_object('objects', count(*), 'mb', round(coalesce(sum((o.metadata ->> 'size')::bigint), 0) / 1e6, 1))
          from storage.objects o) as storage_total,
       (select jsonb_build_object('uploads_72h', count(*), 'last_upload', max(created_at)) from ups) as company_uploads,
       (select coalesce(jsonb_agg(to_jsonb(f)), '[]'::jsonb) from files f) as recent_job_files,
       (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from errs x) as recent_errors;
