// Steps 04-08 of the plan workspace: shared state, autosave and navigation.
// Each step registers itself (js/steps/model-step.js, survey.js, styles.js, rooms.js, edit.js).
// Everything the user chooses is autosaved to the server (project_workspace, owner only) and to this
// device, so a refresh comes back to the same step with the same choices.
(() => {
  const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
  const steps = {};
  let ctx = null, st = null, ws = {}, loaded = false, current = 0;
  const STAGE = { 4: 'sModel', 5: 'sSurvey', 6: 'sStyle', 7: 'sRooms', 8: 'sEdit' };

  /* ---------------------------------------------------------------- autosave */
  const localKey = () => 'brixine-ws-' + ctx.S.pid;
  let pending = {}, timer = null, saving = null, failedAt = 0;
  function note(text, cls) { $$('[data-saved]').forEach(n => { n.textContent = text; n.className = 'mono st-saved ' + (cls || ''); }); }
  function writeLocal(synced) { try { localStorage.setItem(localKey(), JSON.stringify({ data: ws, at: Date.now(), synced })); } catch {} }
  function save(patch, { now = false } = {}) {
    if (!loaded) return;
    Object.assign(ws, patch); Object.assign(pending, patch);
    writeLocal(false);
    clearTimeout(timer); timer = setTimeout(flush, now ? 0 : 900);
    if (Object.keys(patch).some(k => k !== 'ui_step')) note('Saving…');
  }
  async function flush() {
    if (!Object.keys(pending).length) return;
    if (saving) { clearTimeout(timer); timer = setTimeout(flush, 600); return; }
    const patch = pending; pending = {};
    saving = ctx.API.saveWorkspace(ctx.S.pid, patch)
      .then(() => { if (!Object.keys(pending).length) { writeLocal(true); note('Saved · ' + new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }), 'good'); } })
      .catch(e => {
        if (e.code === 'bad_workspace') { note("Not saved: " + e.message, 'warn'); return; }
        pending = { ...patch, ...pending }; failedAt = Date.now();
        note('Saved on this device. Retrying…', 'warn');
        clearTimeout(timer); timer = setTimeout(flush, e.code === 'rate_limit' ? 4000 : 8000);
      })
      .finally(() => { saving = null; });
  }
  addEventListener('beforeunload', e => { if (Object.keys(pending).length) { flush(); e.preventDefault(); } });
  addEventListener('pagehide', () => flush());

  /* ---------------------------------------------------------------- state */
  function load(state) {
    st = state;
    const server = state.workspace || {}, serverAt = Date.parse(state.workspace_updated_at || 0) || 0;
    let local = null;
    try { local = JSON.parse(localStorage.getItem(localKey()) || 'null'); } catch {}
    // the device copy wins only if it has changes the server never got
    if (local && local.data && !local.synced && local.at > serverAt) { ws = { ...server, ...local.data }; loaded = true; pending = { ...local.data }; timer = setTimeout(flush, 500); }
    else { ws = { ...server }; loaded = true; }
    for (const s of Object.values(steps)) s.loaded && s.loaded(state);
  }
  const version = () => ctx.S.version;
  // Steps 07-08 are offered only when the server has a real image service (never the offline stand-in live).
  const imagesOn = () => !!(ctx && ctx.S.health && ctx.S.health.images && ctx.S.health.images.enabled);
  function resumeStep() {
    let n = +ws.ui_step || 0;
    const q = +new URLSearchParams(location.search).get('step');
    if (q >= 4 && q <= 8) n = q;
    if (n >= 7 && !imagesOn()) n = 6;
    return n >= 4 && n <= 8 && STAGE[n] ? n : 0;
  }

  // Only the walk-through and room cameras use WebGL. Keep the upload and
  // editor independent of the viewer, including when resuming a saved project.
  let viewerLoad, navigation = 0;
  function loadViewer() {
    // Classic scripts share THREE and must execute in order. A retry can
    // reuse the scripts that already loaded successfully.
    const load = src => new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.onload = resolve;
      script.onerror = () => { script.remove(); reject(new Error('Could not load ' + src)); };
      document.head.append(script);
    });
    return viewerLoad ||= (async () => {
      if (!window.THREE) await load('vendor/three.min.js');
      await load('vendor/three-addons.min.js');
      await load('js/model3d/viewer.js');
      if (!window.ModelViewer) throw new Error('The 3D viewer is unavailable.');
    })().catch(e => { viewerLoad = null; throw e; });
  }

  async function go(n, opts = {}) {
    const request = ++navigation;
    if (!version()) { ctx.showDone(); return; }
    if (n >= 7 && !imagesOn()) n = 6;
    const s = steps[n]; if (!s) return;
    if ((n === 4 || n === 7) && !window.ModelViewer) {
      try { await loadViewer(); }
      catch (e) {
        if (request === navigation) ctx.alertBox("Couldn't open the 3D viewer.", e.message, () => go(n, opts));
        return;
      }
      if (request !== navigation) return;
    }
    ctx.hideAlert();
    ctx.stage(STAGE[n], n);
    current = n;
    s.show(opts);
    save({ ui_step: n });
    const p = new URLSearchParams(location.search); p.set('step', n); history.replaceState(null, '', location.pathname + '?' + p);
  }
  function shown(step, id) {
    ++navigation; // Returning to the editor cancels pending viewer navigation.
    for (const [n, s] of Object.entries(steps)) if (+n !== step && s.hide) s.hide();
    if (step < 4) { const p = new URLSearchParams(location.search); if (p.has('step')) { p.delete('step'); history.replaceState(null, '', location.pathname + '?' + p); } }
  }
  function versionChanged(v) { for (const s of Object.values(steps)) s.versionChanged && s.versionChanged(v); }

  document.addEventListener('click', e => { const b = e.target.closest('[data-go]'); if (b && ctx) { e.preventDefault(); go(+b.dataset.go); } });

  /* ---------------------------------------------------------------- shared 3D viewer */
  // One WebGL viewer for steps 04 and 07, moved between them (phones dislike several contexts).
  let viewer = null, viewerKey = '';
  function getViewer(host) {
    if (!viewer) viewer = new window.ModelViewer(host, { furniture: ws.model?.furniture !== false });
    else viewer.attach(host);
    const v = version(), key = v.id + '|' + JSON.stringify(ws.model?.heights || {});
    if (key !== viewerKey) {
      if (viewerKey.split('|')[0] !== String(v.id)) viewer.walkPlaced = false;   // a new plan version: start again
      viewer.load(v.plan, { heights: ws.model?.heights }); viewerKey = key;
    }
    viewer.setFurniture(ws.model?.furniture !== false);
    return viewer;
  }
  function rebuildViewer() { viewerKey = ''; }

  /* ---------------------------------------------------------------- plan drawing (SVG) */
  // A clean drawing of a plan version: rooms, walls with their openings, and optional dots per room.
  function planSVG(plan, { dots = [], highlightWall = null, cls = '' } = {}) {
    const G = window.PlanGeo, esc = ctx.esc;
    const xs = [], ys = [];
    for (const w of plan.walls) { xs.push(w.a[0], w.b[0]); ys.push(w.a[1], w.b[1]); }
    for (const r of plan.rooms) for (const p of r.polygon) { xs.push(p[0]); ys.push(p[1]); }
    if (!xs.length) return '';
    const pad = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * 0.05;
    const x0 = Math.min(...xs) - pad, y0 = Math.min(...ys) - pad, W = Math.max(...xs) - x0 + pad, H = Math.max(...ys) - y0 + pad;
    const u = Math.max(W, H) / 400;   // one "screen pixel" in plan units at 400 px
    let out = `<svg class="psvg ${cls}" viewBox="${x0} ${y0} ${W} ${H}" role="img" aria-label="Floor plan">`;
    out += plan.rooms.map(r => `<polygon class="p-room" points="${r.polygon.map(p => p.join(',')).join(' ')}"/>`).join('');
    out += plan.walls.map(w => `<line class="p-wall${w.id === highlightWall ? ' hi' : ''}" x1="${w.a[0]}" y1="${w.a[1]}" x2="${w.b[0]}" y2="${w.b[1]}" stroke-width="${Math.max(w.thickness || 0, u * 3)}"/>`).join('');
    for (const o of plan.openings || []) {
      const seg = G.openingSegment(plan, o); if (!seg) continue;
      const w = plan.walls.find(x => x.id === o.wall_id), th = Math.max((w && w.thickness) || 0, u * 3) + u;
      out += `<line class="p-gap" x1="${seg[0][0]}" y1="${seg[0][1]}" x2="${seg[1][0]}" y2="${seg[1][1]}" stroke-width="${th}"/>`;
      if (o.kind === 'window') out += `<line class="p-win" x1="${seg[0][0]}" y1="${seg[0][1]}" x2="${seg[1][0]}" y2="${seg[1][1]}" stroke-width="${u * 2.2}"/>`;
    }
    for (const d of dots) {
      out += `<g class="p-dot${d.cls ? ' ' + d.cls : ''}" data-id="${esc(d.id)}" tabindex="0" role="button" aria-label="${esc(d.label)}" transform="translate(${d.x} ${d.y}) scale(${u})">` +
        `<circle class="ring" r="16"/><circle class="core" r="9"/>${d.count ? `<text class="cnt" y="3.5">${d.count}</text>` : ''}<text class="lbl" y="30">${esc(d.label)}</text></g>`;
    }
    return out + '</svg>';
  }
  // Room centre for a dot (inside L-shaped rooms too)
  function roomPoint(r) {
    const G = window.PlanGeo, c = G.centroid(r.polygon);
    if (G.inside(c, r.polygon)) return c;
    return window.BrixineModel.labelPoint(r.polygon);
  }

  window.BrixineSteps = {
    register(n, s) { steps[n] = s; },
    init(c) { ctx = c; for (const s of Object.values(steps)) s.init && s.init(c, window.BrixineSteps); },
    load, resumeStep, go, shown, save, versionChanged, flush,
    get ws() { return ws; }, get state() { return st; }, get current() { return current; },
    version, imagesOn, getViewer, rebuildViewer, planSVG, roomPoint,
  };
})();
