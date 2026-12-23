// Plan geometry, mirrored from server/brixine/plans/geometry.py so the editor shows what the server stores.
(function (root) {
  const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

  function shoelace(poly) {
    if (!poly || poly.length < 3) return 0;
    let s = 0;
    for (let i = 0; i < poly.length; i++) { const p = poly[i], q = poly[(i + 1) % poly.length]; s += p[0] * q[1] - q[0] * p[1]; }
    return Math.abs(s) / 2;
  }

  function project(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
    if (!L2) return { t: 0, d: dist(p, a) };
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2));
    return { t, d: dist(p, lerp(a, b, t)) };
  }

  const AREA_UNIT = { m: 'm²', mm: 'm²', ft: 'ft²' };

  function areaFromPx(px2, scale, units) {
    const ppu = scale && scale.px_per_unit;
    if (!ppu || !units) return null;
    let a = px2 / (ppu * ppu);
    if (units === 'mm') a /= 1e6;
    return Math.round(a * 100) / 100;
  }

  function openingSegment(plan, o) {
    if (o.wall_id) {
      const w = plan.walls.find(w => w.id === o.wall_id);
      if (w) {
        const L = dist(w.a, w.b) || 1, half = (o.width || 0) / 2 / L, t = o.t ?? 0.5;
        return [lerp(w.a, w.b, Math.max(0, t - half)), lerp(w.a, w.b, Math.min(1, t + half))];
      }
    }
    return o.a && o.b ? [o.a, o.b] : null;
  }

  function recomputeAreas(plan) {
    plan.area_unit = AREA_UNIT[plan.units] || null;
    for (const r of plan.rooms) r.area = areaFromPx(shoelace(r.polygon), plan.scale, plan.units);
    return plan;
  }

  // Real length of a pixel distance, as text ("4.20 m", "13' 6\"").
  function fmtLength(px, plan) {
    const ppu = plan.scale && plan.scale.px_per_unit;
    if (!ppu || !plan.units) return null;
    const v = px / ppu;
    if (plan.units === 'ft') { const ft = Math.floor(v), inch = Math.round((v - ft) * 12); return inch === 12 ? `${ft + 1}'` : `${ft}' ${inch}"`; }
    if (plan.units === 'mm') return (v / 1000).toFixed(2) + ' m';
    return v.toFixed(2) + ' m';
  }

  // Pixels for a real length in metres (used for default door/window widths).
  function pxForMetres(m, plan) {
    const ppu = plan.scale && plan.scale.px_per_unit;
    if (!ppu || !plan.units) return null;
    return plan.units === 'mm' ? m * 1000 * ppu : plan.units === 'ft' ? m * 3.28084 * ppu : m * ppu;
  }

  function parseLength(text) {
    const t = String(text || '').trim().toLowerCase().replace(/[’′]/g, "'").replace(/[”″]/g, '"');
    let m = t.match(/^(\d+(?:\.\d+)?)\s*(?:'|ft|feet|foot)\s*(?:(\d+(?:\.\d+)?)\s*(?:"|in|inch|inches)?)?$/);
    if (m) return { value: +m[1] + (+m[2] || 0) / 12, unit: 'ft' };
    m = t.match(/^(\d+(?:\.\d+)?)\s*(?:"|in|inch|inches)$/);
    if (m) return { value: +m[1] / 12, unit: 'ft' };
    m = t.match(/^(\d+(?:[.,]\d+)?)\s*(mm|cm|m|metres?|meters?)?$/);
    if (m) {
      const v = parseFloat(m[1].replace(',', '.')), u = m[2] || 'm';
      if (u === 'cm') return { value: v / 100, unit: 'm' };
      if (u === 'mm') return { value: v, unit: 'mm' };
      return { value: v, unit: 'm' };
    }
    return null;
  }

  function centroid(poly) {
    let x = 0, y = 0, a = 0;
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i], q = poly[(i + 1) % poly.length], c = p[0] * q[1] - q[0] * p[1];
      a += c; x += (p[0] + q[0]) * c; y += (p[1] + q[1]) * c;
    }
    if (Math.abs(a) < 1e-6) return poly.reduce((s, p) => [s[0] + p[0] / poly.length, s[1] + p[1] / poly.length], [0, 0]);
    return [x / (3 * a), y / (3 * a)];
  }

  function inside(pt, poly) {
    let hit = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [x1, y1] = poly[i], [x2, y2] = poly[j];
      if ((y1 > pt[1]) !== (y2 > pt[1]) && pt[0] < (x2 - x1) * (pt[1] - y1) / ((y2 - y1) || 1e-12) + x1) hit = !hit;
    }
    return hit;
  }

  // Snap a point while drawing or dragging. Order: corners, straight (0/90 deg) from the anchor,
  // onto a wall, then the grid. tol and grid are in plan pixels. Returns { p, kind }.
  function snapPoint(p, plan, { tol = 10, anchor = null, grid = 0, exclude = [], on = true } = {}) {
    if (!on) return { p: [p[0], p[1]], kind: null };
    const skip = q => exclude.some(e => dist(e, q) < 0.01);
    let best = null, bd = tol;
    for (const w of plan.walls) for (const q of [w.a, w.b]) { const d = dist(p, q); if (d < bd && !skip(q)) { bd = d; best = q; } }
    for (const r of plan.rooms) for (const q of r.polygon) { const d = dist(p, q); if (d < bd * 0.8 && !skip(q)) { bd = d; best = q; } }
    if (best) return { p: [best[0], best[1]], kind: 'end' };
    let q = [p[0], p[1]], kind = null;
    if (anchor) {
      if (Math.abs(q[0] - anchor[0]) < tol) { q[0] = anchor[0]; kind = 'ortho'; }
      if (Math.abs(q[1] - anchor[1]) < tol) { q[1] = anchor[1]; kind = 'ortho'; }
    }
    if (!kind) {
      let bw = null, bwd = tol * 0.7, bt = 0;
      for (const w of plan.walls) { const { t, d } = project(q, w.a, w.b); if (d < bwd) { bwd = d; bw = w; bt = t; } }
      if (bw) return { p: lerp(bw.a, bw.b, bt), kind: 'wall', wall: bw.id };
    }
    if (grid > 0) {
      if (!kind || Math.abs(q[0] - anchor[0]) > 1e-9) q[0] = Math.round(q[0] / grid) * grid;
      if (!kind || Math.abs(q[1] - anchor[1]) > 1e-9) q[1] = Math.round(q[1] / grid) * grid;
      kind = kind || 'grid';
    }
    return { p: q, kind };
  }

  // Scale from a line the user marked and its real length ("4.2 m"). null if the text isn't a length.
  function scaleFromLength(px, text) {
    const L = parseLength(text);
    if (!L || !(L.value > 0) || !(px > 0)) return null;
    return { px_per_unit: Math.round(px / L.value * 10000) / 10000, units: L.unit };
  }

  // Plan pixels for a real length typed by the user, in the plan's units. null without a scale.
  function pxForText(text, plan) {
    const L = parseLength(text), ppu = plan.scale && plan.scale.px_per_unit;
    if (!L || !(L.value > 0) || !ppu || !plan.units) return null;
    const metres = L.unit === 'mm' ? L.value / 1000 : L.unit === 'ft' ? L.value * 0.3048 : L.value;
    return pxForMetres(metres, plan);
  }

  function median(xs) { const s = xs.filter(x => x > 0).sort((a, b) => a - b); return s.length ? s[s.length >> 1] : null; }

  function defaultThickness(plan) {
    return median(plan.walls.map(w => w.thickness)) || pxForMetres(0.15, plan) || Math.max(plan.image.width, plan.image.height) / 200;
  }

  function nextId(items, prefix) {
    const n = 1 + Math.max(0, ...items.map(x => (String(x.id).startsWith(prefix) ? +String(x.id).slice(prefix.length) : 0) || 0));
    return prefix + n;
  }

  const api = { dist, lerp, shoelace, project, areaFromPx, openingSegment, recomputeAreas, fmtLength, pxForMetres, parseLength, AREA_UNIT,
                centroid, inside, snapPoint, scaleFromLength, pxForText, defaultThickness, nextId };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.PlanGeo = api;
})(typeof window !== 'undefined' ? window : globalThis);
