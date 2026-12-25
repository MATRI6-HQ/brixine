// Step 04: turn a confirmed 2D plan into 3D geometry, in code (no AI).
// Pure data in, plain arrays out, so it runs in the browser and in Node tests alike.
//
// World axes: X = plan x, Z = plan y (plan y points down the page), Y = up. Metres. The model is
// centred on the origin. Every mesh group has a class used for the ID mask in step 07:
// wall, floor, ceiling, door, window, furniture.
(function (root) {
  const DEFAULT_HEIGHTS = { ceiling: 3.0, door: 2.1, sill: 0.9, windowTop: 2.1 };
  const HEIGHT_LIMITS = { ceiling: [2.2, 6], door: [1.8, 3], sill: [0, 2], windowTop: [0.6, 3.2] };

  // Clean user-set heights: numbers in range, doors and window tops under the ceiling.
  function cleanHeights(h) {
    const out = { ...DEFAULT_HEIGHTS };
    for (const k of Object.keys(DEFAULT_HEIGHTS)) {
      const v = Number(h && h[k]);
      if (Number.isFinite(v)) out[k] = Math.min(HEIGHT_LIMITS[k][1], Math.max(HEIGHT_LIMITS[k][0], v));
    }
    out.door = Math.min(out.door, out.ceiling - 0.05);
    out.windowTop = Math.min(out.windowTop, out.ceiling - 0.05);
    out.sill = Math.min(out.sill, out.windowTop - 0.3);
    return out;
  }

  // Metres per plan pixel, or null when the plan has no scale.
  function metresPerPx(plan) {
    const ppu = plan && plan.scale && plan.scale.px_per_unit;
    if (!ppu || !plan.units) return null;
    return ({ m: 1, mm: 0.001, ft: 0.3048 }[plan.units] || 1) / ppu;
  }

  /* ------------------------------------------------------------ room types */
  const TYPES = [
    ['bath', /\b(bath|toilet|wc|washroom|powder|restroom|ensuite|en-suite)\b/i],
    ['kitchen', /\b(kitchen|pantry|kitchenette)\b/i],
    ['utility', /\b(utility|laundry|wash\s*area|store|storage|servant)\b/i],
    ['bedroom', /\b(bed\s*room|bedroom|master|guest\s*room|kids?\s*room|br\d*|bed)\b/i],
    ['dining', /\b(dining|dinning)\b/i],
    ['living', /\b(living|lounge|drawing|family|hall|great\s*room|sitting)\b/i],
    ['study', /\b(study|office|library|den|work)\b/i],
    ['pooja', /\b(pooja|puja|prayer|mandir)\b/i],
    ['balcony', /\b(balcony|terrace|deck|verandah?|patio|sit\s*out|sitout)\b/i],
    ['foyer', /\b(foyer|entry|entrance|lobby|passage|corridor|lift)\b/i],
  ];
  function roomType(name) {
    const n = String(name || '');
    if (/living.*dining|dining.*living/i.test(n)) return 'living';
    for (const [t, re] of TYPES) if (re.test(n)) return t;
    return 'other';
  }
  // floors: marble in living spaces, wood in bedrooms, granite tiles in wet rooms, terracotta outside
  const CIRCULATION = /\b(passage|corridor|hall(way)?|lobby|foyer|landing|entrance|entry|gallery)\b/i;
  const FLOOR_OF = { bath: 'tile', kitchen: 'tile', utility: 'tile', balcony: 'out', living: 'stone', dining: 'stone', foyer: 'stone', pooja: 'stone' };

  /* ------------------------------------------------------------ 2D helpers */
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
  const len = v => Math.hypot(v[0], v[1]);
  const distSeg = (p, a, b) => {
    const d = sub(b, a), L2 = d[0] * d[0] + d[1] * d[1];
    const t = L2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / L2)) : 0;
    return { d: Math.hypot(p[0] - a[0] - d[0] * t, p[1] - a[1] - d[1] * t), t };
  };
  function area2(poly) { let s = 0; for (let i = 0; i < poly.length; i++) { const p = poly[i], q = poly[(i + 1) % poly.length]; s += p[0] * q[1] - q[0] * p[1]; } return s / 2; }
  function centroid(poly) {
    let x = 0, y = 0, a = 0;
    for (let i = 0; i < poly.length; i++) { const p = poly[i], q = poly[(i + 1) % poly.length], c = p[0] * q[1] - q[0] * p[1]; a += c; x += (p[0] + q[0]) * c; y += (p[1] + q[1]) * c; }
    if (Math.abs(a) < 1e-9) return poly.reduce((s, p) => [s[0] + p[0] / poly.length, s[1] + p[1] / poly.length], [0, 0]);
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
  // A point well inside the polygon (the centroid, unless the room is L-shaped and it falls outside).
  function labelPoint(poly) {
    const c = centroid(poly);
    if (inside(c, poly)) return c;
    let best = poly[0], bd = -1;
    const xs = poly.map(p => p[0]), ys = poly.map(p => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    for (let i = 1; i < 12; i++) for (let j = 1; j < 12; j++) {
      const p = [x0 + (x1 - x0) * i / 12, y0 + (y1 - y0) * j / 12];
      if (!inside(p, poly)) continue;
      let d = Infinity;
      for (let k = 0; k < poly.length; k++) d = Math.min(d, distSeg(p, poly[k], poly[(k + 1) % poly.length]).d);
      if (d > bd) { bd = d; best = p; }
    }
    return best;
  }

  // Ear clipping. Returns triangle index triples for a simple polygon (any winding).
  function triangulate(poly) {
    const n = poly.length; if (n < 3) return [];
    const idx = [...Array(n).keys()];
    if (area2(poly) < 0) idx.reverse();
    const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const tris = []; let guard = 0;
    while (idx.length > 3 && guard++ < 5000) {
      let cut = false;
      for (let i = 0; i < idx.length; i++) {
        const ia = idx[(i + idx.length - 1) % idx.length], ib = idx[i], ic = idx[(i + 1) % idx.length];
        const a = poly[ia], b = poly[ib], c = poly[ic];
        if (cross(a, b, c) <= 1e-12) continue;
        let ok = true;
        for (const j of idx) {
          if (j === ia || j === ib || j === ic) continue;
          const p = poly[j];
          if (cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0) { ok = false; break; }
        }
        if (!ok) continue;
        tris.push([ia, ib, ic]); idx.splice(i, 1); cut = true; break;
      }
      if (!cut) break;   // degenerate: fan the rest
    }
    for (let i = 1; i + 1 < idx.length; i++) tris.push([idx[0], idx[i], idx[i + 1]]);
    return tris;
  }

  /* ------------------------------------------------------------ mesh groups */
  // A group is { cls, pos: [], nor: [], uv: [] }: non-indexed triangles, UVs in metres (textures tile).
  function group(cls) { return { cls, pos: [], nor: [], uv: [] }; }
  // p0..p3 counter-clockwise seen from the normal side. e1 = the face's horizontal axis (null: a
  // horizontal face). UVs are world metres: along e1 and up for vertical faces, x and z otherwise.
  function quad(g, p0, p1, p2, p3, n, e1) {
    for (const i of [0, 1, 2, 0, 2, 3]) {
      const p = [p0, p1, p2, p3][i]; g.pos.push(p[0], p[1], p[2]); g.nor.push(n[0], n[1], n[2]);
      if (e1) g.uv.push(p[0] * e1[0] + p[2] * e1[2], p[1]); else g.uv.push(p[0], p[2]);
    }
  }
  // Oriented box: centre c (x, y, z), horizontal direction d (unit, in xz), size: along d, height, across.
  // u = along, v = up, w = across, with u x v = w. Each face lists its corners as (-e1,-e2),(+e1,-e2),
  // (+e1,+e2),(-e1,+e2) for axes with e1 x e2 = outward normal, so every face winds counter-clockwise.
  function box(g, c, d, sx, sy, sz, skip = {}) {
    const u = [d[0], 0, d[1]], w = [-d[1], 0, d[0]], v = [0, 1, 0];
    const P = (a, b, e) => [c[0] + u[0] * a * sx / 2 + w[0] * e * sz / 2, c[1] + b * sy / 2, c[2] + u[2] * a * sx / 2 + w[2] * e * sz / 2];
    const neg = x => x.map(t => -t);
    if (!skip.w1) quad(g, P(-1, -1, 1), P(1, -1, 1), P(1, 1, 1), P(-1, 1, 1), w, u);                 // +w: e1 = u, e2 = v
    if (!skip.w0) quad(g, P(1, -1, -1), P(-1, -1, -1), P(-1, 1, -1), P(1, 1, -1), neg(w), neg(u));   // -w: e1 = -u
    if (!skip.u1) quad(g, P(1, -1, 1), P(1, -1, -1), P(1, 1, -1), P(1, 1, 1), u, neg(w));            // +u: e1 = -w
    if (!skip.u0) quad(g, P(-1, -1, -1), P(-1, -1, 1), P(-1, 1, 1), P(-1, 1, -1), neg(u), w);        // -u: e1 = w
    if (!skip.top) quad(g, P(-1, 1, -1), P(-1, 1, 1), P(1, 1, 1), P(1, 1, -1), v, null);            // +v: e1 = w, e2 = u
    if (!skip.bottom) quad(g, P(-1, -1, -1), P(1, -1, -1), P(1, -1, 1), P(-1, -1, 1), neg(v), null); // -v: e1 = u, e2 = w
  }
  // A horizontal polygon: floors face up, ceilings face down. triangulate() winds counter-clockwise
  // in (x, z), whose normal (b-a) x (c-a) points down (-y); floors reverse it.
  function flat(g, poly, y, up) {
    for (const [a, b, c] of triangulate(poly)) {
      for (const i of (up ? [a, c, b] : [a, b, c])) { g.pos.push(poly[i][0], y, poly[i][1]); g.nor.push(0, up ? 1 : -1, 0); g.uv.push(poly[i][0], poly[i][1]); }
    }
  }

  /* ------------------------------------------------------------ build */
  // plan: brixine.plan/1. opts: { heights, furniture: bool }. Returns null without a scale.
  function build(plan, opts = {}) {
    const m = metresPerPx(plan);
    if (!m) return null;
    const H = cleanHeights(opts.heights);
    const xs = [], zs = [];
    for (const w of plan.walls) { xs.push(w.a[0], w.b[0]); zs.push(w.a[1], w.b[1]); }
    for (const r of plan.rooms) for (const p of r.polygon) { xs.push(p[0]); zs.push(p[1]); }
    if (!xs.length) return null;
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cz = (Math.min(...zs) + Math.max(...zs)) / 2;
    const W = p => [(p[0] - cx) * m, (p[1] - cz) * m];   // plan px -> world xz

    const groups = {
      wall: group('wall'), floor_wood: group('floor'), floor_tile: group('floor'), floor_stone: group('floor'), floor_out: group('floor'),
      slab: group('floor'), ceiling: group('ceiling'), glass: group('window'), frame: group('window'),
      door: group('door'), doorframe: group('door'), skirting: group('wall'), tiles: group('wall'),
    };
    const walls = plan.walls.map(w => ({ id: w.id, a: W(w.a), b: W(w.b), t: Math.max(0.05, (w.thickness || 0) * m || 0.15), exterior: !!w.exterior }))
      .filter(w => len(sub(w.b, w.a)) > 0.05);
    const maxT = Math.max(0.1, ...walls.map(w => w.t));

    // Openings: attach to their wall (or the nearest wall when the reader left them loose).
    const openings = [];
    for (const o of plan.openings || []) {
      let wall = walls.find(w => w.id === o.wall_id), t = o.t, width = (o.width || 0) * m;
      if (!wall || t == null) {
        if (!o.a || !o.b) continue;
        const a = W(o.a), b = W(o.b), mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        let best = null;
        for (const w of walls) { const r = distSeg(mid, w.a, w.b); if (!best || r.d < best.d) best = { w, ...r }; }
        if (!best || best.d > maxT * 2) {
          // The reader sometimes splits a wall at an opening and leaves the opening in the gap: bridge
          // the gap with a wall piece of the neighbours' thickness that carries the opening.
          const near = p => walls.map(w => ({ w, d: Math.min(len(sub(p, w.a)), len(sub(p, w.b))) })).sort((x, y) => x.d - y.d)[0];
          const na = near(a), nb = near(b);
          if (!na || !nb || na.d > maxT * 1.5 || nb.d > maxT * 1.5 || len(sub(b, a)) < 0.3) continue;
          const bridge = { id: 'gap-' + o.id, a, b, t: (na.w.t + nb.w.t) / 2, exterior: na.w.exterior || nb.w.exterior };
          walls.push(bridge);
          best = { w: bridge, t: 0.5 }; width = len(sub(b, a));
        }
        wall = best.w; t = best.t; width = width || len(sub(b, a));
      }
      if (!(width > 0.2)) width = o.kind === 'window' ? 1.2 : 0.9;
      const L = len(sub(wall.b, wall.a)), d = [(wall.b[0] - wall.a[0]) / L, (wall.b[1] - wall.a[1]) / L];
      const s = Math.max(width / 2, Math.min(L - width / 2, t * L));
      openings.push({ id: o.id, kind: o.kind === 'window' ? 'window' : o.kind === 'door' ? 'door' : 'opening', wall: wall.id, s0: s - width / 2, s1: s + width / 2,
                      width, swing: o.swing || 'unknown', center: [wall.a[0] + d[0] * s, wall.a[1] + d[1] * s], dir: d });
    }

    // Wall ends that meet another wall are extended by half the thickness so corners close.
    const touches = (p, self) => walls.some(w => w !== self && distSeg(p, w.a, w.b).d < Math.max(self.t, w.t) * 0.75);
    const segments = [];   // 2D collision: solid wall stretches (doors and gaps left open)
    for (const w of walls) {
      const L = len(sub(w.b, w.a)), d = [(w.b[0] - w.a[0]) / L, (w.b[1] - w.a[1]) / L];
      const e0 = touches(w.a, w) ? w.t / 2 : 0, e1 = touches(w.b, w) ? w.t / 2 : 0;
      const mine = openings.filter(o => o.wall === w.id).sort((a, b) => a.s0 - b.s0);
      const holes = [];
      for (const o of mine) {   // merge overlaps
        const last = holes[holes.length - 1];
        if (last && o.s0 < last.s1) { last.s1 = Math.max(last.s1, o.s1); last.kinds.push(o.kind); } else holes.push({ s0: o.s0, s1: o.s1, kinds: [o.kind] });
      }
      const piece = (s0, s1, y0, y1) => {
        if (s1 - s0 < 0.005 || y1 - y0 < 0.005) return;
        const mid = (s0 + s1) / 2;
        box(groups.wall, [w.a[0] + d[0] * mid, (y0 + y1) / 2, w.a[1] + d[1] * mid], d, s1 - s0, y1 - y0, w.t);
      };
      let cur = -e0;
      for (const h of holes) {
        piece(cur, h.s0, 0, H.ceiling);
        if (h.s0 - cur > 0.01) segments.push({ a: [w.a[0] + d[0] * cur, w.a[1] + d[1] * cur], b: [w.a[0] + d[0] * h.s0, w.a[1] + d[1] * h.s0], r: w.t / 2 });
        const win = h.kinds.every(k => k === 'window');
        if (win) {
          piece(h.s0, h.s1, 0, H.sill); piece(h.s0, h.s1, H.windowTop, H.ceiling);
          segments.push({ a: [w.a[0] + d[0] * h.s0, w.a[1] + d[1] * h.s0], b: [w.a[0] + d[0] * h.s1, w.a[1] + d[1] * h.s1], r: w.t / 2 });
        } else piece(h.s0, h.s1, H.door, H.ceiling);
        cur = h.s1;
      }
      piece(cur, L + e1, 0, H.ceiling);
      if (L + e1 - cur > 0.01) segments.push({ a: [w.a[0] + d[0] * cur, w.a[1] + d[1] * cur], b: [w.a[0] + d[0] * (L + e1), w.a[1] + d[1] * (L + e1)], r: w.t / 2 });
      w.dir = d; w.len = L;
    }

    // Rooms: floors, ceilings, labels.
    const rooms = [];
    for (const r of plan.rooms) {
      const poly = r.polygon.map(W);
      if (poly.length < 3 || Math.abs(area2(poly)) < 0.2) continue;
      const type = roomType(r.name);
      flat(groups['floor_' + (FLOOR_OF[type] || 'wood')], poly, 0.004, true);
      flat(groups.ceiling, poly, H.ceiling - 0.002, false);
      rooms.push({ id: r.id, name: r.name || '', type, polygon: poly, label: labelPoint(poly), area: Math.abs(area2(poly)) });
    }
    // Bathrooms: wall tiles to 2.1 m on the room side of every wall, cut around doors and windows.
    for (const r of rooms) {
      if (r.type !== 'bath') continue;
      const poly = r.polygon, ccw = area2(poly) > 0, top = Math.min(2.1, H.ceiling - 0.01);
      for (let i = 0; i < poly.length; i++) {
        const p = poly[i], q = poly[(i + 1) % poly.length], L = len(sub(q, p));
        if (L < 0.2) continue;
        const d = [(q[0] - p[0]) / L, (q[1] - p[1]) / L], n = ccw ? [-d[1], d[0]] : [d[1], -d[0]];
        const mid = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
        let half = 0.06, bd = Infinity;
        for (const w of walls) { const r2 = distSeg(mid, w.a, w.b); if (r2.d < bd) { bd = r2.d; half = w.t / 2; } }
        const off = half + 0.004, a = [p[0] + n[0] * off, p[1] + n[1] * off];
        const cuts = [];
        for (const o of openings) {
          if (Math.abs(o.dir[0] * d[1] - o.dir[1] * d[0]) > 0.2 || distSeg(o.center, p, q).d > half + 0.3) continue;
          const sc = (o.center[0] - p[0]) * d[0] + (o.center[1] - p[1]) * d[1];
          cuts.push({ s0: sc - o.width / 2, s1: sc + o.width / 2, y0: o.kind === 'window' ? H.sill : 0, y1: o.kind === 'window' ? Math.min(H.windowTop, top) : top });
        }
        const e1 = [n[1], 0, -n[0]], N = [n[0], 0, n[1]];
        const piece = (s0, s1, y0, y1) => {
          if (s1 - s0 < 0.01 || y1 - y0 < 0.01) return;
          const P = (sv, y) => [a[0] + d[0] * sv, y, a[1] + d[1] * sv];
          // corners counter-clockwise seen from inside the room (e1 x up = n)
          const sgn = (e1[0] * d[0] + e1[2] * d[1]) > 0;
          const [l, rr] = sgn ? [s0, s1] : [s1, s0];
          quad(groups.tiles, P(l, y0), P(rr, y0), P(rr, y1), P(l, y1), N, e1);
        };
        // split the strip at every cut edge, then fill each column around the cuts in it
        const xsCut = [0, L, ...cuts.flatMap(c => [Math.max(0, c.s0), Math.min(L, c.s1)])].sort((x, y) => x - y);
        for (let k = 0; k < xsCut.length - 1; k++) {
          const s0 = xsCut[k], s1 = xsCut[k + 1], sm = (s0 + s1) / 2;
          const c = cuts.find(c => sm > c.s0 && sm < c.s1);
          if (!c) piece(s0, s1, 0, top);
          else { piece(s0, s1, 0, c.y0); piece(s0, s1, c.y1, top); }
        }
      }
    }
    // Slab under everything, a little past the outer walls.
    const wx = walls.flatMap(w => [w.a[0], w.b[0]]), wz = walls.flatMap(w => [w.a[1], w.b[1]]);
    const rx = rooms.flatMap(r => r.polygon.map(p => p[0])), rz = rooms.flatMap(r => r.polygon.map(p => p[1]));
    const bx = [...wx, ...rx], bz = [...wz, ...rz];
    const bounds = { minX: Math.min(...bx) - maxT, maxX: Math.max(...bx) + maxT, minZ: Math.min(...bz) - maxT, maxZ: Math.max(...bz) + maxT };
    box(groups.slab, [(bounds.minX + bounds.maxX) / 2, -0.06, (bounds.minZ + bounds.maxZ) / 2], [1, 0], bounds.maxX - bounds.minX, 0.12, bounds.maxZ - bounds.minZ);

    // Which side of a wall a point at the opening falls in (for door swing and the mask's rooms).
    const roomAt = p => rooms.find(r => inside(p, r.polygon)) || null;

    // Windows: glass and a frame. Doors: an open leaf and a frame. Unknown gaps stay open.
    const doors = [];
    for (const o of openings) {
      const w = walls.find(x => x.id === o.wall), d = o.dir, n = [-d[1], d[0]];
      const mid = o.center, wd = o.s1 - o.s0;
      if (o.kind === 'window') {
        const hgt = H.windowTop - H.sill, yc = (H.sill + H.windowTop) / 2, f = 0.05;
        box(groups.glass, [mid[0], yc, mid[1]], d, wd - 0.02, hgt - 0.02, 0.012);
        box(groups.frame, [mid[0], H.sill + f / 2, mid[1]], d, wd, f, w.t * 0.55);
        box(groups.frame, [mid[0], H.windowTop - f / 2, mid[1]], d, wd, f, w.t * 0.55);
        for (const sgn of [-1, 1]) box(groups.frame, [mid[0] + d[0] * sgn * (wd / 2 - f / 2), yc, mid[1] + d[1] * sgn * (wd / 2 - f / 2)], d, f, hgt, w.t * 0.55);
        box(groups.frame, [mid[0], yc, mid[1]], d, 0.03, hgt, 0.04);   // mullion
        box(groups.frame, [mid[0] + n[0] * (w.t / 2 + 0.02), H.sill - 0.02, mid[1] + n[1] * (w.t / 2 + 0.02)], d, wd + 0.1, 0.04, 0.06);
        box(groups.frame, [mid[0] - n[0] * (w.t / 2 + 0.02), H.sill - 0.02, mid[1] - n[1] * (w.t / 2 + 0.02)], d, wd + 0.1, 0.04, 0.06);
        continue;
      }
      if (o.kind !== 'door') continue;
      // frame (architrave) on both faces
      for (const side of [-1, 1]) {
        const off = [n[0] * side * (w.t / 2 + 0.01), n[1] * side * (w.t / 2 + 0.01)];
        for (const sgn of [-1, 1]) box(groups.doorframe, [mid[0] + off[0] + d[0] * sgn * (wd / 2 + 0.03), H.door / 2, mid[1] + off[1] + d[1] * sgn * (wd / 2 + 0.03)], d, 0.07, H.door + 0.07, 0.02);
        box(groups.doorframe, [mid[0] + off[0], H.door + 0.035, mid[1] + off[1]], d, wd + 0.13, 0.07, 0.02);
      }
      // swing into the room on the side with an interior room (inward on outer walls)
      const probe = s => [mid[0] + n[0] * s * 0.5, mid[1] + n[1] * s * 0.5];
      const ra = roomAt(probe(1)), rb = roomAt(probe(-1));
      // doors open into rooms, never into a passage or foyer (where they would block the way and the view)
      const hall = r => r && CIRCULATION.test(r.name || '') ;
      let side = 1;
      if (!ra && rb) side = -1;
      else if (ra && rb && hall(ra) !== hall(rb)) side = hall(ra) ? -1 : 1;
      else if (ra && rb && ra.area < rb.area) side = 1; else if (ra && rb) side = -1;
      const hingeEnd = o.swing === 'right' ? 1 : -1;
      const hinge = [mid[0] + d[0] * hingeEnd * wd / 2 + n[0] * side * w.t / 2, mid[1] + d[1] * hingeEnd * wd / 2 + n[1] * side * w.t / 2];
      // fully open, folded back against the wall where the wall continues past the hinge; else square (90 degrees)
      const hingeS = hingeEnd > 0 ? o.s1 : o.s0, wallL = len(sub(w.b, w.a));
      const room = hingeEnd > 0 ? wallL - hingeS : hingeS;
      const busy = openings.some(q => q !== o && q.wall === o.wall && (hingeEnd > 0 ? q.s0 < hingeS + wd + 0.05 && q.s0 > hingeS - 0.01 : q.s1 > hingeS - wd - 0.05 && q.s1 < hingeS + 0.01));
      const open = room > wd + 0.08 && !busy ? Math.PI - 0.07 : Math.PI / 2;
      const along = [-d[0] * hingeEnd, -d[1] * hingeEnd];   // from the hinge across the opening
      const ca = Math.cos(open), sa = Math.sin(open);
      const toward = [n[0] * side, n[1] * side];
      const leafDir = [along[0] * ca + toward[0] * sa, along[1] * ca + toward[1] * sa];
      const lw = wd - 0.03;
      const leafAt = groups.door.pos.length / 3;   // the leaf's vertices, so a view can hide just this leaf
      box(groups.door, [hinge[0] + leafDir[0] * lw / 2, (H.door - 0.01) / 2, hinge[1] + leafDir[1] * lw / 2], leafDir, lw, H.door - 0.02, 0.04);
      doors.push({ id: o.id, hinge, leafDir, width: lw, side, center: mid, normal: toward, verts: [leafAt, groups.door.pos.length / 3] });
    }

    // Skirting along wall faces inside rooms (a small detail that reads as "real").
    for (const s of segments) {
      const L = len(sub(s.b, s.a)); if (L < 0.2) continue;
      const d = [(s.b[0] - s.a[0]) / L, (s.b[1] - s.a[1]) / L], n = [-d[1], d[0]], mid = [(s.a[0] + s.b[0]) / 2, (s.a[1] + s.b[1]) / 2];
      for (const sgn of [-1, 1]) {
        const p = [mid[0] + n[0] * sgn * (s.r + 0.006), mid[1] + n[1] * sgn * (s.r + 0.006)];
        if (roomAt([mid[0] + n[0] * sgn * (s.r + 0.2), mid[1] + n[1] * sgn * (s.r + 0.2)])) box(groups.skirting, [p[0], 0.05, p[1]], d, L, 0.1, 0.012, { u0: true, u1: true, bottom: true });
      }
    }

    const model = { metresPerPx: m, origin: [cx, cz], heights: H, groups, walls, openings, rooms, doors, segments, bounds, toWorld: W,
                    size: { x: bounds.maxX - bounds.minX, z: bounds.maxZ - bounds.minZ } };
    if (opts.furniture !== false && root.BrixineFurniture) model.furniture = root.BrixineFurniture.place(model);
    else model.furniture = [];
    return model;
  }

  // Push a circle (walker) out of walls: returns the corrected position.
  function collide(p, radius, segments) {
    let q = [p[0], p[1]];
    for (let iter = 0; iter < 3; iter++) {
      for (const s of segments) {
        const r = distSeg(q, s.a, s.b), min = radius + s.r;
        if (r.d < min) {
          const cp = [s.a[0] + (s.b[0] - s.a[0]) * r.t, s.a[1] + (s.b[1] - s.a[1]) * r.t];
          let n = sub(q, cp), l = len(n);
          if (l < 1e-6) { const dd = sub(s.b, s.a), L = len(dd) || 1; n = [-dd[1] / L, dd[0] / L]; l = 1; }
          q = [cp[0] + n[0] / l * min, cp[1] + n[1] / l * min];
        }
      }
    }
    return q;
  }

  const api = { build, collide, cleanHeights, metresPerPx, roomType, triangulate, inside, centroid, labelPoint, distSeg, area2, box, group, DEFAULT_HEIGHTS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.BrixineModel = api;
})(typeof window !== 'undefined' ? window : globalThis);
