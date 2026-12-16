// Client for the Brixine plan API (server/app.py). Errors always carry a human-readable message.
(() => {
  const B = window.Brixine, cfg = B.cfg;
  const base = (cfg.apiBase || '').replace(/\/$/, '');
  let session = null, health = null;

  class ApiError extends Error {
    constructor(message, { code = 'error', status = 0, retryable = true, details = null } = {}) {
      super(message); Object.assign(this, { code, status, retryable, details });
    }
  }

  function guestId() {
    let id = localStorage.getItem('brixine-guest');
    if (!id) { id = crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2); localStorage.setItem('brixine-guest', id); }
    return id;
  }

  // In Supabase mode the server needs the visitor's own sign-in token (row level security).
  async function auth() {
    if (!health) health = await get('/api/health', false);
    if (health.store !== 'supabase') return { 'X-Brixine-Guest': guestId() };
    if (!B.client) throw new ApiError('The plan server uses Supabase, but this page has no Supabase keys (js/config.js).', { retryable: false });
    let { data: { session: s } } = await B.client.auth.getSession();
    if (!s) {
      const { data, error } = await B.client.auth.signInAnonymously();
      if (error) throw new ApiError(B.explain(error), { retryable: false });
      s = data.session;
    }
    session = s;
    return { Authorization: 'Bearer ' + s.access_token };
  }

  async function parse(res) {
    let body = null;
    try { body = await res.json(); } catch { /* not JSON */ }
    if (res.ok) return body;
    const e = body && body.error;
    throw new ApiError(e?.message || `The server answered ${res.status}.`, { code: e?.code, status: res.status, retryable: e?.retryable ?? res.status >= 500, details: e?.details });
  }

  async function get(path, withAuth = true) {
    try {
      const res = await fetch(base + path, { headers: withAuth ? await auth() : {} });
      return await parse(res);
    } catch (e) { throw wrap(e); }
  }
  async function post(path, body) {
    try {
      const res = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(await auth()) }, body: JSON.stringify(body || {}) });
      return await parse(res);
    } catch (e) { throw wrap(e); }
  }
  function wrap(e) {
    if (e instanceof ApiError) return e;
    return new ApiError("Couldn't reach the Brixine plan server. Check your connection, or start it with: python server/app.py", { code: 'offline' });
  }

  // Upload with real progress (fetch can't report upload progress).
  async function upload(projectId, file, projectName, onProgress) {
    const headers = await auth();
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('POST', `${base}/api/projects/${projectId}/files`);
      for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
      x.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
      if (projectName) x.setRequestHeader('X-Project-Name', encodeURIComponent(projectName));
      x.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
      x.upload.onprogress = e => e.lengthComputable && onProgress(e.loaded / e.total);
      x.upload.onload = () => onProgress(1);
      x.onload = () => parse(new Response(x.responseText, { status: x.status, headers: { 'Content-Type': 'application/json' } })).then(resolve, reject);
      x.onerror = () => reject(new ApiError('The upload was interrupted. Check your connection and try again.', { code: 'network' }));
      x.send(file);
    });
  }

  window.BrixineAPI = {
    ApiError,
    health: async () => (health = await get('/api/health', false)),
    project: (id, name) => get(`/api/projects/${id}` + (name ? '?name=' + encodeURIComponent(name) : '')),
    upload,
    reingest: id => post(`/api/files/${id}/ingest`),
    page: (id, page) => post(`/api/files/${id}/page`, { page }),
    extract: (id, page) => post(`/api/files/${id}/extract`, page == null ? {} : { page }),
    answer: (qid, body) => post(`/api/questions/${qid}/answer`, body),
    confirm: (pid, plan, extractionId) => post(`/api/projects/${pid}/confirm`, { plan, extraction_id: extractionId }),
  };
})();
