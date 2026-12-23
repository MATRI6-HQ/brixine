-- Small hardening from the security audit (23 Dec 2026): L1, L8, L12.
-- SAFE ON THE LIVE SCHEMA: tightens checks that the website and API already satisfy:
--   * every object the Lab or API stores uses one of the five content types below
--     (js/lab.js EXT map, server/brixine/service.py CONTENT_TYPES, page images image/png);
--   * the API and Lab always write rows whose project belongs to the same user.
-- Safe to re-run.
--
-- UNDO: re-run the matching blocks of 20261216000001_plan_pipeline.sql, and
--   update storage.buckets set allowed_mime_types = null where id = 'plans';

-- L1: the plans bucket accepts plan files and images only (no HTML or SVG served from our domain).
update storage.buckets
   set allowed_mime_types = array['application/pdf', 'application/dxf', 'application/acad', 'image/png', 'image/jpeg']
 where id = 'plans';

-- L8: fixed search_path (Supabase linter); now() resolves from pg_catalog.
create or replace function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at = pg_catalog.now(); return new; end $$;

-- L12: a row's project must be the user's own project too.
drop policy if exists "Own files: change" on public.plan_files;
create policy "Own files: change" on public.plan_files for update to authenticated
  using (owner = auth.uid())
  with check (owner = auth.uid() and exists (select 1 from public.projects p where p.id = plan_files.project_id and p.owner = auth.uid()));

drop policy if exists "Own extractions: add" on public.plan_extractions;
create policy "Own extractions: add" on public.plan_extractions for insert to authenticated
  with check (owner = auth.uid()
              and exists (select 1 from public.plan_files f where f.id = file_id and f.owner = auth.uid() and f.project_id = plan_extractions.project_id));

drop policy if exists "Own questions: add" on public.plan_questions;
create policy "Own questions: add" on public.plan_questions for insert to authenticated
  with check (owner = auth.uid()
              and exists (select 1 from public.plan_extractions e where e.id = extraction_id and e.owner = auth.uid() and e.project_id = plan_questions.project_id));

notify pgrst, 'reload schema';
