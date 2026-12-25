// Simple furniture, made in code, placed by room type. Pieces go against walls facing into the room,
// never inside a door's swing or passage, and tall pieces never in front of a window.
// Works on any room shape: every candidate footprint is tested against the room polygon.
(function (root) {
  const M = () => root.BrixineModel;

  // A part, in the item's own frame (alt parts: in their model's frame) (x across its width, z toward its front, y up):
  //   box / rounded box (soft furniture, joinery) / cylinder, or a CC0 model from assets/3d (loaded by
  //   the viewer, which centres it on pos with its base at pos.y; `hang` models hang from the ceiling).
  // `alt` parts stand in for a model until it loads (and in tests and if it fails to load).
  const B = (x, y, z, w, h, d, mat) => ({ shape: 'box', pos: [x, y + h / 2, z], size: [w, h, d], mat });
  const R = (x, y, z, w, h, d, mat, r = 0.03) => ({ shape: 'rbox', pos: [x, y + h / 2, z], size: [w, h, d], mat, r });
  const C = (x, y, z, r, h, mat, r2) => ({ shape: 'cyl', pos: [x, y + h / 2, z], size: [r, h, r2 ?? r], mat });
  const MD = (key, x, y, z, rot = 0, alt = [], extra = {}) => ({ shape: 'model', key, pos: [x, y, z], rot, alt, ...extra });

  function legs(w, d, h, r, mat, inset = 0.05) {
    return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => C(a * (w / 2 - inset), 0, b * (d / 2 - inset), r, h, mat));
  }
  // Rotate a list of parts by a around the item's y axis and move them to (x, z).
  function moved(parts, x, z, a = 0) {
    return parts.map(p => {
      const c = Math.cos(a), s = Math.sin(a), px = p.pos[0], pz = p.pos[2];
      return { ...p, pos: [x + px * c + pz * s, p.pos[1], z - px * s + pz * c], rot: (p.rot || 0) + a };   // alt parts stay relative to their model
    });
  }
  const lamp = (x, y, z) => [C(x, y, z, 0.07, 0.03, 'brass'), C(x, y + 0.03, z, 0.012, 0.26, 'brass'), C(x, y + 0.27, z, 0.13, 0.2, 'shade', 0.16)];
  const doorsRow = (w, y, h, z, n, mat, handle = 'brass') => {
    const out = [], dw = w / n;
    for (let i = 0; i < n; i++) {
      const x = -w / 2 + dw * (i + 0.5);
      out.push(R(x, y, z, dw - 0.006, h, 0.02, mat, 0.004));
      out.push(B(x + (i % 2 ? -1 : 1) * (dw / 2 - 0.05), y + h * (h > 1 ? 0.42 : 0.7), z + 0.016, 0.012, Math.min(0.3, h * 0.25), 0.012, handle));
    }
    return out;
  };
  const chairAlt = [R(0, 0.44, 0, 0.44, 0.06, 0.44, 'fabric2', 0.02), R(0, 0.5, -0.2, 0.44, 0.45, 0.05, 'fabric2', 0.02),
    ...[[-0.18, -0.18], [0.18, -0.18], [0.18, 0.18], [-0.18, 0.18]].map(([x, z]) => C(x, 0, z, 0.016, 0.44, 'woodDark'))];

  // Catalogue: footprint (w along the wall, d deep), height, and parts. Front faces +z (into the room).
  const ITEMS = {
    bed: () => ({ w: 1.8, d: 2.1, h: 1.15, parts: [
      R(0, 0.06, 0.02, 1.84, 0.26, 2.04, 'woodDark', 0.02),                       // plinth
      R(0, 0.3, 0.04, 1.74, 0.24, 1.96, 'white', 0.07),                           // mattress
      R(0, 0.47, 0.32, 1.8, 0.1, 1.42, 'fabric2', 0.05),                          // duvet
      R(0, 0.54, 0.86, 1.82, 0.05, 0.42, 'cushion', 0.02),                        // throw at the foot
      R(0, 0.06, -1.0, 1.96, 1.12, 0.1, 'fabric', 0.04),                          // upholstered headboard
      R(-0.45, 0.52, -0.78, 0.66, 0.16, 0.4, 'white', 0.07), R(0.45, 0.52, -0.78, 0.66, 0.16, 0.4, 'white', 0.07),
      R(-0.36, 0.56, -0.6, 0.48, 0.14, 0.14, 'cushion', 0.05), R(0.36, 0.56, -0.6, 0.48, 0.14, 0.14, 'cushion', 0.05)] }),
    nightstand: () => ({ w: 0.55, d: 0.45, h: 0.55, parts: [MD('nightstand', 0, 0, 0, 0, [R(0, 0, 0, 0.5, 0.5, 0.42, 'wood', 0.01)]), ...lamp(0.08, 0.55, -0.04)] }),
    wardrobe: () => ({ w: 1.8, d: 0.6, h: 2.2, tall: true, parts: [R(0, 0, 0, 1.8, 2.2, 0.58, 'woodDark', 0.006), ...doorsRow(1.78, 0.06, 2.08, 0.3, 3, 'wood')] }),
    sofa: () => ({ w: 2.2, d: 0.95, h: 0.82, parts: [
      R(0, 0.1, 0.04, 2.2, 0.28, 0.88, 'fabric', 0.04),                            // base
      R(0, 0.1, -0.36, 2.2, 0.72, 0.22, 'fabric', 0.06),                           // back
      R(-1.0, 0.1, 0.04, 0.2, 0.56, 0.88, 'fabric', 0.06), R(1.0, 0.1, 0.04, 0.2, 0.56, 0.88, 'fabric', 0.06),
      ...[-0.6, 0, 0.6].map(x => R(x, 0.37, 0.1, 0.6, 0.15, 0.66, 'fabric', 0.06)),             // seat cushions
      ...[-0.6, 0, 0.6].map(x => R(x, 0.5, -0.2, 0.6, 0.42, 0.16, 'fabric', 0.07)),             // back cushions
      R(-0.7, 0.5, -0.06, 0.42, 0.4, 0.13, 'cushion', 0.06), R(0.7, 0.5, -0.06, 0.42, 0.4, 0.13, 'accentF', 0.06),
      ...legs(2.1, 0.8, 0.1, 0.02, 'woodDark')] }),
    coffee: () => ({ w: 1.2, d: 0.6, h: 0.45, parts: [MD('coffee', 0, 0, 0, Math.PI / 2, [R(0, 0.34, 0, 1.2, 0.05, 0.6, 'stone', 0.01), ...legs(1.1, 0.5, 0.34, 0.018, 'metal')]),
      MD('succulent', 0.3, 0.39, 0, 0)] }),
    rug: () => ({ w: 2.4, d: 1.7, h: 0.01, flat: true, parts: [R(0, 0, 0, 2.4, 0.012, 1.7, 'rug', 0.005)] }),
    tv: () => ({ w: 2.0, d: 0.45, h: 1.8, parts: [
      MD('sideboard', 0, 0, 0, 0, [R(0, 0.1, 0, 2.0, 0.46, 0.44, 'woodDark', 0.01)], { s: 0.82 }),
      R(0, 0.95, -0.18, 1.45, 0.83, 0.04, 'screen', 0.006), MD('vase', 0.78, 0.56, 0.02, 0)] }),
    armchair: () => ({ w: 0.82, d: 0.99, h: 1.02, parts: [MD('armchair', 0, 0, 0, 0, [R(0, 0.12, 0.04, 0.82, 0.3, 0.8, 'fabric2', 0.05), R(0, 0.12, -0.35, 0.82, 0.72, 0.16, 'fabric2', 0.05)])] }),
    lounge: () => ({ w: 1.01, d: 1.19, h: 1.17, parts: [MD('lounge', 0, 0, 0, 0, [R(0, 0.2, 0, 0.9, 0.4, 0.9, 'fabric2', 0.08)])] }),
    dining: n => {
      const big = n >= 6, w = big ? 1.8 : 1.2, d = 0.9;
      const parts = [R(0, 0.72, 0, w, 0.04, d, 'stone', 0.008), ...[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => R(a * (w / 2 - 0.1), 0, b * (d / 2 - 0.1), 0.06, 0.72, 0.06, 'woodDark', 0.01))];
      const xs = big ? [-0.55, 0, 0.55] : [-0.3, 0.3];
      for (const x of xs) for (const sd of [-1, 1]) parts.push(...moved([MD('dining_chair', 0, 0, 0, 0, chairAlt)], x, sd * (d / 2 + 0.18), sd < 0 ? 0 : Math.PI));
      return { w: w + 0.1, d: d + 0.95, h: 0.97, parts };
    },
    fridge: () => ({ w: 0.72, d: 0.7, h: 1.85, tall: true, parts: [R(0, 0, 0, 0.72, 1.85, 0.7, 'steel', 0.03), B(0.3, 0.75, 0.36, 0.02, 0.6, 0.03, 'metal'), B(0, 1.25, 0.351, 0.7, 0.004, 0.004, 'metal')] }),
    wc: () => ({ w: 0.42, d: 0.7, h: 0.8, parts: [R(0, 0.38, -0.26, 0.4, 0.42, 0.17, 'ceramic', 0.04), R(0, 0, 0.04, 0.36, 0.4, 0.52, 'ceramic', 0.12),
      R(0, 0.4, 0.06, 0.38, 0.03, 0.52, 'ceramic', 0.012), C(0, 0.8, -0.26, 0.025, 0.012, 'steel')] }),
    vanity: () => ({ w: 0.8, d: 0.5, h: 1.95, parts: [R(0, 0.32, 0, 0.8, 0.48, 0.48, 'woodDark', 0.01), ...doorsRow(0.78, 0.34, 0.44, 0.24, 2, 'wood', 'steel'),
      R(0, 0.8, 0, 0.82, 0.04, 0.5, 'stone', 0.006), R(0, 0.84, 0.04, 0.46, 0.12, 0.34, 'ceramic', 0.05),
      C(0, 0.84, -0.18, 0.015, 0.22, 'steel'), R(0, 1.05, -0.2, 0.06, 0.02, 0.16, 'steel', 0.006), R(0, 1.12, -0.235, 0.7, 0.8, 0.02, 'mirror', 0.01)] }),
    shower: () => ({ w: 0.95, d: 0.95, h: 2.05, parts: [R(0, 0, 0, 0.95, 0.04, 0.95, 'ceramic', 0.01), B(0.0, 0.04, 0.47, 0.95, 1.96, 0.01, 'glassP'), B(0.47, 0.04, 0, 0.01, 1.96, 0.95, 'glassP'),
      B(0.47, 0.04, 0.47, 0.025, 1.96, 0.025, 'steel'), C(0, 1.95, -0.34, 0.012, 0.1, 'steel'), C(0, 1.9, -0.25, 0.11, 0.012, 'steel'), C(0, 1.0, -0.45, 0.04, 0.08, 'steel')] }),
    washer: () => ({ w: 0.6, d: 0.6, h: 0.85, parts: [R(0, 0, 0, 0.6, 0.85, 0.6, 'ceramic', 0.03), { ...C(0, 0.22, 0.301, 0.2, 0.012, 'screen'), rotX: true }, { ...C(0, 0.2, 0.305, 0.17, 0.006, 'glassP'), rotX: true }] }),
    desk: () => ({ w: 1.3, d: 0.65, h: 0.97, parts: [R(0, 0.72, 0, 1.3, 0.035, 0.65, 'wood', 0.006), ...legs(1.22, 0.56, 0.72, 0.018, 'metal'),
      ...moved([MD('dining_chair', 0, 0, 0, 0, chairAlt)], 0, 0.5, Math.PI), ...lamp(0.48, 0.755, -0.15)] }),
    shelf: () => ({ w: 1.08, d: 0.37, h: 1.56, tall: true, parts: [MD('shelf', 0, 0, 0, Math.PI / 2, [R(0, 0, 0, 1.0, 1.56, 0.35, 'wood', 0.01)]), MD('succulent', -0.3, 1.56, 0)] }),
    drawers: () => ({ w: 1.14, d: 0.49, h: 1.88, tall: true, parts: [MD('drawers', 0, 0, 0, 0, [R(0, 0, 0, 1.1, 1.85, 0.47, 'wood', 0.01)])] }),
    altar: () => ({ w: 0.9, d: 0.45, h: 1.6, parts: [R(0, 0, 0, 0.9, 0.78, 0.44, 'woodDark', 0.008), ...doorsRow(0.88, 0.06, 0.66, 0.22, 2, 'wood'),
      R(0, 0.78, -0.12, 0.84, 0.82, 0.18, 'wood', 0.01), R(0, 1.6, -0.12, 0.92, 0.06, 0.24, 'woodDark', 0.01),
      MD('diya', -0.25, 0.78, 0.08, 0, [C(0, 0, 0, 0.05, 0.2, 'brass')]), MD('diya', 0.25, 0.78, 0.08, 0, [C(0, 0, 0, 0.05, 0.2, 'brass')])] }),
    plant: () => ({ w: 0.6, d: 0.6, h: 1.2, parts: [MD('plant', 0, 0, 0, 0, [C(0, 0, 0, 0.2, 0.42, 'pot', 0.16), C(0, 0.42, 0, 0.32, 0.8, 'plant', 0.08)])] }),
    bistro: () => ({ w: 1.5, d: 0.8, h: 0.8, parts: [C(0, 0, 0, 0.3, 0.02, 'metal'), C(0, 0, 0, 0.03, 0.72, 'metal'), C(0, 0.72, 0, 0.34, 0.025, 'stone'),
      ...moved(chairAlt, -0.58, 0, Math.PI / 2), ...moved(chairAlt, 0.58, 0, -Math.PI / 2)] }),
    counter: (L, o = {}) => {
      const parts = [R(0, 0.1, 0.0, L, 0.76, 0.56, 'woodDark', 0.004), ...doorsRow(L - 0.01, 0.12, 0.72, 0.29, Math.max(1, Math.round(L / 0.6)), 'wood', 'steel'),
        R(0, 0.86, 0.01, L, 0.04, 0.62, 'granite', 0.004), B(0, 0, 0.02, L, 0.1, 0.5, 'metal'),
        B(0, 0.9, -0.3, L, 0.6, 0.015, 'tiles')];                                                 // backsplash
      if (o.sink && L >= 1.2) parts.push(R(-L / 4, 0.82, 0.02, 0.6, 0.09, 0.42, 'steel', 0.02), C(-L / 4, 0.9, -0.2, 0.014, 0.3, 'steel'), R(-L / 4, 1.18, -0.12, 0.03, 0.03, 0.18, 'steel', 0.01));
      if (o.hob && L >= 1.2) parts.push(R(L / 4, 0.9, 0.02, 0.6, 0.008, 0.5, 'screen', 0.004), ...[[-0.15, -0.1], [0.15, -0.1], [-0.15, 0.12], [0.15, 0.12]].map(([x, z]) => C(L / 4 + x, 0.908, 0.02 + z, 0.09, 0.004, 'metal')));
      return { w: L, d: 0.62, h: 0.92, parts };
    },
    upper: L => ({ w: L, d: 0.36, h: 2.25, parts: [R(0, 1.5, -0.12, L, 0.72, 0.34, 'woodDark', 0.004), ...doorsRow(L - 0.01, 1.51, 0.7, 0.055, Math.max(1, Math.round(L / 0.6)), 'wood', 'steel')] }),
  };

  // What goes in each room type, most important first. Strings are wall pieces, {c:} centre pieces.
  const PLANS = {
    bedroom: ['bedset', 'wardrobe', 'lounge', 'plant'],
    living: ['sofaset', 'tv', 'armchair', { c: 'dining6', when: 'dining' }, 'plant', 'plant'],
    dining: [{ c: 'dining6' }, 'plant'],
    kitchen: ['kitchen', 'fridge'],
    bath: ['shower', 'vanity', 'wc'],
    utility: ['washer', 'drawers'],
    study: ['desk', 'shelf', 'plant'],
    pooja: ['altar'],
    balcony: [{ c: 'bistro' }, 'plant'],
    foyer: ['plant'],
    other: ['plant'],
  };

  /* ---------------------------------------------------------------- geometry */
  const rot = (v, a) => [v[0] * Math.cos(a) - v[1] * Math.sin(a), v[0] * Math.sin(a) + v[1] * Math.cos(a)];
  // Footprint corners for an item at c, facing f (unit vector of its front), width w, depth d.
  function corners(c, f, w, d) {
    const s = [f[1], -f[0]];   // its width axis
    return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [c[0] + s[0] * a * w / 2 + f[0] * b * d / 2, c[1] + s[1] * a * w / 2 + f[1] * b * d / 2]);
  }
  function segX(p1, p2, p3, p4) {
    const d = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const d1 = d(p3, p4, p1), d2 = d(p3, p4, p2), d3 = d(p1, p2, p3), d4 = d(p1, p2, p4);
    return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
  }
  function rectInPoly(cs, poly) {
    const G = M();
    if (!cs.every(p => G.inside(p, poly))) return false;
    for (let i = 0; i < 4; i++) for (let j = 0; j < poly.length; j++) if (segX(cs[i], cs[(i + 1) % 4], poly[j], poly[(j + 1) % poly.length])) return false;
    return true;
  }
  function rectsOverlap(a, b) {   // separating axis test for two convex quads
    for (const poly of [a, b]) for (let i = 0; i < 4; i++) {
      const p = poly[i], q = poly[(i + 1) % 4], n = [q[1] - p[1], p[0] - q[0]];
      const pa = a.map(v => v[0] * n[0] + v[1] * n[1]), pb = b.map(v => v[0] * n[0] + v[1] * n[1]);
      if (Math.max(...pa) <= Math.min(...pb) + 1e-6 || Math.max(...pb) <= Math.min(...pa) + 1e-6) return false;
    }
    return true;
  }
  const distToRect = (p, cs) => {
    if (M().inside(p, cs)) return 0;
    let d = Infinity; for (let i = 0; i < 4; i++) d = Math.min(d, M().distSeg(p, cs[i], cs[(i + 1) % 4]).d); return d;
  };

  /* ---------------------------------------------------------------- placement */
  function place(model) {
    const G = M(), out = [];
    // Keep-outs: a disc around every door (its swing and the way through) and every unknown gap.
    const doorZones = model.openings.filter(o => o.kind !== 'window').map(o => ({ c: o.center, r: o.width * 0.5 + 0.75 }))
      // and the open leaf itself, folded back against the wall
      .concat((model.doors || []).flatMap(d => [0.5, 1].map(t => ({ c: [d.hinge[0] + d.leafDir[0] * d.width * t, d.hinge[1] + d.leafDir[1] * d.width * t], r: 0.35 }))));
    const windows = model.openings.filter(o => o.kind === 'window');
    const sill = model.heights.sill;
    let nid = 0;

    for (const room of model.rooms) {
      if (room.area < 1.2) continue;
      // wall-centre polygons: keep pieces half a wall (and a little) away from the line
      const ccw = G.area2(room.polygon) > 0;
      const placed = [];
      const free = (cs, item) => {
        if (!rectInPoly(cs, room.polygon)) return false;
        if (!item.flat && doorZones.some(z => distToRect(z.c, cs) < z.r)) return false;
        if (item.tall || item.h > sill - 0.02) for (const w of windows) {
          const a = [w.center[0] - w.dir[0] * w.width / 2, w.center[1] - w.dir[1] * w.width / 2], b = [w.center[0] + w.dir[0] * w.width / 2, w.center[1] + w.dir[1] * w.width / 2];
          for (let i = 0; i < 4; i++) for (const p of [a, b, w.center]) if (G.distSeg(p, cs[i], cs[(i + 1) % 4]).d < 0.25) return false;
        }
        if (!item.flat) for (const q of placed) if (!q.flat && rectsOverlap(cs, q.cs)) return false;
        return true;
      };
      const edges = room.polygon.map((p, i) => {
        const q = room.polygon[(i + 1) % room.polygon.length], L = Math.hypot(q[0] - p[0], q[1] - p[1]);
        const d = [(q[0] - p[0]) / L, (q[1] - p[1]) / L], n = ccw ? [-d[1], d[0]] : [d[1], -d[0]];
        const wall = nearestWallHalf(model, [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]);
        return { p, q, L, d, n, gap: wall + 0.04 };
      }).filter(e => e.L > 0.5).sort((a, b) => b.L - a.L);
      const add = (item, c, f, extra = {}) => {
        const cs = corners(c, f, item.w, item.d);
        if (!free(cs, item)) return false;
        const rec = { id: 'f' + (++nid), room: room.id, type: extra.type, center: c, angle: Math.atan2(f[0], f[1]), size: [item.w, item.d, item.h], parts: item.parts, cs, flat: !!item.flat };
        placed.push(rec); out.push(rec); return true;
      };
      // Against a wall: try every edge, positions from the middle outwards.
      const onWall = (item, type, prefer) => {
        const list = prefer ? edges.slice().sort(prefer) : edges;
        for (const e of list) {
          if (e.L < item.w + 0.1) continue;
          const span = (e.L - item.w) / 2, steps = Math.max(1, Math.floor(span / 0.2));
          for (let k = 0; k <= steps * 2; k++) {
            const off = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * (span / steps);
            const s = e.L / 2 + off, dep = e.gap + item.d / 2;
            const c = [e.p[0] + e.d[0] * s + e.n[0] * dep, e.p[1] + e.d[1] * s + e.n[1] * dep];
            if (add(item, c, e.n, { type })) return { e, s, c };
          }
        }
        return null;
      };
      // In the open: a grid of points, aligned with the longest wall.
      const inMiddle = (item, type, near) => {
        const e = edges[0]; if (!e) return null;
        const xs = room.polygon.map(p => p[0]), zs = room.polygon.map(p => p[1]);
        const pts = [];
        for (let i = 1; i < 10; i++) for (let j = 1; j < 10; j++) pts.push([Math.min(...xs) + (Math.max(...xs) - Math.min(...xs)) * i / 10, Math.min(...zs) + (Math.max(...zs) - Math.min(...zs)) * j / 10]);
        const target = near || room.label;
        pts.sort((a, b) => Math.hypot(a[0] - target[0], a[1] - target[1]) - Math.hypot(b[0] - target[0], b[1] - target[1]));
        for (const c of pts) for (const f of [e.n, [e.d[0], e.d[1]]]) if (add(item, c, f, { type })) return { c, f };
        return null;
      };

      for (const step of PLANS[room.type] || PLANS.other) {
        if (typeof step === 'object') {
          if (step.when && room.area < 24) continue;     // living + dining only in a big room
          const n = step.c === 'dining6' ? (room.area > 14 ? 6 : 4) : 0;
          inMiddle(step.c === 'bistro' ? ITEMS.bistro() : ITEMS.dining(n), step.c, step.when ? farPoint(room, placed) : null);
          continue;
        }
        if (step === 'bedset') {
          const bed = ITEMS.bed(), set = { ...bed, w: bed.w + 1.0, parts: [...bed.parts, ...shift(ITEMS.nightstand().parts, -1.15, -0.82), ...shift(ITEMS.nightstand().parts, 1.15, -0.82)] };
          if (!onWall(set, 'bed')) onWall(bed, 'bed');
        } else if (step === 'sofaset') {
          const sofa = ITEMS.sofa(), r = ITEMS.rug(), cof = ITEMS.coffee();
          const at = onWall(sofa, 'sofa');
          if (at) {
            const f = at.e.n, c1 = [at.c[0] + f[0] * 1.05, at.c[1] + f[1] * 1.05];
            add(cof, c1, f, { type: 'coffee' });
            add(r, [at.c[0] + f[0] * 0.75, at.c[1] + f[1] * 0.75], f, { type: 'rug' });
          }
        } else if (step === 'kitchen') {
          kitchen(room, edges, add, free);
        } else {
          const item = ITEMS[step]();
          onWall(item, step);
        }
      }
    }
    return out.map(({ cs, ...r }) => r);

    function nearestWallHalf(model, p) {
      let best = 0.075, bd = Infinity;
      for (const w of model.walls) { const r = G.distSeg(p, w.a, w.b); if (r.d < bd) { bd = r.d; best = w.t / 2; } }
      return best;
    }
  }
  function shift(parts, dx, dz) { return parts.map(p => ({ ...p, pos: [p.pos[0] + dx, p.pos[1], p.pos[2] + dz] })); }
  function farPoint(room, placed) {   // the open area furthest from what is already in the room
    if (!placed.length) return room.label;
    const xs = room.polygon.map(p => p[0]), zs = room.polygon.map(p => p[1]);
    let best = room.label, bd = -1;
    for (let i = 1; i < 8; i++) for (let j = 1; j < 8; j++) {
      const p = [Math.min(...xs) + (Math.max(...xs) - Math.min(...xs)) * i / 8, Math.min(...zs) + (Math.max(...zs) - Math.min(...zs)) * j / 8];
      if (!M().inside(p, room.polygon)) continue;
      const d = Math.min(...placed.map(q => Math.hypot(p[0] - q.center[0], p[1] - q.center[1])));
      if (d > bd) { bd = d; best = p; }
    }
    return best;
  }
  // Counters along the two longest walls, broken where a door needs room; wall cabinets where no window is.
  function kitchen(room, edges, add) {
    let made = 0;
    for (const e of edges.slice(0, 3)) {
      if (made >= 2) break;
      let any = false;
      for (let L = Math.min(e.L - 0.1, 3.6); L >= 0.9; L -= 0.3) {
        const span = (e.L - L) / 2, steps = Math.max(1, Math.floor(span / 0.15));
        let ok = false;
        for (let k = 0; k <= steps * 2 && !ok; k++) {
          const s = e.L / 2 + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * (span / steps), dep = e.gap + 0.31;
          const c = [e.p[0] + e.d[0] * s + e.n[0] * dep, e.p[1] + e.d[1] * s + e.n[1] * dep];
          if (add(ITEMS.counter(L, { sink: made === 0, hob: made === 1 }), c, e.n, { type: 'counter' })) {
            ok = true; any = true;
            const cu = [e.p[0] + e.d[0] * s + e.n[0] * (e.gap + 0.18), e.p[1] + e.d[1] * s + e.n[1] * (e.gap + 0.18)];
            add({ ...ITEMS.upper(L), flat: true, tall: true }, cu, e.n, { type: 'upper' });
          }
        }
        if (ok) break;
      }
      if (any) made++;
    }
  }

  const api = { place, ITEMS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.BrixineFurniture = api;
})(typeof window !== 'undefined' ? window : globalThis);
