// Step 06: inspiration. Six style folders, ranked from the survey in code (js/steps/rank.js) with the
// reasons said. The user picks one style and can like single pictures; both are autosaved.
(() => {
  const $ = s => document.querySelector(s);
  let ctx, S, D, open = null;

  const style = () => S.ws.style || { picked: null, likes: [] };
  const answers = () => (S.ws.survey && S.ws.survey.answers) || {};
  function setStyle(patch) { S.save({ style: { ...style(), likes: [...(style().likes || [])], ...patch } }); }

  const pic = id => (D.pictures && D.pictures[id]) || null;

  const HEART = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.6a4.3 4.3 0 0 1 7.5 2.7c0 5.6-7.5 10.2-7.5 10.2z"/></svg>';
  const MATCH = { best: 'Best match', good: 'Good match', fair: 'Fair match' };

  function figure(st, img, i) {
    const esc = ctx.esc, p = pic(img.id), liked = (style().likes || []).includes(img.id);
    const src = p ? p.file : '';
    const tag = p && p.source === 'flux' ? 'AI visualisation' : '3D preview';
    return `<figure class="sy-fig${i === 0 ? ' big' : ''}">
      <button type="button" class="sy-img" data-zoom="${esc(img.id)}" aria-label="Open ${esc(st.name)}: ${esc(img.room)}">
        ${src ? `<img src="${esc(src)}" alt="${esc(st.name)} style, ${esc(img.room.toLowerCase())}" loading="lazy" width="${p.w}" height="${p.h}">` : '<span class="sy-none mono">No picture yet</span>'}
      </button>
      <figcaption class="mono"><span>${esc(img.room)}</span><i>${tag}</i></figcaption>
      <button type="button" class="sy-like" data-like="${esc(img.id)}" aria-pressed="${liked}" aria-label="${liked ? 'Unlike' : 'Like'} ${esc(st.name)}: ${esc(img.room)}">${HEART}</button>
    </figure>`;
  }

  function card(r, n) {
    const esc = ctx.esc, st = r.style, picked = style().picked === st.id;
    const why = r.reasons.length ? `<ul class="sy-why">${r.reasons.map(t => `<li>${esc(t)}</li>`).join('')}</ul>` : '';
    const clash = r.clashes.length ? `<p class="sy-clash mono">Watch out: ${esc(r.clashes.join('; ').toLowerCase())}</p>` : '';
    return `<article class="sy-card${picked ? ' on' : ''}" data-style="${esc(st.id)}">
      <div class="sy-pics">${st.images.map((img, i) => figure(st, img, i)).join('')}</div>
      <div class="sy-body">
        <div class="sy-top"><span class="mono sy-rank">${String(n + 1).padStart(2, '0')}</span>
          ${r.match ? `<span class="mono sy-match ${r.match}">${MATCH[r.match]}</span>` : ''}</div>
        <h2>${esc(st.name)}</h2>
        <p class="sy-tag">${esc(st.tagline)}</p>
        ${why}${clash}
        <p class="sy-about">${esc(st.about)}</p>
        <div class="sy-pal" aria-label="Palette">${st.palette.map(c => `<span><b style="background:${c.hex}"></b><i>${esc(c.name)}</i></span>`).join('')}</div>
        <dl class="sy-data">
          <dt class="mono">Materials</dt><dd>${st.materials.map(esc).join(' · ')}</dd>
          <dt class="mono">Lighting</dt><dd>${esc(st.lighting.text)}</dd>
        </dl>
        <button type="button" class="btn ${picked ? 'btn-clay' : 'btn-line'} sm sy-pick" data-pick="${esc(st.id)}" aria-pressed="${picked}">${picked ? 'Picked ✓' : 'Pick this style'}</button>
      </div>
    </article>`;
  }

  function render() {
    const ranked = window.BrixineRank.rank(answers()), any = ranked.some(r => r.match);
    const s = style(), esc = ctx.esc;
    const picked = ranked.find(r => r.id === s.picked);
    $('#syNote').innerHTML = any
      ? `Ranked from your survey answers. <button type="button" class="linkish mono" data-go="5">Change answers</button>`
      : `No survey answers yet, so the styles are in a neutral order. <button type="button" class="linkish mono" data-go="5">Answer the survey</button>`;
    $('#syPicked').innerHTML = picked
      ? `<b>${esc(picked.style.name)}</b> picked${(s.likes || []).length ? ` · ${s.likes.length} liked picture${s.likes.length > 1 ? 's' : ''}` : ''}`
      : 'Pick one style to use for your room images.';
    $('#syNext').disabled = !picked;
    $('#syGrid').innerHTML = ranked.map(card).join('');
  }

  function zoom(id) {
    const st = D.styles.find(x => x.images.some(i => i.id === id)); if (!st) return;
    const img = st.images.find(i => i.id === id), p = pic(id), dlg = $('#syZoom'), esc = ctx.esc;
    if (!p) return;
    open = id;
    dlg.querySelector('.sy-zimg').innerHTML = `<img src="${esc(p.file)}" alt="${esc(st.name)} style, ${esc(img.room.toLowerCase())}">`;
    dlg.querySelector('.sy-zcap').innerHTML = `<b>${esc(st.name)}</b> · ${esc(img.room)} <i class="mono">${p.source === 'flux' ? 'AI visualisation' : '3D preview from our model, in this style’s colours'}</i>`;
    const like = dlg.querySelector('[data-like]'); like.dataset.like = id;
    const on = (style().likes || []).includes(id); like.setAttribute('aria-pressed', on); like.lastChild.textContent = on ? ' Liked' : ' Like';
    if (!dlg.open) dlg.showModal();
  }

  function toggleLike(id) {
    const likes = (style().likes || []).slice(), i = likes.indexOf(id);
    if (i >= 0) likes.splice(i, 1); else likes.push(id);
    setStyle({ likes });
    render();
    if (open === id && $('#syZoom').open) zoom(id);
  }

  function show() { render(); }

  function init(c, steps) {
    ctx = c; S = steps; D = window.BrixineDesign;
    $('#sStyle').addEventListener('click', e => {
      const like = e.target.closest('[data-like]'); if (like) { toggleLike(like.dataset.like); return; }
      const pick = e.target.closest('[data-pick]');
      if (pick) {
        const id = pick.dataset.pick;
        setStyle({ picked: style().picked === id ? null : id });
        render(); return;
      }
      const z = e.target.closest('[data-zoom]'); if (z) zoom(z.dataset.zoom);
    });
    const dlg = $('#syZoom');
    dlg.addEventListener('click', e => { if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); });
    dlg.addEventListener('close', () => { open = null; });
  }

  window.BrixineSteps.register(6, { init, show });
})();
