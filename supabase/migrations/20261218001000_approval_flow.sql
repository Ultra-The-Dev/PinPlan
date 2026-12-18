-- When a client approves (or declines) a quote, the server does the follow-up work itself instead of waiting for
-- someone to open the job on the web (docs/documents.md "When a client answers"):
--   * approval_processed_at on proposals and sales_documents: the server's "done" stamp for an answer, so each answer
--     is processed once (src/lib/server/approvals.ts). Only the server writes it; the apps can't set or clear it.
--   * notifications: one row per office person per answer, shown by the bell in the web and iPhone/iPad apps. Rows hold
--     the kind and plain values (client, number, total), never sentences, so each app shows them in its own language.
--     Written by the server only; a person reads their own rows and marks them read.
--   * push_devices: the iPhone/iPad app's push tokens, registered and removed through the two functions below.
-- Safe to run more than once.

-- ---------- processed stamps ----------
alter table public.proposals add column if not exists approval_processed_at timestamptz;
alter table public.sales_documents add column if not exists approval_processed_at timestamptz;

create or replace function public.keep_approval_processed() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if tg_op = 'INSERT' then
    new.approval_processed_at := null;
  else
    new.approval_processed_at := old.approval_processed_at;
  end if;
  return new;
end $$;
revoke all on function public.keep_approval_processed() from public, anon, authenticated;

drop trigger if exists sales_documents_keep_approval_processed on public.sales_documents;
create trigger sales_documents_keep_approval_processed before insert or update on public.sales_documents
  for each row execute function public.keep_approval_processed();
drop trigger if exists proposals_keep_approval_processed on public.proposals;
create trigger proposals_keep_approval_processed before insert or update on public.proposals
  for each row execute function public.keep_approval_processed();

-- The backstop looks for answers not processed yet.
create index if not exists proposals_unprocessed_idx on public.proposals (responded_at)
  where approval_processed_at is null and status in ('accepted', 'declined');
create index if not exists sales_documents_unprocessed_idx on public.sales_documents (responded_at)
  where approval_processed_at is null and kind = 'quote' and status in ('accepted', 'declined') and not deleted;

-- ---------- notifications ----------
create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  project_id text references public.projects (id) on delete cascade,
  kind text not null check (kind in ('client_approved', 'client_declined')),
  -- The answered proposal or quote: one notification per person per answer.
  ref text not null check (length(ref) <= 200),
  -- Plain values for the text: client, title, number, total, currency, payment method, quote and invoice ids.
  params jsonb not null default '{}'::jsonb check (pg_column_size(params) <= 8000),
  read_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, kind, ref)
);
create index if not exists notifications_user_idx on public.notifications (user_id, created_at desc);

alter table public.notifications enable row level security;
drop policy if exists notifications_own_read on public.notifications;
create policy notifications_own_read on public.notifications for select using (user_id = auth.uid());
drop policy if exists notifications_own_update on public.notifications;
create policy notifications_own_update on public.notifications for update using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on public.notifications from anon, authenticated;
grant select on public.notifications to authenticated;
-- Marking read is the only change a person can make.
grant update (read_at) on public.notifications to authenticated;

-- Who in the company hears about a client's answer: the company owner and the team's owner and admins (never technicians).
create or replace function public.office_recipients(p_owner uuid) returns setof uuid
language sql stable security definer set search_path = public as $$
  select p_owner
  union
  select m.user_id from public.teams t join public.team_members m on m.team_id = t.id
  where t.owner_id = p_owner and m.role in ('owner', 'admin');
$$;
revoke all on function public.office_recipients(uuid) from public, anon, authenticated;
grant execute on function public.office_recipients(uuid) to service_role;

-- ---------- push devices (iPhone / iPad) ----------
create table if not exists public.push_devices (
  -- The APNs device token (hex).
  token text primary key check (token ~ '^[0-9a-f]{32,200}$'),
  user_id uuid not null references auth.users (id) on delete cascade,
  environment text not null default 'production' check (environment in ('production', 'sandbox')),
  updated_at timestamptz not null default now()
);
create index if not exists push_devices_user_idx on public.push_devices (user_id);
alter table public.push_devices enable row level security;
-- No policies: only the functions below and the server touch it.
revoke all on public.push_devices from anon, authenticated;

-- The signed-in person's device: a token that belonged to someone else before (another login on the same iPad) moves.
create or replace function public.register_push_device(p_token text, p_environment text default 'production') returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  insert into public.push_devices (token, user_id, environment, updated_at)
  values (lower(p_token), auth.uid(), case when p_environment = 'sandbox' then 'sandbox' else 'production' end, now())
  on conflict (token) do update set user_id = excluded.user_id, environment = excluded.environment, updated_at = now();
end $$;
revoke all on function public.register_push_device(text, text) from public, anon;
grant execute on function public.register_push_device(text, text) to authenticated;

-- Signing out on a device: stop sending to it.
create or replace function public.unregister_push_device(p_token text) returns void
language sql security definer set search_path = public as $$
  delete from public.push_devices where token = lower(p_token) and user_id = auth.uid();
$$;
revoke all on function public.unregister_push_device(text) from public, anon;
grant execute on function public.unregister_push_device(text) to authenticated;

-- ---------- schema version ----------
create or replace function public.schema_version() returns text
language plpgsql stable security definer set search_path = public as $$
declare
  v text := '20261218001000_approval_flow';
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
