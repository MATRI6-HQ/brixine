// Client for the Brixine plan API (server/app.py). Errors always carry a human-readable message.
(() => {
  const B = window.Brixine, cfg = B.cfg;
  const base = (cfg.apiBase || '').replace(/\/$/, '');
  let health = null;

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
    if (!health) health = await B.wakeApi().catch(e => { throw wrap(e); });
    if (health.store !== 'supabase') return { 'X-Brixine-Guest': guestId() };
    if (!B.client) throw new ApiError('The plan server uses Supabase, but this page has no Supabase keys (js/config.js).', { retryable: false });
    let s;
    try { s = await B.guestSession(); } catch (error) { throw new ApiError(B.explain(error), { retryable: false }); }
    return { Authorization: 'Bearer ' + s.access_token };
  }

  async function parse(res) {
    let body = null;
    try { body = await res.json(); } catch { /* not JSON */ }
    if (res.ok && body && typeof body === 'object') return body;
    if (res.ok) throw new ApiError('The plan reader returned an invalid response. Please retry.');
    const e = body && body.error;
    throw new ApiError(e?.message || `The server answered ${res.status}.`, { code: e?.code, status: res.status, retryable: e?.retryable ?? res.status >= 500, details: e?.details });
  }

  async function get(path, withAuth = true) {
    try {
      const res = await fetch(base + path, { headers: withAuth ? await auth() : {}, signal: AbortSignal.timeout(90000) });
      return await parse(res);
    } catch (e) { throw wrap(e); }
  }
  async function post(path, body) {
    try {
      const res = await fetch(base + path, { method: 'POST', signal: AbortSignal.timeout(300000), headers: { 'Content-Type': 'application/json', ...(await auth()) }, body: JSON.stringify(body || {}) });
      return await parse(res);
    } catch (e) { throw wrap(e); }
  }
  function wrap(e) {
    if (e instanceof ApiError) return e;
    return new ApiError("Couldn't reach the Brixine plan reader. Check your connection and try again in a few minutes.", { code: 'offline' });
  }

  // Upload with real progress (fetch can't report upload progress).
  async function upload(projectId, file, projectName, onProgress) {
    const headers = await auth();
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('POST', `${base}/api/projects/${projectId}/files`);
      for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
      x.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
      x.timeout = 300000;
      x.ontimeout = () => reject(new ApiError('Upload timed out. Reload the project to check its status.'));
      if (health.store === 'local' && projectName) x.setRequestHeader('X-Project-Name', encodeURIComponent(projectName));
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
    health: async onSlow => (health = await B.wakeApi(onSlow).catch(e => { throw wrap(e); })),
    project(id, name, file) {
      const query = new URLSearchParams();
      if (file) query.set('file', file);
      if (health?.store === 'local' && name) query.set('name', name);
      return get('/api/projects/' + encodeURIComponent(id) + (query.size ? '?' + query : ''));
    },
    upload,
    reingest: id => post(`/api/files/${id}/ingest`),
    page: (id, page) => post(`/api/files/${id}/page`, { page }),
    extract: (id, page) => post(`/api/files/${id}/extract`, page == null ? {} : { page }),
    answer: (qid, body) => post(`/api/questions/${qid}/answer`, body),
    confirm: (pid, plan, extractionId) => post(`/api/projects/${pid}/confirm`, { plan, extraction_id: extractionId }),
    saveDraft: (pid, plan, extractionId, baseVersion) => post(`/api/projects/${pid}/draft`, { plan, extraction_id: extractionId || null, base_version: baseVersion || null }),
    discardDraft: pid => post(`/api/projects/${pid}/draft/discard`),
    saveWorkspace: (pid, patch) => post(`/api/projects/${pid}/workspace`, { patch }),
    submitRender: (pid, body) => post(`/api/projects/${pid}/renders`, body),
    renderStatus: id => get(`/api/renders/${id}`),
  };
})();
