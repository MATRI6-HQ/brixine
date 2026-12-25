// Step 08: edit by typing. Pick one of the AI images, type a change ("Warmer lights"), and only the parts
// it names may change: they come from the image's ID mask, and the server pastes everything else back
// pixel for pixel. Each edit is a new version (history, compare, undo, back to original), and goes
// through the same structure check. Requests to move or remove walls, doors or windows never reach the
// AI: they are sent to step 03.
(() => {
  const $ = s => document.querySelector(s);
  const CLASS_RGB = { wall: [255, 0, 0], floor: [0, 255, 0], ceiling: [0, 0, 255], door: [255, 255, 0], window: [0, 255, 255], furniture: [255, 0, 255] };
  let ctx, S, RULES, R, sel = null, areas = [], manual = false, withWhat = 'prev', maskCache = {}, areaTimer = null;

  const current = () => S.version();
  const done = r => r && r.status === 'done' && r.result_url;
  const byId = id => R.list.find(r => r.id === id);
  const rootOf = r => { let x = r, n = 0; while (x && x.parent_id && n++ < 40) { const p = byId(x.parent_id); if (!p) break; x = p; } return x; };
  const familyOf = root => R.list.filter(r => rootOf(r) === root).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  const styleName = id => ((window.BrixineDesign.styles || []).find(s => s.id === id) || {}).name || id || '';
  const pct = x => x == null ? '' : Math.round(x * 100) + '%';

  /* ---------------------------------------------------------------- which image */
  function pickDefault() {
    const ok = R.list.filter(done);
    const cur = ok.filter(r => r.plan_version_id === current().id);
    return (cur[0] || ok[0] || R.list[0] || null);
  }
  function select(id, { save = true } = {}) {
    sel = id ? byId(id) : null;
    if (save && sel) S.save({ selected_render: sel.id });
    draw();
  }

  /* ---------------------------------------------------------------- drawing */
  function drawPick() {
    const roots = R.list.filter(r => !r.parent_id && r.kind === 'render' && r.status !== 'failed');
    if (!roots.length) { $('#edPick').innerHTML = ''; return; }
    const esc = ctx.esc, curRoot = sel && rootOf(sel);
    $('#edPick').innerHTML = roots.map(r => {
      const fam = familyOf(r), last = [...fam].reverse().find(done) || r, old = r.plan_version_id !== current().id;
      return `<button type="button" class="ed-thumb${curRoot === r ? ' on' : ''}" data-pick="${esc(r.id)}" aria-pressed="${curRoot === r}">
        ${done(last) ? `<img src="${esc(last.result_url)}" alt="" loading="lazy">` : `<span class="ed-tw"><i class="spin"></i></span>`}
        <span class="ed-tl"><b>${esc(r.room_name || 'Room')}</b><span class="mono">${esc(styleName(r.style))}${fam.length > 1 ? ` · ${fam.length - 1} edit${fam.length > 2 ? 's' : ''}` : ''}${old ? ` · <em class="rc-old">from v${r.plan_version}</em>` : ''}</span></span></button>`;
    }).join('');
  }

  function versionLabel(r, fam) {
    if (!r.parent_id) return 'Original';
    const edits = fam.filter(x => x.parent_id);
    return `Edit ${edits.indexOf(r) + 1}`;
  }

  function draw() {
    if (!ctx || S.current !== 8) return;
    const any = R.list.some(r => r.kind === 'render' && r.status !== 'failed');
    $('#edEmpty').hidden = any; $('#edWork').hidden = !any;
    if (any) { if (!sel || !byId(sel.id)) sel = byId(S.ws.selected_render) || pickDefault(); sel = byId(sel.id); }
    drawPick();
    if (!any) return;
    const esc = ctx.esc, root = rootOf(sel), fam = familyOf(root), r = sel;
    const shown = done(r) ? r : (byId(r.parent_id) && done(byId(r.parent_id)) ? byId(r.parent_id) : null);
    const old = r.plan_version_id !== current().id;
    $('#edRoom').textContent = r.room_name || 'Room';
    $('#edVer').textContent = `${versionLabel(r, fam)} of ${fam.length} · ${styleName(r.style)}${old ? ` · from plan v${r.plan_version}` : ''}`;
    $('#edUndo').disabled = !r.parent_id;
    $('#edOrig').disabled = !r.parent_id;

    // compare: B = this version, A = previous / original / 3D view
    const parent = byId(r.parent_id);
    const a = withWhat === 'view' || (withWhat === 'prev' && !parent) || (withWhat === 'orig' && !r.parent_id)
      ? { url: r.view_url, tag: '3D view' }
      : withWhat === 'orig' ? { url: root.result_url, tag: 'Original' } : { url: parent.result_url, tag: versionLabel(parent, fam) };
    for (const b of document.querySelectorAll('#edWith button')) b.setAttribute('aria-pressed', b.dataset.with === withWhat);
    const busy = R.active(r), failed = r.status === 'failed';
    const c = (shown || {}).check_result || {};
    $('#edCmp').innerHTML = shown ? `
      <img class="cmp-a" src="${esc(a.url)}" alt="${esc(a.tag)}">
      <div class="cmp-b"><img src="${esc(shown.result_url)}" alt="AI visualisation: ${esc(versionLabel(shown, fam))}">
        ${shown.overlay_url ? `<img class="cmp-o" src="${esc(shown.overlay_url)}" alt="" hidden>` : ''}</div>
      <canvas class="ed-area" id="edArea" hidden aria-hidden="true"></canvas>
      <span class="cmp-tag l mono">${esc(a.tag)}</span><span class="cmp-tag r mono">AI visualisation</span>
      <i class="cmp-bar" aria-hidden="true"></i>
      <input class="cmp-range" type="range" min="0" max="100" value="${busy ? 100 : 50}" aria-label="Compare">
      ${busy ? `<div class="ed-busy"><i class="spin"></i><span>${r.status === 'retrying' ? 'The change did not match the plan. Trying once more…' : `Making the change: “${esc(r.edit_text || '')}”…`}</span></div>` : ''}`
      : `<div class="ed-busy"><i class="spin"></i><span>Making the image…</span></div>`;
    $('#edCmp').style.setProperty('--x', busy ? '100%' : '50%');
    const warn = $('#edWarn');
    if (failed) { warn.hidden = false; warn.className = 'rc-warn'; warn.innerHTML = `<b>This change could not be made.</b> ${esc(r.error || '')} You are seeing the version before it.`; }
    else if (shown && shown.mismatch) {
      warn.hidden = false; warn.className = 'rc-warn';
      warn.innerHTML = `<b>May not match the plan.</b> The walls, doors or windows in this version differ from the 3D view (${pct(c.score)} of the structure lines match${c.doors != null ? `, doors ${pct(c.doors)}` : ''}${c.windows != null ? `, windows ${pct(c.windows)}` : ''}). ${shown.attempts > 1 ? 'It was retried once.' : esc(c.note || '')} Undo to go back, or try different words.`;
    } else warn.hidden = true;
    $('#edCheck').innerHTML = shown ? (c.skipped ? '– Not checked: too little of the walls in view'
      : `<span class="${shown.mismatch ? 'bad' : 'good'}">${shown.mismatch ? '✕' : '✓'} Structure check ${pct(c.score)}</span>`) : '';
    $('#edOverlay').closest('label').hidden = !(shown && shown.overlay_url);
    $('#edOverlay').checked = false;
    const dl = $('#edDl');
    dl.hidden = !shown;
    if (shown) { dl.href = shown.result_url; dl.download = `brixine-${(shown.room_name || 'room').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${versionLabel(shown, fam).toLowerCase().replace(' ', '-')}.jpg`; }

    // the form: only the current plan's finished images can be edited
    const canEdit = done(r) && !old && !busy;
    $('#edForm').classList.toggle('off', !canEdit);
    $('#edText').disabled = !canEdit;
    $('#edGo').disabled = !canEdit;
    $('#edWhy').textContent = old ? 'This image was made from an older version of the plan. Make a new image of the room in step 07 to edit it.'
      : busy ? 'Wait for this change to finish.' : failed ? 'Pick a finished version below to edit.' : '';
    drawAreas();
    drawHist(fam, root);
  }

  function drawHist(fam, root) {
    const esc = ctx.esc;
    $('#edHist').innerHTML = fam.map(r => {
      const c = r.check_result || {};
      const status = R.active(r) ? '<i class="spin sm"></i> making…' : r.status === 'failed' ? 'failed' : r.mismatch ? `✕ ${pct(c.score)}` : c.skipped ? '–' : `✓ ${pct(c.score)}`;
      return `<li><button type="button" class="ed-h${sel === r ? ' on' : ''}${r.status === 'failed' ? ' failed' : ''}${r.mismatch ? ' bad' : ''}" data-ver="${esc(r.id)}" aria-current="${sel === r}">
        ${done(r) ? `<img src="${esc(r.result_url)}" alt="" loading="lazy">` : '<span class="ed-hw"></span>'}
        <span><b>${esc(versionLabel(r, fam))}</b>${r.parent_id ? `<span class="ed-ht">“${esc(r.edit_text || '')}”</span>` : '<span class="ed-ht">as made in step 07</span>'}</span>
        <em class="mono">${status}</em></button></li>`;
    }).join('');
  }

  /* ---------------------------------------------------------------- areas */
  function drawAreas() {
    $('#edAreas').innerHTML = RULES.areas.map(a => `<button type="button" class="ed-chip" data-area="${a.id}" aria-pressed="${areas.includes(a.id)}">${ctx.esc(a.label)}</button>`).join('');
    showArea();
  }
  function setText(t) {
    const go = RULES.structural(t);
    const box = $('#edStruct');
    box.hidden = !go;
    if (go) {
      box.querySelector('p').textContent = RULES.structuralText(go);
      box.querySelector('button').textContent = go === 4 ? 'Go to step 04: 3D model' : 'Edit the plan in step 03';
      box.querySelector('button').dataset.step = go;
    }
    if (!manual) { areas = RULES.guessAreas(t); drawAreas(); }
    $('#edGo').disabled = $('#edText').disabled || !!go;
  }
  async function maskData(url) {
    if (maskCache[url]) return maskCache[url];
    const img = new Image(); img.crossOrigin = 'anonymous'; img.src = url;
    await img.decode();
    const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    return (maskCache[url] = g.getImageData(0, 0, c.width, c.height));
  }
  async function showArea() {
    const cv = $('#edArea'); if (!cv) return;
    const r = sel && done(sel) ? sel : null;
    const want = areas.length && $('#edForm').matches(':focus-within, :hover') || $('#edForm').dataset.peek === '1';
    if (!r || !want || !r.mask_url) { cv.hidden = true; return; }
    try {
      const m = await maskData(r.mask_url);
      cv.width = m.width; cv.height = m.height;
      const g = cv.getContext('2d'), out = g.createImageData(m.width, m.height), d = m.data, o = out.data;
      const all = areas.includes('lighting'), cls = areas.flatMap(a => (RULES.areas.find(x => x.id === a) || {}).classes || []).filter(c => CLASS_RGB[c]).map(c => CLASS_RGB[c]);
      for (let i = 0; i < d.length; i += 4) {
        const on = all || cls.some(c => Math.abs(d[i] - c[0]) < 40 && Math.abs(d[i + 1] - c[1]) < 40 && Math.abs(d[i + 2] - c[2]) < 40);
        if (on) { o[i] = 196; o[i + 1] = 98; o[i + 2] = 58; o[i + 3] = all ? 60 : 120; }
      }
      g.putImageData(out, 0, 0);
      cv.hidden = false;
    } catch { cv.hidden = true; }
  }

  /* ---------------------------------------------------------------- apply */
  async function apply() {
    const text = $('#edText').value.replace(/\s+/g, ' ').trim(), msg = $('#edMsg');
    msg.textContent = ''; msg.className = 'mono rm-msg';
    if (text.length < 3) { msg.textContent = 'Type what to change, for example “Warmer lights”.'; return; }
    if (RULES.structural(text)) { setText(text); return; }
    if (!areas.length) { msg.textContent = 'Pick which parts may change, or name them in your words.'; msg.className = 'mono rm-msg warn'; return; }
    const parent = sel;
    $('#edGo').disabled = true;
    try {
      const r = await R.submit({ kind: 'edit', parent_id: parent.id, text, areas });
      $('#edText').value = ''; manual = false; areas = []; $('#edForm').dataset.peek = '';
      select(r.id);
      if (r.status === 'failed') { msg.textContent = r.error || 'The change could not be made.'; msg.className = 'mono rm-msg warn'; }
    } catch (e) {
      if (e.code === 'structural' || e.code === 'structural_height') { const b = $('#edStruct'); b.hidden = false; b.querySelector('p').textContent = e.message; }
      else { msg.textContent = e.message; msg.className = 'mono rm-msg warn'; }
    } finally { draw(); }
  }

  /* ---------------------------------------------------------------- step */
  function init(c, steps) {
    ctx = c; S = steps; RULES = window.BrixineEditRules; R = window.BrixineRenders;
    $('#edSugg').innerHTML = RULES.suggestions.map(t => `<button type="button" class="ed-chip sug" data-sug="${ctx.esc(t)}">${ctx.esc(t)}</button>`).join('');
    $('#edText').maxLength = RULES.maxLen;
    $('#edText').addEventListener('input', e => { setText(e.target.value); $('#edForm').dataset.peek = '1'; clearTimeout(areaTimer); areaTimer = setTimeout(showArea, 120); });
    $('#edText').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); apply(); } });
    $('#edForm').addEventListener('submit', e => { e.preventDefault(); apply(); });
    $('#edForm').addEventListener('focusin', showArea);
    $('#edForm').addEventListener('focusout', () => setTimeout(showArea, 50));
    $('#edForm').addEventListener('pointerenter', showArea);
    $('#edForm').addEventListener('pointerleave', () => setTimeout(showArea, 50));
    $('#edSugg').addEventListener('click', e => {
      const b = e.target.closest('[data-sug]'); if (!b || $('#edText').disabled) return;
      $('#edText').value = b.dataset.sug; manual = false; setText(b.dataset.sug); $('#edForm').dataset.peek = '1'; $('#edText').focus();
    });
    $('#edAreas').addEventListener('click', e => {
      const b = e.target.closest('[data-area]'); if (!b) return;
      manual = true; const a = b.dataset.area;
      areas = areas.includes(a) ? areas.filter(x => x !== a) : RULES.ORDER.filter(x => x === a || areas.includes(x));
      $('#edForm').dataset.peek = '1'; drawAreas();
    });
    $('#edStruct button').onclick = e => { const go = +e.target.dataset.step; if (go === 4) S.go(4); else ctx.editPlan(); };
    $('#edUndo').onclick = () => { if (sel && sel.parent_id) select(sel.parent_id); };
    $('#edOrig').onclick = () => { if (sel) select(rootOf(sel).id); };
    $('#edWith').addEventListener('click', e => { const b = e.target.closest('[data-with]'); if (b) { withWhat = b.dataset.with; draw(); } });
    $('#edPick').addEventListener('click', e => {
      const b = e.target.closest('[data-pick]'); if (!b) return;
      const fam = familyOf(byId(b.dataset.pick)); select(([...fam].reverse().find(done) || fam[0]).id);
      if (matchMedia('(max-width: 900px)').matches) $('#edWork').scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
    $('#edHist').addEventListener('click', e => { const b = e.target.closest('[data-ver]'); if (b) select(b.dataset.ver); });
    $('#edCmp').addEventListener('input', e => { const rng = e.target.closest('.cmp-range'); if (rng) $('#edCmp').style.setProperty('--x', rng.value + '%'); });
    $('#edOverlay').addEventListener('change', e => { const o = $('#edCmp .cmp-o'); if (o) o.hidden = !e.target.checked; });
    R.onChange(() => { if (S.current === 8) draw(); });
  }

  window.BrixineSteps.register(8, {
    init,
    show() {
      $('#edMock').hidden = ((ctx.S.health || {}).images || {}).provider !== 'mock';
      sel = byId(S.ws.selected_render) || pickDefault();
      manual = false; areas = []; $('#edText').value = ''; $('#edStruct').hidden = true; $('#edMsg').textContent = '';
      draw();
    },
    versionChanged() { sel = null; },
  });
})();
