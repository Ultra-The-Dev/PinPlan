-- Point chosen pins of ONE job at a closet (home-run end) on one of its floors, making the closet if the job has no
-- closet of that name on that floor yet. Run by the "Point pins at a closet" workflow (.github/workflows/set-closet.yml),
-- which fills in :JOB, :SHEET, :NAME, :X, :Y, :PINS and :APPLY after checking each against a strict pattern.
-- Changes: the pins' closet and their home runs' closet and line (pin → closet, as the app draws it). updated_at moves on
-- so every device pulls the change. Run lengths, cables, prices, quotes and invoices are left alone. Safe to run again.
-- Output has ids and counts only (workflow logs are public).
with sh as (
  select s.id from public.sheets s where s.id = ':SHEET' and s.project_id = ':JOB' and not coalesce(s.deleted, false)
),
existing as (
  select c.id, c.x, c.y from public.closets c
  where c.project_id = ':JOB' and c.sheet_id = ':SHEET' and c.name = ':NAME' and not coalesce(c.deleted, false)
  order by c.created_at limit 1
),
newc as (
  insert into public.closets (id, project_id, sheet_id, kind, x, y, name)
  select substr(replace(gen_random_uuid()::text, '-', ''), 1, 12), ':JOB', ':SHEET', 'equipment', :X, :Y, ':NAME'
  where :APPLY and exists (select 1 from sh) and not exists (select 1 from existing)
  returning id, x, y
),
c as (select id, x, y from existing union all select id, x, y from newc),
pins as (
  select m.id, m.x, m.y, m.closet_id from public.markers m
  where m.project_id = ':JOB' and m.id in (:PINS) and not coalesce(m.deleted, false)
),
m as (
  update public.markers x set closet_id = c.id, updated_at = greatest(now(), x.updated_at + interval '1 millisecond')
  from c where :APPLY and x.id in (select id from pins) and x.closet_id is distinct from c.id
  returning x.id
),
r as (
  update public.runs x set closet_id = c.id, points = jsonb_build_array(p.x, p.y, c.x, p.y, c.x, c.y),
    updated_at = greatest(now(), x.updated_at + interval '1 millisecond')
  from pins p, c
  where :APPLY and x.kind = 'wire' and x.marker_id = p.id and not coalesce(x.deleted, false) and x.closet_id is distinct from c.id
  returning x.id
)
select
  exists (select 1 from sh) as floor_found,
  (select id from existing) as closet_already_there,
  (select id from newc) as closet_made,
  (select count(*) from pins) as pins_found,
  (select coalesce(jsonb_object_agg(coalesce(closet_id, 'none'), n), '{}'::jsonb) from (select closet_id, count(*) n from pins group by 1) z) as pins_by_closet_before,
  (select count(*) from m) as pins_changed,
  (select count(*) from public.runs x where x.kind = 'wire' and x.marker_id in (select id from pins) and not coalesce(x.deleted, false)) as home_runs_found,
  (select count(*) from r) as home_runs_changed;
