// Step 05: a short survey, eight tap-to-answer questions (server/brixine/data/design.json). Every tap is
// autosaved; any question, or the whole survey, can be skipped and changed later.
(() => {
  const $ = s => document.querySelector(s);
  let ctx, S, D, Q = [], at = 0, cityTouched = false, climateManual = false, maxNote = null;

  const survey = () => S.ws.survey || { answers: {} };
  const answers = () => ({ ...(survey().answers || {}) });
  function put(qid, value, extra = {}) {
    const a = answers(); a[qid] = value;
    S.save({ survey: { ...survey(), answers: a, at, ...extra } });
  }

  /* ---------------------------------------------------------------- city and climate from the project location */
  const titleCase = s => s.replace(/\b\w/g, c => c.toUpperCase());
  function placeFrom(location) {
    const D = window.BrixineDesign;
    let text = String(location || '').trim();
    if (!text) return null;
    if (/^https?:\/\//i.test(text)) {   // a Google Maps link: the place name is in the path, if anywhere
      const m = text.match(/\/place\/([^/@?]+)/i);
      text = m ? decodeURIComponent(m[1].replace(/\+/g, ' ')) : '';
    }
    const low = ' ' + text.toLowerCase().replace(/[^a-zÀ-ɏ]+/g, ' ') + ' ';
    let best = null;
    for (const [climate, names] of Object.entries(D.cities)) for (const n of names) {
      if (low.includes(' ' + n + ' ') && (!best || n.length > best.name.length)) best = { name: n, climate };
    }
    if (best) return { city: titleCase(best.name), climate: best.climate };
    return text ? { city: text.slice(0, D.city_max), climate: null } : null;
  }
  function climateOfCity(city) { const p = placeFrom(city); return p && p.climate; }

  /* ---------------------------------------------------------------- summary of an answer */
  function answerText(q, a) {
    if (a == null || (Array.isArray(a) && !a.length) || a === '') return '';
    const lab = id => (q.options.find(o => o.id === id) || {}).label || id;
    if (q.type === 'single') return lab(a);
    if (q.type === 'multi') return a.map(lab).join(', ');
    if (q.type === 'place') return [a.city, a.climate && lab(a.climate)].filter(Boolean).join(' · ');
    return a.length > 70 ? a.slice(0, 70) + '…' : a;
  }

  /* ---------------------------------------------------------------- the card */
  function renderCard() {
    const card = $('#svCard'), esc = ctx.esc, a = answers();
    $('#svBar').style.width = `${Math.min(at, Q.length) / Q.length * 100}%`;
    if (at >= Q.length) {
      const n = Q.filter(q => answerText(q, a[q.id])).length;
      card.innerHTML = `<div class="sv-done"><div class="eyebrow">All set</div>
        <h2>${n ? `${n} of ${Q.length} answered.` : 'Nothing answered yet.'}</h2>
        <p class="lede">${n ? 'Next, the style folders are ranked from these answers. You can change any answer in Your answers at any time.' : 'That is fine: the style folders will be shown in a neutral order. You can answer at any time.'}</p>
        <div class="sv-nav"><button type="button" class="btn btn-clay" data-go="6">See the styles <svg class="arrow"><path d="M5 12h14m-5-5 5 5-5 5"/></svg></button>
        <button type="button" class="btn btn-line sm" id="svAgain">Go through the questions</button></div></div>`;
      $('#svAgain').onclick = () => { at = 0; renderCard(); };
      renderList(); return;
    }
    const q = Q[at], cur = a[q.id];
    let body = '';
    if (q.type === 'single' || q.type === 'multi') {
      body = `<div class="sv-opts${q.options.some(o => o.swatch) ? ' sw' : ''}" role="group" aria-label="${esc(q.title)}">` + q.options.map(o => {
        const on = q.type === 'single' ? cur === o.id : Array.isArray(cur) && cur.includes(o.id);
        const sw = o.swatch ? `<i class="sv-sw">${o.swatch.map(c => `<b style="background:${c}"></b>`).join('')}</i>` : '';
        return `<button type="button" class="sv-opt" data-o="${esc(o.id)}" aria-pressed="${on}">${sw}<span>${esc(o.label)}</span>${o.sub ? `<em>${esc(o.sub)}</em>` : ''}</button>`;
      }).join('') + '</div>';
    } else if (q.type === 'place') {
      const p = cur || {};
      body = `<label class="field sv-city"><span>City or area</span><input id="svCity" maxlength="${D.city_max}" autocomplete="off" value="${esc(p.city || '')}" placeholder="e.g. Pune"></label>
        ${p.from_location ? '<p class="mono sv-from">Filled in from the project location.</p>' : ''}
        <div class="sv-opts" role="group" aria-label="Climate">` + q.options.map(o =>
          `<button type="button" class="sv-opt" data-o="${esc(o.id)}" aria-pressed="${p.climate === o.id}"><span>${esc(o.label)}</span><em>${esc(o.sub)}</em></button>`).join('') + '</div>';
    } else {
      body = `<label class="field sv-text"><span class="sr-only">${esc(q.title)}</span><textarea id="svText" maxlength="${q.max}" rows="4" placeholder="${esc(q.placeholder || '')}">${esc(cur || '')}</textarea></label>
        <p class="mono sv-count" id="svCount">${(cur || '').length} / ${q.max}</p>`;
    }
    const last = at === Q.length - 1, answered = !!answerText(q, cur);
    card.innerHTML = `<div class="sv-q">
      <div class="mono sv-num">Question ${at + 1} of ${Q.length}</div>
      <h2>${esc(q.title)}</h2><p class="sv-help">${esc(q.help || '')}</p>
      ${body}
      <p class="mono sv-max" id="svMax" aria-live="polite"></p>
      <div class="sv-nav">
        <button type="button" class="btn btn-line sm" id="svBack"${at ? '' : ' disabled'}>Back</button>
        <button type="button" class="linkish mono" id="svSkipQ">${answered ? 'Clear this answer' : 'Skip this question'}</button>
        <button type="button" class="btn btn-clay" id="svNext">${last ? 'Finish' : 'Next'}</button>
      </div></div>`;
    bindCard(q);
    renderList();
    const focus = card.querySelector('#svCity, #svText');
    if (focus && document.activeElement && document.activeElement.closest && !document.activeElement.closest('#svList')) focus.focus({ preventScroll: true });
  }

  function bindCard(q) {
    const card = $('#svCard');
    card.querySelectorAll('.sv-opt').forEach(b => b.onclick = () => {
      const id = b.dataset.o, a = answers();
      if (q.type === 'single') {
        put(q.id, a[q.id] === id ? null : id);
        renderCard();
        if (answers()[q.id]) setTimeout(() => { if (Q[at] === q) next(); }, 260);   // a single choice moves on by itself
      } else if (q.type === 'multi') {
        let list = Array.isArray(a[q.id]) ? a[q.id].slice() : [];
        if (list.includes(id)) list = list.filter(x => x !== id);
        else if (list.length >= q.max) { flashMax(`Up to ${q.max}. Tap one to remove it first.`); return; }
        else list.push(id);
        put(q.id, list.length ? list : null); renderCard();
      } else if (q.type === 'place') {
        const p = { ...(a.place || {}) }; p.climate = p.climate === id ? null : id; p.from_location = false; climateManual = true;
        put('place', p); renderCard();
      }
    });
    const city = $('#svCity');
    if (city) city.oninput = () => {
      cityTouched = true;
      const p = { ...(answers().place || {}) }; p.city = city.value; p.from_location = false;
      const guess = climateOfCity(city.value);
      if (guess && !climateManual) p.climate = guess;   // the climate follows the city until picked by hand
      put('place', p);
      card.querySelectorAll('.sv-opt').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.o === p.climate)));
      const from = card.querySelector('.sv-from'); if (from) from.remove();
      renderList();
    };
    const text = $('#svText');
    if (text) text.oninput = () => { put(q.id, text.value || null); $('#svCount').textContent = `${text.value.length} / ${q.max}`; renderList(); };
    $('#svBack').onclick = () => { at = Math.max(0, at - 1); saveAt(); renderCard(); };
    $('#svNext').onclick = next;
    $('#svSkipQ').onclick = () => {
      if (answerText(q, answers()[q.id])) { put(q.id, null); renderCard(); return; }
      next();
    };
  }
  function flashMax(t) { const m = $('#svMax'); m.textContent = t; clearTimeout(maxNote); maxNote = setTimeout(() => { m.textContent = ''; }, 2600); }
  function saveAt(extra = {}) { S.save({ survey: { ...survey(), answers: answers(), at, ...extra } }); }
  function next() {
    at = Math.min(Q.length, at + 1);
    saveAt(at >= Q.length ? { done: true, skipped: false } : {});
    renderCard();
    if (matchMedia('(max-width: 900px)').matches) $('#svCard').scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  /* ---------------------------------------------------------------- the answer list */
  function renderList() {
    const esc = ctx.esc, a = answers();
    $('#svList').innerHTML = Q.map((q, i) => {
      const t = answerText(q, a[q.id]);
      return `<li class="${i === at ? 'on' : ''}"><button type="button" data-i="${i}"><span class="mono">${esc(q.short || q.title)}</span><b class="${t ? '' : 'none'}">${t ? esc(t) : 'Not answered'}</b><i>Change</i></button></li>`;
    }).join('');
  }

  /* ---------------------------------------------------------------- step */
  function show() {
    const s = survey(), a = answers();
    at = Math.max(0, Math.min(Q.length, +s.at || 0));
    if (s.done && at < Q.length && !Object.keys(a).length) at = 0;
    if (!a.place && !cityTouched) {   // prefill city and climate from the project location (once)
      const p = placeFrom(S.state && S.state.project && S.state.project.location);
      if (p) put('place', { ...p, from_location: true });
    }
    renderCard();
  }

  function init(c, steps) {
    ctx = c; S = steps; D = window.BrixineDesign; Q = D.survey;
    $('#svList').addEventListener('click', e => { const b = e.target.closest('[data-i]'); if (!b) return; at = +b.dataset.i; saveAt(); renderCard(); $('#svCard').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); });
    $('#svSkipAll').onclick = () => { S.save({ survey: { ...survey(), answers: answers(), skipped: true } }, { now: true }); S.go(6); };
  }

  window.BrixineSurvey = { placeFrom, answerText };
  window.BrixineSteps.register(5, { init, show });
})();
