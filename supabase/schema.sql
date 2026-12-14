-- Brixine website: tables, storage and security rules.
-- Run this once in Supabase: SQL Editor -> New query -> paste -> Run.
-- Safe to re-run: it skips things that already exist.

-- 1) Leads from the home page form and the Lab (anyone can add, nobody can read through the API)
create table if not exists public.leads (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  name        text not null check (char_length(name) between 1 and 120),
  email       text not null check (char_length(email) between 3 and 200 and email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  phone       text check (char_length(phone) <= 40),
  role        text check (char_length(role) <= 80),
  company     text check (char_length(company) <= 160),
  city        text check (char_length(city) <= 300),
  message     text check (char_length(message) <= 2000),
  wants_demo  boolean not null default false,
  source      text not null default 'home' check (source in ('home','lab')),
  page        text check (char_length(page) <= 120),
  referrer    text check (char_length(referrer) <= 300)
);
alter table public.leads enable row level security;
drop policy if exists "Anyone can submit a lead" on public.leads;
create policy "Anyone can submit a lead" on public.leads
  for insert to anon, authenticated with check (true);
-- No select/update/delete policies: read leads in the Supabase dashboard (Table Editor).

-- 2) Projects created in the Lab (each visitor sees only their own)
create table if not exists public.projects (
  id             uuid primary key default gen_random_uuid(),
  owner          uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_at     timestamptz not null default now(),
  name           text not null check (char_length(name) between 1 and 120),
  property_type  text check (char_length(property_type) <= 60),
  location       text check (char_length(location) <= 300),
  contact_name   text check (char_length(contact_name) <= 120),
  contact_email  text check (char_length(contact_email) <= 200),
  contact_phone  text check (char_length(contact_phone) <= 40),
  role           text check (char_length(role) <= 80),
  status         text not null default 'uploaded',
  step           int  not null default 1,
  thumb_path     text
);
create index if not exists projects_owner_idx on public.projects(owner, created_at desc);
alter table public.projects enable row level security;
drop policy if exists "Own projects: read"   on public.projects;
drop policy if exists "Own projects: add"    on public.projects;
drop policy if exists "Own projects: change" on public.projects;
drop policy if exists "Own projects: delete" on public.projects;
create policy "Own projects: read"   on public.projects for select to authenticated using (owner = auth.uid());
create policy "Own projects: add"    on public.projects for insert to authenticated with check (owner = auth.uid());
create policy "Own projects: change" on public.projects for update to authenticated using (owner = auth.uid()) with check (owner = auth.uid());
create policy "Own projects: delete" on public.projects for delete to authenticated using (owner = auth.uid());

-- 3) Plan files attached to a project
create table if not exists public.plan_files (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references public.projects(id) on delete cascade,
  owner       uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_at  timestamptz not null default now(),
  file_name   text not null check (char_length(file_name) <= 255),
  file_type   text not null check (file_type in ('dwg','dxf','pdf','jpg','jpeg','png')),
  size_bytes  bigint not null check (size_bytes > 0 and size_bytes <= 52428800),
  path        text not null unique
);
create index if not exists plan_files_project_idx on public.plan_files(project_id);
alter table public.plan_files enable row level security;
drop policy if exists "Own files: read"   on public.plan_files;
drop policy if exists "Own files: add"    on public.plan_files;
drop policy if exists "Own files: delete" on public.plan_files;
create policy "Own files: read"   on public.plan_files for select to authenticated using (owner = auth.uid());
create policy "Own files: add"    on public.plan_files for insert to authenticated
  with check (owner = auth.uid() and exists (select 1 from public.projects p where p.id = project_id and p.owner = auth.uid()));
create policy "Own files: delete" on public.plan_files for delete to authenticated using (owner = auth.uid());

-- 4) Private storage bucket for plans (50 MB per file). Files live under <user id>/<project id>/...
insert into storage.buckets (id, name, public, file_size_limit)
values ('plans', 'plans', false, 52428800)
on conflict (id) do update set public = false, file_size_limit = 52428800;

drop policy if exists "Plans: upload own"  on storage.objects;
drop policy if exists "Plans: read own"    on storage.objects;
drop policy if exists "Plans: replace own" on storage.objects;
drop policy if exists "Plans: delete own"  on storage.objects;
create policy "Plans: upload own"  on storage.objects for insert to authenticated
  with check (bucket_id = 'plans' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "Plans: read own"    on storage.objects for select to authenticated
  using (bucket_id = 'plans' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "Plans: replace own" on storage.objects for update to authenticated
  using (bucket_id = 'plans' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "Plans: delete own"  on storage.objects for delete to authenticated
  using (bucket_id = 'plans' and (storage.foldername(name))[1] = auth.uid()::text);

-- 5) Let the website use these tables (newer projects don't do this automatically)
grant usage on schema public to anon, authenticated;
grant insert on public.leads to anon, authenticated;
grant select, insert, update, delete on public.projects   to authenticated;
grant select, insert, delete         on public.plan_files to authenticated;
-- Security rules (row level security) still apply on top of these grants:
-- visitors can add leads but never read them, and each guest sees only their own projects.
notify pgrst, 'reload schema';

-- 6) Handy view for you (dashboard only): every project with its contact and file count
create or replace view public.lab_overview with (security_invoker = true) as
  select p.created_at, p.name, p.property_type, p.location, p.contact_name, p.contact_email, p.contact_phone, p.role,
         count(f.id) as files
  from public.projects p left join public.plan_files f on f.project_id = p.id
  group by p.id order by p.created_at desc;
revoke all on public.lab_overview from anon, authenticated;
