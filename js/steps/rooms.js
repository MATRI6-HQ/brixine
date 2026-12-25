// Step 07: your rooms. A plan with a dot per room; a dot opens that room's automatic 3D camera, which
// the user can adjust. "Make AI image" captures the view plus an ID mask and sends them, with the style
// and survey (read by the server from the saved workspace), as one job. Short status checks follow;
// every image is saved, compared with its 3D view, and checked against the plan's structure.
(() => {
  const $ = s => document.querySelector(s);
  let ctx, S, viewer = null, room = null, camTimer = null, polls = {}, listeners = [];
  let renders = [];          // newest first, shared with step 08 (window.BrixineRenders)

  const D = () => window.BrixineDesign;
  const health = () => (ctx && ctx.S.health) || {};
  const imagesInfo = () => health().images || { provider: 'mock', per_user_day: 12 };
  const isMock = () => imagesInfo().provider === 'mock';
  const current = () => S.version();
  const styleOf = id => D().styles.find(s => s.id === id);

  /* ---------------------------------------------------------------- shared render list */
  function setRenders(list) { renders = list.slice(); changed(); for (const r of renders) if (active(r)) poll(r.id); }
  function upsert(r) {
    const i = renders.findIndex(x => x.id === r.id);
    if (i >= 0) renders[i] = r; else renders.unshift(r);
    changed();
  }
  function changed() { for (const f of listeners) try { f(renders); } catch (e) { console.error(e); } }
  const active = r => ['queued', 'rendering', 'retrying'].includes(r.status);

  function poll(id) {
    if (polls[id]) return;
    const started = Date.now();
    const tick = async () => {
      try {
        const res = await ctx.API.renderStatus(id);
        upsert(res.render);
        if (!active(res.render)) { delete polls[id]; return; }
      } catch (e) {
        if (e.status === 404) { delete polls[id]; return; }
      }
      // short checks while it is fresh, then slower; the server never holds a request open
      polls[id] = setTimeout(tick, Date.now() - started < 60000 ? 2500 : 6000);
    };
    polls[id] = setTimeout(tick, 1200);
  }

  async function submit(body) {
    const res = await ctx.API.submitRender(ctx.S.pid, { plan_version_id: current().id, ...body });
    upsert(res.render);
    if (active(res.render)) poll(res.render.id);
    return res.render;
  }

  /* ---------------------------------------------------------------- plan with dots */
  function dots() {
    const plan = current().plan;
    return plan.rooms.map(r => {
      const p = S.roomPoint(r), n = renders.filter(x => x.room_id === r.id && x.kind === 'render' && x.plan_version_id === current().id).length;
      return { id: r.id, x: p[0], y: p[1], label: r.name || 'Room', count: n || '', cls: (room === r.id ? 'on' : '') + (n ? ' has' : '') };
    });
  }
  function drawPlan() { $('#rmPlan').innerHTML = S.planSVG(current().plan, { dots: dots(), cls: 'rm-psvg' }); }

  /* ---------------------------------------------------------------- the room view */
  function savedView(id) {
    const v = (S.ws.views || {})[id];
    return v && v.plan_version === current().version ? v.camera : null;
  }
  function openRoom(id, { auto = false } = {}) {
    const r = current().plan.rooms.find(x => x.id === id); if (!r) return;
    room = id;
    viewer = S.getViewer($('#rmStage'));
    const cam = (!auto && savedView(id)) || viewer.autoView(id);
    if (!cam) return;
    viewer.setView({ ...cam, room: id }, { still: true });
    viewer.updateMap();
    viewer.opts.onMove = () => { clearTimeout(camTimer); camTimer = setTimeout(saveCam, 700); };
    $('#rmRoomName').textContent = r.name || 'Room';
    $('#rmAuto').hidden = !savedView(id);
    $('#rmEmpty').hidden = true; $('#rmWork').hidden = false;
    S.save({ selected_room: id });
    drawPlan(); renderList(); updateMake();
  }
  function saveCam() {
    if (!viewer || !room) return;
    const views = { ...(S.ws.views || {}) };
    views[room] = { camera: cam(), plan_version: current().version };
    S.save({ views });
    $('#rmAuto').hidden = false;
  }
  function cam() {
    const c = viewer.getView();
    return { pos: c.pos.map(v => +v.toFixed(3)), yaw: +c.yaw.toFixed(4), pitch: +c.pitch.toFixed(4), fov: +c.fov.toFixed(1), near: +(c.near || 0.05).toFixed(3), hide: c.hide || [] };
  }

  /* ---------------------------------------------------------------- make an image */
  function updateMake() {
    const st = styleOf((S.ws.style || {}).picked), b = $('#rmMake');
    $('#rmStyle').innerHTML = st
      ? `<span class="rm-sw">${st.palette.map(c => `<b style="background:${c.hex}"></b>`).join('')}</span><span><b>${ctx.esc(st.name)}</b> style</span><button type="button" class="linkish mono" data-go="6">Change</button>`
      : `<span>No style picked yet.</span><button type="button" class="linkish mono" data-go="6">Pick a style</button>`;
    b.disabled = !st || !room;
    const running = renders.some(r => r.room_id === room && active(r));
    b.querySelector('span').textContent = running ? 'Making the image…' : 'Make AI image';
    if (running) b.disabled = true;
  }

  async function make(nonce) {
    if (!room || !viewer) return;
    const info = imagesInfo();
    if (S.ws.render_consent !== info.privacy_version) { showConsent(); return; }
    const msg = $('#rmMsg'), b = $('#rmMake');
    b.disabled = true; msg.textContent = 'Capturing the 3D view…'; msg.className = 'mono rm-msg';
    try {
      await new Promise(r => requestAnimationFrame(() => setTimeout(r, 30)));
      const shot = viewer.capture(1184, 888);
      saveCam(); await S.flush();
      msg.textContent = 'Sending…';
      const r = await submit({ room_id: room, camera: cam(), view: shot.view, mask: shot.mask, style: (S.ws.style || {}).picked, ...(nonce ? { nonce } : {}) });
      msg.textContent = '';
      $('#rmList').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    } catch (e) {
      msg.textContent = e.message; msg.className = 'mono rm-msg warn';
    } finally { updateMake(); }
  }

  function showConsent() {
    const box = $('#rmConsent');
    box.hidden = false; box.querySelector('input').checked = false;
    box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  /* ---------------------------------------------------------------- results */
  const STATUS = { queued: 'Starting…', rendering: 'Making the image…', retrying: 'The first image did not match the plan. Trying once more…' };
  function card(r) {
    const esc = ctx.esc, st = styleOf(r.style), old = r.plan_version_id !== current().id;
    const when = new Date(r.created_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const head = `<div class="rc-head mono"><span>${esc(st ? st.name : r.style || '')}${r.kind === 'edit' ? ' · edit: “' + esc(r.edit_text || '') + '”' : ''}</span>
      <span>${old ? `<b class="rc-old" title="Made from an older confirmed plan">from v${r.plan_version}</b> ` : ''}${when}</span></div>`;
    if (active(r)) {
      return `<article class="rc busy" data-r="${esc(r.id)}">${head}<div class="rc-wait"><i class="spin"></i><span>${STATUS[r.status]}</span><em class="mono">${isMock() ? 'Demo mode' : 'FLUX 3.1 · 1K quality'}</em></div></article>`;
    }
    if (r.status === 'failed') {
      return `<article class="rc failed" data-r="${esc(r.id)}">${head}<p class="rc-err">${esc(r.error || 'The image could not be made.')}</p>
        <div class="rc-act"><button type="button" class="btn btn-line sm" data-again="${esc(r.id)}">Try again</button></div></article>`;
    }
    const c = r.check_result || {}, pct = x => x == null ? '' : Math.round(x * 100) + '%';
    const warn = r.mismatch ? `<div class="rc-warn" role="alert"><b>May not match the plan.</b> The walls, doors or windows in this image differ from the 3D view
        (${pct(c.score)} of the structure lines match${c.doors != null ? `, doors ${pct(c.doors)}` : ''}${c.windows != null ? `, windows ${pct(c.windows)}` : ''}).
        ${r.attempts > 1 ? 'It was retried once.' : esc(c.note || '')} Red lines in “Show structure check” are where it differs.</div>` : '';
    return `<article class="rc${r.mismatch ? ' mismatch' : ''}" data-r="${esc(r.id)}">${head}
      <div class="cmp" style="--x:50%">
        <img class="cmp-a" src="${esc(r.view_url)}" alt="3D view of ${esc(r.room_name || 'the room')}" loading="lazy">
        <div class="cmp-b"><img src="${esc(r.result_url)}" alt="AI visualisation of ${esc(r.room_name || 'the room')}" loading="lazy">
          ${r.overlay_url ? `<img class="cmp-o" src="${esc(r.overlay_url)}" alt="" hidden>` : ''}</div>
        <span class="cmp-tag l mono">3D view</span><span class="cmp-tag r mono">AI visualisation</span>
        <i class="cmp-bar" aria-hidden="true"></i>
        <input class="cmp-range" type="range" min="0" max="100" value="50" aria-label="Compare the 3D view and the AI visualisation">
      </div>
      ${warn}
      <div class="rc-act">
        ${c.skipped ? `<span class="mono rc-check">– Not checked: too little of the walls in view</span>`
          : `<span class="mono rc-check ${r.mismatch ? 'bad' : 'good'}">${r.mismatch ? '✕' : '✓'} Structure check ${pct(c.score)}</span>`}
        ${r.overlay_url ? `<label class="mono rc-tog"><input type="checkbox" data-overlay> Show structure check</label>` : ''}
        <a class="btn btn-line sm" href="${esc(r.result_url)}" download="brixine-${esc((r.room_name || 'room').toLowerCase().replace(/[^a-z0-9]+/g, '-'))}.jpg" target="_blank" rel="noopener">Download</a>
        <button type="button" class="btn btn-line sm" data-edit="${esc(r.id)}">Edit by typing</button>
        ${r.mismatch ? `<button type="button" class="btn btn-line sm" data-again="${esc(r.id)}">Try again</button>` : ''}
      </div></article>`;
  }
  function renderList() {
    const list = renders.filter(r => r.room_id === room && r.kind === 'render');
    $('#rmList').innerHTML = list.length ? list.map(card).join('')
      : `<p class="m-small rm-none">No AI images of this room yet. Adjust the view if you like, then press “Make AI image”.</p>`;
    $('#rmCount').textContent = list.length ? `· ${list.length}` : '';
  }

  /* ---------------------------------------------------------------- step */
  function show() {
    const v = current();
    $('#rmMock').hidden = !isMock();
    $('#rmLimit').textContent = `Up to ${imagesInfo().per_user_day || 12} AI images a day; a retry counts as one.`;
    drawPlan(); updateMake();
    const keep = S.ws.selected_room && v.plan.rooms.some(r => r.id === S.ws.selected_room) ? S.ws.selected_room : null;
    if (keep) openRoom(keep);
    else { room = null; $('#rmEmpty').hidden = false; $('#rmWork').hidden = true; }
  }
  function hide() { if (viewer) viewer.opts.onMove = null; }

  function init(c, steps) {
    ctx = c; S = steps;
    const pick = id => { openRoom(id); if (matchMedia('(max-width: 900px)').matches) $('#rmWork').scrollIntoView({ block: 'start', behavior: 'smooth' }); };
    $('#rmPlan').addEventListener('click', e => { const d = e.target.closest('.p-dot'); if (d) pick(d.dataset.id); });
    $('#rmPlan').addEventListener('keydown', e => { const d = e.target.closest('.p-dot'); if (d && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); pick(d.dataset.id); } });
    $('#rmMake').onclick = () => make();
    $('#rmAuto').onclick = () => { const views = { ...(S.ws.views || {}) }; delete views[room]; S.save({ views }); openRoom(room, { auto: true }); };
    $('#rmWide').onclick = () => { viewer && viewer.setFov(viewer.walk.fov + 6); saveCam(); };
    $('#rmNarrow').onclick = () => { viewer && viewer.setFov(viewer.walk.fov - 6); saveCam(); };
    $('#rmConsentGo').onclick = () => {
      const box = $('#rmConsent');
      if (!box.querySelector('input').checked) { box.querySelector('.rm-cmsg').textContent = 'Please tick the box to continue.'; return; }
      S.save({ render_consent: imagesInfo().privacy_version }, { now: true });
      box.hidden = true; make();
    };
    $('#rmConsentNo').onclick = () => { $('#rmConsent').hidden = true; };
    $('#rmList').addEventListener('input', e => {
      const rng = e.target.closest('.cmp-range'); if (rng) rng.closest('.cmp').style.setProperty('--x', rng.value + '%');
      const ov = e.target.closest('[data-overlay]'); if (ov) { const o = ov.closest('.rc').querySelector('.cmp-o'); if (o) o.hidden = !ov.checked; }
    });
    $('#rmList').addEventListener('click', e => {
      const a = e.target.closest('[data-again]'); if (a) { make('try-' + Date.now().toString(36)); return; }
      const ed = e.target.closest('[data-edit]'); if (ed) { S.save({ selected_render: ed.dataset.edit }); S.go(8); }
    });
    listeners.push(() => { if (S.current === 7) { renderList(); drawPlan(); updateMake(); } });
  }

  window.BrixineRenders = {
    get list() { return renders; }, byId: id => renders.find(r => r.id === id), onChange: f => listeners.push(f),
    submit, upsert, active,
  };
  window.BrixineSteps.register(7, {
    init, show, hide,
    loaded(state) { setRenders(state.renders || []); },
    versionChanged() { room = null; },
  });
})();
