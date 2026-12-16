// Phase 2 UI: one question at a time, with the region it's about highlighted on the plan.
(() => {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // SVG overlay that outlines the question's region on top of the plan image.
  function regionSVG(region, w, h) {
    if (!region || region.type === 'page') return '';
    const u = Math.max(w, h) / 1000, out = [];
    const seg = ([a, b]) => `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" style="stroke-width:${10 * u}px"/>
      <circle cx="${a[0]}" cy="${a[1]}" r="${8 * u}"/><circle cx="${b[0]}" cy="${b[1]}" r="${8 * u}"/>`;
    if (region.type === 'segment') out.push(seg(region.points));
    if (region.type === 'segments') region.points.forEach(p => out.push(seg(p)));
    if (region.type === 'polygon') out.push(`<polygon points="${region.points.map(p => p.join(',')).join(' ')}" style="stroke-width:${4 * u}px"/>`);
    // a soft spotlight: dim everything except a box around the region
    const pts = region.type === 'segments' ? region.points.flat() : region.points;
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), pad = 40 * u;
    const x0 = Math.max(0, Math.min(...xs) - pad), y0 = Math.max(0, Math.min(...ys) - pad);
    const x1 = Math.min(w, Math.max(...xs) + pad), y1 = Math.min(h, Math.max(...ys) + pad);
    return `<path class="dim" fill-rule="evenodd" d="M0,0H${w}V${h}H0Z M${x0},${y0}V${y1}H${x1}V${y0}Z"/><g class="mark">${out.join('')}</g>`;
  }

  function cardHTML(q, index, total) {
    const opts = (q.options || []).map(o => `<button type="button" data-value="${esc(o.value)}">${esc(o.label)}</button>`).join('');
    return `<div class="q-count mono">Question ${index + 1} of ${total}</div>
      <h2 class="q-prompt">${esc(q.prompt)}</h2>
      <div class="chips q-opts" role="group" aria-label="Quick answers">${opts}</div>
      ${q.free_text ? `<form class="q-free"><label class="field"><span>Or type your answer</span>
        <input name="text" autocomplete="off" maxlength="120" placeholder="${esc(q.placeholder || '')}"></label>
        <button class="btn btn-clay sm" type="submit">Answer</button></form>` : ''}
      <div class="q-foot"><button type="button" class="btn-ghost q-skip">Skip this question</button>
        <span class="q-why mono">${whyText(q.kind)}</span></div>
      <p class="wiz-msg mono q-msg" role="status" aria-live="polite"></p>`;
  }

  function whyText(kind) {
    return {
      scale: 'Every size and area depends on this.',
      scale_conflict: 'The drawing contradicts itself here.',
      units: 'Needed to show real sizes.',
      room_name: 'Room names drive the 3D model and renders.',
      area_conflict: 'The written and measured sizes disagree.',
      wall: 'This line was faint or unclear.',
      opening: 'This opening was hard to read.',
      not_floor_plan: 'The AI only reads floor plans.',
    }[kind] || '';
  }

  // Render one question into `card`, call onAnswer({value}|{text}|{skip}) when the user responds.
  function show(card, q, index, total, onAnswer) {
    card.innerHTML = cardHTML(q, index, total);
    card.classList.remove('in'); void card.offsetWidth; card.classList.add('in');
    const msg = card.querySelector('.q-msg');
    const busy = on => card.querySelectorAll('button,input').forEach(b => { b.disabled = on; });
    const send = async body => {
      busy(true); msg.textContent = ''; msg.classList.remove('good');
      try { await onAnswer(body); } catch (e) { busy(false); msg.textContent = e.message; }
    };
    card.querySelectorAll('.q-opts button').forEach(b => b.onclick = () => {
      card.querySelectorAll('.q-opts button').forEach(x => x.setAttribute('aria-pressed', x === b));
      if (b.dataset.value === 'skip') send({ skip: true }); else send({ value: b.dataset.value });
    });
    const form = card.querySelector('.q-free');
    if (form) form.onsubmit = e => {
      e.preventDefault();
      const t = form.text.value.trim();
      if (!t) { msg.textContent = 'Type an answer, pick one above, or skip.'; form.text.focus(); return; }
      send({ text: t });
    };
    card.querySelector('.q-skip').onclick = () => send({ skip: true });
    (card.querySelector('.q-opts button') || card.querySelector('input'))?.focus({ preventScroll: true });
  }

  window.PlanQuestions = { show, regionSVG };
})();
