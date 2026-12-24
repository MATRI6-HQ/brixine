// Database checks for the Supabase migrations, on an in-memory Postgres (PGlite) with small
// stand-ins for Supabase's auth and storage schemas. Not part of `node --test tests/js`.
// Run:  npm i --no-save @electric-sql/pglite  &&  node tests/sql/migrations.test.mjs
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'fs';
import { createHash } from 'crypto';
import assert from 'assert/strict';
let failures = 0;
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
const R = join(dirname(fileURLToPath(import.meta.url)), '../../supabase/');
const db = new PGlite();
const strip = s => s.replace(/^\s*notify pgrst.*$/mg, '');
await db.exec(`
create role anon; create role authenticated; create role service_role;

create schema auth; create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.uid', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;
create schema storage; grant usage on schema storage to anon, authenticated;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, metadata jsonb);
alter table storage.objects enable row level security;
grant select, insert, update, delete on storage.objects to authenticated;
create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
grant execute on function storage.foldername(text) to authenticated;`);
const files = ['schema.sql', 'migrations/20261216000001_plan_pipeline.sql', 'migrations/20261223000001_ai_daily_limits.sql',
  'migrations/20261223000002_guest_caps_consent_leads.sql'];
for (const f of files) { await db.exec(strip(readFileSync(R + f, 'utf8'))); console.log('ran', f); }
for (const f of files.slice(2)) await db.exec(strip(readFileSync(R + f, 'utf8')));   // re-run safe
console.log('re-ran new migrations ok');
const secret = 's'.repeat(40);
await db.query(`insert into private.settings values ('server_secret_sha256',$1),('max_projects_per_user','2'),('max_files_per_project','2')`,
  [createHash('sha256').update(secret).digest('hex')]);
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
await db.query(`insert into auth.users values ($1),($2)`, [A, B]);
const as = async (uid, role, q, p = []) => { await db.exec(`set role ${role}; select set_config('request.uid','${uid}',false);`);
  try { return await db.query(q, p); } finally { await db.exec('reset role'); } };
const MUST_FAIL = /must fail/;
const tryq = async (label, fn) => {
  const want = MUST_FAIL.test(label) ? 'refused' : 'allowed';
  let got, detail = '';
  try { const r = await fn(); got = 'allowed'; detail = r?.rows?.[0] ? JSON.stringify(r.rows[0]).slice(0, 80) : ''; }
  catch (e) { got = 'refused'; detail = e.message.slice(0, 100); }
  if (got !== want) failures++;
  console.log(got === want ? 'pass' : 'FAIL', `${label}: ${got}`, detail);
};
// project cap = 2
for (const n of [1, 2, 3]) await tryq(`A project #${n}${n === 3 ? ' over the cap (must fail)' : ''}`, () => as(A, 'authenticated', `insert into public.projects (id, name, privacy_version) values (gen_random_uuid(), 'P${n}', '2026-12-23') returning privacy_accepted_at is not null as stamped`));
await tryq('B project #1 (own cap)', () => as(B, 'authenticated', `insert into public.projects (id, name) values (gen_random_uuid(), 'B1') returning privacy_accepted_at`));
await tryq('client cannot fake consent time', () => as(B, 'authenticated', `insert into public.projects (id, name, privacy_version, privacy_accepted_at) values (gen_random_uuid(), 'B2', 'v1', '2000-01-01') returning extract(year from privacy_accepted_at) as yr`));
const pid = (await as(A, 'authenticated', `select id from public.projects order by created_at limit 1`)).rows[0].id;
for (const n of [1, 2, 3]) await tryq(`A file #${n} in one project${n === 3 ? ' over the cap (must fail)' : ''}`, () => as(A, 'authenticated', `insert into public.plan_files (id, project_id, file_name, file_type, size_bytes, path) values (gen_random_uuid(), $1, 'a.pdf', 'pdf', 1000, 'x' || random()) returning id`, [pid]));
// storage cap
await tryq('A uploads own object', () => as(A, 'authenticated', `insert into storage.objects (bucket_id, name) values ('plans', '${A}/p/f.pdf') returning name`));
await tryq('A uploads into B folder (must fail)', () => as(A, 'authenticated', `insert into storage.objects (bucket_id, name) values ('plans', '${B}/p/f.pdf')`));
await db.query(`insert into storage.objects (bucket_id, name) select 'plans', '${A}/p/' || g || '.png' from generate_series(1, 400) g`);
await tryq('A object #402 over the cap (must fail)', () => as(A, 'authenticated', `insert into storage.objects (bucket_id, name) values ('plans', '${A}/p/z.pdf')`));
await tryq('B still uploads', () => as(B, 'authenticated', `insert into storage.objects (bucket_id, name) values ('plans', '${B}/p/f.pdf') returning name`));
// leads
await tryq('anon lead via function, right secret', () => as(A, 'anon', `select public.brixine_submit_lead($1, $2::jsonb)`, [secret, JSON.stringify({ name: 'T', email: 'T@Example.com', privacy_version: '2026-12-23' })]));
await tryq('anon lead via function, wrong secret (must fail)', () => as(A, 'anon', `select public.brixine_submit_lead($1, '{"name":"x","email":"x@y.zz"}'::jsonb)`, ['w'.repeat(40)]));
await tryq('direct insert before lock (old site)', () => as(A, 'anon', `insert into public.leads (name, email) values ('Old', 'old@site.com')`));
console.log(JSON.stringify((await db.query(`select email, privacy_version, privacy_accepted_at is not null stamped from public.leads order by created_at`)).rows));
await db.exec(strip(readFileSync(R + 'migrations/20261223000003_lock_leads.sql', 'utf8'))); console.log('ran lock_leads');
await tryq('direct insert after lock (must fail)', () => as(A, 'anon', `insert into public.leads (name, email) values ('Bot', 'bot@x.com')`));
await tryq('lead via function after lock', () => as(A, 'anon', `select public.brixine_submit_lead($1, '{"name":"N","email":"n@x.com"}'::jsonb)`, [secret]));
await tryq('guest reads private settings (must fail)', () => as(A, 'authenticated', `select * from private.settings`));
await tryq('guest calls setting_int (must fail)', () => as(A, 'authenticated', `select private.setting_int('x', 1)`));
// ---- migration 4
await db.exec(strip(readFileSync(R + 'migrations/20261223000004_small_hardening.sql', 'utf8')));
await db.exec(strip(readFileSync(R + 'migrations/20261223000004_small_hardening.sql', 'utf8')));
console.log('ran small_hardening twice');
console.log('bucket', JSON.stringify((await db.query(`select allowed_mime_types from storage.buckets where id='plans'`)).rows[0]));
const pidB = (await as(B, 'authenticated', `select id from public.projects limit 1`)).rows[0].id;
const fidA = (await as(A, 'authenticated', `select id from public.plan_files limit 1`)).rows[0].id;
const cols = (await db.query(`select string_agg(column_name||':'||is_nullable||':'||coalesce(column_default,''), ', ') c from information_schema.columns where table_name='plan_extractions' and table_schema='public'`)).rows[0].c;
console.log('extraction cols:', cols.slice(0, 400));
const pidA = (await as(A, 'authenticated', `select project_id from public.plan_files where id=$1`, [fidA])).rows[0].project_id;
const ins = (proj) => as(A, 'authenticated', `insert into public.plan_extractions (project_id, file_id, provider, model, status) values ($1, $2, 'p', 'm', 'ok') returning id`, [proj, fidA]);
await tryq('extraction for own file + its project', () => ins(pidA));
await tryq('extraction pointing at B project (must fail)', () => ins(pidB));
const pidA2 = (await as(A, 'authenticated', `select id from public.projects where id <> $1 limit 1`, [pidA])).rows[0].id;
await tryq('extraction pointing at another own project (must fail)', () => ins(pidA2));
await tryq('move own file to B project (must fail)', () => as(A, 'authenticated', `update public.plan_files set project_id=$1 where id=$2 returning id`, [pidB, fidA]));
await tryq('touch_updated_at still works', () => as(A, 'authenticated', `update public.projects set name='Renamed' where id=$1 returning updated_at is not null as ok`, [pidA]));

// ---- daily limits (brixine_claim)
await db.exec('reset role');
const L = u => JSON.stringify([{ scope: 'user', key: u, limit: 2 }, { scope: 'ip', key: 'h1', limit: 3 }, { scope: 'global', key: 'all', limit: 4 }]);
const claim = async (s, u, role = 'authenticated') => (await as(A, role, `select public.brixine_claim($1,'ai_read',$2::jsonb) r`, [s, L(u)])).rows[0].r;
const got = [];
for (const u of ['a', 'a', 'a', 'b', 'c']) got.push(await claim(secret, u));
if (got.join(',') !== 'ok,ok,user,ok,ip') failures++;
console.log(got.join(',') === 'ok,ok,user,ok,ip' ? 'pass' : 'FAIL', 'claims a,a,a,b,c ->', got.join(','));
await tryq('claim with a wrong secret (must fail)', () => claim('w'.repeat(40), 'z'));
await tryq('guest reads the counters (must fail)', () => as(A, 'authenticated', 'select * from private.usage'));
await tryq('guest resets the counters (must fail)', () => as(A, 'authenticated', 'delete from private.usage'));

// ---- step 03: drafts and confirmed versions (20261224000001, 20261224000002)
for (const f of ['migrations/20261224000001_plan_drafts_and_versions.sql', 'migrations/20261224000001_plan_drafts_and_versions.sql'])
  await db.exec(strip(readFileSync(R + f, 'utf8')));
console.log('ran plan_drafts_and_versions twice');
const exA = (await as(A, 'authenticated', `select id from public.plan_extractions where project_id=$1 limit 1`, [pidA])).rows[0].id;
const H = c => c.repeat(64);
await tryq('A saves a draft of own project', () => as(A, 'authenticated', `insert into public.plan_drafts (project_id, plan) values ($1, '{"a":1}') returning project_id`, [pidA]));
await tryq('A updates own draft', () => as(A, 'authenticated', `update public.plan_drafts set plan='{"a":2}' where project_id=$1 returning updated_at is not null as ok`, [pidA]));
await tryq('B saves a draft into A project (must fail)', () => as(B, 'authenticated', `insert into public.plan_drafts (project_id, plan) values ($1, '{"b":1}')`, [pidA]));
const seen = await as(B, 'authenticated', `select count(*)::int n from public.plan_drafts`);
if (seen.rows[0].n !== 0) failures++;
console.log(seen.rows[0].n === 0 ? 'pass' : 'FAIL', 'B sees none of A drafts:', seen.rows[0].n);
const chg = await as(B, 'authenticated', `update public.plan_drafts set plan='{"x":1}' returning 1`);
if (chg.rows.length) failures++;
console.log(!chg.rows.length ? 'pass' : 'FAIL', 'B changes A draft: 0 rows');
await tryq('anon reads drafts (must fail)', () => as(A, 'anon', `select * from public.plan_drafts`));
await tryq('draft over 256 KB (must fail)', () => as(A, 'authenticated', `update public.plan_drafts set plan=jsonb_build_object('x', (select string_agg(md5(g::text), '') from generate_series(1, 20000) g)) where project_id=$1 returning 1`, [pidA]));
const save = (uid, proj, hash, ex = null, s = secret) => as(uid, 'authenticated', `select public.brixine_save_version($1, $2, '{"k":1}'::jsonb, $3, $4) r`, [s, proj, hash, ex]);
const r1 = (await save(A, pidA, H('a'), exA)).rows[0].r, r1b = (await save(A, pidA, H('a'))).rows[0].r, r2 = (await save(A, pidA, H('b'))).rows[0].r;
const okv = r1.version === 1 && r1.created === true && r1b.version === 1 && r1b.created === false && r2.version === 2 && r2.created === true;
if (!okv) failures++;
console.log(okv ? 'pass' : 'FAIL', 'versions: new=1, same plan keeps 1, changed=2 ->', r1.version, r1b.created, r2.version);
await tryq('save version with a wrong secret (must fail)', () => save(A, pidA, H('c'), null, 'w'.repeat(40)));
await tryq('B saves a version into A project (must fail)', () => save(B, pidA, H('d')));
await tryq('A saves with B-project extraction mix (must fail)', () => save(A, pidA2, H('e'), exA));
await tryq('save version with a bad hash (must fail)', () => save(A, pidA, 'nothex'));
await tryq('A changes a confirmed version (must fail)', async () => { const r = await as(A, 'authenticated', `update public.plan_versions set plan='{}' where project_id=$1 returning 1`, [pidA]); if (!r.rows.length) throw new Error('0 rows'); return r; });
await db.query(`insert into private.settings values ('max_versions_per_user','3')`);
await tryq('A version #3 within the cap', () => save(A, pidA, H('f')));
await tryq('A version #4 over the cap (must fail)', () => save(A, pidA, H('9')));
await tryq('direct version insert before lock (old API)', () => as(A, 'authenticated', `insert into public.plan_versions (project_id, version, plan, plan_hash) values ($1, 50, '{}', $2) returning version`, [pidA2, H('1')]));
await db.exec(strip(readFileSync(R + 'migrations/20261224000002_lock_versions.sql', 'utf8'))); console.log('ran lock_versions');
await tryq('direct version insert after lock (must fail)', () => as(A, 'authenticated', `insert into public.plan_versions (project_id, version, plan, plan_hash) values ($1, 51, '{}', $2)`, [pidA2, H('2')]));
await db.query(`delete from private.settings where key='max_versions_per_user'`);
await tryq('save via function after lock', () => save(A, pidA2, H('3')));
await tryq('A still reads own versions', async () => { const r = await as(A, 'authenticated', `select count(*)::int n from public.plan_versions`); if (r.rows[0].n < 4) throw new Error('n=' + r.rows[0].n); return r; });
const bv = await as(B, 'authenticated', `select count(*)::int n from public.plan_versions`);
if (bv.rows[0].n !== 0) failures++;
console.log(bv.rows[0].n === 0 ? 'pass' : 'FAIL', 'B sees none of A versions:', bv.rows[0].n);
// ---- steps 04-08 (20261225000001): workspace, renders, image limits
for (let i = 0; i < 2; i++) await db.exec(strip(readFileSync(R + 'migrations/20261225000001_steps_4_8.sql', 'utf8')));
console.log('ran steps_4_8 twice');
await tryq('A saves own workspace', () => as(A, 'authenticated', `insert into public.project_workspace (project_id, data) values ($1, '{"ui_step":4}') returning project_id`, [pidA]));
await tryq('A updates own workspace', () => as(A, 'authenticated', `update public.project_workspace set data='{"ui_step":5}' where project_id=$1 returning updated_at is not null as ok`, [pidA]));
await tryq('B writes a workspace into A project (must fail)', () => as(B, 'authenticated', `insert into public.project_workspace (project_id, data) values ($1, '{}')`, [pidA]));
await tryq('workspace that is not an object (must fail)', () => as(A, 'authenticated', `update public.project_workspace set data='[1]' where project_id=$1 returning 1`, [pidA]));
await tryq('anon reads workspaces (must fail)', () => as(A, 'anon', `select * from public.project_workspace`));
{
  const n = (await as(B, 'authenticated', `select count(*)::int n from public.project_workspace`)).rows[0].n;
  const c = await as(B, 'authenticated', `update public.project_workspace set data='{}' returning 1`);
  if (n !== 0 || c.rows.length) failures++;
  console.log(n === 0 && !c.rows.length ? 'pass' : 'FAIL', 'B neither sees nor changes A workspace:', n, c.rows.length);
}
//@@RENDERS@@
await as(A, 'authenticated', `delete from public.projects where id=$1`, [pidA]);
const gone = (await db.query(`select (select count(*) from public.plan_versions where project_id=$1)::int v, (select count(*) from public.plan_drafts where project_id=$1)::int d, (select count(*) from public.project_workspace where project_id=$1)::int w`, [pidA])).rows[0];
if (gone.v || gone.d || gone.w) failures++;
console.log(!gone.v && !gone.d && !gone.w ? 'pass' : 'FAIL', 'deleting the project removes its versions, draft and workspace', JSON.stringify(gone));

const lead = (await db.query(`select privacy_version from public.leads where email='t@example.com'`)).rows[0];
assert.equal(lead.privacy_version, '2026-12-23');
console.log(failures ? failures + ' check(s) FAILED' : 'all database checks passed');
process.exit(failures ? 1 : 0);
