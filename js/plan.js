// Plan workspace: phase 1 (upload + ingest) -> phase 2 (AI reads, asks only if needed) -> phase 3 (confirm).
(() => {
  const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
  const B = window.Brixine, API = window.BrixineAPI, ING = window.PlanIngest, Q = window.PlanQuestions, G = window.PlanGeo;
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtSize = b => b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';
  const params = new URLSearchParams(location.search);
  const S = { pid: params.get('project'), name: params.get('name') || '', health: null, file: null, extraction: null,
              questions: [], asked: 0, editor: null, busy: false };
  const STEPS = window.BrixineSteps;   // steps 04-08 (js/steps/)

  if (!S.pid) { location.replace('lab.html?new'); return; }

  /* ---------------------------------------------------------------- stage + alert helpers */
  // Once a plan is confirmed, steps 03-08 can be opened from the bar at the top.
  // Steps 07-08 need a real image service; the server says so in its health answer.
  const imagesOn = () => !!(S.health && S.health.images && S.health.images.enabled);
  function stage(id, step) {
    document.body.classList.toggle('no-images', !imagesOn());
    $$('.stage').forEach(s => { s.hidden = s.id !== id; });
    const open = !!S.version;
    $$('#flow span').forEach(s => {
      const n = +s.dataset.s, soon = n >= 7 && !imagesOn(), go = open && n >= 3 && n !== step && !soon;
      s.className = (n < step ? 'past' : n === step ? 'on' : '') + (go ? ' go' : '') + (soon ? ' soon' : '');
      if (soon) s.title = 'Coming soon'; else s.removeAttribute('title');
      if (go) { s.tabIndex = 0; s.setAttribute('role', 'link'); } else { s.removeAttribute('tabindex'); s.removeAttribute('role'); }
    });
    $('#flow').dataset.step = step;
    if (id !== 'sReading') clearInterval(S.timer);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    STEPS && STEPS.shown(step, id);
  }
  function flowGo(e) {
    const s = e.target.closest('#flow span.go'); if (!s || (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    const n = +s.dataset.s;
    if (n === 3) showDone(S.version, false); else STEPS.go(n);
  }
  $('#flow').addEventListener('click', flowGo); $('#flow').addEventListener('keydown', flowGo);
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
    S.serverDraft = st.draft || null; S.versions = st.versions || [];
    STEPS && STEPS.load(st);
    const open = (st.questions || []).filter(q => q.status === 'open');
    const lv = st.latest_version;
    // confirmed, or further on (steps 04-08 move the status on: model_3d, survey, style, renders)
    const AFTER = ['plan_confirmed', 'model_3d', 'survey', 'style', 'renders'];
    if (AFTER.includes(st.project.status) && lv &&
        (!lv.source_extraction_id || lv.source_extraction_id === S.extraction?.id)) {
      S.version = lv;
      if (S.serverDraft && S.serverDraft.base_version === lv.version) {      // was editing a new version: carry on
        if (!S.extraction) S.extraction = { id: null, page: lv.plan.image.page, plan: lv.plan };
        return showEditor(lv.plan, { extractionId: S.extraction.id, version: lv.version });
      }
      const at = STEPS && STEPS.resumeStep();
      if (at >= 4) { S.version = lv; return STEPS.go(at, { quiet: true }); }
      return showDone(lv, false);
    }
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
      clearDraft(); API.discardDraft(S.pid).catch(() => {});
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
  // The working copy is autosaved to the server (one draft per project, only you can see it) and to
  // this device as a fallback. Confirm saves a new numbered version that is never overwritten.
  const C = window.PlanChecks;
  const localKey = () => 'brixine-draft-' + S.pid;
  const clearDraft = () => { try { localStorage.removeItem(localKey()); } catch {} S.serverDraft = null; };
  const sameBase = (a, b) => (a.version || null) === (b.version || null) && (a.version ? true : (a.extractionId || null) === (b.extractionId || null));
  const fmtTime = t => new Date(t).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  function draftNote(text, cls) { const n = $('#draftNote'); n.textContent = text; n.className = 'mono ed-saved ' + (cls || ''); }

  function showEditor(planOverride, base) {
    stage('sEditor', 3);
    S.base = base || { extractionId: S.extraction && S.extraction.id, version: null };
    const page = S.file?.pages?.find(p => p.index === (S.extraction?.page ?? 0)) || S.file?.pages?.[0];
    if (!S.editor) {
      S.editor = new PlanEditor($('#edSvg'), {
        change: onPlanChange, select: renderSelection, measure: onMeasure, tool: setToolButtons,
        editRoom: id => nameRoom(id),
      });
    }
    let plan = planOverride || S.extraction.plan, restored = null;
    // newest matching draft wins: the server's (any device) or this device's
    const cands = [];
    const sd = S.serverDraft;
    if (sd && sd.plan && sameBase({ extractionId: sd.base_extraction_id, version: sd.base_version }, S.base)) cands.push({ plan: sd.plan, at: Date.parse(sd.updated_at) || 0, where: 'server' });
    try {
      const ld = JSON.parse(localStorage.getItem(localKey()) || 'null');
      if (ld && ld.plan && sameBase(ld.base || {}, S.base)) cands.push({ plan: ld.plan, at: ld.at || 0, where: 'device' });
    } catch {}
    if (cands.length) { const best = cands.sort((a, b) => b.at - a.at)[0]; plan = best.plan; restored = best; }
    S.editor.locked = false;
    S.editor.load(plan);
    S.editor.setOverlay(page ? page.url : null);
    S.editor.setOverlayOpacity($('#origOp').value / 100);
    S.editor.setTool('select');
    $('#confirmNote').textContent = '';
    draftNote(restored ? `Restored your draft from ${fmtTime(restored.at)}${restored.where === 'device' ? ' (this device)' : ''}.` : 'Changes are saved as a draft as you go.');
    $('#measureBox').hidden = true;
    renderSelection(null);
  }

  // ---- naming a room: a small box on the plan itself, so the page doesn't jump (phones especially)
  function nameRoom(id) {
    const r = S.editor.plan.rooms.find(r => r.id === id); if (!r) return;
    const f = $('#nameForm'); f.dataset.id = id; f.hidden = false; f.n.value = r.name || '';
    // after the pointer event ends, or the browser moves focus back to the page
    setTimeout(() => { f.n.focus({ preventScroll: true }); f.n.select(); }, 60);
  }
  function closeName(save) {
    const f = $('#nameForm'); if (f.hidden) return;
    if (save && f.n.value.trim()) S.editor.renameRoom(f.dataset.id, f.n.value.trim());
    f.hidden = true;
  }
  $('#nameForm').onsubmit = e => { e.preventDefault(); closeName(true); };
  $('#nameForm').n.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); closeName(false); } });
  $('#nameForm').n.addEventListener('blur', () => setTimeout(() => closeName(true), 120));

  // ---- autosave
  let saveTimer = null, saving = null, dirty = false;
  function scheduleSave(plan) {
    try { localStorage.setItem(localKey(), JSON.stringify({ plan, base: S.base, at: Date.now() })); } catch {}
    dirty = true; draftNote('Unsaved changes…');
    clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 1500);
  }
  async function saveNow() {
    if (!dirty || !S.editor || $('#sEditor').hidden) return;
    if (saving) { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 800); return; }
    dirty = false; draftNote('Saving draft…');
    const plan = S.editor.plan;
    saving = API.saveDraft(S.pid, plan, S.base.extractionId, S.base.version)
      .then(r => { S.serverDraft = { plan, base_extraction_id: S.base.extractionId || null, base_version: S.base.version || null, updated_at: r.draft.updated_at }; if (!dirty) draftNote(`Draft saved · ${fmtTime(Date.now())}`, 'good'); })
      .catch(e => {
        if (e.code === 'rate_limit' || e.retryable || e.code === 'offline') { dirty = true; clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 6000); }
        draftNote(e.code === 'invalid_plan' ? 'Draft not saved: ' + (e.details?.[0] || e.message) : 'Saved on this device only. We will retry.', 'warn');
      })
      .finally(() => { saving = null; });
  }
  addEventListener('beforeunload', e => { if (dirty) { saveNow(); e.preventDefault(); } });

  function onPlanChange(plan, info) {
    $('#undoBtn').disabled = !info.canUndo; $('#redoBtn').disabled = !info.canRedo;
    const flagged = S.editor.flagged().length;
    $('#flagCount').textContent = flagged ? `· ${flagged} to check` : '';
    $('#nextFlag').hidden = !flagged; $('#flagN').textContent = flagged;
    const gaps = count(plan, 'opening');
    $('#edSummary').textContent = `${plan.rooms.length} rooms · ${plan.walls.length} walls · ${count(plan, 'door')} doors · ${count(plan, 'window')} windows` +
      (gaps ? ` · ${gaps} gaps to identify` : '') + (flagged ? ' · dashed amber items were unclear, please check them' : '');
    renderScale(plan);
    if (!info.live) { renderRooms(plan); renderChecks(plan); scheduleSave(plan); }
    else updateAreas(plan);
    if (S.editor.sel) renderSelection(S.editor.sel, true);
  }

  // reader notes, plus room-size and door-width checks recomputed from the current plan (advice only)
  function renderChecks(plan) {
    const box = $('#edChecks'); if (!box) return;
    const items = [...(plan.notes || []).map(t => ({ text: t })), ...C.refresh(plan)];
    box.hidden = !items.length;
    if (!items.length) { box.innerHTML = ''; return; }
    // each source is written once, under the list; every line says whether its rule is verified
    const srcs = [];
    const ref = w => { if (!w.source) return 0; const k = w.source + '|' + (w.note || ''); let i = srcs.findIndex(x => x.k === k); if (i < 0) { srcs.push({ k, w }); i = srcs.length - 1; } return i + 1; };
    const SHOW = 4, open = S.checksOpen || items.length <= SHOW + 1;
    const li = (w, i) => { const n = ref(w);
      return `<li${w.target ? ` data-k="${esc(w.target.type)}" data-id="${esc(w.target.id)}" tabindex="0" class="go"` : ''}${!open && i >= SHOW ? ' hidden' : ''}>` +
        `<span>${esc(w.text)}</span>` + (n ? `<sup class="mono">${n}</sup>` : '') +
        (w.verified === false ? ' <span class="tag">unverified</span>' : '') + '</li>'; };
    const list = items.map(li).join('');
    box.innerHTML = `<h3>Checks <span class="muted">· ${items.length} · advice only, nothing is blocked</span></h3><ul>${list}</ul>` +
      (items.length > SHOW + 1 ? `<button type="button" class="linkish mono" id="checksMore">${open ? 'Show fewer' : `Show all ${items.length}`}</button>` : '') +
      (srcs.length ? '<p class="srcs">' + srcs.map((x, i) => `<sup class="mono">${i + 1}</sup> ${esc(x.w.source)}${x.w.verified === false ? ` — ${esc(x.w.note || 'not verified')}` : ''}.`).join('<br>') + '</p>' : '');
  }
  $('#edChecks').addEventListener('click', e => {
    if (e.target.id === 'checksMore') { S.checksOpen = !S.checksOpen; renderChecks(S.editor.plan); return; }
  });
  $('#edChecks').addEventListener('click', e => {
    const li = e.target.closest('li.go'); if (!li || !S.editor) return;
    const s = { kind: li.dataset.k, id: li.dataset.id }; S.editor.select(s); S.editor.zoomTo(s);
    $('#edSvg').scrollIntoView({ block: 'center', behavior: 'smooth' });
  });

  function areaText(r, plan) {
    const a = r.area_override ?? r.area;
    return a != null ? `${a.toFixed(1)} ${esc(plan.area_unit || '')}` : '—';   // used in innerHTML
  }
  function renderRooms(plan) {
    const total = plan.rooms.reduce((s, r) => s + (r.area_override ?? r.area ?? 0), 0);
    $('#totalArea').textContent = total ? `· ${total.toFixed(1)} ${plan.area_unit || ''}` : '';
    const focused = document.activeElement && document.activeElement.closest('#roomList') ? document.activeElement.dataset.id : null;
    $('#roomList').innerHTML = plan.rooms.map(r => `<li class="${r.flag ? 'flag' : ''}" data-id="${esc(r.id)}">
      <input data-id="${esc(r.id)}" value="${esc(r.name)}" maxlength="80" aria-label="Room name" placeholder="Name this room">
      <span class="mono">${areaText(r, plan)}</span></li>`).join('') || '<li class="empty-li mono">No rooms yet. Use the Room tool to outline one.</li>';
    if (focused) { const i = $(`#roomList input[data-id="${focused}"]`); i && i.focus(); }
  }
  function updateAreas(plan) {
    for (const r of plan.rooms) { const li = $(`#roomList li[data-id="${r.id}"] span`); if (li) li.textContent = areaText(r, plan); }
  }
  $('#roomList').addEventListener('change', e => { if (e.target.matches('input')) S.editor.renameRoom(e.target.dataset.id, e.target.value.trim()); });
  $('#roomList').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('input')) e.target.blur(); });
  $('#roomList').addEventListener('pointerover', e => { const li = e.target.closest('li[data-id]'); S.editor.highlightRoom(li ? li.dataset.id : null); });
  $('#roomList').addEventListener('pointerleave', () => S.editor.highlightRoom(null));
  $('#roomList').addEventListener('focusin', e => { const li = e.target.closest('li[data-id]'); if (li) S.editor.select({ kind: 'room', id: li.dataset.id }); });

  function renderScale(plan) {
    const s = plan.scale;
    $('#scaleNow').innerHTML = s.px_per_unit && plan.units
      ? `Scale <b>${esc(scaleSource(s.source))}</b>${s.confidence < 0.7 ? ' · <span class="warn-t">low confidence, please check</span>' : ''}`
      : '<b class="warn-t">No scale yet.</b> Use the Scale tool to mark a length you know, or select a wall and type its length.';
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

  function onMeasure(px, len) {
    $('#measureBox').hidden = false; $('#measureMsg').textContent = len ? `It measures ${len} at the current scale.` : '';
    $('#measureMsg').classList.remove('good');
    const i = $('#measureForm').len; i.value = ''; i.focus({ preventScroll: true });
    $('#measureBox').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  $('#measureForm').onsubmit = e => {
    e.preventDefault();
    const err = S.editor.setScaleFromMeasure(e.target.len.value), msg = $('#measureMsg');
    msg.textContent = err || 'Scale set. All sizes were recalculated.'; msg.classList.toggle('good', !err);
    if (!err) { e.target.reset(); setTimeout(() => { $('#measureBox').hidden = true; }, 2200); S.editor.setTool('select'); }
  };

  function renderSelection(sel, keepInputs) {
    const box = $('#selBox'), info = $('#selInfo');
    if (sel && sel.kind === 'hint') { $('#toolHint').textContent = sel.text; return; }
    const p = S.editor.plan, x = sel && ({ wall: p.walls, opening: p.openings, room: p.rooms }[sel.kind] || []).find(i => i.id === sel.id);
    if (!x) { box.hidden = true; return; }
    if (keepInputs && info.contains(document.activeElement)) return;
    box.hidden = false;
    const conf = `<span class="conf mono">${x.flag || (x.confidence ?? 1) < 1 ? 'Reader confidence ' + Math.round((x.name_confidence ?? x.confidence) * 100) + '%' : 'Checked'}</span>`;
    const checked = x.flag ? '<button class="btn btn-line sm" data-act="ok">Looks right</button>' : '';
    const scaled = !!(p.scale.px_per_unit && p.units);
    const field = (name, label, val, ph) => `<form class="sel-field" data-f="${name}"><label class="field"><span>${label}</span><input name="v" value="${esc(val || '')}" placeholder="${esc(ph)}" autocomplete="off"${scaled ? '' : ' disabled'}></label><button class="btn btn-line sm" type="submit"${scaled ? '' : ' disabled'}>Set</button></form>`;
    if (sel.kind === 'wall') {
      const len = G.fmtLength(G.dist(x.a, x.b), p), th = G.fmtLength(x.thickness, p);
      info.innerHTML = `<div><b>${x.exterior ? 'Outer wall' : 'Wall'}</b>${len ? ' · ' + esc(len) : ''}</div>${conf}
        ${field('len', 'Length', '', len ? 'now ' + len : 'set the scale first')}${field('thick', 'Thickness', '', th ? 'now ' + th : '')}
        <div class="sel-act">${checked}<button class="btn btn-line sm" data-act="ext">${x.exterior ? 'Mark as inner wall' : 'Mark as outer wall'}</button><button class="btn btn-ghost danger" data-act="del">Delete wall</button></div>`;
      $('#scaleForm').len.placeholder = len ? `now ${len}` : 'e.g. 4.2 m';
    } else if (sel.kind === 'opening') {
      const gap = x.kind !== 'door' && x.kind !== 'window', wd = G.fmtLength(x.width, p);
      info.innerHTML = `<div><b>${x.kind === 'door' ? 'Door' : x.kind === 'window' ? 'Window' : 'Gap in the wall: door or window?'}</b>${wd ? ' · ' + esc(wd) + ' wide' : ''}</div>${conf}
        ${field('width', 'Width', '', wd ? 'now ' + wd : '')}
        <div class="sel-act">${gap ? '<button class="btn btn-line sm" data-act="mkdoor">It is a door</button><button class="btn btn-line sm" data-act="mkwin">It is a window</button>'
          : `<button class="btn btn-line sm" data-act="kind">Make it a ${x.kind === 'door' ? 'window' : 'door'}</button>`}
        ${x.kind === 'door' ? '<button class="btn btn-line sm" data-act="flip">Flip swing</button>' : ''}${checked}
        <button class="btn btn-ghost danger" data-act="del">Delete</button></div><p class="mono sel-tip">Drag it along the wall to move it.</p>`;
    } else {
      info.innerHTML = `<div><b>${esc(x.name || 'Unnamed room')}</b> · ${areaText(x, p)}</div>${conf}
        <div class="sel-act"><button class="btn btn-line sm" data-act="rename">Rename</button>${checked}<button class="btn btn-ghost danger" data-act="del">Delete room</button></div>
        <p class="mono sel-tip">Drag the room to move it, or its square corners to reshape it.</p>`;
    }
  }
  $('#selInfo').addEventListener('click', e => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const ed = S.editor, sel = ed.sel, act = b.dataset.act;
    if (act === 'del') ed.deleteSelected();
    if (act === 'ok') ed.markChecked();
    if (act === 'flip') ed.flipSwing();
    if (act === 'ext') ed.toggleExterior();
    if (act === 'mkdoor' || act === 'mkwin') ed.setOpeningKind(act === 'mkdoor' ? 'door' : 'window');
    if (act === 'kind') { const o = ed.plan.openings.find(o => o.id === sel.id); ed.setOpeningKind(o.kind === 'door' ? 'window' : 'door'); }
    if (act === 'rename') { nameRoom(sel.id); return; }
    renderSelection(ed.sel);
  });
  $('#selInfo').addEventListener('submit', e => {
    e.preventDefault();
    const f = e.target.closest('.sel-field'); if (!f) return;
    const ed = S.editor, v = f.v.value, fn = { len: 'setWallLength', thick: 'setWallThickness', width: 'setOpeningWidth' }[f.dataset.f];
    const err = ed[fn](v);
    renderSelection(ed.sel);
    if (err) { const m = document.createElement('p'); m.className = 'wiz-msg mono'; m.textContent = err; $('#selInfo').append(m); }
  });

  const HINTS = {
    select: 'Drag walls, corners, doors and windows to move them. Drag empty space to pan; scroll or pinch to zoom.',
    wall: 'Click where the wall starts, then each corner. Double-click, Enter or Esc to stop. Hold Alt to place freely.',
    room: 'Click each corner of the room, then the first corner again to close it.',
    door: 'Click on a wall to add a door there.', window: 'Click on a wall to add a window there.',
    measure: 'Click both ends of a length you know (a dimension line or a wall), then type its real length.',
  };
  function setToolButtons(t) {
    $$('#tools button').forEach(b => b.setAttribute('aria-pressed', b.dataset.tool === t));
    $('#toolHint').textContent = HINTS[t] || '';
  }
  $('#tools').addEventListener('click', e => { const b = e.target.closest('button'); if (b) S.editor.setTool(b.dataset.tool); });
  $('#undoBtn').onclick = () => S.editor.undo();
  $('#redoBtn').onclick = () => S.editor.redo();
  $('#snapBtn').onclick = e => { const on = e.currentTarget.getAttribute('aria-pressed') !== 'true'; e.currentTarget.setAttribute('aria-pressed', on); S.editor.setSnap(on); };
  $('#dimsBtn').onclick = e => { const on = e.currentTarget.getAttribute('aria-pressed') !== 'true'; e.currentTarget.setAttribute('aria-pressed', on); S.editor.setDims(on); };
  $('#nextFlag').onclick = () => S.editor.nextFlagged();
  $('#zoomIn').onclick = () => S.editor.zoom(1.4);
  $('#zoomOut').onclick = () => S.editor.zoom(1 / 1.4);
  $('#zoomFit').onclick = () => S.editor.fit();
  $('#origOp').oninput = e => { $('#origOpV').textContent = e.target.value + '%'; S.editor && S.editor.setOverlayOpacity(e.target.value / 100); };

  const KEYS = { v: 'select', l: 'wall', r: 'room', d: 'door', w: 'window', m: 'measure' };
  addEventListener('keydown', e => {
    if ($('#sEditor').hidden || !S.editor || e.target.matches('input,select,textarea')) return;
    const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey, ed = S.editor;
    if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? ed.redo() : ed.undo(); }
    else if (mod && k === 'y') { e.preventDefault(); ed.redo(); }
    else if (k === 'delete' || k === 'backspace') { e.preventDefault(); ed.deleteSelected(); }
    else if (k === 'escape') { if (ed.draw) ed.finishDraw(); else if (ed.measureLine) ed.cancelDraw(); else ed.select(null); }
    else if (k === 'enter' && ed.draw) { e.preventDefault(); ed.finishDraw(); }
    else if (k === '+' || k === '=') ed.zoom(1.4);
    else if (k === '-') ed.zoom(1 / 1.4);
    else if (k === '0') ed.fit();
    else if (k === ' ') { e.preventDefault(); ed._space = true; }
    else if (!mod && KEYS[k]) ed.setTool(KEYS[k]);
  });
  addEventListener('keyup', e => { if (e.key === ' ' && S.editor) S.editor._space = false; });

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
    clearTimeout(saveTimer); dirty = false;
    try {
      const res = await API.confirm(S.pid, plan, S.extraction && S.extraction.id);
      clearDraft();
      if (res.created) S.versions = [{ id: res.version.id, version: res.version.version, plan_hash: res.version.plan_hash, created_at: res.version.created_at }, ...(S.versions || [])];
      STEPS && STEPS.versionChanged(res.version);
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
      'This version is saved and locked: it is never overwritten, and only you can open it. The 3D model is built from it.';
    const warns = (p.warnings || []).filter(w => w.code === 'min_area' || w.code === 'min_width' || w.code === 'door_width');
    $('#doneSpec').innerHTML = [
      ['Version', 'v' + v.version + ' · ' + new Date(v.created_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })],
      ['Rooms', p.rooms.map(r => `${esc(r.name || 'Unnamed')} <i>${areaText(r, p)}</i>`).join('<br>') || '—'],
      ['Total area', total ? `${total.toFixed(1)} ${esc(p.area_unit)}` : 'Unknown (no scale)'],
      ['Openings', `${count(p, 'door')} doors · ${count(p, 'window')} windows`],
      ['Scale', p.scale.px_per_unit ? scaleSource(p.scale.source) : 'Not set'],
      ['Checks', warns.length ? warns.map(w => esc(w.text)).join('<br>') + '<br><i>Advice only, rules not verified</i>' : 'No size or door warnings'],
      ['Fingerprint', v.plan_hash.slice(0, 12)],
    ].map(([k, val]) => `<tr><th>${k}</th><td>${val}</td></tr>`).join('');
    const vs = S.versions || [];
    $('#versionsBox').hidden = vs.length < 2;
    $('#versionList').innerHTML = vs.map(x => `<li${x.version === v.version ? ' class="on"' : ''}>v${x.version} · ${new Date(x.created_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })} · ${esc(x.plan_hash.slice(0, 8))}</li>`).join('');
    stage('sDone', 3);
    STEPS && STEPS.save({ ui_step: 3 });
  }
  $('#toModel').onclick = () => STEPS.go(4);
  $('#editAgain').onclick = () => {
    if (!S.extraction) S.extraction = { id: null, page: S.version.plan.image.page, plan: S.version.plan };
    showEditor(S.version.plan, { extractionId: S.extraction.id, version: S.version.version });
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

  // what steps 04-08 need from this page
  STEPS && STEPS.init({ S, API, B, G, stage, alertBox, hideAlert, esc, showDone: () => showDone(S.version, false),
    editPlan: () => $('#editAgain').click(), reload: () => boot() });
  boot();
})();
