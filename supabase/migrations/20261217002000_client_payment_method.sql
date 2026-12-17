-- Accept and sign: when a client approves a quote (/d) or a proposal (/p) from its link, they also say how they'll pay
-- (Zelle, cash, wire, check, or "not sure yet"). Information only: no money moves through Northpin here. The answer
-- is written by respond_document / respond_proposal only, like the signer's name and signature, and survives a device
-- pushing an older copy of the row. The public read of a quote also returns the client's signature once it is approved,
-- so the client can download a signed copy.

alter table public.sales_documents add column if not exists payment_method text;
alter table public.proposals add column if not exists payment_method text;

alter table public.sales_documents drop constraint if exists sales_documents_payment_method_check;
alter table public.sales_documents add constraint sales_documents_payment_method_check
  check (payment_method is null or payment_method in ('zelle', 'cash', 'wire', 'check', 'unsure'));
alter table public.proposals drop constraint if exists proposals_payment_method_check;
alter table public.proposals add constraint proposals_payment_method_check
  check (payment_method is null or payment_method in ('zelle', 'cash', 'wire', 'check', 'unsure'));

-- The apps never write the client's choice: null on insert, unchanged on update (our own functions run as the owner).
create or replace function public.keep_client_payment_method() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if tg_op = 'INSERT' then
    new.payment_method := null;
  else
    new.payment_method := old.payment_method;
  end if;
  return new;
end $$;
revoke all on function public.keep_client_payment_method() from public, anon, authenticated;

drop trigger if exists sales_documents_keep_payment_method on public.sales_documents;
create trigger sales_documents_keep_payment_method before insert or update on public.sales_documents
  for each row execute function public.keep_client_payment_method();
drop trigger if exists proposals_keep_payment_method on public.proposals;
create trigger proposals_keep_payment_method before insert or update on public.proposals
  for each row execute function public.keep_client_payment_method();

create or replace function public.client_payment_method(p text) returns text
language sql immutable set search_path = public as $$
  select case when lower(trim(coalesce(p, ''))) in ('zelle', 'cash', 'wire', 'check', 'unsure') then lower(trim(p)) end;
$$;
revoke all on function public.client_payment_method(text) from public, anon, authenticated;

-- ---------- quotes (/d) ----------
create or replace function public.document_public(l public.document_links, d public.sales_documents) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'snapshot', l.snapshot,
    'kind', d.kind,
    'status', d.status,
    'number', coalesce(d.number, l.snapshot ->> 'number'),
    'total', d.total,
    'amountPaid', d.amount_paid,
    'balanceDue', d.balance_due,
    'dueDate', d.due_date,
    'validUntil', d.valid_until,
    'respondedAt', d.responded_at,
    'signerName', d.signer_name,
    'signature', case when d.status = 'accepted' then d.signature end,
    'paymentMethod', d.payment_method,
    'clientNote', d.client_note,
    'paidAt', d.paid_at,
    'expired', d.kind = 'quote' and d.valid_until is not null and d.valid_until < current_date and d.status in ('sent', 'viewed'),
    'overdue', d.kind = 'invoice' and d.due_date is not null and d.due_date < current_date and d.balance_due > 0 and d.status not in ('draft', 'void', 'paid'),
    'payOnline', public.document_pay_online(d)
  );
$$;
revoke all on function public.document_public(public.document_links, public.sales_documents) from public, anon, authenticated;

-- One function with the payment method as an optional last argument, so pages loaded before this change (which send
-- five arguments) still work.
drop function if exists public.respond_document(text, boolean, text, text, text);
create or replace function public.respond_document(p_token text, p_accept boolean, p_name text, p_signature text, p_note text, p_payment_method text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare l public.document_links; d public.sales_documents; need_sig boolean; sig text := nullif(p_signature, '');
begin
  select * into l from public.document_links where id = p_token for update;
  if not found or l.status = 'revoked' then raise exception 'This link is no longer available.'; end if;
  select * into d from public.sales_documents where id = l.document_id for update;
  if not found or d.deleted or d.status = 'void' then raise exception 'This document is no longer available.'; end if;
  if d.kind <> 'quote' then raise exception 'Only quotes can be accepted online.'; end if;
  if d.status in ('accepted', 'declined') then raise exception 'This has already been answered.'; end if;
  if d.status = 'draft' then raise exception 'This document is not ready yet.'; end if;
  if d.valid_until is not null and d.valid_until < current_date then raise exception 'This quote has expired. Please ask for an updated one.'; end if;
  need_sig := coalesce((l.snapshot ->> 'requireSignature')::boolean, true);
  if p_accept and (coalesce(trim(p_name), '') = '' or (need_sig and sig is null)) then
    raise exception 'Please type your name and sign to accept.';
  end if;
  if length(coalesce(sig, '')) > 400000 then raise exception 'Signature image is too large.'; end if;
  if sig is not null and sig !~ '^data:image/png;base64,[A-Za-z0-9+/]+={0,2}$' then
    raise exception 'The signature must be a PNG image.';
  end if;
  update public.sales_documents set
    status = case when p_accept then 'accepted' else 'declined' end,
    responded_at = now(),
    signer_name = left(nullif(trim(coalesce(p_name, '')), ''), 120),
    signature = case when p_accept then sig end,
    payment_method = case when p_accept then public.client_payment_method(p_payment_method) end,
    client_note = left(nullif(trim(coalesce(p_note, '')), ''), 4000),
    viewed_at = coalesce(viewed_at, now()),
    updated_at = now()
  where id = d.id returning * into d;
  update public.document_links set responded_at = now() where id = p_token returning * into l;
  return public.document_public(l, d);
end $$;

revoke all on function public.respond_document(text, boolean, text, text, text, text) from public;
grant execute on function public.respond_document(text, boolean, text, text, text, text) to anon, authenticated;

-- ---------- proposals (/p) ----------
create or replace function public.get_proposal(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r public.proposals;
begin
  select * into r from public.proposals where id = p_token;
  if not found or r.status = 'revoked' then return null; end if;
  if r.valid_until is not null and r.valid_until + 30 < current_date then
    return jsonb_build_object(
      'status', 'expired', 'expired', true, 'validUntil', r.valid_until,
      'business', jsonb_build_object('name', coalesce(r.snapshot -> 'business' ->> 'name', ''))
    );
  end if;
  if r.status = 'sent' then
    update public.proposals set status = 'viewed', viewed_at = now(), updated_at = now() where id = p_token;
    r.status := 'viewed';
  end if;
  return jsonb_build_object(
    'snapshot', r.snapshot, 'status', r.status, 'validUntil', r.valid_until, 'respondedAt', r.responded_at,
    'clientName', r.client_name, 'chosenOptions', coalesce(r.chosen_options, '[]'::jsonb), 'acceptedTotal', r.accepted_total,
    'paymentMethod', r.payment_method,
    'signature', case when r.status = 'accepted' then r.signature end,
    'expired', r.valid_until is not null and r.valid_until < current_date
  );
end $$;
revoke all on function public.get_proposal(text) from public;
grant execute on function public.get_proposal(text) to anon, authenticated;

-- As above: the payment method is an optional last argument (the iPad app and older pages send six).
drop function if exists public.respond_proposal(text, boolean, text, text, jsonb, text);
create or replace function public.respond_proposal(p_token text, p_accept boolean, p_name text, p_signature text, p_options jsonb, p_note text, p_payment_method text default null)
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
    payment_method = case when p_accept then public.client_payment_method(p_payment_method) end,
    chosen_options = case when p_accept then opts end,
    accepted_total = case when p_accept then round((subtotal + tax)::numeric, 2) end,
    client_note = left(nullif(trim(coalesce(p_note, '')), ''), 4000)
  where id = p_token;
  return public.get_proposal(p_token);
end $$;

revoke all on function public.respond_proposal(text, boolean, text, text, jsonb, text, text) from public;
grant execute on function public.respond_proposal(text, boolean, text, text, jsonb, text, text) to anon, authenticated;

-- ---------- schema version ----------
create or replace function public.schema_version() returns text
language plpgsql stable security definer set search_path = public as $$
declare
  v text := '20261217002000_client_payment_method';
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
