// Step 04: the 3D model, built in code from the confirmed plan version.
(() => {
  const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
  const M = window.BrixineModel;
  let ctx, S, viewer = null, holdDir = null;

  function heights() { return M.cleanHeights(S.ws.model?.heights); }
  const hset = () => S.ws.model?.heights || {};

  function show() {
    const v = S.version(), plan = v.plan;
    const noScale = !M.metresPerPx(plan);
    $('#mNoScale').hidden = !noScale; $('#mGrid').hidden = noScale;
    $('#mLede').textContent = noScale ? 'Plan v' + v.version + ' has no scale yet.' :
      `Built in code from plan v${v.version} (confirmed ${new Date(v.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}): walls with their thickness, real door and window openings, floors and room names. Nothing here is AI.`;
    if (noScale) return showNoScale(plan);
    viewer = S.getViewer($('#mStage'));
    viewer.opts.onMove = null;
    const view = S.ws.model?.view || 'dollhouse';
    setView(view, true);
    fillHeights(); renderRooms();
    $('#mFurn').checked = S.ws.model?.furniture !== false;
  }
  function hide() { holdDir = null; }

  function setView(view, quiet) {
    if (!viewer) return;
    if (view === 'walk' && viewer.mode !== 'walk') { if (!viewer.walkPlaced) viewer.placeWalker(); viewer.walk.eye = 1.6; viewer.walk.fov = 62; }
    viewer.setMode(view);
    $$('.m-views button').forEach(b => b.setAttribute('aria-pressed', b.dataset.view === view));
    $('#mPad').hidden = view !== 'walk';
    $('#mHint').textContent = view === 'walk'
      ? (window.ModelViewer.mobile ? 'Drag to look around · use the arrows to walk · walls stop you' : 'Drag to look around · W A S D or arrow keys to walk · walls stop you')
      : view === 'top' ? 'Drag to move · scroll or pinch to zoom' : 'Drag to turn · scroll or pinch to zoom · right-drag or two fingers to move';
    if (!quiet) saveModel({ view });
  }
  function saveModel(patch) { S.save({ model: { ...(S.ws.model || {}), ...patch } }); }

  function fillHeights() {
    const h = heights(), set = hset(), f = $('#mHeights');
    for (const k of Object.keys(M.DEFAULT_HEIGHTS)) {
      if (document.activeElement !== f[k]) f[k].value = h[k].toFixed(2);
      const mine = set[k] != null && Math.abs(set[k] - M.DEFAULT_HEIGHTS[k]) > 1e-6;
      const tag = f.querySelector(`[data-a="${k}"]`); tag.textContent = mine ? 'yours' : 'assumed'; tag.classList.toggle('mine', mine);
    }
    $('#mResetH').hidden = !Object.keys(set).length;
  }
  let hTimer = null;
  function onHeights() {
    clearTimeout(hTimer);
    hTimer = setTimeout(() => {
      const f = $('#mHeights'), h = {};
      for (const k of Object.keys(M.DEFAULT_HEIGHTS)) { const v = parseFloat(f[k].value); if (Number.isFinite(v)) h[k] = v; }
      const clean = M.cleanHeights(h), changed = {};
      for (const k of Object.keys(h)) if (Math.abs(h[k] - M.DEFAULT_HEIGHTS[k]) > 1e-6 || hset()[k] != null) changed[k] = clean[k];
      saveModel({ heights: changed, heights_set: true });
      S.rebuildViewer(); viewer = S.getViewer($('#mStage')); setView(viewer.mode === 'room' ? 'walk' : viewer.mode, true);
      fillHeights();
    }, 450);
  }

  function renderRooms() {
    const m = viewer && viewer.model; if (!m) return;
    const total = m.rooms.reduce((s, r) => s + r.area, 0);
    $('#mArea').textContent = `· ${total.toFixed(0)} m² floor`;
    $('#mRooms').innerHTML = m.rooms.map(r => `<li><button type="button" class="m-room" data-id="${ctx.esc(r.id)}"><b>${ctx.esc(r.name || 'Room')}</b><span class="mono">${r.area.toFixed(1)} m²</span><i>Walk in</i></button></li>`).join('');
  }

  /* ---------------------------------------------------------------- no scale: ask for it first */
  function longestWall(plan) { return plan.walls.slice().sort((a, b) => window.PlanGeo.dist(b.a, b.b) - window.PlanGeo.dist(a.a, a.b))[0]; }
  function showNoScale(plan) {
    const w = longestWall(plan);
    $('#mNsArt').innerHTML = S.planSVG(plan, { highlightWall: w && w.id, cls: 'ns' });
    $('#mScaleMsg').textContent = '';
    setTimeout(() => $('#mScaleForm').len.focus({ preventScroll: true }), 300);
  }
  async function setScale(e) {
    e.preventDefault();
    const G = window.PlanGeo, v = S.version(), plan = JSON.parse(JSON.stringify(v.plan)), w = longestWall(plan), msg = $('#mScaleMsg');
    const sc = w && G.scaleFromLength(G.dist(w.a, w.b), e.target.len.value);
    if (!sc) { msg.textContent = 'Type a length like 9 m, 9000 mm or 29\' 6".'; msg.classList.remove('good'); return; }
    plan.scale = { ...plan.scale, px_per_unit: sc.px_per_unit, source: 'user', confidence: 1, basis: `wall ${w.id} = ${e.target.len.value.trim()}`.slice(0, 300) };
    plan.units = sc.units; G.recomputeAreas(plan);
    const b = e.target.querySelector('button'); b.disabled = true; msg.textContent = 'Saving a new version…';
    try {
      const res = await ctx.API.confirm(ctx.S.pid, plan, null);
      msg.textContent = `Saved as plan v${res.version.version}.`; msg.classList.add('good');
      S.save({ ui_step: 4 }, { now: true }); await S.flush();
      ctx.reload();
    } catch (err) { msg.textContent = err.message; msg.classList.remove('good'); }
    finally { b.disabled = false; }
  }

  /* ---------------------------------------------------------------- walk pad (touch) */
  function startHold(dir) {
    holdDir = dir;
    viewer.hold = dt => {
      if (!holdDir) { viewer.hold = null; return; }
      if (holdDir === 'f') viewer.step(1.8 * dt, 0); else if (holdDir === 'b') viewer.step(-1.8 * dt, 0);
      else viewer.turn((holdDir === 'l' ? 1 : -1) * 1.5 * dt);
    };
  }

  function init(c, steps) {
    ctx = c; S = steps;
    $$('.m-views button').forEach(b => b.onclick = () => setView(b.dataset.view));
    $('#mFurn').onchange = e => { viewer && viewer.setFurniture(e.target.checked); saveModel({ furniture: e.target.checked }); };
    $('#mHeights').addEventListener('input', onHeights);
    $('#mHeights').addEventListener('submit', e => e.preventDefault());
    $('#mResetH').onclick = () => { saveModel({ heights: {}, heights_set: false }); S.rebuildViewer(); viewer = S.getViewer($('#mStage')); setView(viewer.mode === 'room' ? 'walk' : viewer.mode, true); fillHeights(); };
    $('#mRooms').addEventListener('click', e => {
      const b = e.target.closest('.m-room'); if (!b || !viewer) return;
      const v = viewer.autoView(b.dataset.id); if (!v) return;
      setView('walk'); viewer.walk.pos = [v.pos[0], v.pos[2]]; viewer.walk.yaw = v.yaw; viewer.walk.pitch = -0.05; viewer.request();
      $('#mStage').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
    $('#mScaleForm').onsubmit = setScale;
    $('#mToEditor').onclick = () => ctx.editPlan();
    const pad = $('#mPad');
    pad.addEventListener('pointerdown', e => { const b = e.target.closest('[data-mv]'); if (!b) return; e.preventDefault(); b.setPointerCapture(e.pointerId); startHold(b.dataset.mv); });
    const stop = () => { holdDir = null; };
    pad.addEventListener('pointerup', stop); pad.addEventListener('pointercancel', stop); pad.addEventListener('lostpointercapture', stop);
  }

  window.BrixineSteps.register(4, { init, show, hide, versionChanged() { S && S.rebuildViewer(); } });
})();
