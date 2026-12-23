-- Step 03 "Confirm the plan" (24 Dec 2026): autosaved drafts, and confirmed versions saved only
-- by the plan API after it has validated them.
--
-- SAFE ON THE LIVE SCHEMA: this only ADDS a table and a function. The API running now doesn't use
-- them, and the website keeps working. Safe to re-run.
--
--   public.plan_drafts           one working copy per project. Only the owner can see or change it.
--                                Deleted with the project. Size-capped.
--   public.brixine_save_version  the only way the new API saves a confirmed version. It checks the
--                                server secret (so only the API, after validating the plan, can call
--                                it), checks the project belongs to the caller, numbers the version in
--                                the database (no two saves get the same number) and never overwrites.
--
-- Run 20261224000002_lock_versions.sql AFTER the new API is live, to stop clients inserting
-- versions directly (bypassing the API's validation).
--
-- UNDO:
--   drop function if exists public.brixine_save_version(text, uuid, jsonb, text, uuid);
--   drop table if exists public.plan_drafts;

-- ---------------------------------------------------------------- drafts
create table if not exists public.plan_drafts (
  project_id         uuid primary key references public.projects(id) on delete cascade,
  owner              uuid not null default auth.uid() references auth.users(id) on delete cascade,
  plan               jsonb not null check (pg_catalog.pg_column_size(plan) <= 262144),   -- 256 KB
  base_extraction_id uuid references public.plan_extractions(id) on delete set null,
  base_version       int check (base_version >= 1),
  updated_at         timestamptz not null default now()
);
alter table public.plan_drafts enable row level security;
drop policy if exists "Own drafts: read"   on public.plan_drafts;
drop policy if exists "Own drafts: add"    on public.plan_drafts;
drop policy if exists "Own drafts: change" on public.plan_drafts;
drop policy if exists "Own drafts: delete" on public.plan_drafts;
create policy "Own drafts: read"   on public.plan_drafts for select to authenticated using (owner = auth.uid());
create policy "Own drafts: add"    on public.plan_drafts for insert to authenticated
  with check (owner = auth.uid() and exists (select 1 from public.projects p where p.id = project_id and p.owner = auth.uid()));
create policy "Own drafts: change" on public.plan_drafts for update to authenticated
  using (owner = auth.uid())
  with check (owner = auth.uid() and exists (select 1 from public.projects p where p.id = project_id and p.owner = auth.uid()));
create policy "Own drafts: delete" on public.plan_drafts for delete to authenticated using (owner = auth.uid());
revoke all on public.plan_drafts from anon;
grant select, insert, update, delete on public.plan_drafts to authenticated;
drop trigger if exists plan_drafts_touch on public.plan_drafts;
create trigger plan_drafts_touch before update on public.plan_drafts for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------- confirmed versions
-- Versions stay insert-only (no update or delete policy) and go when the project is deleted.
-- Returns the version row as JSON plus "created": false when the plan equals the latest version.
create or replace function public.brixine_save_version(p_secret text, p_project uuid, p_plan jsonb, p_hash text,
                                                       p_extraction uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  uid    uuid := auth.uid();
  v_latest public.plan_versions;
  v_row    public.plan_versions;
  cap    int := private.setting_int('max_versions_per_user', 100);
begin
  if not private.server_ok(p_secret) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if uid is null or p_project is null or p_plan is null or pg_catalog.jsonb_typeof(p_plan) <> 'object'
     or p_hash is null or p_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'bad request' using errcode = '22023';
  end if;
  if pg_catalog.pg_column_size(p_plan) > 262144 then
    raise exception 'This plan is too large to save.' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.projects p where p.id = p_project and p.owner = uid) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_extraction is not null and not exists (
      select 1 from public.plan_extractions e where e.id = p_extraction and e.project_id = p_project and e.owner = uid) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  -- one save at a time per project, so two saves never get the same number
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('save_version:' || p_project::text));
  select * into v_latest from public.plan_versions v where v.project_id = p_project order by v.version desc limit 1;
  if found and v_latest.plan_hash = p_hash then
    return pg_catalog.to_jsonb(v_latest) || '{"created": false}'::jsonb;
  end if;
  if (select count(*) from public.plan_versions v where v.owner = uid) >= cap then
    raise exception 'This account has reached % saved plan versions. Delete an old project to save more.', cap
      using errcode = 'P0001';
  end if;
  insert into public.plan_versions (project_id, owner, version, plan, plan_hash, source_extraction_id)
  values (p_project, uid, coalesce(v_latest.version, 0) + 1, p_plan, p_hash, p_extraction)
  returning * into v_row;
  return pg_catalog.to_jsonb(v_row) || '{"created": true}'::jsonb;
end $$;
revoke all on function public.brixine_save_version(text, uuid, jsonb, text, uuid) from public, anon;
grant execute on function public.brixine_save_version(text, uuid, jsonb, text, uuid) to authenticated;

notify pgrst, 'reload schema';
