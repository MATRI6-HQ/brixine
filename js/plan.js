// Plan workspace: phase 1 (upload + ingest) -> phase 2 (AI reads, asks only if needed) -> phase 3 (confirm).
(() => {
  const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
  const B = window.Brixine, API = window.BrixineAPI, ING = window.PlanIngest, Q = window.PlanQuestions, G = window.PlanGeo;
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtSize = b => b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';
  const params = new URLSearchParams(location.search);
  const S = { pid: params.get('project'), name: params.get('name') || '', health: null, file: null, extraction: null,
              questions: [], asked: 0, editor: null, busy: false };

  if (!S.pid) { location.replace('lab.html?new'); return; }

  /* ---------------------------------------------------------------- stage + alert helpers */
  function stage(id, step) {
    $$('.stage').forEach(s => { s.hidden = s.id !== id; });
    $$('#flow span').forEach(s => {
      const n = +s.dataset.s;
      s.className = (n < step ? 'past' : n === step ? 'on' : '') + (n === 4 ? ' soon' : '');
    });
    if (id !== 'sReading') clearInterval(S.timer);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  let retryFn = null;
  function alertBox(title, text, retry) {
    const a = $('#alert');
    $('#alertTitle').textContent = title; $('#alertText').textContent = ' ' + (text || '');
    retryFn = retry || null; $('#alertRetry').hidden = !retry; a.hidden = false;
    a.classList.remove('shake'); void a.offsetWidth; a.classList.add('shake');
  }
  const hideAlert = () => { $('#alert').hidden = true; };
  $('#alertRetry').onclick = () => { hideAlert(); retryFn && retryFn(); };

  /* ---------------------------------------------------------------- boot */
  async function boot() {
    try { S.health = await API.health(() => setBadge('wait', 'Getting things ready…')); }
    catch (e) { setBadge('down', 'Server offline'); stage('sUpload', 1); alertBox("Can't reach the plan server.", e.message, boot); return; }
    const h = S.health;
    $$('.maxMb').forEach(x => { x.textContent = h.max_file_mb; });
    setBadge(h.provider === 'mock' ? 'demo' : 'live', h.provider === 'mock' ? 'Offline AI · samples only' : 'AI · ' + prettyModel(h.provider, h.model));
    if (h.provider === 'mock') $('#samples').closest('.samples').classList.add('hot');
    let st;
    try { st = await API.project(S.pid, S.name, params.get('file')); }
    catch (e) { stage('sUpload', 1); alertBox("Couldn't open this project.", e.message, boot); return; }
    hideAlert();
    S.name = st.project.name; $('#pName').textContent = S.name; document.title = 'Brixine Lab | ' + S.name;
    // Projects made before the privacy notice existed ask once, before the next upload.
    S.consented = S.health.store !== 'supabase' || !!st.project.privacy_version;
    $('#upConsent').hidden = S.consented;
    route(st);
  }
  const HOSTS = { groq: 'Groq', openrouter: 'OpenRouter', xai: 'xAI', ollama: 'Ollama (local)', openai_compat: '' };
  const prettyModel = (provider, m) => {
    if (provider === 'anthropic') return (m || '').replace(/^claude-/, 'Claude ').replace(/-(\d+)-(\d+)$/, ' $1.$2').replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    const name = (m || '').split('/').pop().replace(/:free$/, '');
    return [HOSTS[provider] ?? provider, name].filter(Boolean).join(' · ');
  };
  function setBadge(cls, text) { const b = $('#aiBadge'); b.className = 'mode mono ' + cls; b.querySelector('b').textContent = text; }

  // Resume wherever this project left off.
  function route(st) {
    S.file = st.files.find(f => f.id === st.active_file_id) || st.files[0] || null;
    S.extraction = st.extraction && st.extraction.status === 'ok' ? st.extraction : null;
    const open = (st.questions || []).filter(q => q.status === 'open');
    if (st.project.status === 'plan_confirmed' && st.latest_version &&
        (!st.latest_version.source_extraction_id || st.latest_version.source_extraction_id === S.extraction?.id)) return showDone(st.latest_version, false);
    if (S.extraction && open.length) { S.questions = open; S.asked = st.questions.length; return showQuestions(); }
    if (S.extraction) return showEditor();
    showUpload();
    if (S.file) showFile(S.file);
    if (S.file && ['uploaded', 'ingesting'].includes(S.file.status)) prepare(S.file.id);  // uploaded from the Lab wizard: prepare it now
  }

  /* ---------------------------------------------------------------- phase 1: upload + ingest */
  function showUpload() { stage('sUpload', 1); }

  ING.bindDrop($('#drop'), $('#fileInput'), f => startUpload(f));
  $('#samples').addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b || S.busy) return;
    try { startUpload(await ING.sample(b.dataset.f)); } catch { alertBox("Couldn't load the sample.", 'Make sure the site is served by python server/app.py.'); }
  });

  async function startUpload(file) {
    if (S.busy) return;
    hideAlert();
    const err = ING.check(file, S.health?.max_file_mb || 25);
    if (err) { alertBox("That file can't be used.", err); return; }
    if (!S.consented) {
      if (!$('#upConsentBox').checked) { alertBox('Please agree to the privacy notice first.', 'Tick the box under the upload area, then add your plan again.'); $('#upConsentBox').focus(); return; }
      const { error } = await B.client.from('projects').update({ privacy_version: B.PRIVACY_VERSION }).eq('id', S.pid);
      if (error) { alertBox("Couldn't save your consent.", B.explain(error)); return; }
      S.consented = true; $('#upConsent').hidden = true;
    }
    S.busy = true; S.extraction = null;
    const ext = ING.extOf(file.name), pv = $('#preview');
    pv.classList.add('busy'); pv.classList.remove('ready', 'failed');
    $('#readBtn').disabled = true; $('#pvPages').innerHTML = ''; $('#pvWarn').innerHTML = '';
    const img = $('#pvImg');
    if (/^(jpe?g|png)$/.test(ext)) { img.src = URL.createObjectURL(file); img.hidden = false; } else img.hidden = true;
    const bar = $('#pvBar'), meta = $('#pvMeta');
    meta.textContent = `Uploading ${file.name} · ${fmtSize(file.size)}`;
    bar.style.width = '0%';
    try {
      const res = await API.upload(S.pid, file, S.name, p => {
        bar.style.width = Math.round(p * 70) + '%';
        meta.textContent = p < 1 ? `Uploading ${file.name} · ${Math.round(p * 100)}%` : prepLabel(ext);
      });
      bar.style.width = '100%';
      S.file = res.file;
      if (S.health.store === 'supabase') params.delete('name');
      params.set('file', S.file.id);
      history.replaceState(null, '', location.pathname + '?' + params);
      showFile(res.file);
    } catch (e) {
      pv.classList.add('failed'); meta.textContent = 'Upload failed';
      alertBox('The upload failed.', e.message, e.retryable ? () => startUpload(file) : null);
    } finally { S.busy = false; pv.classList.remove('busy'); }
  }
  const prepLabel = ext => ({ pdf: 'Rendering PDF pages and reading their text…', dxf: 'Reading CAD layers and drawing the plan…',
                              dwg: 'Converting DWG to DXF and drawing the plan…' }[ext] || 'Preparing the image…');

  async function prepare(fid) {
    if (S.busy) return;
    S.busy = true;
    const pv = $('#preview'); pv.classList.add('busy'); $('#pvMeta').textContent = 'Preparing the file…';
    try { S.file = (await API.reingest(fid)).file; showFile(S.file); }
    catch (e) { alertBox("Couldn't prepare the file.", e.message, () => prepare(fid)); }
    finally { S.busy = false; pv.classList.remove('busy'); }
  }

  function showFile(f) {
    const pv = $('#preview'), meta = $('#pvMeta');
    if (f.status === 'failed') {
      pv.classList.add('failed'); pv.classList.remove('ready'); $('#readBtn').disabled = true;
      meta.textContent = `${f.file_name} · couldn't be read`;
      const fix = f.error_code === 'dwg_unsupported' || f.error_code === 'dwg_failed' ? 'Export a DXF or PDF and drop it here.' : null;
      alertBox(f.error_code === 'dwg_unsupported' ? 'DWG needs a converter.' : "We couldn't read this file.", f.error + (fix && !f.error.includes('DXF') ? ' ' + fix : ''),
               ['dwg_failed', 'dwg_unsupported', 'corrupt'].includes(f.error_code) ? null : () => prepare(f.id));
      return;
    }
    if (f.status !== 'ingested') { meta.textContent = `${f.file_name} · waiting to be prepared`; return; }
    pv.classList.add('ready'); pv.classList.remove('failed');
    const page = f.pages.find(p => p.index === f.selected_page) || f.pages[0];
    const img = $('#pvImg'); img.src = page.url; img.hidden = false;
    meta.innerHTML = `${esc(f.file_name)} · ${fmtSize(f.size_bytes)} · ${esc((f.kind || f.file_type).toUpperCase())}` +
      (f.page_count > 1 ? ` · ${f.page_count} pages, showing page ${f.selected_page + 1}` : '');
    $('#pvPages').innerHTML = f.pages.length > 1 ? `<span class="mono">We picked page ${f.selected_page + 1}. Not the floor plan? Pick another:</span>` + ING.pagesHTML(f) : '';
    $('#pvWarn').innerHTML = (f.warnings || []).map(w => `<li>${esc(w)}</li>`).join('');
    $('#readBtn').disabled = false;
    $('#readBtn').focus({ preventScroll: true });
  }

  $('#pvPages').addEventListener('click', async e => {
    const b = e.target.closest('.pg'); if (!b || S.busy) return;
    S.busy = true;
    try { S.file = (await API.page(S.file.id, +b.dataset.page)).file; showFile(S.file); }
    catch (err) { alertBox("Couldn't switch page.", err.message); }
    finally { S.busy = false; }
  });

  /* ---------------------------------------------------------------- phase 2: AI reads, asks only when needed */
  $('#readBtn').onclick = () => read();

  async function read() {
    if (!S.file || S.busy) return;
    hideAlert(); S.busy = true;
    const page = S.file.pages.find(p => p.index === S.file.selected_page) || S.file.pages[0];
    $('#rdImg').src = page.url;
    $('#rdTitle').innerHTML = 'Reading your <em>plan…</em>';
    stage('sReading', 2);
    const t0 = Date.now();
    S.timer = setInterval(() => { $('#rdTime').textContent = `${Math.round((Date.now() - t0) / 1000)} s`; }, 500);
    try {
      const res = await API.extract(S.file.id, S.file.selected_page);
      S.extraction = res.extraction; S.questions = res.questions; S.asked = res.questions.length;
      clearDraft();
      if (S.questions.length) showQuestions(); else showClear();
    } catch (e) {
      showUpload(); if (S.file) showFile(S.file);
      const title = e.code === 'ai_limit' ? 'Daily limit reached.' : e.code === 'ai_paused' ? 'AI reading is paused.'
        : e.code === 'bad_output' ? "The AI's answer didn't make sense." : e.code === 'model_failed' ? "The AI couldn't read the plan." : 'Reading failed.';
      alertBox(title, e.message, e.retryable ? read : null);
    } finally { S.busy = false; clearInterval(S.timer); }
  }

  function showClear() {
    const p = S.extraction.plan;
    $('#clearText').textContent = `Brixine found ${p.rooms.length} rooms, ${p.walls.length} walls, ${count(p, 'door')} doors and ${count(p, 'window')} windows` +
      (p.scale.px_per_unit ? `, and the scale (${scaleSource(p.scale.source)}). ` : '. ') + 'Nothing needed your input.';
    stage('sClear', 2);
  }
  $('#clearBtn').onclick = () => showEditor();
  const count = (p, k) => p.openings.filter(o => o.kind === k).length;
  const scaleSource = s => ({ dxf: 'from the CAD file', dimensions: 'from the dimensions', user: 'set by you', model: 'estimated' }[s] || '');

  function showQuestions() {
    stage('sQuestions', 2);
    const page = S.file?.pages?.find(p => p.index === S.extraction.page) || S.file?.pages?.[0];
    const img = $('#qImg'); if (page) img.src = page.url;
    const { width: W, height: H } = S.extraction.plan.image;
    $('#qOverlay').setAttribute('viewBox', `0 0 ${W} ${H}`);
    const n = S.questions.length;
    $('#qIntro').textContent = n === 1 ? 'Brixine read most of the plan on its own. One thing needs you.'
      : `Brixine read most of the plan on its own. ${n} things need you, most important first.`;
    nextQuestion();
  }

  function nextQuestion() {
    const q = S.questions[0];
    if (!q) return finishQuestions();
    const { width: W, height: H } = S.extraction.plan.image;
    $('#qOverlay').innerHTML = Q.regionSVG(q.region, W, H);
    const done = S.asked - S.questions.length;
    $('#qDots').innerHTML = Array.from({ length: S.asked }, (_, i) => `<i class="${i < done ? 'ok' : i === done ? 'on' : ''}"></i>`).join('');
    Q.show($('#qCard'), q, done, S.asked, async body => {
      const res = await API.answer(q.id, body);
      if (res.needs_rerun) {
        S.extraction = null; S.questions = [];
        showUpload(); showFile(S.file);
        alertBox('Pick the page with the floor plan.', 'Choose it from the pages below, then press “Read the plan”.');
        return;
      }
      S.extraction = res.extraction;
      S.questions = res.questions;
      nextQuestion();
    });
  }

  function finishQuestions() {
    $('#qCard').innerHTML = '<div class="q-done"><div class="stamp mono">All answered</div><p>Thanks. Your answers are in the plan. Have a final look before you confirm.</p></div>';
    $('#qOverlay').innerHTML = '';
    setTimeout(showEditor, 1100);
  }

  /* ---------------------------------------------------------------- phase 3: confirm the 2D plan */
  const draftKey = () => 'brixine-draft-' + (S.extraction && S.extraction.id);
  const clearDraft = () => { try { localStorage.removeItem(draftKey()); } catch {} };

  function showEditor(planOverride) {
    stage('sEditor', 3);
    const page = S.file?.pages?.find(p => p.index === S.extraction.page) || S.file?.pages?.[0];
    if (page) $('#edImg').src = page.url;
    if (!S.editor) {
      S.editor = new PlanEditor($('#edSvg'), { onChange: onPlanChange, onSelect: renderSelection, onEditRoom: id => {
        const inp = $(`#roomList input[data-id="${id}"]`); if (inp) { inp.focus(); inp.select(); }
      } });
    }
    let plan = planOverride || S.extraction.plan, restored = false;
    if (!planOverride) {
      try { const d = JSON.parse(localStorage.getItem(draftKey()) || 'null'); if (d) { plan = d; restored = true; } } catch {}
    }
    S.editor.locked = false;
    S.editor.load(plan);
    S.editor.setTool('select'); setToolButtons('select');
    $('#confirmNote').textContent = restored ? 'Restored your unsaved edits.' : '';
    renderSelection(null);
  }

  function onPlanChange(plan, info) {
    $('#undoBtn').disabled = !info.canUndo; $('#redoBtn').disabled = !info.canRedo;
    const flagged = ['walls', 'rooms', 'openings'].reduce((n, k) => n + plan[k].filter(x => x.flag).length, 0);
    $('#flagCount').textContent = flagged ? `· ${flagged} to check` : '';
    const gaps = count(plan, 'opening');
    $('#edSummary').textContent = `${plan.rooms.length} rooms · ${plan.walls.length} walls · ${count(plan, 'door')} doors · ${count(plan, 'window')} windows` +
      (gaps ? ` · ${gaps} gaps to identify` : '') + (flagged ? ` · dashed amber items were unclear, please check them` : '');
    renderChecks(plan);
    renderScale(plan);
    if (!info.live) { renderRooms(plan); try { localStorage.setItem(draftKey(), JSON.stringify(plan)); } catch {} }
    else updateAreas(plan);
  }

  // reader notes and building-code checks: advice only, never blocking
  function renderChecks(plan) {
    const box = $('#edChecks'); if (!box) return;
    const items = [...(plan.notes || []).map(t => ({ text: t })), ...(plan.warnings || [])];
    box.hidden = !items.length;
    box.innerHTML = items.length ? '<h3>Checks</h3><ul>' + items.map(w => `<li>${esc(w.text)}` +
      (w.verified === false ? ` <span class="muted">(${esc(w.source || '')}: ${esc(w.note || 'not verified')})</span>` : '') + '</li>').join('') + '</ul>' : '';
  }

  function areaText(r, plan) {
    const a = r.area_override ?? r.area;
    return a != null ? `${a.toFixed(1)} ${esc(plan.area_unit || '')}` : '—';   // used in innerHTML
  }
  function renderRooms(plan) {
    const total = plan.rooms.reduce((s, r) => s + (r.area_override ?? r.area ?? 0), 0);
    $('#totalArea').textContent = total ? `· ${total.toFixed(1)} ${plan.area_unit || ''}` : '';
    $('#roomList').innerHTML = plan.rooms.map(r => `<li class="${r.flag ? 'flag' : ''}" data-id="${esc(r.id)}">
      <input data-id="${esc(r.id)}" value="${esc(r.name)}" maxlength="80" aria-label="Room name" placeholder="Name this room">
      <span class="mono">${areaText(r, plan)}</span></li>`).join('') || '<li class="empty-li mono">No rooms found</li>';
  }
  function updateAreas(plan) {
    for (const r of plan.rooms) { const li = $(`#roomList li[data-id="${r.id}"] span`); if (li) li.textContent = areaText(r, plan); }
  }
  $('#roomList').addEventListener('change', e => { if (e.target.matches('input')) S.editor.renameRoom(e.target.dataset.id, e.target.value.trim()); });
  $('#roomList').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('input')) e.target.blur(); });
  $('#roomList').addEventListener('pointerover', e => { const li = e.target.closest('li[data-id]'); S.editor.highlightRoom(li ? li.dataset.id : null); });
  $('#roomList').addEventListener('pointerleave', () => S.editor.highlightRoom(null));

  function renderScale(plan) {
    const s = plan.scale;
    $('#scaleNow').innerHTML = s.px_per_unit && plan.units
      ? `Scale <b>${esc(scaleSource(s.source))}</b>${s.confidence < 0.7 ? ' · low confidence' : ''}`
      : '<b class="warn-t">No scale yet.</b> Select a wall and type its real length.';
    $('#unitsSel').value = plan.units || '';
  }
  $('#scaleForm').onsubmit = e => {
    e.preventDefault();
    const sel = S.editor.sel, msg = $('#scaleMsg');
    const err = S.editor.setScaleFromWall(sel && sel.kind === 'wall' ? sel.id : null, e.target.len.value);
    msg.textContent = err || 'Scale updated. All areas were recalculated.'; msg.classList.toggle('good', !err);
    if (!err) e.target.reset();
  };
  $('#unitsSel').onchange = e => S.editor.setUnits(e.target.value);

  function renderSelection(sel) {
    const box = $('#selBox'), info = $('#selInfo');
    if (sel && sel.kind === 'hint') { $('#toolHint').textContent = sel.text; return; }
    const p = S.editor.plan, x = sel && ({ wall: p.walls, opening: p.openings, room: p.rooms }[sel.kind] || []).find(i => i.id === sel.id);
    if (!x) { box.hidden = true; return; }
    box.hidden = false;
    const conf = `<span class="conf mono">AI confidence ${Math.round((x.name_confidence ?? x.confidence) * 100)}%</span>`;
    const checked = x.flag ? '<button class="btn btn-line sm" data-act="ok">Looks right</button>' : '';
    if (sel.kind === 'wall') {
      const len = G.fmtLength(G.dist(x.a, x.b), p);
      info.innerHTML = `<div><b>${x.exterior ? 'Outer wall' : 'Wall'}</b>${len ? ' · ' + esc(len) : ''}</div>${conf}
        <div class="sel-act">${checked}<button class="btn btn-ghost danger" data-act="del">Delete wall</button></div>`;
      $('#scaleForm').len.placeholder = len ? `now ${len}` : 'e.g. 4.2 m';
    } else if (sel.kind === 'opening') {
      const gap = x.kind !== 'door' && x.kind !== 'window';
      info.innerHTML = `<div><b>${x.kind === 'door' ? 'Door' : x.kind === 'window' ? 'Window' : 'Gap in the wall: door or window?'}</b></div>${conf}
        <div class="sel-act">${gap ? '<button class="btn btn-line sm" data-act="mkdoor">It is a door</button><button class="btn btn-line sm" data-act="mkwin">It is a window</button>'
          : `<button class="btn btn-line sm" data-act="kind">Make it a ${x.kind === 'door' ? 'window' : 'door'}</button>`}
        ${x.kind === 'door' ? '<button class="btn btn-line sm" data-act="flip">Flip swing</button>' : ''}${checked}
        <button class="btn btn-ghost danger" data-act="del">Delete</button></div>`;
    } else {
      info.innerHTML = `<div><b>${esc(x.name || 'Unnamed room')}</b> · ${areaText(x, p)}</div>${conf}
        <div class="sel-act"><button class="btn btn-line sm" data-act="rename">Rename</button>${checked}<button class="btn btn-ghost danger" data-act="del">Delete room</button></div>`;
    }
  }
  $('#selInfo').addEventListener('click', e => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const ed = S.editor, sel = ed.sel, act = b.dataset.act;
    if (act === 'del') ed.deleteSelected();
    if (act === 'ok') ed.markChecked();
    if (act === 'flip') ed.flipSwing();
    if (act === 'mkdoor' || act === 'mkwin') ed.setOpeningKind(act === 'mkdoor' ? 'door' : 'window');
    if (act === 'kind') { const o = ed.plan.openings.find(o => o.id === sel.id); ed.setOpeningKind(o.kind === 'door' ? 'window' : 'door'); }
    if (act === 'rename') { const inp = $(`#roomList input[data-id="${sel.id}"]`); inp && (inp.focus(), inp.select()); }
    renderSelection(ed.sel);
  });

  function setToolButtons(t) { $$('#tools button').forEach(b => b.setAttribute('aria-pressed', b.dataset.tool === t)); }
  const HINTS = { select: 'Drag a wall end to move it. Click a room, wall, door or window to select it.',
                  door: 'Click on a wall to add a door there.', window: 'Click on a wall to add a window there.' };
  $('#tools').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    S.editor.setTool(b.dataset.tool); setToolButtons(b.dataset.tool); $('#toolHint').textContent = HINTS[b.dataset.tool];
  });
  $('#undoBtn').onclick = () => S.editor.undo();
  $('#redoBtn').onclick = () => S.editor.redo();
  $('#viewSeg').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    $('#edGrid').dataset.view = b.dataset.view;
    $$('#viewSeg button').forEach(x => x.setAttribute('aria-pressed', x === b));
  });

  addEventListener('keydown', e => {
    if ($('#sEditor').hidden || !S.editor || e.target.matches('input,select,textarea')) return;
    const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey;
    if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? S.editor.redo() : S.editor.undo(); }
    else if (mod && k === 'y') { e.preventDefault(); S.editor.redo(); }
    else if (k === 'delete' || k === 'backspace') { e.preventDefault(); S.editor.deleteSelected(); }
    else if (k === 'escape') { S.editor.select(null); }
    else if (!mod && ({ v: 'select', d: 'door', w: 'window' })[k]) { const t = ({ v: 'select', d: 'door', w: 'window' })[k]; S.editor.setTool(t); setToolButtons(t); $('#toolHint').textContent = HINTS[t]; }
  });

  $('#confirmBtn').onclick = async () => {
    const b = $('#confirmBtn'); if (b.disabled) return;
    const plan = S.editor.plan;
    if (!plan.scale.px_per_unit || !plan.units) {
      if (!b.dataset.armed) {
        b.dataset.armed = '1'; $('#confirmNote').textContent = 'No scale yet, so sizes are unknown. Click again to confirm anyway.';
        setTimeout(() => { delete b.dataset.armed; }, 5000); return;
      }
    }
    delete b.dataset.armed; b.disabled = true; $('#confirmNote').textContent = 'Saving…'; hideAlert();
    try {
      const res = await API.confirm(S.pid, plan, S.extraction && S.extraction.id);
      clearDraft();
      showDone(res.version, !res.created);
    } catch (e) {
      $('#confirmNote').textContent = '';
      alertBox("Couldn't confirm the plan.", e.message + (e.details ? ' (' + e.details.slice(0, 2).join('; ') + ')' : ''), e.retryable ? () => $('#confirmBtn').click() : null);
    } finally { b.disabled = false; }
  };

  /* ---------------------------------------------------------------- confirmed */
  function showDone(v, unchanged) {
    S.version = v;
    const p = v.plan, total = p.rooms.reduce((s, r) => s + (r.area_override ?? r.area ?? 0), 0);
    $('#doneStamp').textContent = `Plan confirmed · v${v.version}`;
    $('#doneText').textContent = (unchanged ? 'Nothing changed since the last version, so it was kept as is. ' : '') +
      'This version is now locked. The 3D model and everything after it will be built from it.';
    $('#doneSpec').innerHTML = [
      ['Version', 'v' + v.version + ' · ' + new Date(v.created_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })],
      ['Rooms', p.rooms.map(r => `${esc(r.name || 'Unnamed')} <i>${areaText(r, p)}</i>`).join('<br>')],
      ['Total area', total ? `${total.toFixed(1)} ${esc(p.area_unit)}` : 'Unknown (no scale)'],
      ['Openings', `${count(p, 'door')} doors · ${count(p, 'window')} windows`],
      ['Scale', p.scale.px_per_unit ? scaleSource(p.scale.source) : 'Not set'],
      ['Fingerprint', v.plan_hash.slice(0, 12)],
    ].map(([k, val]) => `<tr><th>${k}</th><td>${val}</td></tr>`).join('');
    stage('sDone', 4);
  }
  $('#editAgain').onclick = () => {
    if (!S.extraction) S.extraction = { id: null, page: S.version.plan.image.page, plan: S.version.plan };
    showEditor(S.version.plan);
  };

  /* ---------------------------------------------------------------- background grid (same as the Lab) */
  (function grid() {
    const c = $('#bgGrid'), g = c.getContext('2d'); const gap = 30;
    const draw = () => {
      c.width = innerWidth; c.height = innerHeight;
      const light = document.documentElement.dataset.theme === 'light', dot = light ? '29,107,128' : '145,216,229';
      g.fillStyle = `rgba(${dot},${light ? 0.09 : 0.1})`;
      for (let x = gap / 2; x < c.width; x += gap) for (let y = gap / 2; y < c.height; y += gap) g.fillRect(x - 0.5, y - 0.5, 1, 1);
    };
    draw(); addEventListener('resize', draw); addEventListener('brixine:theme', draw);
  })();

  boot();
})();
