-- Sales tax per estimate line, and labor charges. Safe to run more than once.
-- Some companies tax material only (labor is not taxed). The pricing (src/lib/estimate.ts, PinPlanCore Estimate.swift)
-- now taxes only its taxed lines: material always, labor per the company's "Charge sales tax on labor" setting, and a
-- line's own choice either way.
--   1. estimate_lines: taxable (null = the default above; true / false set by hand) and labor (added charges: a labor
--      charge; null = material). Plain columns of the office-only estimate_lines table (not prices, so not in the price
--      tables of 20261125000100_price_split_stale_writes.sql); RLS, job_write_guard and synced_at are unchanged.
--   2. A set flag stays set: app builds from before these columns never name them in an upsert (PostgREST updates only
--      the columns sent), and an updated build holding a row it pulled before it knew them sends null. The apps write
--      true or false once a flag is set, so an update with null keeps the row's flag (not on a deleted row: a line reset
--      and made again starts fresh).
--   3. respond_proposal: the accepted total taxes only the proposal's taxed lines (a snapshot line with
--      "taxable": false is not taxed; proposals sent before this have no such lines and come out as before).

-- ---------- 1. estimate_lines: taxable, labor ----------
alter table public.estimate_lines add column if not exists taxable boolean;
alter table public.estimate_lines add column if not exists labor boolean;

-- ---------- 2. a set flag stays set ----------
create or replace function public.estimate_lines_keep_flags() returns trigger
language plpgsql set search_path = public as $$
begin
  if not coalesce(old.deleted, false) and not coalesce(new.deleted, false) then
    if new.taxable is null and old.taxable is not null then new.taxable := old.taxable; end if;
    if new.labor is null and old.labor is not null then new.labor := old.labor; end if;
  end if;
  return new;
end $$;
revoke all on function public.estimate_lines_keep_flags() from public, anon, authenticated;
drop trigger if exists estimate_lines_keep_flags on public.estimate_lines;
create trigger estimate_lines_keep_flags before update on public.estimate_lines
  for each row execute function public.estimate_lines_keep_flags();

-- ---------- 3. respond_proposal: tax on the taxed lines ----------
-- Same as 20261126001000_audit_hardening.sql, except that the tax is worked out on the chosen lines that are taxed.
create or replace function public.respond_proposal(p_token text, p_accept boolean, p_name text, p_signature text, p_options jsonb, p_note text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r public.proposals;
  line jsonb;
  lines jsonb;
  subtotal double precision := 0;
  taxed double precision := 0;
  tax double precision;
  opts jsonb := coalesce(p_options, '[]'::jsonb);
  sig text := nullif(p_signature, '');
begin
  select * into r from public.proposals where id = p_token for update;
  if not found or r.status = 'revoked' then raise exception 'This proposal is no longer available.'; end if;
  if r.status in ('accepted', 'declined') then raise exception 'This proposal has already been answered.'; end if;
  if r.valid_until is not null and r.valid_until < current_date then raise exception 'This proposal has expired. Please ask for an updated one.'; end if;
  if p_accept and (coalesce(trim(p_name), '') = '' or sig is null) then
    raise exception 'Please type your name and sign to accept.';
  end if;
  if length(coalesce(sig, '')) > 400000 then raise exception 'Signature image is too large.'; end if;
  if sig is not null and sig !~ '^data:image/png;base64,[A-Za-z0-9+/]+={0,2}$' then
    raise exception 'The signature must be a PNG image.';
  end if;
  if jsonb_typeof(opts) <> 'array' then opts := '[]'::jsonb; end if;
  lines := case when jsonb_typeof(r.snapshot -> 'lines') = 'array' then r.snapshot -> 'lines' else '[]'::jsonb end;

  select coalesce(jsonb_agg(to_jsonb(x.k) order by x.first), '[]'::jsonb) into opts
  from (
    select e.v #>> '{}' as k, min(e.ord) as first
    from jsonb_array_elements(opts) with ordinality as e(v, ord)
    where jsonb_typeof(e.v) = 'string'
      and (e.v #>> '{}') in (
        select l ->> 'key' from jsonb_array_elements(lines) as l
        where jsonb_typeof(l) = 'object' and jsonb_typeof(l -> 'key') = 'string' and coalesce((l ->> 'optional')::boolean, false))
    group by 1
    order by 2
    limit 500
  ) x;

  for line in select * from jsonb_array_elements(lines) loop
    if not coalesce((line ->> 'optional')::boolean, false) or opts ? (line ->> 'key') then
      subtotal := subtotal + coalesce((line ->> 'total')::double precision, 0);
      if jsonb_typeof(line -> 'taxable') is distinct from 'boolean' or (line ->> 'taxable')::boolean then
        taxed := taxed + coalesce((line ->> 'total')::double precision, 0);
      end if;
    end if;
  end loop;
  tax := round((taxed * coalesce((r.snapshot ->> 'taxPct')::double precision, 0) / 100)::numeric, 2);

  update public.proposals set
    status = case when p_accept then 'accepted' else 'declined' end,
    responded_at = now(), updated_at = now(),
    client_name = left(nullif(trim(coalesce(p_name, '')), ''), 120),
    signature = case when p_accept then sig end,
    chosen_options = case when p_accept then opts end,
    accepted_total = case when p_accept then round((subtotal + tax)::numeric, 2) end,
    client_note = left(nullif(trim(coalesce(p_note, '')), ''), 4000)
  where id = p_token;
  return public.get_proposal(p_token);
end $$;
revoke all on function public.respond_proposal(text, boolean, text, text, jsonb, text) from public;
grant execute on function public.respond_proposal(text, boolean, text, text, jsonb, text) to anon, authenticated;

-- ---------- schema version ----------
create or replace function public.schema_version() returns text
language plpgsql stable security definer set search_path = public as $$
declare
  v text := '20261217001000_estimate_line_taxable';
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
