// Step 06: rank the style folders from the survey answers, in code, and say why. Pure function, used
// by the page (js/steps/styles.js) and tested in node (tests/js/styles.test.js).
//
// Each style in design.json has weights per answer ("fit"): a style scores the sum of the weights of
// the answers given. The reasons are the biggest contributions, in plain words; a clash (a negative
// weight, such as a cold-climate style for a humid city) is said too.
(function (root) {
  const D = () => root.BrixineDesign;
  const lab = (qid, id) => {
    const q = D().survey.find(x => x.id === qid);
    const o = q && q.options.find(x => x.id === id);
    return o ? o.label : id;
  };
  const low = s => s.charAt(0).toLowerCase() + s.slice(1);
  const list = a => a.join(', ');   // labels may hold "and" themselves ("Sage and olive")

  // "dim" in style.fit -> which answer it reads and how to say it
  const DIMS = {
    buyer: { from: a => a.buyer ? [a.buyer] : [], say: ids => `Sells well to ${low(lab('buyer', ids[0]))}`, clash: ids => `A harder sell to ${low(lab('buyer', ids[0]))}` },
    climate: { from: a => a.place && a.place.climate ? [a.place.climate] : [], say: ids => `Suits a ${low(lab('place', ids[0]))} climate`, clash: ids => `Less suited to a ${low(lab('place', ids[0]))} climate` },
    budget: { from: a => a.budget ? [a.budget] : [], say: ids => `Fits a ${low(lab('budget', ids[0]))} budget`, clash: ids => `Hard to do well on a ${low(lab('budget', ids[0]))} budget` },
    colours: { from: a => a.colours || [], say: ids => `Uses your colours: ${list(ids.map(i => low(lab('colours', i))))}` },
    materials: { from: a => a.materials || [], say: ids => `Uses your materials: ${list(ids.map(i => low(lab('materials', i))))}` },
    mood: { from: a => a.mood || [], say: ids => `Has the mood you want: ${list(ids.map(i => low(lab('mood', i))))}` },
    musts: { from: a => a.musts || [], say: ids => `Works well with ${list(ids.map(i => low(lab('musts', i))))}` },
  };

  // answers: the survey answers object. Returns every style, best first:
  // [{ id, style, score, reasons: [text], clashes: [text], match: 'best' | 'good' | 'fair' | null }]
  function rank(answers) {
    const a = answers || {}, styles = D().styles;
    const anyAnswer = Object.keys(DIMS).some(k => DIMS[k].from(a).length);
    const out = styles.map((s, order) => {
      let score = 0; const parts = [];
      for (const [dim, how] of Object.entries(DIMS)) {
        const w = s.fit[dim] || {}, ids = how.from(a);
        const pos = ids.filter(i => (w[i] || 0) > 0), neg = ids.filter(i => (w[i] || 0) < 0);
        const p = pos.reduce((t, i) => t + w[i], 0), n = neg.reduce((t, i) => t + w[i], 0);
        score += p + n;
        if (pos.length) parts.push({ w: p, text: how.say(pos.sort((x, y) => w[y] - w[x])) });
        if (neg.length && how.clash) parts.push({ w: n, text: how.clash(neg) });
      }
      parts.sort((x, y) => y.w - x.w);
      return { id: s.id, style: s, score, order, reasons: parts.filter(x => x.w > 0).slice(0, 3).map(x => x.text), clashes: parts.filter(x => x.w < 0).map(x => x.text) };
    });
    out.sort((x, y) => y.score - x.score || x.order - y.order);
    const top = out[0].score;
    for (const r of out) r.match = !anyAnswer || top <= 0 ? null : r.score === top ? 'best' : r.score >= top * 0.6 ? 'good' : r.score > 0 ? 'fair' : null;
    return out;
  }

  const api = { rank };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.BrixineRank = api;
})(typeof window !== 'undefined' ? window : globalThis);
