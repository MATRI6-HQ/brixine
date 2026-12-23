-- H1 (security audit, 23 Dec 2026): daily limits on AI plan reads, kept in the database so a
-- server restart doesn't reset them.
--
-- SAFE ON THE LIVE SCHEMA: this only ADDS a private schema, two tables and two functions.
-- The current website and API don't call them, so nothing changes for users until the new API
-- is deployed. Safe to re-run.
--
-- Who can touch the counters:
--   * Website visitors (anon / authenticated, including guests): nothing. The "private" schema
--     is not granted to them and is not exposed by the Supabase API.
--   * The plan API: only through public.brixine_claim(), which checks a server secret. Only a
--     SHA-256 hash of that secret is stored here (private.settings), so reading this database
--     doesn't reveal it. Without the secret, the function refuses, so nobody can drain or reset
--     the counters by calling it directly.
--
-- After running this file, store the hash of the API's secret (see server/ENVIRONMENT.md):
--   insert into private.settings (key, value) values ('server_secret_sha256', '<hex hash>')
--   on conflict (key) do update set value = excluded.value;

create schema if not exists private;
revoke all on schema private from public;
revoke all on schema private from anon, authenticated;

create table if not exists private.settings (
  key   text primary key,
  value text not null
);
revoke all on private.settings from public, anon, authenticated;

-- One row per day, limit scope and key (a user id, a hashed IP address, or 'all').
create table if not exists private.usage (
  day   date not null,
  scope text not null check (char_length(scope) <= 40),
  key   text not null check (char_length(key) <= 128),
  count int  not null default 0 check (count >= 0),
  primary key (day, scope, key)
);
revoke all on private.usage from public, anon, authenticated;

create or replace function private.server_ok(p_secret text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(pg_catalog.length(p_secret) >= 32, false) and exists (
    select 1 from private.settings s
    where s.key = 'server_secret_sha256'
      and s.value = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_secret, 'UTF8')), 'hex'));
$$;
revoke all on function private.server_ok(text) from public, anon, authenticated;

-- Claim one unit of a daily allowance. p_limits is checked in order, e.g.
--   [{"scope":"user","key":"<uuid>","limit":10},{"scope":"ip","key":"<hash>","limit":30},
--    {"scope":"global","key":"all","limit":150}]
-- Returns 'ok' (and counts one use in every scope), or the first scope that is used up
-- (and counts nothing). Days follow India time.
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
  if p_kind not in ('ai_read', 'lead') or pg_catalog.jsonb_typeof(p_limits) <> 'array'
     or pg_catalog.jsonb_array_length(p_limits) not between 1 and 5 then
    raise exception 'bad request' using errcode = '22023';
  end if;
  -- One claim at a time per kind, so two requests can't both take the last unit.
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

notify pgrst, 'reload schema';
