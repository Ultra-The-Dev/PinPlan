-- Set the cables of ONE company's pins of one device type, run by the "Set a device type's cables on placed pins"
-- workflow (.github/workflows/set-type-cables.yml). The workflow fills in :JOB, :TYPE, :FROM, :TO (JSON arrays of cable
-- names, e.g. ["HDMI","Cat6"] and ["Cat6","Cat6","Cat6"]) and :APPLY after strict checks (no quotes can get in).
-- With :SETDEFAULT true it also sets the company's device type to default to :TO for new pins (needs
-- 20261224002000_default_cables.sql). Only pins whose cables are exactly :FROM change (the older combined "HDMI + Cat6" counts as HDMI and Cat6); a pin
-- someone set to anything else is left as it is and counted. Their home runs get the same cables. updated_at moves on
-- so every device pulls the change. Never touches: other companies, device types, prices, estimate lines, quotes,
-- invoices or change orders. Reports per job the estimate lines priced for a cable in :FROM. Ids and counts only.
with o as (select public.billing_owner(':JOB') as owner),
jobs as (
  select p.id from public.projects p, o
  where o.owner is not null and not coalesce(p.deleted, false) and public.billing_owner(p.id) = o.owner
),
typed as (
  select x.id, x.project_id,
    (select coalesce(jsonb_agg(c order by n, k), '[]'::jsonb) from (
       select n, k, c from jsonb_array_elements_text(case when jsonb_typeof(x.wires) = 'array' and jsonb_array_length(x.wires) > 0 then x.wires else jsonb_build_array(x.wire_type) end) with ordinality as a(w, n),
       lateral (select * from (values (1, case when w = 'HDMI + Cat6' then 'HDMI' else w end), (2, case when w = 'HDMI + Cat6' then 'Cat6' end)) v(k, c) where c is not null and c <> 'None') z
     ) q) as cables
  from public.markers x
  where x.project_id in (select id from jobs) and not coalesce(x.deleted, false) and x.device_type_id = ':TYPE'
),
pins as (select id, project_id from typed where cables = ':FROM'::jsonb),
others as (select cables, count(*) n from typed where cables <> ':FROM'::jsonb and cables <> ':TO'::jsonb group by 1),
m as (
  update public.markers x set wire_type = (':TO'::jsonb) ->> 0, wires = case when jsonb_array_length(':TO'::jsonb) > 1 then ':TO'::jsonb else null end,
    updated_at = greatest(now(), x.updated_at + interval '1 millisecond')
  where :APPLY and x.id in (select id from pins)
  returning x.id
),
wr as (select r.id from public.runs r where r.kind = 'wire' and not coalesce(r.deleted, false) and r.marker_id in (select id from pins)),
r as (
  update public.runs x set wire_type = (':TO'::jsonb) ->> 0, wire_types = case when jsonb_array_length(':TO'::jsonb) > 1 then ':TO'::jsonb else null end,
    updated_at = greatest(now(), x.updated_at + interval '1 millisecond')
  where :APPLY and x.id in (select id from wr)
  returning x.id
),
dt as (
  update public.device_types x set default_wire = (':TO'::jsonb) ->> 0, default_wires = case when jsonb_array_length(':TO'::jsonb) > 1 then ':TO'::jsonb else null end,
    updated_at = greatest(now(), x.updated_at + interval '1 millisecond')
  where :APPLY and :SETDEFAULT and x.id = ':TYPE' and x.owner_id = (select owner from o)
  returning x.id
)
select
  (select owner is not null from o) as company_found,
  (select count(*) from typed) as pins_of_type,
  (select coalesce(jsonb_object_agg(project_id, n), '{}'::jsonb) from (select project_id, count(*) n from pins group by 1) z) as matching_per_job,
  (select count(*) from pins) as pins_matching,
  (select count(*) from typed where cables = ':TO'::jsonb) as already_done,
  (select coalesce(jsonb_agg(jsonb_build_object('cables', cables, 'pins', n)), '[]'::jsonb) from others) as left_as_set_by_hand,
  (select count(*) from m) as pins_changed,
  (select count(*) from wr) as home_runs_matching,
  (select count(*) from r) as home_runs_changed,
  (select count(*) from public.device_types x where x.id = ':TYPE' and x.owner_id = (select owner from o)) as company_type_rows,
  (select count(*) from dt) as type_default_changed,
  (select coalesce(jsonb_object_agg(project_id, n), '{}'::jsonb) from (
     select e.project_id, count(*) n from public.estimate_lines e
     where e.project_id in (select project_id from pins)
       and e.key in (select 'wire:' || c from jsonb_array_elements_text(':FROM'::jsonb) c union select 'wire:HDMI + Cat6')
       and not e.removed group by 1) z) as estimate_lines_for_old_cables;
