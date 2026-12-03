-- Instagram sync: inbox of posts pulled by the ig-sync Edge Function, reviewed in the admin ("publish / skip").
-- Run after 20261203_01_english.sql. Non-destructive: creates new tables, a function and a cron job only.

-- posts waiting for review (photos already copied into the photos bucket under ig/<ig_id>/)
create table if not exists public.ig_inbox (
  ig_id text primary key,
  caption text not null default '',
  permalink text not null default '',
  media_type text not null default '',
  taken_at timestamptz,
  images jsonb not null default '[]'::jsonb,
  title text not null default '',        -- suggested from the Hebrew part of the caption
  title_en text not null default '',     -- suggested from the English part of the caption
  status text not null default 'new' check (status in ('new', 'published', 'skipped')),
  project_id uuid references public.projects(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.ig_inbox enable row level security;
drop policy if exists "editors read inbox" on public.ig_inbox;
create policy "editors read inbox" on public.ig_inbox for select to authenticated using (public.is_editor());
drop policy if exists "editors update inbox" on public.ig_inbox;
create policy "editors update inbox" on public.ig_inbox for update to authenticated using (public.is_editor()) with check (public.is_editor());

-- one row of sync state. Token and secret are never readable from the browser (no policies, no grants).
create table if not exists public.ig_state (
  id int primary key default 1 check (id = 1),
  token text,
  token_expires_at timestamptz,
  username text,
  sync_secret text not null default encode(extensions.gen_random_bytes(24), 'hex'),
  last_sync_at timestamptz,
  last_error text
);
insert into public.ig_state (id) values (1) on conflict do nothing;
alter table public.ig_state enable row level security;

-- explicit grants (project has automatic grants off). service_role = the Edge Function.
grant usage on schema public to service_role;
grant select, update on public.ig_inbox to authenticated;
revoke all on public.ig_state from anon, authenticated;
grant select, insert, update, delete on public.ig_inbox, public.ig_state to service_role;
grant select, insert, update on public.projects to service_role;

-- daily sync at 05:00 UTC (08:00 Israel in winter). Requires the pg_cron and pg_net extensions.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
select cron.schedule(
  'ig-sync-daily',
  '0 5 * * *',
  $$ select net.http_post(
       url := 'https://kgchpriqtyoidcycfoto.supabase.co/functions/v1/ig-sync',
       headers := jsonb_build_object('Content-Type', 'application/json',
                                     'x-sync-secret', (select sync_secret from public.ig_state where id = 1)),
       body := '{}'::jsonb,
       timeout_milliseconds := 120000) $$
);
