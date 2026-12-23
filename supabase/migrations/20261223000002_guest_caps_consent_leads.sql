-- M1/M2/M3 (security audit, 23 Dec 2026): per-guest caps, privacy consent, leads through the API.
-- Run AFTER 20261223000001_ai_daily_limits.sql (uses the private schema and private.server_ok).
--
-- SAFE ON THE LIVE SCHEMA: only adds columns (nullable), triggers, one function and a stricter
-- storage upload policy. The current website keeps working:
--   * the caps are far above what a real visitor uses (and existing rows are never touched);
--   * the consent columns are optional; the trigger only stamps the time when a version is sent;
--   * leads can still be inserted directly until 20261223000003_lock_leads.sql is run.
-- Safe to re-run.
--
-- Change a cap later without a migration, e.g.:
--   insert into private.settings values ('max_projects_per_user', '30')
--   on conflict (key) do update set value = excluded.value;

create schema if not exists private;

create or replace function private.setting_int(p_key text, p_default int) returns int
language sql stable security definer set search_path = '' as $$
  select coalesce((select s.value::int from private.settings s where s.key = p_key), p_default);
$$;
revoke all on function private.setting_int(text, int) from public, anon, authenticated;

-- ---------------------------------------------------------------- caps per guest (M2)
create or replace function private.cap_projects() returns trigger
language plpgsql security definer set search_path = '' as $$
declare lim int := private.setting_int('max_projects_per_user', 20);
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('cap_projects:' || new.owner::text));
  if (select count(*) from public.projects p where p.owner = new.owner) >= lim then
    raise exception 'You can have up to % projects. Delete one you no longer need, then try again.', lim
      using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke all on function private.cap_projects() from public, anon, authenticated;
drop trigger if exists cap_projects on public.projects;
create trigger cap_projects before insert on public.projects for each row execute function private.cap_projects();

create or replace function private.cap_plan_files() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  per_user  int    := private.setting_int('max_files_per_user', 40);
  per_proj  int    := private.setting_int('max_files_per_project', 10);
  max_bytes bigint := private.setting_int('max_upload_mb_per_user', 300)::bigint * 1048576;
  n int; n_proj int; used bigint;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('cap_files:' || new.owner::text));
  select count(*), coalesce(sum(f.size_bytes), 0), count(*) filter (where f.project_id = new.project_id)
    into n, used, n_proj from public.plan_files f where f.owner = new.owner;
  if n_proj >= per_proj then
    raise exception 'A project can hold up to % files. Start a new project for more.', per_proj using errcode = 'P0001';
  end if;
  if n >= per_user or used + new.size_bytes > max_bytes then
    raise exception 'You have reached the upload limit for a guest (% files or % MB). Delete old projects to make room.',
      per_user, max_bytes / 1048576 using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke all on function private.cap_plan_files() from public, anon, authenticated;
drop trigger if exists cap_plan_files on public.plan_files;
create trigger cap_plan_files before insert on public.plan_files for each row execute function private.cap_plan_files();

-- Storage: a guest's folder holds at most N objects (originals, page images and thumbnails).
-- With the bucket's 25 MB file limit this bounds what one guest can store, whatever the
-- browser claims about file sizes. Function in public so the policy can call it; it only
-- answers about the caller's own folder.
create or replace function public.brixine_my_object_count() returns int
language sql stable security definer set search_path = '' as $$
  select count(*)::int from storage.objects o
  where o.bucket_id = 'plans' and (storage.foldername(o.name))[1] = auth.uid()::text;
$$;
revoke all on function public.brixine_my_object_count() from public, anon;
grant execute on function public.brixine_my_object_count() to authenticated;

drop policy if exists "Plans: upload own" on storage.objects;
create policy "Plans: upload own" on storage.objects for insert to authenticated
  with check (bucket_id = 'plans' and (storage.foldername(name))[1] = auth.uid()::text
              and public.brixine_my_object_count() < 400);

-- ---------------------------------------------------------------- privacy consent (M3)
alter table public.projects add column if not exists privacy_version     text check (char_length(privacy_version) <= 20);
alter table public.projects add column if not exists privacy_accepted_at timestamptz;
alter table public.leads    add column if not exists privacy_version     text check (char_length(privacy_version) <= 20);
alter table public.leads    add column if not exists privacy_accepted_at timestamptz;

-- The time comes from the database, never from the browser.
create or replace function private.stamp_privacy() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and old.privacy_version is not distinct from new.privacy_version then
    new.privacy_accepted_at := old.privacy_accepted_at;
  else
    new.privacy_accepted_at := case when new.privacy_version is null then null else pg_catalog.now() end;
  end if;
  return new;
end $$;
revoke all on function private.stamp_privacy() from public, anon, authenticated;
drop trigger if exists stamp_privacy on public.projects;
create trigger stamp_privacy before insert or update on public.projects for each row execute function private.stamp_privacy();
drop trigger if exists stamp_privacy on public.leads;
create trigger stamp_privacy before insert on public.leads for each row execute function private.stamp_privacy();

-- ---------------------------------------------------------------- leads through the API (M1)
-- The API verifies Turnstile and rate-limits by IP, then calls this with the server secret.
create or replace function public.brixine_submit_lead(p_secret text, p_lead jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.server_ok(p_secret) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  insert into public.leads (name, email, phone, role, company, city, message, wants_demo, source, page, referrer, privacy_version)
  values (p_lead->>'name', pg_catalog.lower(p_lead->>'email'), p_lead->>'phone', p_lead->>'role', p_lead->>'company',
          p_lead->>'city', p_lead->>'message', coalesce((p_lead->>'wants_demo')::boolean, false),
          coalesce(p_lead->>'source', 'home'), p_lead->>'page', p_lead->>'referrer', p_lead->>'privacy_version');
end $$;
revoke all on function public.brixine_submit_lead(text, jsonb) from public;
grant execute on function public.brixine_submit_lead(text, jsonb) to anon, authenticated;

notify pgrst, 'reload schema';
