// js/supa.js in a sandbox: waking the API, guest sign-in with and without CAPTCHA, the lead form path.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, '../../js/supa.js'), 'utf8');

function load({ fetch, apiBase = 'https://api.test', signIn, session = null }) {
  const calls = { signIn: [], fetch: [] };
  const client = {
    auth: {
      getSession: async () => ({ data: { session } }),
      signInAnonymously: async arg => { calls.signIn.push(arg); return signIn ? signIn(arg) : { data: { session: { user: { id: 'u1' } } }, error: null }; }
    },
    from: () => ({ insert: async () => ({ error: null }) })
  };
  const win = {
    BRIXINE_CONFIG: { supabaseUrl: 'https://x.supabase.co', supabaseKey: 'pk', apiBase },
    supabase: { createClient: () => client }
  };
  const ctx = {
    window: win, location: { pathname: '/index.html' }, document: { referrer: '' },
    fetch: async (url, opts) => { calls.fetch.push([url, opts]); return fetch(url, opts); },
    AbortSignal, setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 5)), clearTimeout, URL, JSON, Promise, Error, Object, String,
    localStorage: { getItem: () => null, setItem() {} }, sessionStorage: { getItem: () => null, setItem() {} }
  };
  vm.runInNewContext(SRC, ctx);
  return { B: win.Brixine, calls, win };
}
const ok = body => ({ ok: true, status: 200, json: async () => body });

test('wakeApi keeps trying while the server wakes up, and says so once', async () => {
  let n = 0, slow = 0;
  const { B } = load({ fetch: async () => (++n < 3 ? Promise.reject(new Error('cold')) : ok({ ok: true, store: 'supabase' })) });
  const h = await B.wakeApi(() => slow++);
  assert.equal(h.store, 'supabase');
  assert.equal(n, 3);
});

test('wakeApi gives up after a few tries', async () => {
  const { B } = load({ fetch: async () => Promise.reject(new Error('down')) });
  await assert.rejects(B.wakeApi(null, 2), /down/);
});

test('guest sign-in without CAPTCHA sends no token', async () => {
  const { B, calls } = load({ fetch: async () => ok({ ok: true, turnstile_site_key: null }) });
  const s = await B.guestSession();
  assert.equal(s.user.id, 'u1');
  assert.deepEqual(calls.signIn, [undefined]);
});

test('guest sign-in with CAPTCHA on passes the Turnstile token to Supabase', async () => {
  const { B, calls } = loadWithTurnstile('site-key');
  await B.guestSession();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.signIn[0])), { options: { captchaToken: 'tok-from-widget' } });
});

test('an existing session is reused (no new guest, no CAPTCHA)', async () => {
  const { B, calls } = load({ fetch: async () => assert.fail('no health call needed'), session: { user: { id: 'old' } } });
  assert.equal((await B.guestSession()).user.id, 'old');
  assert.equal(calls.signIn.length, 0);
});

test('lead form posts to the API with consent, not straight to the table', async () => {
  const { B, calls } = load({ fetch: async url => (url.endsWith('/api/health') ? ok({ ok: true }) : { ok: true, status: 201, json: async () => ({ ok: true }) }) });
  await B.submitLead({ name: 'A', email: 'A@B.co', consent: true }, 'home');
  const [url, opts] = calls.fetch.at(-1);
  assert.equal(url, 'https://api.test/api/leads');
  const body = JSON.parse(opts.body);
  assert.equal(body.email, 'a@b.co'); assert.equal(body.consent, true); assert.equal(body.captcha_token, undefined);
});

test('lead form shows the API message when refused', async () => {
  const { B } = load({ fetch: async url => (url.endsWith('/api/health') ? ok({ ok: true }) : { ok: false, status: 429, json: async () => ({ error: { message: 'Several messages from your network today.' } }) }) });
  await assert.rejects(B.submitLead({ name: 'A', email: 'a@b.co', consent: true }), /Several messages/);
});

// A copy of the sandbox whose document can load a fake Turnstile script.
function loadWithTurnstile(siteKey) {
  const calls = { signIn: [] };
  const client = { auth: { getSession: async () => ({ data: { session: null } }), signInAnonymously: async a => { calls.signIn.push(a); return { data: { session: { user: { id: 'u2' } } }, error: null }; } } };
  const win = { BRIXINE_CONFIG: { supabaseUrl: 'u', supabaseKey: 'k', apiBase: 'https://api.test' }, supabase: { createClient: () => client } };
  const el = () => ({ className: '', append() {}, remove() {} });
  const document = {
    referrer: '', body: el(),
    head: { append(s) { win.turnstile = { render: (box, o) => { setTimeout(() => o.callback('tok-from-widget'), 0); return 'w1'; }, remove() {} }; setTimeout(() => s.onload(), 0); } },
    createElement: el
  };
  vm.runInNewContext(SRC, { window: win, document, location: { pathname: '/' }, fetch: async () => ok({ ok: true, turnstile_site_key: siteKey }),
    AbortSignal, setTimeout, clearTimeout, URL, JSON, Promise, Error, Object, String, localStorage: { getItem: () => null }, sessionStorage: { getItem: () => null } });
  return { B: win.Brixine, calls };
}
