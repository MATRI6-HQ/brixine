// Plan to home: one set of measurements draws the 2D plan AND builds the 3D model.
// Change a wall, room or piece of furniture below and both sides update together.
(() => {
  const host = document.querySelector('.scan-view');
  if (!host || !window.THREE) return;
  const T = THREE, canvas = host.querySelector('canvas');
  const compact = matchMedia('(max-width: 760px), (pointer: coarse)').matches;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const clamp = v => Math.max(0, Math.min(1, v));
  const ease = (a, b, v) => { const k = clamp((v - a) / (b - a)); return k * k * (3 - 2 * k); };

  /* ---------- The plan, in metres. x runs left to right, z runs back to front ---------- */
  const EXT = .26, INT = .15, CUT = 1.9;
  const PLOT = [-1, -.8, 24.4, 12.7];                // x, z, width, depth
  const ROOMS = [                                    // name, x, z, width, depth, floor
    ['Bedroom 1', 0, 0, 4.5, 4.1, 'wood'], ['Bath', 0, 4.1, 4.5, 2, 'mosaic'], ['Bedroom 2', 0, 6.1, 4.5, 3.9, 'wood'],
    ['Study', 4.5, 0, 3.5, 2.9, 'wood'], ['Gallery', 4.5, 2.9, 3.5, 4.4, 'stone'], ['Stair', 4.5, 7.3, 3.5, 2.7, 'stone'],
    ['Pooja', 8, 7.3, 1.9, 2.7, 'marble'], ['Kitchen', 8, 0, 4.6, 2.9, 'kota'], ['Courtyard', 8, 2.9, 4.6, 4.4, 'brick'],
    ['Foyer', 9.9, 7.3, 2.7, 2.7, 'stone'], ['Dining', 12.6, 0, 7.4, 4.6, 'marble'], ['Living', 12.6, 4.6, 7.4, 5.4, 'marble']
  ];
  // x1, z1, x2, z2, thickness, openings [from, to, d door | w window | s sliding glass | o open]
  const WALLS = [
    [0, 0, 20, 0, EXT, [[1.3, 3.1, 'w'], [5.4, 7.1, 'w'], [9.4, 11.2, 'w'], [14, 18.6, 'w']]],
    [0, 10, 20, 10, EXT, [[1.3, 3.2, 'w'], [5.6, 6.9, 'w'], [10.65, 11.85, 'd'], [14, 18.8, 'w']]],
    [0, 0, 0, 10, EXT, [[1.5, 2.7, 'w'], [4.8, 5.4, 'w'], [7.5, 8.8, 'w']]],
    [20, 0, 20, 10, EXT, [[1.2, 3.4, 'w'], [5.8, 8.8, 's']]],
    [0, 4.1, 4.5, 4.1, INT, []], [0, 6.1, 4.5, 6.1, INT, []],
    [4.5, 0, 4.5, 10, INT, [[3.1, 3.95, 'd'], [4.6, 5.35, 'd'], [6.25, 7.1, 'd']]],
    [4.5, 2.9, 12.6, 2.9, INT, [[6.95, 7.8, 'd'], [8.9, 10.6, 'w'], [11.3, 12.15, 'd']]],
    [8, 0, 8, 2.9, INT, []], [8, 7.3, 8, 10, INT, []],
    [4.5, 7.3, 9.9, 7.3, INT, [[4.95, 6.4, 'o']]],
    [9.9, 7.3, 9.9, 10, INT, [[8.1, 8.9, 'd']]],
    [12.6, 0, 12.6, 10, INT, [[.9, 2.2, 'o'], [3.3, 6.9, 's'], [7.9, 9.4, 'o']]],
    [12.6, 4.6, 20, 4.6, INT, [[14.3, 18.5, 'o']]]
  ];
  const COLUMNS = [[8, 4.35], [8, 5.85], [11.25, 7.3]];
  const FENCE = [[-1, -.8, 23.4, -.8], [-1, -.8, -1, 11.9], [23.4, -.8, 23.4, 11.9], [-1, 11.9, 10.2, 11.9], [12.3, 11.9, 23.4, 11.9]];
  // type, x, z (centre), then size and turn (quarter turns) where needed
  const ITEMS = [
    ['bed', 2.25, 1.35, 1.8, 2.05, 0], ['wardrobe', 1.15, 3.76, 1.8, .55], ['bed', 2.25, 8.75, 1.8, 2.05, 2], ['wardrobe', 1.4, 6.46, 2.2, .55],
    ['tub', 1.05, 5.1, .8, 1.7], ['wc', 2.35, 4.5], ['basin', 3.35, 5.8, 1.3, .48],
    ['desk', 6.25, .5, 2.2, .65], ['chair', 6.25, 1.15, 2], ['shelf', 4.75, 1.5, .34, 2.1],
    ['bench', 4.85, 5.75, .42, .7], ['stair', 6.35, 9.3, 2.9, 1.05],
    ['altar', 8.5, 9.4, .6, .8],
    ['counter', 10.3, .45, 4.3, .62], ['island', 10.1, 1.85, 2, .6],
    ['tree', 10.3, 5.1, 1.35, 3.5, 'clay'], ['seat', 10.3, 5.1, 2.1],
    ['rug', 16.3, 2.3, 4.6, 2.9], ['table', 16.3, 2.3, 3, 1.1],
    ['rug', 16.5, 7.4, 4.3, 3.2], ['sofa', 16.5, 8.95, 2.9, .95, 2], ['sofa', 14.3, 7.3, 1.9, .9, 1], ['coffee', 16.6, 7.4, 1.5, .8], ['armchair', 18.4, 6.9, 3], ['console', 16.5, 4.95, 2.6, .4],
    ['tree', 21.9, 2.1, 1.25, 4.1, 'leaf'], ['tree', 22.2, 9.9, .95, 3.1, 'leaf'], ['tree', 21.6, 6.1, .6, 1.9, 'leaf'],
    ['deck', 21, 7.3, 1.6, 3.2]
  ];
  const chairsFor = (x, z, w, d) => [-1, 0, 1].flatMap(i => [[x + i * w * .31, z - d / 2 - .28, 0], [x + i * w * .31, z + d / 2 + .28, 2]]);

  /* ---------- Room schedule ---------- */
  const list = document.querySelector('.scan-rooms'), rows = [];
  ROOMS.forEach(([name, x, , w], i) => {
    const r = ROOMS[i], li = document.createElement('li');
    li.innerHTML = `<span>${name}</span><span>${(w * r[4]).toFixed(1)}</span>`;
    list?.append(li); rows.push([li, x + w]);
  });

  /* ---------- 2D: everything is painted as masks so the theme can recolour it ---------- */
  const X0 = -2.4, Z0 = -1.8, W = 28, D = 16.2;
  const sheet = ppm => { const c = document.createElement('canvas'); c.width = W * ppm; c.height = D * ppm; const g = c.getContext('2d'); g.scale(ppm, ppm); g.translate(-X0, -Z0); return [c, g]; };
  const scallop = (g, x, z, r, n) => { g.beginPath(); for (let i = 0; i <= 96; i++) { const a = i / 96 * 6.2832, q = r * (.9 + .1 * Math.abs(Math.sin(a * n / 2))); g.lineTo(x + Math.cos(a) * q, z + Math.sin(a) * q); } g.closePath(); };
  const turned = (g, x, z, t, f) => { g.save(); g.translate(x, z); g.rotate(t * Math.PI / 2); f(); g.restore(); };

  function drawPlan(ppm, portrait) {
    const [c, g] = sheet(ppm), INK = '#f00', ACC = '#0f0';
    g.fillStyle = '#000'; g.fillRect(X0, Z0, W, D);
    g.strokeStyle = INK; g.fillStyle = INK; g.lineCap = 'butt';
    const pen = (w, a = 1) => { g.lineWidth = w; g.globalAlpha = a; };
    const seg = (a, b, x, z) => { g.beginPath(); g.moveTo(a, b); g.lineTo(x, z); g.stroke(); };
    const box = (x, z, w, d) => g.strokeRect(x - w / 2, z - d / 2, w, d);
    const text = (s, x, z, size, font = "500 100px 'Hanken Grotesk',sans-serif") => { g.save(); g.translate(x, z); if (portrait) g.rotate(-Math.PI / 2); g.scale(size / 100, size / 100); g.font = font; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(s, 0, 0); g.restore(); };
    const mono = "400 100px 'IBM Plex Mono',monospace";
    // plot line, path and paving joints
    pen(.03, .55); g.setLineDash([.35, .12, .06, .12]); g.strokeRect(...PLOT); g.setLineDash([]);
    pen(.018, .4); for (let z = 10.45; z < 11.5; z += .5) g.strokeRect(10.4, z, 1.7, .42);
    for (let x = 8.4; x < 12.5; x += .4) seg(x, 2.96, x, 7.3); for (let z = 3.3; z < 7.3; z += .4) seg(8, z, 12.54, z);
    // furniture
    for (const [type, x, z, a, b, t = 0] of ITEMS) {
      pen(.024, .75);
      if (type === 'bed') turned(g, x, z, t, () => { g.strokeRect(-a / 2, -b / 2, a, b); for (const s of [-1, 1]) g.strokeRect(s * a * .24 - .34, -b / 2 + .12, .68, .4); g.beginPath(); g.moveTo(-a / 2, -b * .12); g.lineTo(a / 2, -b * .12); g.stroke(); });
      else if (type === 'sofa') turned(g, x, z, t, () => { g.strokeRect(-a / 2, -b / 2, a, b); g.strokeRect(-a / 2 + .2, -b / 2 + .24, a - .4, b - .24); g.beginPath(); g.moveTo(0, -b / 2 + .24); g.lineTo(0, b / 2); g.stroke(); });
      else if (type === 'armchair') turned(g, x, z, a, () => { g.strokeRect(-.42, -.42, .84, .84); g.strokeRect(-.26, -.22, .52, .64); });
      else if (type === 'chair') turned(g, x, z, a, () => g.strokeRect(-.23, -.23, .46, .46));
      else if (type === 'table') { box(x, z, a, b); for (const [cx, cz] of chairsFor(x, z, a, b)) box(cx, cz, .44, .42); }
      else if (type === 'stair') { box(x, z, a, b); for (let i = 1; i < 11; i++) seg(x - a / 2 + i * a / 11, z - b / 2, x - a / 2 + i * a / 11, z + b / 2); g.strokeStyle = ACC; pen(.03); seg(x + a / 2 - .15, z, x - a / 2 + .2, z); seg(x - a / 2 + .2, z, x - a / 2 + .42, z - .13); seg(x - a / 2 + .2, z, x - a / 2 + .42, z + .13); g.strokeStyle = INK; }
      else if (type === 'tree') { pen(.024, .6); scallop(g, x, z, a, 14); g.stroke(); pen(.014, .4); for (let i = 0; i < 14; i++) { const q = i / 14 * 6.2832; seg(x + Math.cos(q) * .12, z + Math.sin(q) * .12, x + Math.cos(q) * a * .8, z + Math.sin(q) * a * .8); } }
      else if (type === 'rug') { pen(.014, .4); box(x, z, a, b); box(x, z, a - .2, b - .2); }
      else if (type === 'wc') { box(x, z - .2, .42, .2); g.beginPath(); g.ellipse(x, z + .16, .19, .27, 0, 0, 7); g.stroke(); }
      else if (type === 'tub') { box(x, z, a, b); g.beginPath(); g.roundRect(x - a / 2 + .09, z - b / 2 + .09, a - .18, b - .18, .25); g.stroke(); }
      else if (type === 'basin') { box(x, z, a, b); g.beginPath(); g.ellipse(x, z, .25, .16, 0, 0, 7); g.stroke(); }
      else if (type === 'counter') { box(x, z, a, b); box(x - .9, z, .62, .4); for (const [p, q] of [[.8, -.13], [1.15, -.13], [.8, .14], [1.15, .14]]) { g.beginPath(); g.arc(x + p, z + q, .1, 0, 7); g.stroke(); } }
      else if (type === 'seat') { pen(.02, .6); g.beginPath(); g.arc(x, z, a / 2, 0, 7); g.stroke(); }
      else if (type === 'deck') { pen(.014, .5); box(x, z, a, b); for (let i = 1; i < 12; i++) seg(x - a / 2, z - b / 2 + i * b / 12, x + a / 2, z - b / 2 + i * b / 12); }
      else { box(x, z, a, b); if (type === 'wardrobe') { pen(.014, .6); seg(x - a / 2, z, x + a / 2, z); } }
    }
    // walls (solid), then openings
    for (const p of pieces()) if (p.full) { pen(1); g.fillRect(p.x - p.w / 2, p.z - p.d / 2, p.w, p.d); }
    for (const [x, z] of COLUMNS) { pen(1); g.fillRect(x - .13, z - .13, .26, .26); }
    for (const [x1, z1, x2, z2, t, ops] of WALLS) for (const [a, b, k] of ops) {
      const h = z1 === z2, rect = (u, v, o, s) => h ? g.strokeRect(u, z1 + o, v - u, s) : g.strokeRect(x1 + o, u, s, v - u);
      if (k === 'w' || k === 's') { pen(.022); rect(a, b, -t / 2, t); rect(a, b, -.02, .04); if (k === 's') { pen(.05); h ? seg(a, z1 + .04, (a + b) / 2, z1 + .04) : seg(x1 + .04, a, x1 + .04, (a + b) / 2); } }
      if (k === 'd') {
        g.strokeStyle = ACC; const L = b - a, out = -1; pen(.045);
        if (h) { seg(a, z1, a, z1 + out * L); pen(.018); g.beginPath(); g.arc(a, z1, L, -Math.PI / 2, 0); g.stroke(); }
        else { seg(x1, a, x1 + out * L, a); pen(.018); g.beginPath(); g.arc(x1, a, L, Math.PI / 2, Math.PI); g.stroke(); }
        g.strokeStyle = INK;
      }
    }
    // dimension strings with grid bubbles
    const tick = (x, z) => seg(x - .12, z + .12, x + .12, z - .12), gx = [0, 4.5, 8, 12.6, 20], gz = [0, 4.6, 10], dz = 12.75, dx = 24.2;
    pen(.018, .7); seg(-.3, dz, 20.3, dz); seg(dx, -.3, dx, 10.3);
    gx.forEach((x, i) => { pen(.014, .5); seg(x, 12.1, x, 13.35); pen(.03); tick(x, dz); pen(.02, .8); g.beginPath(); g.arc(x, 13.68, .33, 0, 7); g.stroke(); pen(1); text('ABCDE'[i], x, 13.7, .34); if (i) text((x - gx[i - 1]).toFixed(2), (x + gx[i - 1]) / 2, dz + (portrait ? .85 : -.27), portrait ? .5 : .34, mono); });
    gz.forEach((z, i) => { pen(.014, .5); seg(23.6, z, 24.45, z); pen(.03); tick(dx, z); pen(1); if (i) text((z - gz[i - 1]).toFixed(2), dx + (portrait ? .42 : .62), (z + gz[i - 1]) / 2, portrait ? .5 : .34, mono); });
    // room names, each on a cleared patch so lines never cross the letters
    for (const [name, x, z, w, d] of ROOMS) {
      const at = (portrait ? { 'Bedroom 1': [.75, 2], 'Bedroom 2': [.75, 8.2], Bath: [1.82, 5.1], Study: [7.68, 1.4], Gallery: [6.4, 5], Stair: [7.3, 8], Pooja: [8.5, 8.2], Kitchen: [8.5, 1.85], Courtyard: [8.5, 5.1], Foyer: [11.4, 8.15], Dining: [19.35, 2.3], Living: [19.35, 7.2] }
        : { 'Bedroom 1': [2.25, 2.95], 'Bedroom 2': [2.4, 7.25], Bath: [2.95, 5.2], Study: [6.1, 2.05], Gallery: [6.4, 4.95], Stair: [7.1, 8.05], Pooja: [8.9, 7.75], Kitchen: [9.5, 2.5], Courtyard: [10.3, 6.75], Foyer: [11.35, 8.6], Dining: [18.95, 4.15], Living: [18.95, 5.3] })[name] || [x + w / 2, z + d / 2];
      const s = portrait ? .56 : w < 2 || name === 'Stair' ? .32 : .4, half = name.length * s * .29;
      if (name === 'Courtyard') { pen(1); g.fillStyle = '#000'; portrait ? g.fillRect(at[0] - .3, at[1] - half, .6, half * 2) : g.fillRect(at[0] - half, at[1] - .3, half * 2, .6); g.fillStyle = INK; }
      pen(1); text(name, at[0], at[1], s);
    }
    return c;
  }

  // Finished floors: staggered boards, honed stone and baked contact occlusion.
  function drawFloors(ppm) {
    const [c, g] = sheet(ppm); let seed = 7; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    const tiles = (x, z, w, d, tw, td, base, vary, joint, shift = 0) => {
      g.save(); g.beginPath(); g.rect(x, z, w, d); g.clip(); g.fillStyle = joint; g.fillRect(x, z, w, d);
      for (let j = 0, v = z; v < z + d; v += td, j++) for (let u = x - (shift ? (j * shift) % tw : 0); u < x + w; u += tw) { const k = (rnd() - .5) * vary; g.fillStyle = `hsl(${base[0]} ${base[1]}% ${base[2] + k}%)`; const gap = shift && td < .2 ? .003 : .006;
        g.fillRect(u + gap, v + gap, tw - gap * 2, td - gap * 2);
        if (td === .16) {
          // Long, irregular fibres run with the grain of each oak plank.
          for (let n = 0; n < (compact ? 6 : 14); n++) {
            g.fillStyle = rnd() < .5 ? '#482d1c20' : '#ffebbf26';
            g.fillRect(u + rnd() * .5, v + rnd() * td, .25 + rnd() * .74, .007);
          }
        }
      }
      g.restore();
    };
    g.fillStyle = '#73765c'; g.fillRect(...PLOT);
    for (let i = 0; i < 9000; i++) { g.fillStyle = rnd() < .5 ? '#687159' : '#898b6c'; g.fillRect(PLOT[0] + rnd() * (PLOT[2] - .05), PLOT[1] + rnd() * (PLOT[3] - .05), .05, .05); }
    tiles(-.35, 10, 20.7, .45, .6, .45, [36, 24, 72], 5, '#a3947b'); for (let z = 10.45; z < 11.9; z += .5) tiles(10.4, z, 1.7, .42, 1.7, .42, [34, 30, 74], 6, '#a3947b');
    for (const [, x, z, w, d, f] of ROOMS) {
      if (f === 'wood') tiles(x, z, w, d, 1.5, .16, [29, 32, 53], 9, '#7d5b3a', .55);
      if (f === 'mosaic') tiles(x, z, w, d, .2, .2, [165, 12, 62], 9, '#dfe0d8');
      if (f === 'stone') tiles(x, z, w, d, .6, .6, [36, 17, 69], 6, '#b29f80', .3);
      if (f === 'kota') tiles(x, z, w, d, .6, .6, [150, 9, 52], 7, '#75807a');
      if (f === 'marble') tiles(x, z, w, d, .9, .9, [39, 17, 79], 3, '#cfc5b0');
      if (f === 'brick') tiles(x, z, w, d, .23, .115, [22, 27, 48], 12, '#836856', .115);
    }
    g.save(); g.beginPath(); g.rect(...PLOT); g.clip(); g.shadowColor = 'rgba(50,32,18,.6)'; g.shadowBlur = ppm * .5; g.fillStyle = '#6d5a48';
    for (const p of pieces()) if (p.full) g.fillRect(p.x - p.w / 2, p.z - p.d / 2, p.w, p.d);
    // A tight pass at skirting level, then broad diffuse shade under furnishings.
    g.shadowBlur = ppm * .13;
    for (const p of pieces()) if (!p.glass) g.fillRect(p.x - p.w / 2, p.z - p.d / 2, p.w, p.d);
    g.shadowBlur = ppm * .28; g.shadowColor = 'rgba(50,32,18,.5)';
    for (const [type, x, z, a, b, t = 0] of ITEMS) if (['bed', 'sofa', 'wardrobe', 'counter', 'island', 'console', 'desk', 'shelf', 'tub'].includes(type)) { const q = t % 2; g.fillRect(x - (q ? b : a) / 2 + .04, z - (q ? a : b) / 2 + .04, (q ? b : a) - .08, (q ? a : b) - .08); }
    g.restore();
    return c;
  }

  // Cut each wall into solid piers, window sills and glass.
  function pieces() {
    const out = [];
    for (const [x1, z1, x2, z2, t, ops] of WALLS) {
      const h = z1 === z2, s = h ? x1 : z1, e = h ? x2 : z2; let at = s - t / 2;
      const put = (a, b, o) => b - a > .01 && out.push({ ...(h ? { x: (a + b) / 2, z: z1, w: b - a, d: o.glass ? .03 : t } : { x: x1, z: (a + b) / 2, w: o.glass ? .03 : t, d: b - a }), ...o });
      for (const [a, b, k] of ops) { put(at, a, { full: 1, y: 0, h: CUT }); if (k === 'w') { put(a, b, { y: 0, h: .75 }); put(a, b, { glass: 1, y: .75, h: CUT - .78 }); } if (k === 's') put(a, b, { glass: 1, y: .04, h: CUT - .07 }); at = b; }
      put(at, e + t / 2, { full: 1, y: 0, h: CUT });
    }
    return out;
  }

  /* ---------- 3D: merged into two meshes so it stays light ---------- */
  function batch() {
    const pos = [], nor = [], col = [], cue = [], c = new T.Color(), m = new T.Matrix4(), q = new T.Quaternion(), up = new T.Vector3(0, 1, 0);
    return {
      add(geo, x, y, z, color, { turn = 0, lag = 0, wall = 0, ax = null } = {}) {
        const g = geo.index ? geo.toNonIndexed() : geo.clone();
        g.applyMatrix4(m.compose(new T.Vector3(x, y, z), q.setFromAxisAngle(up, turn), new T.Vector3(1, 1, 1)));
        const p = g.attributes.position, n = g.attributes.normal; c.set(color);
        for (let i = 0; i < p.count; i++) { pos.push(p.getX(i), p.getY(i), p.getZ(i)); nor.push(n.getX(i), n.getY(i), n.getZ(i)); col.push(c.r, c.g, c.b); cue.push((wall ? p.getX(i) : ax ?? x) + lag, wall); }
        g.dispose();
      },
      mesh(mat) { const g = new T.BufferGeometry(), A = (n, a, s) => g.setAttribute(n, new T.Float32BufferAttribute(a, s)); A('position', pos, 3); A('normal', nor, 3); A('color', col, 3); A('cue', cue, 2); const o = new T.Mesh(g, mat); o.frustumCulled = false; return o; }
    };
  }
  const soft = (w, h, d, r = .05) => { // box with softened edges
    const b = Math.min(r, h * .45, w * .3, d * .3), s = new T.Shape(), a = w / 2 - b, e = d / 2 - b, k = Math.min(r, a, e);
    s.moveTo(-a + k, -e); s.lineTo(a - k, -e); s.quadraticCurveTo(a, -e, a, -e + k); s.lineTo(a, e - k); s.quadraticCurveTo(a, e, a - k, e); s.lineTo(-a + k, e); s.quadraticCurveTo(-a, e, -a, e - k); s.lineTo(-a, -e + k); s.quadraticCurveTo(-a, -e, -a + k, -e);
    const g = new T.ExtrudeGeometry(s, { depth: h - b * 2, bevelEnabled: true, bevelThickness: b, bevelSize: b, bevelSegments: compact ? 1 : 2, curveSegments: compact ? 1 : 3 });
    g.rotateX(-Math.PI / 2); g.translate(0, b, 0); return g;
  };
  function plant(add, radius, height, seed) {
    const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    const bark = '#574635', up = new T.Vector3(0, 1, 0);
    add(new T.CylinderGeometry(.04, .086, height * .65, 7), 0, height * .325, 0, bark);
    const palette = ['#344633', '#506242', '#69774b', '#82905b', '#939966'];
    for (let i = 0; i < (compact ? 8 : 14); i++) {
      const angle = i * 2.4 + random(), reach = radius * (.32 + random() * .43);
      const branch = new T.Vector3(Math.cos(angle) * reach, height * (.14 + random() * .21), Math.sin(angle) * reach);
      const y = height * (.33 + i * .014);
      const stem = new T.CylinderGeometry(.012, .039, branch.length(), 5);
      stem.applyQuaternion(new T.Quaternion().setFromUnitVectors(up, branch.clone().normalize()));
      add(stem, branch.x / 2, y + branch.y / 2, branch.z / 2, bark);
      for (let j = 0; j < (compact ? 4 : 10); j++) {
        const size = radius * (.14 + random() * .17);
        const foliage = new T.IcosahedronGeometry(size);
        foliage.scale(1.1, .54 + random() * .5, .88);
        foliage.rotateY(angle + j);
        const dy = random() * .32;
        add(foliage, branch.x + (random() - .5) * radius * .5, y + branch.y + dy,
          branch.z + (random() - .5) * radius * .5, palette[Math.floor(random() * 3 + dy * 6)]);
      }
    }
  }

  function build(solid, glass) {
    const C = { plaster: '#eae4d9', teak: '#785138', pale: '#ad8661', linen: '#ece3d4',
      clay: '#986344', sage: '#777c6b', stone: '#cbbba4', ink: '#303739', brass: '#ae8851' };
    for (const p of pieces()) {
      const g = new T.BoxGeometry(p.w, p.h, p.d, Math.max(1, Math.ceil(p.w / .25)), 1, 1);
      (p.glass ? glass : solid).add(g, p.x, p.y + p.h / 2, p.z, p.glass ? '#a9c6c8' : C.plaster, { wall: p.full ? 1 : .5 });
      if (p.glass) {
        const alongX = p.w > p.d, span = Math.max(p.w, p.d), count = Math.ceil(span / 1.2);
        for (let i = 0; i <= count; i++) {
          const offset = span * (i / count - .5);
          solid.add(new T.BoxGeometry(.055, p.h, .055), p.x + (alongX ? offset : 0),
            p.y + p.h / 2, p.z + (alongX ? 0 : offset), C.ink, { wall: .5 });
        }
        for (const y of [p.y, p.y + p.h]) {
          solid.add(new T.BoxGeometry(alongX ? span : .055, .045, alongX ? .055 : span, count * 4),
            p.x, y, p.z, C.ink, { wall: .5 });
        }
      }
      if (p.y === 0 && !p.full) solid.add(new T.BoxGeometry(p.w, .05, p.d + .08, Math.max(1, Math.ceil(p.w / .25)), 1, 1), p.x, p.h + .02, p.z, C.stone, { wall: .5 });
    }
    for (const [x, z] of COLUMNS) { solid.add(new T.BoxGeometry(.36, .14, .36), x, .07, z, C.stone, {}); solid.add(new T.CylinderGeometry(.11, .14, CUT - .14, 20), x, CUT / 2 + .07, z, C.stone, {}); }
    for (const [x1, z1, x2, z2] of FENCE) { const w = Math.max(.14, x2 - x1), d = Math.max(.14, z2 - z1); solid.add(new T.BoxGeometry(w, .5, d, Math.ceil(w / .25), 1, 1), (x1 + x2) / 2, .25, (z1 + z2) / 2, C.plaster, { wall: .5 }); solid.add(new T.BoxGeometry(w + .06, .06, d + .06, Math.ceil(w / .25), 1, 1), (x1 + x2) / 2, .53, (z1 + z2) / 2, C.stone, { wall: .5 }); }
    const item = (x, z, turn, lag = .7) => (g, dx, y, dz, color) => { const a = -turn * Math.PI / 2, s = Math.sin(a), k = Math.cos(a); solid.add(g, x + dx * k + dz * s, y, z - dx * s + dz * k, color, { turn: a, lag, ax: x }); };
    const chair = (x, z, t) => { const p = item(x, z, t); p(soft(.44, .06, .42, .03), 0, .42, 0, C.pale); p(soft(.42, .42, .05, .02), 0, .46, -.19, C.teak); for (const a of [-.18, .18]) for (const b of [-.17, .17]) p(new T.BoxGeometry(.035, .43, .035), a, .215, b, C.teak); };
    for (const [type, x, z, a, b, t = 0] of ITEMS) {
      const p = item(x, z, type === 'armchair' || type === 'chair' ? a : typeof t === 'number' ? t : 0);
      if (type === 'bed') { p(soft(a + .12, .26, b + .06), 0, .04, 0, C.teak); p(soft(a, .24, b - .06, .09), 0, .28, .03, C.linen); p(soft(a + .03, .07, b * .56, .035), 0, .48, b * .2, z < 5 ? C.sage : C.clay); p(soft(a + .3, .95, .09, .03), 0, 0, -b / 2 - .03, C.teak); for (const s of [-1, 1]) { p(soft(.68, .16, .42, .08), s * a * .24, .49, -b / 2 + .34, '#fbf6ec'); p(soft(.42, .42, .38, .02), s * (a / 2 + .32), 0, -b / 2 + .22, C.pale); p(new T.CylinderGeometry(.09, .13, .2, 16), s * (a / 2 + .32), .56, -b / 2 + .22, C.linen); } }
      else if (type === 'sofa') {
        const n = Math.round(a / .9), w = (a - .32) / n;
        p(soft(a - .12, .24, b - .12, .025), 0, .06, 0, C.teak);
        p(soft(a, .62, .16, .04), 0, .17, -b / 2 + .08, '#a99885');
        for (const side of [-1, 1]) p(soft(.16, .46, b, .04), side * (a / 2 - .08), .14, 0, '#b9a995');
        for (let i = 0; i < n; i++) {
          const dx = -a / 2 + .16 + w * (i + .5);
          p(soft(w - .018, .16, b - .22, .038), dx, .3, .11, '#d9ccba');
          p(soft(w - .018, .43, .19, .045), dx, .41, -.24, C.linen);
        }
      }
      else if (type === 'armchair') { p(soft(.84, .3, .82, .07), 0, .12, 0, C.clay); p(soft(.84, .46, .2, .08), 0, .34, -.32, C.clay); for (const s of [-1, 1]) p(soft(.16, .24, .8, .06), s * .34, .36, 0, C.clay); p(soft(.5, .12, .58, .05), 0, .4, .08, '#ae8264'); }
      else if (type === 'chair') chair(x, z, a);
      else if (type === 'table') { p(soft(a, .06, b, .03), 0, .7, 0, C.teak); for (const s of [-1, 1]) p(soft(.1, .7, b * .7, .02), s * a * .34, 0, 0, C.teak); for (const r of chairsFor(x, z, a, b)) chair(...r); p(new T.CylinderGeometry(.2, .11, .12, 24), 0, .82, 0, C.clay); }
      else if (type === 'coffee') { p(soft(a, .07, b, .03), 0, .32, 0, C.stone); p(soft(a * .7, .3, b * .6, .02), 0, .02, 0, C.teak); p(soft(.34, .04, .24, .01), .3, .39, .05, C.clay); }
      else if (type === 'rug') p(soft(a, .025, b, .01), 0, .004, 0, z > 5 ? '#c9b597' : '#d3c3a6');
      else if (type === 'wardrobe') { const n = Math.round(a / .6); for (let i = 0; i < n; i++) p(soft(a / n - .015, CUT - .12, b, .012), -a / 2 + a / n * (i + .5), 0, 0, C.pale); }
      else if (type === 'shelf') { p(soft(a, 1.7, b, .01), 0, 0, 0, C.pale); for (let i = 0; i < 12; i++) p(soft(.1, .2 + (i * 7 % 5) * .02, .1, .01), .02, 1.7, -b / 2 + .2 + i * .14, [C.clay, C.linen, C.sage, C.ink][i % 4]); }
      else if (type === 'counter') { p(soft(a, .84, b, .01), 0, 0, 0, C.sage); p(soft(a + .02, .05, b + .04, .01), 0, .84, 0, C.linen); p(soft(.62, .02, .4, .008), -.9, .888, 0, C.ink); p(soft(.62, .015, .46, .006), .98, .888, 0, C.ink); for (const [u, v] of [[.84, -.1], [1.12, -.1], [.84, .12], [1.12, .12]]) p(new T.CylinderGeometry(.08, .08, .02, 20), u, .91, v, '#6a747b'); }
      else if (type === 'island') { p(soft(a - .14, .84, b - .1, .01), 0, 0, 0, C.teak); p(soft(a, .05, b, .01), 0, .84, 0, C.linen); p(new T.CylinderGeometry(.17, .09, .1, 24), .5, .94, 0, C.brass); }
      else if (type === 'desk') { p(soft(a, .05, b, .015), 0, .7, 0, C.teak); for (const s of [-1, 1]) p(soft(.04, .7, b - .08, .01), s * (a / 2 - .06), 0, 0, C.teak); p(soft(.5, .32, .03, .01), 0, .78, -.14, C.ink); }
      else if (type === 'console') { p(soft(a, .42, b, .015), 0, .06, 0, C.teak); p(soft(1.5, .8, .04, .01), 0, .6, -.12, C.ink); }
      else if (type === 'bench') p(soft(a, .42, b, .03), 0, 0, 0, C.teak);
      else if (type === 'tub') { p(soft(a, .52, b, .12), 0, 0, 0, '#fbf6ec'); p(soft(a - .2, .02, b - .2, .008), 0, .515, 0, '#9fbcbd'); }
      else if (type === 'wc') { p(soft(.42, .74, .2, .04), 0, 0, -.2, '#fbf6ec'); const g = new T.CylinderGeometry(.19, .15, .4, 24); g.scale(1, 1, 1.4); p(g, 0, .2, .14, '#fbf6ec'); }
      else if (type === 'basin') { p(soft(a, .74, b, .01), 0, 0, 0, C.teak); p(soft(a + .02, .04, b + .02, .01), 0, .74, 0, C.linen); p(new T.CylinderGeometry(.21, .15, .12, 24), 0, .84, 0, '#fbf6ec'); }
      else if (type === 'stair') for (let i = 0; i < 11; i++) p(new T.BoxGeometry(a / 11, .172 * (i + 1), b), a / 2 - a / 11 * (i + .5), .086 * (i + 1), 0, i % 2 ? C.stone : '#e0d1b4');
      else if (type === 'altar') { p(soft(a, .5, b, .02), 0, 0, 0, C.stone); p(soft(a * .7, .3, b * .65, .02), -.04, .5, 0, C.linen); p(new T.ConeGeometry(.2, .5, 4), -.04, 1.05, 0, C.brass); }
      else if (type === 'seat') { p(new T.CylinderGeometry(a / 2, a / 2, .38, 48), 0, .19, 0, C.stone); p(new T.CylinderGeometry(a / 2 - .24, a / 2 - .24, .02, 40), 0, .4, 0, '#7a5a42'); }
      else if (type === 'deck') for (let i = 0; i < 14; i++) p(new T.BoxGeometry(a, .1, b / 14 - .02), 0, .05, -b / 2 + b / 14 * (i + .5), C.pale);
      else if (type === 'tree') plant(item(x, z, 0, 1.4), a, b, Math.round(x * 100 + z * 10));
    }
  }

  /* ---------- Shared scan uniforms and shader patches ---------- */
  const U = { sweep: { value: -3 }, ink: { value: new T.Color() }, acc: { value: new T.Color() }, plan: { value: null } };
  const GROW = `attribute vec2 cue; uniform float sweep; varying float vG; varying float vWall; varying float vUp; varying float vH; varying vec3 vSurface;
    float rise(float x){ float u=clamp((sweep-x)/2.4,0.,1.); float b=u-1.; return 1.+2.3*b*b*b+1.3*b*b; }
`;
  const MOVE = `#include <begin_vertex>
    vG=clamp((sweep-cue.x)/2.4,0.,1.); vWall=cue.y; vUp=normal.y; vH=position.y; vSurface=position; transformed.y*=max(.002,rise(cue.x));`;
  const patch = (mat, body) => { mat.onBeforeCompile = s => { Object.assign(s.uniforms, U); s.vertexShader = GROW + s.vertexShader.replace('#include <begin_vertex>', MOVE); s.fragmentShader = 'uniform vec3 ink; varying float vG; varying float vWall; varying float vUp; varying float vH; varying vec3 vSurface;\n' + s.fragmentShader.replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\n if(vG<.01)discard;').replace('#include <opaque_fragment>', body + '\n#include <opaque_fragment>'); }; mat.customProgramCacheKey = () => 'brx' + body.length; return mat; };

  let renderer, scene, cam, sun, sky, floor, portrait = null, progress = reduced ? .42 : 0, queued = false, ready = false, seen = -1;
  function init() {
    try { renderer = new T.WebGLRenderer({ canvas, alpha: true, antialias: true }); } catch (e) { return fallback(); }
    const gl = renderer.getContext(); if (!gl) return fallback();
    renderer.outputColorSpace = T.SRGBColorSpace;
    renderer.toneMapping = T.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.04;
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = T.PCFSoftShadowMap; renderer.shadowMap.autoUpdate = false;
    scene = new T.Scene(); cam = new T.PerspectiveCamera(20, 1, 5, 260);
    sun = new T.DirectionalLight('#fff0d8', 2.5); sun.castShadow = true; sun.target.position.set(11, 0, 5.5);
    Object.assign(sun.shadow.camera, { left: -15, right: 15, top: 12, bottom: -12, near: 1, far: 70 });
    const size = compact ? 768 : 2048; sun.shadow.mapSize.set(size, size); sun.shadow.normalBias = .03; sun.shadow.bias = -.0004; sun.shadow.radius = 3;
    sky = new T.HemisphereLight('#e4f0ff', '#d7a282', 1.65); scene.add(sun, sun.target, sky);

    const solid = batch(), glass = batch(); build(solid, glass);
    const house = solid.mesh(patch(new T.MeshStandardMaterial({ vertexColors: true, roughness: .82 }), `
      float grain=fract(sin(dot(floor(vSurface*58.),vec3(12.98,78.23,26.34)))*43758.5);
      outgoingLight*=mix(.64,1.,smoothstep(0.,.48,vH))*(.964+.072*grain);
      if(vWall>.9&&vUp>.5)outgoingLight*=.79;`));
    house.castShadow = house.receiveShadow = true;
    house.customDepthMaterial = new T.MeshDepthMaterial({ depthPacking: T.RGBADepthPacking });
    house.customDepthMaterial.onBeforeCompile = s => { Object.assign(s.uniforms, U); s.vertexShader = GROW + s.vertexShader.replace('#include <begin_vertex>', MOVE); };
    const panes = glass.mesh(patch(new T.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: .42, depthWrite: false }), ''));
    panes.renderOrder = 2;

    const geo = new T.PlaneGeometry(W, D); geo.rotateX(-Math.PI / 2); geo.translate(X0 + W / 2, 0, Z0 + D / 2);
    const mat = new T.MeshStandardMaterial({ transparent: true, roughness: .74 });
    mat.onBeforeCompile = s => {
      Object.assign(s.uniforms, U);
      s.vertexShader = 'varying vec2 vP;\n' + s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vP=position.xz;');
      s.fragmentShader = 'varying vec2 vP; uniform float sweep; uniform vec3 ink,acc; uniform sampler2D plan;\n' + s.fragmentShader.replace('#include <opaque_fragment>', `
        vec4 m=texture2D(plan,vMapUv); float done=smoothstep(0.,.5,sweep-vP.x), fin=diffuseColor.a*done;
        float line=max(m.r,m.g); vec3 pc=mix(ink,acc,step(m.r,m.g));
        float beam=(1.-smoothstep(.02,.05,abs(vP.x-sweep)))*step(-1.6,vP.y)*step(vP.y,12.9)*(1.-smoothstep(23.6,24.6,sweep));
        float wash=(1.-smoothstep(0.,1.6,sweep-vP.x))*step(vP.x,sweep)*fin;
        vec3 lit=mix(outgoingLight,acc,wash*.22);
        float lp=line*(1.-fin); float al=fin+lp*(1.-fin);
        outgoingLight=al>.001?(lit*fin+pc*lp*(1.-fin))/al:pc;
        outgoingLight=mix(outgoingLight,acc,beam); diffuseColor.a=max(al,beam);
#include <opaque_fragment>`);
    };
    floor = new T.Mesh(geo, mat); floor.receiveShadow = true; floor.renderOrder = -1;
    scene.add(floor, house, panes);
    ready = true; theme(); resize();
    new ResizeObserver(resize).observe(host);
    window.screen.orientation?.addEventListener('change', () => requestAnimationFrame(resize));
    addEventListener('brixine:theme', theme);
    canvas.addEventListener('webglcontextlost', e => e.preventDefault());
    canvas.addEventListener('webglcontextrestored', () => { seen = -1; ask(); });
  }
  function textures() {
    const max = renderer.capabilities.maxTextureSize, ppm = Math.min(compact ? 70 : 116, max / W | 0), an = Math.min(compact ? 2 : 8, renderer.capabilities.getMaxAnisotropy());
    U.plan.value?.dispose();
    const a = U.plan.value = new T.CanvasTexture(drawPlan(ppm, portrait)); a.anisotropy = an;
    if (!floor.material.map) { const b = new T.CanvasTexture(drawFloors(ppm)); b.colorSpace = T.SRGBColorSpace; b.anisotropy = an; floor.material.map = b; floor.material.needsUpdate = true; }
  }
  function theme() {
    const css = getComputedStyle(document.documentElement), light = document.documentElement.dataset.theme === 'light';
    U.ink.value.set(light ? '#1c2936' : css.getPropertyValue('--cyan').trim() || '#91d8e5'); U.acc.value.set(light ? '#a03617' : '#e2683f');
    if (ready) ask();
  }
  function resize() {
    const w = host.clientWidth, h = host.clientHeight; if (!w || !h) return;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); renderer.setSize(w, h, false);
    cam.aspect = w / h; cam.updateProjectionMatrix();
    const p = w / h < 1.05; if (p !== portrait) { portrait = p; textures(); }
    ask();
  }
  const BOX = []; for (const x of [-1, 24.9]) for (const z of [-.8, 14]) for (const y of [0, 2.2]) BOX.push(new T.Vector3(x, y, z));
  const R = new T.Vector3(), V = new T.Vector3(), F = new T.Vector3(), v = new T.Vector3(), mid = new T.Vector3(11.95, .6, 6.3);
  function frame() {
    queued = false; if (!ready) return;
    const p = progress, sweep = -2.2 + 30.2 * clamp((p - .05) / .73), tip = ease(.1, .86, p), late = ease(.74, 1, p);
    U.sweep.value = sweep;
    const pitch = 1.5695 - tip * .72, yaw = (portrait ? Math.PI / 2 : 0) - tip * .24 + late * .1;
    F.set(-Math.cos(pitch) * Math.sin(yaw), -Math.sin(pitch), -Math.cos(pitch) * Math.cos(yaw));
    R.set(Math.cos(yaw), 0, -Math.sin(yaw)); V.crossVectors(R, F);
    // Find the distance and shift that keep the whole sheet inside the view at any shape of screen.
    const tv = Math.tan(cam.fov * Math.PI / 360) * .97, th = tv * cam.aspect; let d = 60, sx = 0, sy = 0;
    for (let k = 0; k < 6; k++) { let l = 9, r = -9, b = 9, t = -9; for (const c of BOX) { v.copy(c).sub(mid); const z = d + v.dot(F), x = (v.dot(R) - sx) / z / th, y = (v.dot(V) - sy) / z / tv; l = Math.min(l, x); r = Math.max(r, x); b = Math.min(b, y); t = Math.max(t, y); } sx += (l + r) / 2 * th * d; sy += (b + t) / 2 * tv * d; d *= Math.max(r - l, t - b) / 2; }
    cam.position.copy(mid).addScaledVector(R, sx).addScaledVector(V, sy).addScaledVector(F, -d);
    cam.up.copy(V); v.copy(cam.position).add(F); cam.lookAt(v);
    // After the scan finishes, the sun drops towards evening.
    const az = 2.35 - late * .22, el = .98 - late * .3;
    sun.position.set(11 + 34 * Math.cos(el) * Math.cos(az), 34 * Math.sin(el), 5.5 + 34 * Math.cos(el) * Math.sin(az) * .8);
    sun.color.set('#fff1dc').lerp(new T.Color('#ffe0b8'), late); sun.intensity = 2.45; sky.intensity = 1.55 - late * .24;
    if (seen !== p) { renderer.shadowMap.needsUpdate = true; seen = p; }
    renderer.render(scene, cam);
  }
  const ask = () => { if (!queued) { queued = true; requestAnimationFrame(frame); } };
  function labels() {
    const sweep = -2.2 + 30.2 * clamp((progress - .05) / .73);
    for (const [li, edge] of rows) li.classList.toggle('on', sweep > edge + .6);
    host.closest('.scan').style.setProperty('--s', clamp((progress - .05) / .73).toFixed(4));
  }
  function fallback() { // no WebGL: show the drawing on its own
    const c = drawPlan(90, false), g = c.getContext('2d'), d = g.getImageData(0, 0, c.width, c.height), L = document.documentElement.dataset.theme === 'light';
    for (let i = 0; i < d.data.length; i += 4) { const a = Math.max(d.data[i], d.data[i + 1]), k = d.data[i + 1] > d.data[i] ? [192, 83, 46] : L ? [28, 41, 54] : [145, 216, 229]; d.data.set([...k, a], i); }
    g.putImageData(d, 0, 0); c.className = 'scan-flat'; c.setAttribute('role', 'img'); c.setAttribute('aria-label', canvas.getAttribute('aria-label')); canvas.replaceWith(c);
  }

  window.PlanScan = { set(p) { progress = clamp(p); labels(); if (ready) ask(); } };
  labels();
  const boot = async () => { try { await Promise.all([document.fonts.load("500 20px 'Hanken Grotesk'"), document.fonts.load("400 20px 'IBM Plex Mono'")]); } catch {} init(); };
  boot();
})();
