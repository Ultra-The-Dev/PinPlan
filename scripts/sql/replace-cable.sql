-- Replace one cable type with another for ONE company (the company that owns the given job), run by the
-- "Replace a cable for a company" workflow (.github/workflows/replace-cable.yml). The workflow fills in
-- :JOB, :FROM, :TO and :APPLY after checking each against a strict pattern (no quotes can get in).
-- Changes: the company's pins (wire_type and the wires list), wire runs (wire_type and wire_types) on all its jobs
-- that aren't deleted, and its device types' default cable. updated_at moves on so every device pulls the change.
-- Never touches: other companies, the shared cable list, prices, estimate lines, quotes, invoices or change orders.
-- It reports estimate lines keyed by the old cable (a price override there would no longer apply) so they can be
-- looked at. Output has ids and counts only (workflow logs are public): no names or addresses.
with o as (select public.billing_owner(':JOB') as owner),
jobs as (
  select p.id from public.projects p, o
  where o.owner is not null and not coalesce(p.deleted, false) and public.billing_owner(p.id) = o.owner
),
pins as (
  select x.id, x.project_id from public.markers x
  where x.project_id in (select id from jobs) and not coalesce(x.deleted, false)
    and (x.wire_type = ':FROM' or (jsonb_typeof(x.wires) = 'array' and x.wires ? ':FROM'))
),
wruns as (
  select r.id, r.project_id from public.runs r
  where r.project_id in (select id from jobs) and not coalesce(r.deleted, false)
    and (r.wire_type = ':FROM' or (jsonb_typeof(r.wire_types) = 'array' and r.wire_types ? ':FROM'))
),
types as (
  select t.id from public.device_types t, o where t.owner_id = o.owner and t.default_wire = ':FROM'
),
m as (
  update public.markers x set
    wire_type = case when x.wire_type = ':FROM' then ':TO' else x.wire_type end,
    wires = case when jsonb_typeof(x.wires) = 'array'
      then (select jsonb_agg(case when e #>> '{}' = ':FROM' then to_jsonb(':TO'::text) else e end order by n) from jsonb_array_elements(x.wires) with ordinality as a(e, n))
      else x.wires end,
    updated_at = greatest(now(), x.updated_at + interval '1 millisecond')
  where :APPLY and x.id in (select id from pins)
  returning x.id
),
r as (
  update public.runs x set
    wire_type = case when x.wire_type = ':FROM' then ':TO' else x.wire_type end,
    wire_types = case when jsonb_typeof(x.wire_types) = 'array'
      then (select jsonb_agg(case when e #>> '{}' = ':FROM' then to_jsonb(':TO'::text) else e end order by n) from jsonb_array_elements(x.wire_types) with ordinality as a(e, n))
      else x.wire_types end,
    updated_at = greatest(now(), x.updated_at + interval '1 millisecond')
  where :APPLY and x.id in (select id from wruns)
  returning x.id
),
d as (
  update public.device_types x set default_wire = ':TO', updated_at = greatest(now(), x.updated_at + interval '1 millisecond')
  where :APPLY and x.id in (select id from types) and x.owner_id = (select owner from o)
  returning x.id
)
select
  (select owner is not null from o) as company_found,
  (select count(*) from jobs) as jobs,
  (select coalesce(jsonb_object_agg(project_id, n), '{}'::jsonb) from (select project_id, count(*) n from pins group by 1) z) as pins_per_job,
  (select count(*) from pins) as pins_matching,
  (select count(*) from m) as pins_changed,
  (select count(*) from wruns) as runs_matching,
  (select count(*) from r) as runs_changed,
  (select coalesce(jsonb_agg(id), '[]'::jsonb) from types) as device_types_matching,
  (select count(*) from d) as device_types_changed,
  (select count(*) from public.estimate_lines e where e.project_id in (select id from jobs) and not coalesce(e.deleted, false) and e.key = 'wire:' || ':FROM') as estimate_lines_with_old_cable;
