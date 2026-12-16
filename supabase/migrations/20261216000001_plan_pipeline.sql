-- Brixine MVP phases 1-3: ingest, AI extraction + questions, confirmed plan snapshots.
-- Run after supabase/schema.sql (SQL Editor -> New query -> paste -> Run). Safe to re-run.
--
-- Data model, and how later phases plug in:
--   projects 1-n plan_files 1-n plan_extractions 1-n plan_questions
--   projects 1-n plan_versions  (immutable, versioned JSON snapshots of the confirmed plan)
-- Phases 4-10 (3D, survey, style, renders, prompt edits, video, buyer link) should each add
-- their own table keyed by plan_version_id, so every output traces back to one confirmed plan.

-- 1) Projects: pipeline status ------------------------------------------------------
alter table public.projects add column if not exists current_plan_version int;
alter table public.projects add column if not exists updated_at timestamptz not null default now();
alter table public.projects drop constraint if exists projects_status_check;
alter table public.projects add constraint projects_status_check check (status in (
  'uploaded','ingested','extracting','needs_answers','review','plan_confirmed',
  -- reserved for later phases
  'model_3d','survey','style','renders','video','published'));

-- 2) Plan files: ingest results ------------------------------------------------------
alter table public.plan_files add column if not exists status        text not null default 'uploaded'
  check (status in ('uploaded','ingesting','ingested','failed'));
alter table public.plan_files add column if not exists kind          text check (kind in ('pdf','image','dxf','dwg'));
alter table public.plan_files add column if not exists error         text check (char_length(error) <= 500);
alter table public.plan_files add column if not exists error_code    text check (char_length(error_code) <= 40);
alter table public.plan_files add column if not exists sha256        text check (char_length(sha256) = 64);
alter table public.plan_files add column if not exists page_count    int;
alter table public.plan_files add column if not exists selected_page int not null default 0;
alter table public.plan_files add column if not exists pages         jsonb not null default '[]'::jsonb;  -- [{index,path,width,height,score}]
alter table public.plan_files add column if not exists hints         jsonb not null default '{}'::jsonb;  -- vector text/dims per page
alter table public.plan_files add column if not exists warnings      jsonb not null default '[]'::jsonb;
-- 25 MB per file (was 50 MB)
alter table public.plan_files drop constraint if exists plan_files_size_bytes_check;
alter table public.plan_files add constraint plan_files_size_bytes_check check (size_bytes > 0 and size_bytes <= 26214400);
-- the server sets the storage path right after the row is created
alter table public.plan_files drop constraint if exists plan_files_path_key;
create unique index if not exists plan_files_path_uidx on public.plan_files(path) where path <> 'pending';

drop policy if exists "Own files: change" on public.plan_files;
create policy "Own files: change" on public.plan_files for update to authenticated
  using (owner = auth.uid()) with check (owner = auth.uid());
grant update on public.plan_files to authenticated;

update storage.buckets set file_size_limit = 26214400 where id = 'plans';

-- 3) Extractions: one row per model run ------------------------------------------------
create table if not exists public.plan_extractions (
  id             uuid primary key default gen_random_uuid(),
  project_id     uuid not null references public.projects(id) on delete cascade,
  file_id        uuid not null references public.plan_files(id) on delete cascade,
  owner          uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_at     timestamptz not null default now(),
  page           int  not null default 0,
  provider       text not null,
  model          text not null,
  status         text not null check (status in ('ok','failed')),
  attempts       int,
  duration_ms    int,
  raw            jsonb,           -- the model's validated output, untouched
  plan           jsonb,           -- normalized plan (brixine.plan/1); answers are applied here
  attempt_errors jsonb,
  error          text check (char_length(error) <= 500)
);
create index if not exists plan_extractions_file_idx on public.plan_extractions(file_id, created_at desc);

-- 4) Questions the AI asks (at most 5 per extraction) ----------------------------------
create table if not exists public.plan_questions (
  id            uuid primary key default gen_random_uuid(),
  extraction_id uuid not null references public.plan_extractions(id) on delete cascade,
  project_id    uuid not null references public.projects(id) on delete cascade,
  owner         uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_at    timestamptz not null default now(),
  kind          text not null,
  prompt        text not null check (char_length(prompt) <= 400),
  options       jsonb not null default '[]'::jsonb,
  free_text     boolean not null default true,
  placeholder   text,
  region        jsonb,           -- what to highlight on the plan image
  target        jsonb,           -- which element the answer changes
  impact        real not null,
  rank          int  not null,
  status        text not null default 'open' check (status in ('open','answered','skipped','resolved')),
  answer        jsonb
);
create index if not exists plan_questions_extraction_idx on public.plan_questions(extraction_id, rank);

-- 5) Confirmed plan snapshots: insert-only, never updated ---------------------------------
create table if not exists public.plan_versions (
  id                   uuid primary key default gen_random_uuid(),
  project_id           uuid not null references public.projects(id) on delete cascade,
  owner                uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_at           timestamptz not null default now(),
  version              int  not null check (version >= 1),
  plan                 jsonb not null,
  plan_hash            text not null check (char_length(plan_hash) = 64),
  source_extraction_id uuid references public.plan_extractions(id) on delete set null,
  unique (project_id, version)
);
create index if not exists plan_versions_project_idx on public.plan_versions(project_id, version desc);

-- 6) Row level security: everyone sees only their own rows ------------------------------
alter table public.plan_extractions enable row level security;
alter table public.plan_questions   enable row level security;
alter table public.plan_versions    enable row level security;

drop policy if exists "Own extractions: read"   on public.plan_extractions;
drop policy if exists "Own extractions: add"    on public.plan_extractions;
drop policy if exists "Own extractions: change" on public.plan_extractions;
create policy "Own extractions: read"   on public.plan_extractions for select to authenticated using (owner = auth.uid());
create policy "Own extractions: add"    on public.plan_extractions for insert to authenticated
  with check (owner = auth.uid() and exists (select 1 from public.plan_files f where f.id = file_id and f.owner = auth.uid()));
create policy "Own extractions: change" on public.plan_extractions for update to authenticated
  using (owner = auth.uid()) with check (owner = auth.uid());

drop policy if exists "Own questions: read"   on public.plan_questions;
drop policy if exists "Own questions: add"    on public.plan_questions;
drop policy if exists "Own questions: change" on public.plan_questions;
create policy "Own questions: read"   on public.plan_questions for select to authenticated using (owner = auth.uid());
create policy "Own questions: add"    on public.plan_questions for insert to authenticated
  with check (owner = auth.uid() and exists (select 1 from public.plan_extractions e where e.id = extraction_id and e.owner = auth.uid()));
create policy "Own questions: change" on public.plan_questions for update to authenticated
  using (owner = auth.uid()) with check (owner = auth.uid());

-- Snapshots: read + insert only. No update/delete policy, so a confirmed version is locked.
drop policy if exists "Own versions: read" on public.plan_versions;
drop policy if exists "Own versions: add"  on public.plan_versions;
create policy "Own versions: read" on public.plan_versions for select to authenticated using (owner = auth.uid());
create policy "Own versions: add"  on public.plan_versions for insert to authenticated
  with check (owner = auth.uid() and exists (select 1 from public.projects p where p.id = project_id and p.owner = auth.uid()));

grant select, insert, update on public.plan_extractions to authenticated;
grant select, insert, update on public.plan_questions   to authenticated;
grant select, insert         on public.plan_versions    to authenticated;

-- 7) Keep projects.updated_at fresh -----------------------------------------------------
create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
drop trigger if exists projects_touch on public.projects;
create trigger projects_touch before update on public.projects for each row execute function public.touch_updated_at();

notify pgrst, 'reload schema';
