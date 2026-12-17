// Thin wrapper around Supabase. If the keys are missing or Supabase is unreachable,
// pages fall back to "demo mode" and keep data in this browser only.
(() => {
  const cfg = window.BRIXINE_CONFIG || {};
  const ready = !!(cfg.supabaseUrl && cfg.supabaseKey && window.supabase);
  const client = ready ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: 'brixine-auth' }
  }) : null;

  const clean = (v, max) => (v == null ? null : String(v).trim().slice(0, max) || null);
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
    if (!client) {
      if (cfg.apiBase) throw new Error('The contact form is unavailable. Please retry later.');
      const all = JSON.parse(localStorage.getItem('brixine-demo-leads') || '[]');
      all.push({ ...row, created_at: new Date().toISOString() });
      localStorage.setItem('brixine-demo-leads', JSON.stringify(all));
      return { demo: true };
    }
    // No .select() on purpose: the public can add leads but never read them.
    const { error } = await client.from('leads').insert(row);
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
    if (/anonymous/i.test(m)) return 'Anonymous sign-ins are off: Supabase → Authentication → Sign In / Providers.';
    return m.slice(0, 160) || 'Unknown error.';
  }

  function contact(value) {
    try {
      if (value) sessionStorage.setItem('brixine-contact', JSON.stringify(value));
      return JSON.parse(sessionStorage.getItem('brixine-contact') || 'null');
    } catch { return null; }
  }
  window.Brixine = { contact, client, ready, cfg, submitLead, emailOk, clean, explain };
})();
