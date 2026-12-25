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
-- UNDO (run in this order; deletes the steps 04-08 data):
--   drop policy if exists "Plans: upload own" on storage.objects;
--   create policy "Plans: upload own" on storage.objects for insert to authenticated
--     with check (bucket_id = 'plans' and (storage.foldername(name))[1] = auth.uid()::text
--                 and public.brixine_my_object_count() < 400);
--   drop function if exists public.brixine_object_cap();
--   drop function if exists public.brixine_render_create(text, uuid, jsonb);
--   drop function if exists public.brixine_render_update(text, uuid, jsonb, text);
--   drop function if exists public.brixine_render_lease(text, uuid, int);
--   drop table if exists public.renders;
--   drop table if exists public.project_workspace;
--   then re-run 20261223000001_ai_daily_limits.sql (brixine_claim back to 'ai_read' and 'lead' only).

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

-- ---------------------------------------------------------------- AI images (renders and edits)
-- One row per AI image request. Owners read their own rows; there is no insert / update / delete policy,
-- so browsers can't write them. The plan API writes them through the three functions below.
create table if not exists public.renders (
  id              uuid primary key,
  project_id      uuid not null references public.projects(id) on delete cascade,
  owner           uuid not null references auth.users(id) on delete cascade,
  plan_version_id uuid not null references public.plan_versions(id) on delete cascade,
  plan_version    int  not null check (plan_version >= 1),
  room_id         text not null check (char_length(room_id) between 1 and 64),
  room_name       text check (char_length(room_name) <= 80),
  kind            text not null check (kind in ('render', 'edit')),
  parent_id       uuid references public.renders(id) on delete set null,
  request_key     text not null check (request_key ~ '^[0-9a-f]{64}$'),
  status          text not null check (status in ('queued', 'rendering', 'retrying', 'done', 'failed')),
  style           text check (char_length(style) <= 40),
  prompt          text check (char_length(prompt) <= 4000),
  edit_text       text check (char_length(edit_text) <= 300),
  camera          jsonb check (camera is null or pg_catalog.pg_column_size(camera) <= 2048),
  view_path       text check (char_length(view_path) <= 300),
  mask_path       text check (char_length(mask_path) <= 300),
  result_path     text check (char_length(result_path) <= 300),
  overlay_path    text check (char_length(overlay_path) <= 300),
  provider        text check (char_length(provider) <= 40),
  model           text check (char_length(model) <= 80),
  job             jsonb not null default '{}'::jsonb check (pg_catalog.pg_column_size(job) <= 4096),
  attempts        int  not null default 0 check (attempts between 0 and 5),
  cost_usd        numeric(8, 4) not null default 0 check (cost_usd >= 0),
  check_result    jsonb not null default '{}'::jsonb check (pg_catalog.pg_column_size(check_result) <= 16384),
  mismatch        boolean,
  error           text check (char_length(error) <= 300),
  error_code      text check (char_length(error_code) <= 40),
  lease_until     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (project_id, request_key)
);
create index if not exists renders_project_idx on public.renders (project_id, created_at desc);
create index if not exists renders_owner_idx on public.renders (owner);
alter table public.renders enable row level security;
drop policy if exists "Own renders: read" on public.renders;
create policy "Own renders: read" on public.renders for select to authenticated using (owner = auth.uid());
revoke all on public.renders from anon, authenticated;
grant select on public.renders to authenticated;
drop trigger if exists renders_touch on public.renders;
create trigger renders_touch before update on public.renders for each row execute function public.touch_updated_at();

-- Make a render row (the API has already checked the upload and the plan version). One row per
-- (project, request_key): the same request again returns the existing row with "created": false,
-- so a double click or a refresh never starts (or pays for) a second job.
create or replace function public.brixine_render_create(p_secret text, p_project uuid, p_row jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  uid  uuid := auth.uid();
  v_row public.renders;
  cap  int := private.setting_int('max_renders_per_user', 600);
begin
  if not private.server_ok(p_secret) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if uid is null or p_project is null or p_row is null or pg_catalog.jsonb_typeof(p_row) <> 'object'
     or (p_row->>'project_id')::uuid is distinct from p_project then
    raise exception 'bad request' using errcode = '22023';
  end if;
  if not exists (select 1 from public.projects p where p.id = p_project and p.owner = uid)
     or not exists (select 1 from public.plan_versions v where v.id = (p_row->>'plan_version_id')::uuid and v.project_id = p_project)
     or (p_row->>'parent_id' is not null and not exists (
           select 1 from public.renders r where r.id = (p_row->>'parent_id')::uuid and r.project_id = p_project)) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('render_create:' || p_project::text));
  select * into v_row from public.renders r where r.project_id = p_project and r.request_key = p_row->>'request_key';
  if found then
    return pg_catalog.to_jsonb(v_row) || '{"created": false}'::jsonb;
  end if;
  if (select count(*) from public.renders r where r.owner = uid) >= cap then
    raise exception 'This account has reached its limit of AI images. Delete an old project to make more.' using errcode = 'P0001';
  end if;
  insert into public.renders (id, project_id, owner, plan_version_id, plan_version, room_id, room_name, kind, parent_id,
                              request_key, status, style, prompt, edit_text, camera, view_path, mask_path, provider,
                              model, job, attempts, cost_usd, check_result)
  values ((p_row->>'id')::uuid, p_project, uid, (p_row->>'plan_version_id')::uuid,
          (select v.version from public.plan_versions v where v.id = (p_row->>'plan_version_id')::uuid),
          p_row->>'room_id', p_row->>'room_name', p_row->>'kind', (p_row->>'parent_id')::uuid,
          p_row->>'request_key', 'queued', p_row->>'style', p_row->>'prompt', p_row->>'edit_text', p_row->'camera',
          p_row->>'view_path', p_row->>'mask_path', p_row->>'provider', p_row->>'model', '{}'::jsonb, 0, 0,
          coalesce(p_row->'check_result', '{}'::jsonb))
  returning * into v_row;
  return pg_catalog.to_jsonb(v_row) || '{"created": true}'::jsonb;
end $$;
revoke all on function public.brixine_render_create(text, uuid, jsonb) from public;
grant execute on function public.brixine_render_create(text, uuid, jsonb) to authenticated;

-- Change the fields the API may change (never the plan link, room, prompt or files of the view).
-- p_expect: only when the row still has that status (null = any). Returns the row, or null.
create or replace function public.brixine_render_update(p_secret text, p_id uuid, p_fields jsonb, p_expect text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  v_row public.renders;
begin
  if not private.server_ok(p_secret) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if uid is null or p_id is null or pg_catalog.jsonb_typeof(p_fields) <> 'object'
     or exists (select 1 from pg_catalog.jsonb_object_keys(p_fields) k
                where k not in ('status', 'attempts', 'job', 'cost_usd', 'result_path', 'overlay_path', 'check_result',
                                'mismatch', 'error', 'error_code', 'lease_until')) then
    raise exception 'bad request' using errcode = '22023';
  end if;
  update public.renders r set
    status       = case when p_fields ? 'status'       then p_fields->>'status' else r.status end,
    attempts     = case when p_fields ? 'attempts'     then (p_fields->>'attempts')::int else r.attempts end,
    job          = case when p_fields ? 'job'          then coalesce(p_fields->'job', '{}'::jsonb) else r.job end,
    cost_usd     = case when p_fields ? 'cost_usd'     then (p_fields->>'cost_usd')::numeric else r.cost_usd end,
    result_path  = case when p_fields ? 'result_path'  then p_fields->>'result_path' else r.result_path end,
    overlay_path = case when p_fields ? 'overlay_path' then p_fields->>'overlay_path' else r.overlay_path end,
    check_result = case when p_fields ? 'check_result' then coalesce(p_fields->'check_result', '{}'::jsonb) else r.check_result end,
    mismatch     = case when p_fields ? 'mismatch'     then (p_fields->>'mismatch')::boolean else r.mismatch end,
    error        = case when p_fields ? 'error'        then p_fields->>'error' else r.error end,
    error_code   = case when p_fields ? 'error_code'   then p_fields->>'error_code' else r.error_code end,
    lease_until  = case when p_fields ? 'lease_until'  then (p_fields->>'lease_until')::timestamptz else r.lease_until end
  where r.id = p_id and r.owner = uid and (p_expect is null or r.status = p_expect)
  returning * into v_row;
  if not found then
    return null;
  end if;
  return pg_catalog.to_jsonb(v_row);
end $$;
revoke all on function public.brixine_render_update(text, uuid, jsonb, text) from public;
grant execute on function public.brixine_render_update(text, uuid, jsonb, text) to authenticated;

-- Take the row for p_seconds, so only one status request at a time polls the image service and saves
-- the result (no double download, no double retry). Returns the row, or null when someone else has it.
create or replace function public.brixine_render_lease(p_secret text, p_id uuid, p_seconds int)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  v_row public.renders;
begin
  if not private.server_ok(p_secret) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if uid is null or p_id is null or p_seconds is null or p_seconds not between 5 and 300 then
    raise exception 'bad request' using errcode = '22023';
  end if;
  update public.renders r set lease_until = pg_catalog.now() + pg_catalog.make_interval(secs => p_seconds)
  where r.id = p_id and r.owner = uid and r.status in ('queued', 'rendering', 'retrying')
    and (r.lease_until is null or r.lease_until < pg_catalog.now())
  returning * into v_row;
  if not found then
    return null;
  end if;
  return pg_catalog.to_jsonb(v_row);
end $$;
revoke all on function public.brixine_render_lease(text, uuid, int) from public;
grant execute on function public.brixine_render_lease(text, uuid, int) to authenticated;

-- ---------------------------------------------------------------- daily limits: add 'image'
-- Same function as 20261223000001, with one more kind. Image limits (12 / 20 / 60 by default) are
-- sent by the API from its env settings; retries claim too.
create or replace function public.brixine_claim(p_secret text, p_kind text, p_limits jsonb)
returns text language plpgsql security definer set search_path = '' as $$
declare
  d    date := (pg_catalog.now() at time zone 'Asia/Kolkata')::date;
  item record;
  used int;
begin
  if not private.server_ok(p_secret) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_kind not in ('ai_read', 'lead', 'image') or pg_catalog.jsonb_typeof(p_limits) <> 'array'
     or pg_catalog.jsonb_array_length(p_limits) not between 1 and 5 then
    raise exception 'bad request' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('brixine_claim:' || p_kind));
  for item in
    select e->>'scope' as scope, e->>'key' as key, (e->>'limit')::int as lim
    from pg_catalog.jsonb_array_elements(p_limits) with ordinality as t(e, n) order by n
  loop
    if item.scope is null or item.key is null or item.lim is null then
      raise exception 'bad request' using errcode = '22023';
    end if;
    select u.count into used from private.usage u
    where u.day = d and u.scope = p_kind || ':' || item.scope and u.key = item.key;
    if coalesce(used, 0) >= item.lim then
      return item.scope;
    end if;
  end loop;
  for item in select e->>'scope' as scope, e->>'key' as key from pg_catalog.jsonb_array_elements(p_limits) e loop
    insert into private.usage as u (day, scope, key, count) values (d, p_kind || ':' || item.scope, item.key, 1)
    on conflict (day, scope, key) do update set count = u.count + 1;
  end loop;
  delete from private.usage where day < d - 40;
  return 'ok';
end $$;
revoke all on function public.brixine_claim(text, text, jsonb) from public;
grant execute on function public.brixine_claim(text, text, jsonb) to anon, authenticated;

-- ---------------------------------------------------------------- storage cap per guest
-- Every AI image keeps its 3D view, mask, result and check picture, so 400 files is too few.
-- The cap is a setting (private.settings 'max_objects_per_user', default 1500), read through a small
-- function because policies run as the guest, who can't read private settings.
create or replace function public.brixine_object_cap() returns int
language sql stable security definer set search_path = '' as $$
  select private.setting_int('max_objects_per_user', 1500);
$$;
revoke all on function public.brixine_object_cap() from public, anon;
grant execute on function public.brixine_object_cap() to authenticated;
drop policy if exists "Plans: upload own" on storage.objects;
create policy "Plans: upload own" on storage.objects for insert to authenticated
  with check (bucket_id = 'plans' and (storage.foldername(name))[1] = auth.uid()::text
              and public.brixine_my_object_count() < public.brixine_object_cap());

notify pgrst, 'reload schema';
