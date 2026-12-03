-- Shira Golan site: projects + photos
create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  place text not null default '',
  images jsonb not null default '[]'::jsonb,   -- array of public image URLs, first = cover
  sort int not null default 0,
  hidden boolean not null default false,
  big boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.editors (email text primary key);
alter table public.editors enable row level security;  -- no policies: nobody reads it from outside

insert into public.editors (email) values
  ('shira@sgarch.co.il'),
  ('yairbiber@gmail.com')
on conflict do nothing;

create or replace function public.is_editor() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.editors where lower(email) = lower(auth.jwt() ->> 'email'))
$$;

alter table public.projects enable row level security;
drop policy if exists "read visible" on public.projects;
create policy "read visible" on public.projects for select using (not hidden or public.is_editor());
drop policy if exists "editors write" on public.projects;
create policy "editors write" on public.projects for all to authenticated
  using (public.is_editor()) with check (public.is_editor());

-- explicit API access (project created with automatic grants off)
grant usage on schema public to anon, authenticated;
grant select on public.projects to anon, authenticated;
grant insert, update, delete on public.projects to authenticated;
revoke all on public.editors from anon, authenticated;
grant execute on function public.is_editor() to anon, authenticated;

-- photo storage
insert into storage.buckets (id, name, public) values ('photos', 'photos', true) on conflict (id) do nothing;
drop policy if exists "photos read" on storage.objects;
create policy "photos read" on storage.objects for select using (bucket_id = 'photos');
drop policy if exists "photos insert" on storage.objects;
create policy "photos insert" on storage.objects for insert to authenticated with check (bucket_id = 'photos' and public.is_editor());
drop policy if exists "photos delete" on storage.objects;
create policy "photos delete" on storage.objects for delete to authenticated using (bucket_id = 'photos' and public.is_editor());

-- existing projects (photos already on the site)
insert into public.projects (title, place, images, sort, big)
select * from (values
  ('בית פרטי ברמת בית שמש', 'שכונת מ3, תכנון ועיצוב מלא', '["https://yairbib.github.io/shira-golan/m3-dining.jpg","https://yairbib.github.io/shira-golan/m3-living.jpg","https://yairbib.github.io/shira-golan/m3-kitchen.jpg","https://yairbib.github.io/shira-golan/m3-brass.jpg","https://yairbib.github.io/shira-golan/m3-bedroom.jpg","https://yairbib.github.io/shira-golan/m3-sofa.jpg"]'::jsonb, 1, true),
  ('שדרוג דירת קבלן', 'גבעת זאב', '["https://yairbib.github.io/shira-golan/gz-kitchen.jpg","https://yairbib.github.io/shira-golan/gz-living.jpg"]'::jsonb, 2, false),
  ('דירת נופש', 'ירושלים', '["https://yairbib.github.io/shira-golan/jlm-dining.jpg","https://yairbib.github.io/shira-golan/jlm-living.jpg"]'::jsonb, 3, false),
  ('פנטהאוז מעוצב', 'בית שמש', '["https://yairbib.github.io/shira-golan/bs-penthouse.jpg"]'::jsonb, 4, false),
  ('תכנון מטבח', 'ירושלים', '["https://yairbib.github.io/shira-golan/jlm-kitchen.jpg"]'::jsonb, 5, false),
  ('דירה בבניין בוטיק', 'רחביה, הדמיה בשלב תכנון', '["https://yairbib.github.io/shira-golan/rehavia.jpg"]'::jsonb, 6, false)
) as v(title, place, images, sort, big)
where not exists (select 1 from public.projects);
