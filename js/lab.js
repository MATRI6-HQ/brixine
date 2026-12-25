// Brixine Lab: projects, the new-project wizard and plan uploads.
// Works with Supabase when it's set up, and falls back to a demo mode stored in this browser.
(() => {
  const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
  const B = window.Brixine, cfg = B.cfg;
  const MAX_MB = cfg.maxFileMB || 50, MAX_FILES = 10, BUCKET = cfg.planBucket || 'plans';
  const EXT = { dwg: 'application/acad', dxf: 'application/dxf', pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' };
  // Stages 2-3 need the plan server (server/app.py). Until it answers, the Lab shows them as in progress.
  let planApi = false;
  const STAGES = [['Upload', 'live', 'Live now'], ['AI reads your plan', 'next', 'Building now'], ['Confirm the plan', 'next', 'Building now'], ['3D model'], ['Survey'], ['Inspiration'], ['Your rooms'], ['Edit by typing'], ['Walkthrough'], ['Share and sell']];
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const extOf = n => (n.split('.').pop() || '').toLowerCase();
  const fmtSize = b => b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';
  const fmtDate = d => new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  const uuid = () => crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); });
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* =================== Data store =================== */
  const Store = {
    mode: 'demo', user: null, blobs: new Map(),
    async init() {
      if (!B.client) return this.demo('Supabase keys are missing in js/config.js, so projects are saved in this browser only.');
      try {
        const session = await B.guestSession();
        this.user = session.user;
        const { error } = await B.client.from('projects').select('id').limit(1);
        if (error) throw Object.assign(error, { stage: 'db' });
        this.mode = 'live';
      } catch (e) {
        console.warn('Brixine Lab is in demo mode:', e);
        const m = String(e.message || e);
        if (e.stage === 'auth' && /captcha|security check/i.test(m)) return this.demo('The security check did not finish. Reload the page to try again.');
        if (e.stage === 'auth' && /anonymous/i.test(m)) return this.demo('Turn on anonymous sign-ins in Supabase (Authentication → Sign In / Providers → Allow anonymous sign-ins). Until then, projects are saved in this browser only.');
        if (e.stage === 'db') return this.demo('Supabase is connected but the tables are missing. Run supabase/schema.sql in the Supabase SQL editor. Until then, projects are saved in this browser only.');
        return this.demo("Couldn't reach Supabase (" + esc(m).slice(0, 120) + '). Projects are saved in this browser only for now.');
      }
    },
    demo(reason) { this.mode = 'demo'; this.reason = reason; },

    _local() { if (cfg.apiBase) return []; try { return JSON.parse(localStorage.getItem('brixine-demo-projects') || '[]'); } catch { return []; } },
    _save(list) { localStorage.setItem('brixine-demo-projects', JSON.stringify(list)); },

    async list() {
      if (this.mode === 'demo') return this._local();
      const { data, error } = await B.client.from('projects')
        .select('id,name,location,contact_email,property_type,thumb_path,created_at,status,plan_files(id,file_name,file_type,size_bytes,path,created_at,status)')
        .order('created_at', { ascending: false });
      if (error) throw error;
      const thumbs = data.filter(p => p.thumb_path).map(p => p.thumb_path);
      if (thumbs.length) {
        const { data: urls } = await B.client.storage.from(BUCKET).createSignedUrls(thumbs, 3600);
        const map = Object.fromEntries((urls || []).map(u => [u.path, u.signedUrl]));
        data.forEach(p => { if (p.thumb_path) p.thumb = map[p.thumb_path]; });
      }
      return data;
    },

    async create(p) {
      const row = { id: uuid(), name: p.name, property_type: p.property_type || null, location: p.location || null, contact_name: p.contact_name, contact_email: p.contact_email, contact_phone: p.contact_phone || null, role: p.role || null, status: 'uploaded', step: 1, privacy_version: B.PRIVACY_VERSION };
      if (this.mode === 'demo') {
        const list = this._local(); const item = { ...row, created_at: new Date().toISOString(), plan_files: [] };
        list.unshift(item); this._save(list); return item;
      }
      const { error } = await B.client.from('projects').insert(row);
      if (error) throw error;
      return { ...row, created_at: new Date().toISOString(), plan_files: [] };
    },

    async upload(project, file, onProgress) {
      const ext = extOf(file.name), type = EXT[ext] || 'application/octet-stream';
      const id = uuid();
      if (this.mode === 'demo') {
        for (let k = 1; k <= 10; k++) { await new Promise(r => setTimeout(r, 70)); onProgress(k / 10); }
        this.blobs.set(id, URL.createObjectURL(file));
        const meta = { id, file_name: file.name, file_type: ext, size_bytes: file.size, path: 'local/' + id, created_at: new Date().toISOString() };
        const list = this._local(), p = list.find(x => x.id === project.id);
        if (p) { p.plan_files.push(meta); if (!p.thumb && /^(jpe?g|png)$/.test(ext)) p.thumb = await thumbData(file); this._save(list); }
        return meta;
      }
      const path = `${this.user.id}/${project.id}/${id}.${ext}`;
      await xhrUpload(path, file, type, onProgress);
      const meta = { id, project_id: project.id, file_name: file.name, file_type: ext, size_bytes: file.size, path };
      const { error } = await B.client.from('plan_files').insert(meta);
      if (error) throw error;
      if (!project.thumb_path && /^(jpe?g|png)$/.test(ext)) {
        try {
          const blob = await thumbBlob(file), tp = `${this.user.id}/${project.id}/_thumb.jpg`;
          await xhrUpload(tp, blob, 'image/jpeg', () => {}, true);
          await B.client.from('projects').update({ thumb_path: tp }).eq('id', project.id);
          project.thumb_path = tp;
        } catch (e) { console.warn('Thumbnail skipped', e); }
      }
      return { ...meta, created_at: new Date().toISOString() };
    },

    async fileUrl(f) {
      if (this.mode === 'demo') return this.blobs.get(f.id) || null;
      const { data, error } = await B.client.storage.from(BUCKET).createSignedUrl(f.path, 600, { download: f.file_name });
      if (error) throw error;
      return data.signedUrl;
    },

    async remove(project) {
      if (this.mode === 'demo') { this._save(this._local().filter(p => p.id !== project.id)); return; }
      const { data: drafts, error: lookupError } = await B.client.from('plan_extractions').select('id').eq('project_id', project.id);
      if (lookupError) throw lookupError;
      await removeProjectFiles(B.client.storage.from(BUCKET), this.user.id, project.id);
      const { error } = await B.client.from('projects').delete().eq('id', project.id);
      if (error) throw error;
      for (const { id } of drafts) {
        try { localStorage.removeItem('brixine-draft-' + id); } catch {}
      }
    }
  };

  async function xhrUpload(path, body, type, onProgress, upsert = false) {
    const { data: { session } } = await B.client.auth.getSession();
    const url = `${cfg.supabaseUrl}/storage/v1/object/${BUCKET}/${path.split('/').map(encodeURIComponent).join('/')}`;
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('POST', url);
      x.timeout = 180000;
      x.ontimeout = () => reject(new Error('Upload timed out. Please retry.'));
      x.setRequestHeader('Authorization', 'Bearer ' + session.access_token);
      x.setRequestHeader('apikey', cfg.supabaseKey);
      x.setRequestHeader('x-upsert', upsert ? 'true' : 'false');
      x.setRequestHeader('Content-Type', type);
      x.upload.onprogress = e => e.lengthComputable && onProgress(e.loaded / e.total);
      x.onload = () => x.status < 300 ? resolve() : reject(new Error(parseErr(x.responseText) || 'Upload failed (' + x.status + ')'));
      x.onerror = () => reject(new Error('Network error during upload'));
      x.send(body);
    });
  }
  const parseErr = t => { try { const j = JSON.parse(t); return j.message || j.error; } catch { return t?.slice(0, 120); } };

  function loadImg(file) { return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); }); }
  async function thumbCanvas(file, max = 640) {
    const img = await loadImg(file), k = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
    URL.revokeObjectURL(img.src); return c;
  }
  const thumbData = async f => (await thumbCanvas(f, 420)).toDataURL('image/jpeg', .72);
  async function thumbBlob(file) {
    const canvas = await thumbCanvas(file);
    return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Thumbnail failed')), 'image/jpeg', .8));
  }

  /* =================== UI: header, rail, board =================== */
  let projects = [];

  function renderStages(el, current = 1) {
    el.innerHTML = STAGES.map(([name, cls = '', note = 'Coming soon'], i) =>
      `<li class="${cls}"><b>${String(i + 1).padStart(2, '0')}</b><div>${esc(name)}<small>${esc(note)}</small></div></li>`).join('');
  }

  function setMode() {
    const m = $('#mode');
    m.className = 'mode mono ' + Store.mode;
    m.querySelector('b').textContent = Store.mode === 'live' ? 'Connected' : cfg.apiBase ? 'Offline' : 'Demo mode';
    const who = B.contact();
    $('#whoami').textContent = who?.email || (Store.mode === 'live' ? 'Guest session' : 'Guest');
    const ban = $('#banner');
    if (Store.mode === 'demo' && cfg.apiBase) {
      ban.hidden = false;
      ban.textContent = (/security check/i.test(Store.reason || '') ? Store.reason : 'Storage is unavailable. Project creation and uploads are paused. Check your connection and reload.');
    } else if (Store.mode === 'demo') { ban.hidden = false; ban.innerHTML = '<b>Demo mode.</b> ' + Store.reason; } else ban.hidden = true;
  }

  const planSvg = `<svg class="mini" viewBox="0 0 400 260"><path d="M20 20h360v220H20z"/><path d="M20 120h120v120M140 20v60M140 120h80v-40h160M260 120v120M220 80v40M300 180h80"/></svg>`;
  function cardHTML(p, i) {
    const files = p.plan_files || [], first = files[0];
    const art = p.thumb ? `<img loading="lazy" decoding="async" src="${esc(p.thumb)}" alt="">` : first ? `${planSvg}<div class="ft">${esc(first.file_type.toUpperCase())}</div>` : planSvg;
    return `<button class="card" data-id="${esc(p.id)}" aria-label="Open ${esc(p.name)}">
      <span class="badge">${files.length ? 'Plan received' : 'No plan yet'}</span>
      <div class="art">${art}</div><div class="shine"></div>
      <div class="tb"><div class="name"><span>Project</span><b>${esc(p.name)}</b></div>
       <div><span>Location</span><b>${esc(p.location || '—')}</b></div><div><span>Type</span><b>${esc(p.property_type || '—')}</b></div>
       <div><span>Files</span><b>${String(files.length).padStart(2, '0')}</b></div><div><span>Sheet</span><b>A-${String(projects.length - i).padStart(2, '0')} · ${fmtDate(p.created_at)}</b></div></div>
    </button>`;
  }

  function renderBoard(highlight) {
    const grid = $('#grid');
    $('#count').textContent = String(projects.length).padStart(2, '0');
    $('#empty').hidden = projects.length > 0;
    grid.innerHTML = projects.map(cardHTML).join('');
    $$('.card').forEach(c => {
      c.onclick = () => openDrawer(c.dataset.id);
      if (c.dataset.id === highlight) c.classList.add('new-in');
      if (!reduced) {
        c.onpointermove = e => {
          const r = c.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
          c.style.setProperty('--ry', ((x - .5) * 10).toFixed(2) + 'deg'); c.style.setProperty('--rx', ((.5 - y) * 8).toFixed(2) + 'deg');
          c.style.setProperty('--gx', x * 100 + '%'); c.style.setProperty('--gy', y * 100 + '%');
        };
        c.onpointerleave = () => { c.style.setProperty('--rx', '0deg'); c.style.setProperty('--ry', '0deg'); };
      }
    });
    if (window.gsap && !reduced && !highlight && projects.length) gsap.from('.card', { y: 40, opacity: 0, rotateX: 18, duration: .9, ease: 'expo.out', stagger: .06, clearProps: 'transform,opacity' });
  }

  async function refresh(highlight) {
    try { projects = await Store.list(); }
    catch {
      const banner = $('#banner');
      banner.hidden = false;
      banner.textContent = 'Could not refresh your projects. Check your connection and reload the page.';
      return;
    }
    setMode();
    renderBoard(highlight);
  }

  /* =================== Wizard =================== */
  const wiz = $('#wizard'), form = $('#wizForm'), panes = $$('.pane'), msg = $('#wizMsg');
  const TITLES = ['Name your <em>project.</em>', 'Who should we <em>send it to?</em>', 'Drop in the <em>plan.</em>'];
  let step = 0, picked = [], chips = {}, created = null, busy = false;

  function say(el, t, good) { el.textContent = t || ''; el.classList.toggle('good', !!good); }
  function tb(id, v) { const el = $(id); const nv = v || '—'; if (el.textContent !== nv) { el.textContent = nv; el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); } }

  function openWizard() {
    for (const item of picked) if (item.url) URL.revokeObjectURL(item.url);
    step = 0; picked = []; chips = {}; created = null; busy = false;
    form.reset(); $$('.chips button').forEach(b => b.setAttribute('aria-pressed', 'false'));
    const c = B.contact();
    if (c) { form.contact_name.value = c.name || ''; form.contact_email.value = c.email || ''; form.contact_phone.value = c.phone || ''; }
    $('#done').hidden = true; form.hidden = false; $('#wizSteps').hidden = false; $('#wizTitle').hidden = false;
    tb('#tbName', 'Untitled'); tb('#tbType'); tb('#tbLoc'); tb('#tbClient', c?.name); $('#tbFiles').textContent = '0';
    $('#tbDate').textContent = fmtDate(Date.now()); $('#tbSheet').textContent = 'A-' + String(projects.length + 1).padStart(2, '0');
    $('#tbThumb').hidden = true; $('#maxMb').textContent = MAX_MB;
    renderFiles(); show(0);
    wiz.hidden = false; const sheet = wiz.querySelector('.wiz-sheet'); sheet.classList.remove('opening'); void sheet.offsetWidth; sheet.classList.add('opening');
    document.body.style.overflow = 'hidden';
    setTimeout(() => form.name.focus(), reduced ? 0 : 500);
  }
  function closeWizard() { if (busy) return; wiz.hidden = true; document.body.style.overflow = ''; }

  function show(n, back) {
    step = n;
    panes.forEach((p, i) => { p.classList.toggle('on', i === n); p.classList.toggle('back', !!back && i === n); });
    $$('#wizSteps span').forEach((s, i) => { s.className = i === n ? 'on' : i < n ? 'done' : ''; });
    $('#wizTitle').innerHTML = TITLES[n];
    $('#backBtn').style.visibility = n ? 'visible' : 'hidden';
    $('#nextBtn').innerHTML = (n === 2 ? (created ? 'Retry upload' : 'Create project') : 'Next') + ' <svg class="arrow"><path d="M5 12h14m-5-5 5 5-5 5"/></svg>';
    say(msg, '');
  }

  // Chips
  $$('.chips').forEach(group => {
    group.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', 'false'));
    group.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      const on = b.getAttribute('aria-pressed') !== 'true';
      group.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', 'false'));
      b.setAttribute('aria-pressed', on); chips[group.dataset.chips] = on ? b.textContent : '';
      if (group.dataset.chips === 'property_type') tb('#tbType', chips.property_type);
    });
  });
  form.addEventListener('input', e => {
    e.target.closest('.field')?.classList.remove('bad');
    if (e.target.name === 'name') tb('#tbName', e.target.value.trim() || 'Untitled');
    if (e.target.name === 'location') tb('#tbLoc', /maps|goo\.gl/.test(e.target.value) ? 'Google Maps pin' : e.target.value.trim());
    if (e.target.name === 'contact_name') tb('#tbClient', e.target.value.trim());
  });

  function validate(n) {
    const bad = [];
    if (n === 0 && !form.name.value.trim()) bad.push(['name', 'Give your project a name.']);
    if (n === 1) {
      if (!form.contact_name.value.trim()) bad.push(['contact_name', 'Please add your name.']);
      if (!B.emailOk(form.contact_email.value.trim())) bad.push(['contact_email', 'Please add a valid email so we can send you results.']);
    }
    if (n === 2 && !picked.length) { say(msg, 'Add at least one floor plan file.'); return false; }
    if (n === 2 && !form.consent.checked) { say(msg, 'Please tick the box to agree to the privacy notice before uploading.'); form.consent.focus(); return false; }
    bad.forEach(([f]) => form[f].closest('.field').classList.add('bad'));
    if (bad.length) { say(msg, bad[0][1]); form[bad[0][0]].focus(); return false; }
    return true;
  }

  $('#backBtn').onclick = () => !busy && step > 0 && show(step - 1, true);
  form.addEventListener('submit', async e => {
    e.preventDefault(); if (busy) return;
    if (!validate(step)) return;
    if (step < 2) return show(step + 1);
    await createAndUpload();
  });

  // Files
  const drop = $('#drop'), input = $('#fileInput');
  drop.onclick = () => input.click();
  drop.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } };
  input.onchange = () => { addFiles(input.files); input.value = ''; };
  ['dragenter', 'dragover'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', e => addFiles(e.dataTransfer.files));

  function checkFiles(list, existing) {
    const ok = [], errs = [];
    for (const f of list) {
      const ext = extOf(f.name);
      if (!Object.hasOwn(EXT, ext)) errs.push(`${f.name}: use DWG, DXF, PDF, JPG or PNG.`);
      else if (f.size > MAX_MB * 1048576) errs.push(`${f.name} is over ${MAX_MB} MB.`);
      else if (f.size === 0) errs.push(`${f.name} is empty.`);
      else if (existing.some(x => x.file.name === f.name && x.file.size === f.size)) continue;
      else if (existing.length + ok.length >= MAX_FILES) { errs.push(`Up to ${MAX_FILES} files per upload.`); break; }
      else ok.push({ file: f, id: uuid(), state: 'ready', p: 0 });
    }
    return { ok, errs };
  }
  function addFiles(list) {
    if (busy) return;
    const { ok, errs } = checkFiles(list, picked);
    picked.push(...ok); renderFiles(); say(msg, errs[0] || '');
    $('#tbFiles').textContent = picked.length;
    const img = picked.find(x => /^(jpe?g|png)$/.test(extOf(x.file.name)));
    const t = $('#tbThumb');
    if (img) { if (t.dataset.id !== img.id) { if (t.src) URL.revokeObjectURL(t.src); t.src = URL.createObjectURL(img.file); t.dataset.id = img.id; } t.hidden = false; } else t.hidden = true;
  }
  function fileRow(x, removable) {
    const ext = extOf(x.file?.name || x.file_name), isImg = /^(jpe?g|png)$/.test(ext);
    const name = x.file?.name || x.file_name, size = x.file?.size ?? x.size_bytes;
    const status = x.state === 'fail' ? (x.err || 'Failed') : x.state === 'ok' ? 'Uploaded' : x.state === 'up' ? Math.round(x.p * 100) + '%' : fmtSize(size);
    const thumb = isImg && x.file ? `<img src="${x.url || (x.url = URL.createObjectURL(x.file))}" alt="">` : esc(ext.toUpperCase());
    return `<li class="${x.state || ''}" data-id="${x.id}" style="--p:${x.p || 0}"><span class="ft ${ext}">${thumb}</span><span class="nm"><b>${esc(name)}</b><small>${esc(status)}</small></span>
      ${removable && x.state !== 'ok' && x.state !== 'up' ? `<button type="button" class="x" aria-label="Remove ${esc(name)}"><svg><path d="M6 6l12 12M18 6 6 18"/></svg></button>` : '<span></span>'}<i class="bar"></i></li>`;
  }
  function renderFiles() {
    const ul = $('#fileList');
    ul.innerHTML = picked.map(x => fileRow(x, true)).join('');
    ul.querySelectorAll('.x').forEach(b => b.onclick = () => {
      const id = b.closest('li').dataset.id, x = picked.find(p => p.id === id);
      if (x?.url) URL.revokeObjectURL(x.url);
      picked = picked.filter(p => p.id !== id); renderFiles(); $('#tbFiles').textContent = picked.length;
      if (!picked.some(p => /^(jpe?g|png)$/.test(extOf(p.file.name)))) $('#tbThumb').hidden = true;
    });
  }
  function patchRow(ul, x) {
    const li = ul.querySelector(`[data-id="${x.id}"]`); if (!li) return;
    li.style.setProperty('--p', x.p); li.className = x.state;
    li.querySelector('small').textContent = x.state === 'fail' ? (x.err || 'Failed') : x.state === 'ok' ? 'Uploaded' : Math.round(x.p * 100) + '%';
  }

  const submitted = new Set();
  let leadP = null;   // the Lab's early-access contact; 'Open project' waits for it (CAPTCHA + API take a moment)
  async function createAndUpload() {
    busy = true; wiz.classList.add('busy');
    const next = $('#nextBtn'), back = $('#backBtn'); next.disabled = back.disabled = true;
    say(msg, created ? 'Retrying…' : 'Creating your project…', true);
    const data = {
      name: form.name.value.trim(), location: form.location.value.trim(), property_type: chips.property_type,
      contact_name: form.contact_name.value.trim(), contact_email: form.contact_email.value.trim().toLowerCase(),
      contact_phone: form.contact_phone.value.trim(), role: chips.role
    };
    try {
      await ready;
      if (cfg.apiBase && Store.mode !== 'live') throw new Error('Storage is unavailable. Reload before creating a project.');
      B.contact({ name: data.contact_name, email: data.contact_email, phone: data.contact_phone, role: data.role });
      if (!created) created = await Store.create(data);
      // Only contact details go to leads. Deduplicate within this tab.
      if (!submitted.has(data.contact_email)) {
        submitted.add(data.contact_email);
        leadP = B.submitLead({ name: data.contact_name, email: data.contact_email, phone: data.contact_phone, role: data.role, consent: true }, 'lab')
          .catch(e => { console.warn('Lab contact not saved:', e); submitted.delete(data.contact_email); });
      }
      const ul = $('#fileList');
      for (const x of picked.filter(p => p.state !== 'ok')) {
        x.state = 'up'; x.p = 0; patchRow(ul, x);
        try {
          await Store.upload(created, x.file, p => { x.p = p; patchRow(ul, x); });
          x.state = 'ok'; x.p = 1;
        } catch (err) { console.error(err); x.state = 'fail'; x.err = B.explain(err).slice(0, 110); }
        patchRow(ul, x);
      }
      const failed = picked.filter(p => p.state === 'fail').length;
      busy = false; wiz.classList.remove('busy'); next.disabled = back.disabled = false;
      if (failed) { show(2); renderFiles(); say(msg, `${failed} file${failed > 1 ? 's' : ''} didn't upload. Remove ${failed > 1 ? 'them' : 'it'} or try again.`); return; }
      finishWizard(data.name);
    } catch (err) {
      console.error(err);
      busy = false; wiz.classList.remove('busy'); next.disabled = back.disabled = false;
      say(msg, "Couldn't create the project: " + B.explain(err));
    }
  }

  function finishWizard(name) {
    form.hidden = true; $('#wizSteps').hidden = true; $('#wizTitle').hidden = true;
    $('#doneName').textContent = name; $('#done').hidden = false;
    setMode(); refresh(created.id);
  }
  $('#anotherBtn').onclick = openWizard;
  const planUrl = p => Store.mode === 'live' ? 'plan.html?project=' + encodeURIComponent(p.id) : `plan.html?project=${encodeURIComponent(p.id)}&name=${encodeURIComponent(p.name || '')}`;
  $('#openBtn').onclick = async () => {
    if (!created) return;
    if (leadP) { $('#openBtn').disabled = true; await Promise.race([leadP, new Promise(r => setTimeout(r, 8000))]); $('#openBtn').disabled = false; }
    if (planApi) { location.href = planUrl(created); return; }
    const id = created.id; closeWizard(); setTimeout(() => openDrawer(id), 250);
  };
  $('#wizClose').onclick = closeWizard;
  $('#newBtn').onclick = openWizard; $('#emptyBtn').onclick = openWizard;

  /* =================== Drawer =================== */
  const drawer = $('#drawer'), scrim = $('#scrim'); let openP = null, armDelete = 0;
  function updateDrawerSteps() {
    $('#dSteps').innerHTML = STAGES.slice(0, 5).map(([n], i) => `<li class="${stepLabel(openP, i) === 'Done' ? 'ok' : ''}"><span>${String(i + 1).padStart(2, '0')} · ${esc(n)}</span><em>${stepLabel(openP, i)}</em></li>`).join('');
    $('#openPlan').href = planUrl(openP); $('#openPlan').hidden = !planApi;
  }
  function openDrawer(id) {
    openP = projects.find(p => p.id === id); if (!openP) return;
    $('#dType').textContent = openP.property_type || 'Project';
    $('#dName').textContent = openP.name;
    $('#dMeta').innerHTML = [openP.location && 'Location · ' + esc(openP.location), 'Created · ' + fmtDate(openP.created_at), openP.contact_email && 'Contact · ' + esc(openP.contact_email)].filter(Boolean).map(s => `<span>${s}</span>`).join('');
    updateDrawerSteps();
    renderDrawerFiles(); say($('#dMsg'), ''); resetDelete();
    scrim.hidden = false; requestAnimationFrame(() => drawer.classList.add('open'));
    setTimeout(() => $('#drawerClose').focus(), 100);
  }
  // Progress per stage from projects.status (set by the plan server).
  const ORDER = ['uploaded', 'ingested', 'extracting', 'needs_answers', 'review', 'plan_confirmed', 'model_3d', 'survey', 'style', 'renders'];
  function stepLabel(p, i) {
    const s = ORDER.indexOf(p.status || 'uploaded'), files = (p.plan_files || []).length;
    if (i === 0) return files ? 'Done' : 'Waiting';
    if (!planApi) return i < 3 ? 'Coming next' : 'Later';
    if (i === 1) return s >= 4 ? 'Done' : s === 3 ? 'Needs your answers' : files ? 'Ready' : 'Waiting';
    if (i === 2) return s >= 5 ? 'Done' : s === 4 ? 'Ready to confirm' : 'Waiting';
    // steps 04 onwards open once the plan is confirmed (status moves on as the user goes)
    if (s >= 5) return s > i + 3 ? 'Done' : s === i + 3 || i === 3 ? 'Open' : 'Later';
    return 'Later';
  }
  function renderDrawerFiles() {
    const ul = $('#dFiles'), files = openP.plan_files || [];
    ul.innerHTML = files.length ? files.map(f => `<li data-id="${esc(f.id)}"><span class="ft ${esc(f.file_type)}">${esc(f.file_type.toUpperCase())}</span><span class="nm"><b>${esc(f.file_name)}</b><small>${fmtSize(f.size_bytes)} · ${fmtDate(f.created_at)}</small></span><a class="dl" href="#" aria-label="Download ${esc(f.file_name)}"><svg><path d="M12 4v12m-5-5 5 5 5-5M4 20h16"/></svg></a></li>`).join('') : '<li><span class="nm"><small>No files yet.</small></span></li>';
    if (planApi && Store.mode === 'live') {
      ul.querySelectorAll('li[data-id]').forEach(row => {
        const label = row.querySelector('.nm b'), link = document.createElement('a');
        link.href = planUrl(openP) + '&file=' + encodeURIComponent(row.dataset.id);
        link.textContent = label.textContent;
        link.title = 'Open this file in the plan workspace';
        link.style.textDecoration = 'underline';
        label.replaceChildren(link);
      });
    }
    ul.querySelectorAll('.dl').forEach(a => a.onclick = async e => {
      e.preventDefault();
      const f = files.find(x => x.id === a.closest('li').dataset.id);
      try { const url = await Store.fileUrl(f); if (url) window.open(url, '_blank', 'noopener'); else say($('#dMsg'), 'In demo mode, files are only kept until you close this tab.'); }
      catch (err) { say($('#dMsg'), "Couldn't get a download link: " + err.message); }
    });
  }
  function closeDrawer() { drawer.classList.remove('open'); scrim.hidden = true; }
  $('#drawerClose').onclick = closeDrawer; scrim.onclick = closeDrawer;
  function resetDelete() { armDelete = 0; $('#delBtn').textContent = 'Delete project'; }
  $('#delBtn').onclick = async () => {
    if (drawerBusy) return;
    if (!armDelete) { armDelete = setTimeout(resetDelete, 4000); $('#delBtn').textContent = 'Click again to delete'; return; }
    clearTimeout(armDelete);
    const project = openP;
    setDrawerBusy(true);
    try { await Store.remove(project); if (openP === project) closeDrawer(); await refresh(); }
    catch (err) { say($('#dMsg'), "Couldn't delete: " + err.message); resetDelete(); }
    finally { setDrawerBusy(false); }
  };
  let drawerBusy = false;
  function setDrawerBusy(value) {
    drawerBusy = value;
    $('#delBtn').disabled = $('#addInput').disabled = value;
  }
  $('#addInput').onchange = async e => {
    if (drawerBusy || !openP) return;
    if (cfg.apiBase && Store.mode !== 'live') {
      e.target.value = '';
      say($('#dMsg'), 'Storage is unavailable. Reload before uploading.');
      return;
    }
    clearTimeout(armDelete); resetDelete();
    const project = openP;
    const { ok, errs } = checkFiles(e.target.files, []); e.target.value = '';
    if (errs.length) say($('#dMsg'), errs[0]);
    const ul = $('#dFiles');
    if (!ok.length) return;
    setDrawerBusy(true);
    try {
      for (const x of ok) {
        if (openP === project) ul.insertAdjacentHTML('beforeend', fileRow(x, false));
        x.state = 'up';
        try {
          const meta = await Store.upload(project, x.file, p => { x.p = p; patchRow(ul, x); });
          (project.plan_files ||= []).push(meta);
        } catch (err) { errs.push(x.file.name + ': ' + B.explain(err)); }
        finally { if (x.url) URL.revokeObjectURL(x.url); }
      }
      await refresh();
      if (openP === project) {
        openP = projects.find(p => p.id === project.id) || project;
        renderDrawerFiles();
        say($('#dMsg'), errs.join(' '));
      }
    } finally { setDrawerBusy(false); }
  };

  addEventListener('keydown', e => { if (e.key !== 'Escape') return; if (!wiz.hidden) closeWizard(); else if (drawer.classList.contains('open')) closeDrawer(); });

  /* =================== Living grid background =================== */
  (function grid() {
    const c = $('#bgGrid'), g = c.getContext('2d'); let w, h, mx = -999, my = -999, sx = -999, sy = -999;
    const size = () => { w = c.width = innerWidth; h = c.height = innerHeight; };
    size(); addEventListener('resize', size);
    addEventListener('pointermove', e => { mx = e.clientX; my = e.clientY; }, { passive: true });
    const gap = 30;
    let light = document.documentElement.dataset.theme === 'light', dot = light ? '29,107,128' : '145,216,229';
    addEventListener('brixine:theme', e => { light = e.detail === 'light'; dot = light ? '29,107,128' : '145,216,229'; });
    function frame(t) {
      sx += (mx - sx) * .12; sy += (my - sy) * .12;
      g.clearRect(0, 0, w, h);
      for (let x = gap / 2; x < w; x += gap) for (let y = gap / 2; y < h; y += gap) {
        const d = Math.hypot(x - sx, y - sy), near = Math.max(0, 1 - d / 220);
        const wave = reduced ? 0 : .5 + .5 * Math.sin(x * .012 + y * .008 - t * .0012);
        const a = .07 + wave * .05 + near * .6;
        g.fillStyle = `rgba(${dot},${light ? a * .9 : a})`;
        const r = 1 + near * 1.6;
        g.fillRect(x - r / 2, y - r / 2, r, r);
      }
      if (!reduced) requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  })();

  /* =================== Crosshair (same as home) =================== */
  (function crosshair() {
    const ch = $('.crosshair'); if (!ch || reduced || !matchMedia('(pointer:fine)').matches) return;
    const cx = ch.querySelector('.cx'), cy = ch.querySelector('.cy'), read = ch.querySelector('.read');
    let x = 0, y = 0, tx = 0, ty = 0;
    addEventListener('pointermove', e => { tx = e.clientX; ty = e.clientY; ch.classList.add('on'); }, { passive: true });
    (function loop() {
      x += (tx - x) * .22; y += (ty - y) * .22;
      cx.style.transform = `translate3d(${x}px,0,0)`; cy.style.transform = `translate3d(0,${y}px,0)`;
      read.style.transform = `translate3d(${x + 12}px,${y + 10}px,0)`;
      read.textContent = `X ${String(Math.round(x)).padStart(4, '0')}  Y ${String(Math.round(y)).padStart(4, '0')}`;
      requestAnimationFrame(loop);
    })();
  })();

  /* =================== Boot =================== */
  renderStages($('#stages'));
  const ready = Store.init();
  // A cold start may finish while the project drawer or wizard is open.
  // Opening the Lab wakes the plan server (the free plan sleeps when idle) and keeps
  // trying, showing "Getting ready" instead of looking broken while it starts.
  const setReader = (cls, note) => { STAGES[1] = ['AI reads your plan', cls, note]; STAGES[2] = ['Confirm the plan', cls, note]; renderStages($('#stages')); };
  async function checkReader() {
    try {
      const health = await B.wakeApi(() => { if (!planApi) setReader('next wait', 'Getting ready…'); });
      await ready;
      if (!health.ok || (health.store === 'supabase' && Store.mode !== 'live')) { setReader('next', 'Building now'); return; }
    } catch { setReader('next', 'Building now'); return; }
    planApi = true;
    STAGES[1] = ['AI reads your plan', 'live', 'Live now']; STAGES[2] = ['Confirm the plan', 'live', 'Live now'];
    STAGES[3] = ['3D model', 'live', 'Live now']; STAGES[4] = ['Survey', 'live', 'Live now']; STAGES[5] = ['Inspiration', 'live', 'Live now'];
    renderStages($('#stages'));
    const name = $('#doneName').textContent;
    $('#doneText').innerHTML = $('#doneText').dataset.live;
    $('#doneName').textContent = name;
    $('#openBtn').firstChild.textContent = 'Read my plan ';
    if (openP && drawer.classList.contains('open')) {
      updateDrawerSteps();
      if (!drawerBusy) renderDrawerFiles();
    }
  }
  checkReader();
  window.addEventListener('online', () => { if (!planApi) checkReader(); });
  $('#grid').innerHTML = '<div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div>';
  if (window.gsap && !reduced) gsap.from($$('.board-head > *, #stages li'), { y: 24, opacity: 0, duration: .9, ease: 'expo.out', stagger: .04, clearProps: 'all' });
  ready.then(() => { setMode(); return refresh(); }).then(() => { if (new URLSearchParams(location.search).has('new')) openWizard(); });
})();
