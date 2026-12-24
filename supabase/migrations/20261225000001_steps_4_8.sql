-- Steps 04-08 (25 Dec 2026): 3D model, survey, inspiration, room renders, edit by typing.
--
-- SAFE ON THE LIVE SCHEMA: only ADDS tables, functions and a policy, and widens two checks. The
-- website and API running now don't use any of it. Safe to re-run. Run AFTER all earlier migrations.
--
--   public.project_workspace   the steps 04-08 working state of a project (current step, 3D heights,
--                              survey answers, chosen style, liked images, saved views). Owner only.
--   public.renders             every AI render and edit, linked to ONE confirmed plan version. Owners
--                              can read their own; nobody can write them except the plan API, through
--                              the brixine_render_* functions below, which check the server secret.
--   public.brixine_claim       now also counts 'image' (daily limits for renders, retries included).
--   storage                    the per-guest object cap goes from 400 to a setting (default 1500),
--                              since every render keeps its view, mask and result.
--
-- Deleting a project deletes its workspace and renders (on delete cascade); the Lab already removes
-- every stored file under <user>/<project>/, renders and views included.
--
-- UNDO (in this order):
--   drop function if exists public.brixine_render_create(text, uuid, jsonb);
--   drop function if exists public.brixine_render_update(text, uuid, jsonb, text);
--   drop function if exists public.brixine_render_lease(text, uuid, int);
--   drop table if exists public.renders;
--   drop table if exists public.project_workspace;
--   -- brixine_claim back to two kinds: re-run 20261223000001_ai_daily_limits.sql
--   -- object cap back to 400: re-run the "Plans: upload own" block of 20261223000002_guest_caps_consent_leads.sql

-- ---------------------------------------------------------------- working state
create table if not exists public.project_workspace (
  project_id uuid primary key references public.projects(id) on delete cascade,
  owner      uuid not null default auth.uid() references auth.users(id) on delete cascade,
  data       jsonb not null default '{}'::jsonb check (pg_catalog.jsonb_typeof(data) = 'object' and pg_catalog.pg_column_size(data) <= 65536),
  updated_at timestamptz not null default now()
);
alter table public.project_workspace enable row level security;
drop policy if exists "Own workspace: read"   on public.project_workspace;
drop policy if exists "Own workspace: add"    on public.project_workspace;
drop policy if exists "Own workspace: change" on public.project_workspace;
drop policy if exists "Own workspace: delete" on public.project_workspace;
create policy "Own workspace: read"   on public.project_workspace for select to authenticated using (owner = auth.uid());
create policy "Own workspace: add"    on public.project_workspace for insert to authenticated
  with check (owner = auth.uid() and exists (select 1 from public.projects p where p.id = project_id and p.owner = auth.uid()));
create policy "Own workspace: change" on public.project_workspace for update to authenticated
  using (owner = auth.uid())
  with check (owner = auth.uid() and exists (select 1 from public.projects p where p.id = project_id and p.owner = auth.uid()));
create policy "Own workspace: delete" on public.project_workspace for delete to authenticated using (owner = auth.uid());
revoke all on public.project_workspace from anon;
grant select, insert, update, delete on public.project_workspace to authenticated;
drop trigger if exists project_workspace_touch on public.project_workspace;
create trigger project_workspace_touch before update on public.project_workspace for each row execute function public.touch_updated_at();
