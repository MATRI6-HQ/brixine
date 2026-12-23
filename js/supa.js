// Thin wrapper around Supabase. If the keys are missing or Supabase is unreachable,
// pages fall back to "demo mode" and keep data in this browser only.
(() => {
  const cfg = window.BRIXINE_CONFIG || {};
  const ready = !!(cfg.supabaseUrl && cfg.supabaseKey && window.supabase);
  const client = ready ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: 'brixine-auth' }
  }) : null;

  const clean = (v, max) => (v == null ? null : String(v).trim().slice(0, max) || null);
  const apiBase = (cfg.apiBase || '').replace(/\/$/, '');
  const PRIVACY_VERSION = '2026-12-23';   // matches privacy.html and the server

  // The plan API's /api/health, fetched once per page. It also wakes the free server
  // (cold start can take a minute) and says whether the CAPTCHA is switched on.
  let healthP = null;
  function apiHealth() {
    if (!healthP) {
      healthP = fetch(apiBase + '/api/health', { signal: AbortSignal.timeout(60000), cache: 'no-store' })
        .then(r => (r.ok ? r.json() : Promise.reject(new Error('health ' + r.status))))
        .catch(e => { healthP = null; throw e; });
    }
    return healthP;
  }

  // Keep trying while the free server wakes up (it sleeps when idle; waking takes up to a
  // minute or two). onSlow runs once if it isn't answering after 3 s, to show "getting ready".
  async function wakeApi(onSlow, tries = 4) {
    const slow = setTimeout(() => onSlow && onSlow(), 3000);
    try {
      for (let i = 0; ; i++) {
        try { return await apiHealth(); } catch (e) {
          if (i >= tries - 1) throw e;
          await new Promise(r => setTimeout(r, 2000 * (i + 1)));
        }
      }
    } finally { clearTimeout(slow); }
  }

  // Cloudflare Turnstile: a one-time token proving a person is here. Usually invisible;
  // a small box appears only if Cloudflare wants a click. Each token works once.
  let tsLoad = null;
  function captchaToken(siteKey, host) {
    tsLoad ||= new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      s.async = true; s.onload = resolve; s.onerror = () => { tsLoad = null; reject(new Error("Couldn't load the security check. Check your connection.")); };
      document.head.append(s);
    });
    return tsLoad.then(() => new Promise((resolve, reject) => {
      const box = document.createElement('div');
      box.className = 'captcha-box';
      (host || document.body).append(box);
      const done = fn => v => { setTimeout(() => { try { window.turnstile.remove(id); } catch {} box.remove(); }, 0); fn(v); };
      const id = window.turnstile.render(box, {
        sitekey: siteKey, appearance: 'interaction-only', action: host ? 'lead' : 'guest',
        callback: done(resolve),
        'error-callback': done(() => reject(new Error('The security check failed. Reload the page and try again.'))),
        'timeout-callback': done(() => reject(new Error('The security check timed out. Please try again.')))
      });
    }));
  }

  // The visitor's guest session (Supabase anonymous sign-in), with a CAPTCHA token when it's on.
  async function guestSession() {
    let { data: { session } } = await client.auth.getSession();
    if (session) return session;
    let options;
    const h = await apiHealth().catch(() => null);   // no API answer: try without; Supabase says if a token is needed
    if (h?.turnstile_site_key) options = { captchaToken: await captchaToken(h.turnstile_site_key) };
    const { data, error } = await client.auth.signInAnonymously(options ? { options } : undefined);
    if (error) throw Object.assign(error, { stage: 'auth' });
    return data.session;
  }
  const emailOk = v => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v || '');

  async function submitLead(data, source = 'home') {
    const row = {
      name: clean(data.name, 120), email: clean(data.email, 200)?.toLowerCase(),
      phone: clean(data.phone, 40), role: clean(data.role, 80), company: clean(data.company, 160),
      city: clean(data.city, 120), message: clean(data.message, 2000),
      wants_demo: !!data.wants_demo, source,
      page: location.pathname.split('/').pop() || 'index.html',
      referrer: document.referrer ? clean(new URL(document.referrer).origin, 300) : null
    };
    // Through the API whenever there is one (CAPTCHA check + per-network limit); on the live
    // site leads can't be written directly. A static local preview without the API falls back.
    const h = await apiHealth().catch(() => null);
    if (!h && apiBase) throw new Error("Couldn't reach Brixine. Check your connection and try again in a minute.");
    if (h) {
      const body = { ...row, consent: !!data.consent, website: data.website || '' };
      if (h.turnstile_site_key) body.captcha_token = await captchaToken(h.turnstile_site_key, data.captchaHost);
      const res = await fetch(apiBase + '/api/leads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
      if (!res.ok) {
        const e = (await res.json().catch(() => null))?.error;
        throw new Error(e?.message || 'The contact form is unavailable right now. Please try again later.');
      }
      return { demo: false };
    }
    if (!client) {
      const all = JSON.parse(localStorage.getItem('brixine-demo-leads') || '[]');
      all.push({ ...row, created_at: new Date().toISOString() });
      localStorage.setItem('brixine-demo-leads', JSON.stringify(all));
      return { demo: true };
    }
    // No .select() on purpose: the public can add leads but never read them.
    const { error } = await client.from('leads').insert({ ...row, privacy_version: data.consent ? PRIVACY_VERSION : null });
    if (error) throw error;
    return { demo: false };
  }

  // Turn Supabase errors into a plain sentence that says what to fix.
  function explain(err) {
    let m = err?.message ?? err ?? '';
    if (typeof m !== 'string') m = m.message || JSON.stringify(m);
    const code = err?.code || '', status = err?.status;
    if (!m && (status === 401 || status === 403)) m = 'permission denied';
    if (!m && status === 404) m = 'could not find the table';
    if (/failed to fetch|network|load failed/i.test(m)) return "Couldn't reach Supabase. Check your internet connection, and that the project isn't paused.";
    if (code === 'PGRST205' || code === '42P01' || /could not find the table|does not exist/i.test(m)) return "The database isn't set up yet: run supabase/schema.sql in the Supabase SQL Editor.";
    if (code === '42501' || /row-level security|permission denied/i.test(m)) return "The website isn't allowed to use this table yet: run supabase/grants.sql in the Supabase SQL Editor.";
    if (code === '23514' || /check constraint/i.test(m)) return 'One of the fields is too long or not in the right format.';
    if (/invalid api key|apikey|jwt/i.test(m)) return 'The Supabase key in js/config.js is wrong or was changed.';
    if (/captcha/i.test(m)) return 'The security check failed or expired. Reload the page and try again.';
    if (code === 'P0001') return m.slice(0, 200);   // a limit, with its own plain message
    if (/anonymous/i.test(m)) return 'Anonymous sign-ins are off: Supabase → Authentication → Sign In / Providers.';
    return m.slice(0, 160) || 'Unknown error.';
  }

  function contact(value) {
    try {
      if (value) sessionStorage.setItem('brixine-contact', JSON.stringify(value));
      return JSON.parse(sessionStorage.getItem('brixine-contact') || 'null');
    } catch { return null; }
  }
  window.Brixine = { contact, client, ready, cfg, submitLead, emailOk, clean, explain, apiHealth, wakeApi, captchaToken, guestSession, PRIVACY_VERSION };
})();
