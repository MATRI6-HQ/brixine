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

  const api = { dist, lerp, shoelace, project, areaFromPx, openingSegment, recomputeAreas, fmtLength, pxForMetres, parseLength, AREA_UNIT };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.PlanGeo = api;
})(typeof window !== 'undefined' ? window : globalThis);
