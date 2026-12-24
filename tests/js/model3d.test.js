// Step 04: the 3D model is built from the plan in code. Run: node --test tests/js
const test = require('node:test');
const assert = require('node:assert/strict');
globalThis.BrixineModel = require('../../js/model3d/build.js');
globalThis.BrixineFurniture = require('../../js/model3d/furniture.js');
const M = globalThis.BrixineModel;
const PLANS = { '2bhk': require('./fixtures/plan-2bhk.json'), lshape: require('./fixtures/plan-lshape.json') };

// Solid height intervals of the wall geometry at a floor point: every wall box piece that covers the
// point has a top and a bottom face there.
function solidAt(model, p) {
  const g = model.groups.wall, ys = [];
  for (let i = 0; i < g.pos.length; i += 9) {
    const ny = g.nor[i + 1];
    if (Math.abs(Math.abs(ny) - 1) > 1e-6) continue;
    const a = [g.pos[i], g.pos[i + 2]], b = [g.pos[i + 3], g.pos[i + 5]], c = [g.pos[i + 6], g.pos[i + 8]];
    if (M.inside(p, [a, b, c])) ys.push([g.pos[i + 1], ny]);
  }
  const bottoms = ys.filter(y => y[1] < 0).map(y => y[0]).sort((a, b) => a - b), tops = ys.filter(y => y[1] > 0).map(y => y[0]).sort((a, b) => a - b);
  return bottoms.map((b, i) => [b, tops[i]]);
}
const covers = (iv, y) => iv.some(([a, b]) => y > a + 1e-6 && y < b - 1e-6);

for (const [name, plan] of Object.entries(PLANS)) {
  test(`${name}: walls have real door and window holes at the assumed heights`, () => {
    const m = M.build(plan);
    const H = M.DEFAULT_HEIGHTS;
    assert.ok(m.groups.wall.pos.length > 0 && m.rooms.length === plan.rooms.length);
    const doors = m.openings.filter(o => o.kind === 'door'), wins = m.openings.filter(o => o.kind === 'window');
    assert.equal(doors.length, plan.openings.filter(o => o.kind === 'door').length);
    assert.equal(wins.length, plan.openings.filter(o => o.kind === 'window').length);
    for (const o of doors) {
      const iv = solidAt(m, o.center);
      assert.ok(!covers(iv, 1.0) && !covers(iv, 2.0), `door ${o.id} is blocked: ${JSON.stringify(iv)}`);
      assert.ok(covers(iv, 2.5), `no wall above door ${o.id}`);
    }
    for (const o of wins) {
      const iv = solidAt(m, o.center);
      assert.ok(covers(iv, 0.5) && covers(iv, 2.6), `window ${o.id} should have wall below and above`);
      assert.ok(!covers(iv, 1.5), `window ${o.id} is filled in`);
    }
    // away from openings the wall is solid floor to ceiling
    const w = m.walls[0], mid = [(w.a[0] + w.b[0]) / 2, (w.a[1] + w.b[1]) / 2];
    if (!m.openings.some(o => o.wall === w.id && Math.hypot(o.center[0] - mid[0], o.center[1] - mid[1]) < o.width)) assert.ok(covers(solidAt(m, mid), 1.5));
    assert.ok(Math.abs(Math.max(...m.groups.wall.pos.filter((_, i) => i % 3 === 1)) - H.ceiling) < 1e-6);
  });

  test(`${name}: every triangle faces outwards (normals match the winding)`, () => {
    const m = M.build(plan);
    for (const [k, g] of Object.entries(m.groups)) {
      for (let i = 0; i < g.pos.length; i += 9) {
        const p = j => [g.pos[i + j * 3], g.pos[i + j * 3 + 1], g.pos[i + j * 3 + 2]];
        const [a, b, c] = [p(0), p(1), p(2)], u = b.map((v, j) => v - a[j]), v = c.map((x, j) => x - a[j]);
        const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        const dot = n[0] * g.nor[i] + n[1] * g.nor[i + 1] + n[2] * g.nor[i + 2];
        assert.ok(dot >= -1e-9, `${k}: a triangle is inside out`);
      }
    }
  });

  test(`${name}: walkers can go through doors but not walls or windows`, () => {
    const m = M.build(plan);
    for (const o of m.openings) {
      const n = [-o.dir[1], o.dir[0]], p = M.collide(o.center, 0.25, m.segments);
      const moved = Math.hypot(p[0] - o.center[0], p[1] - o.center[1]);
      if (o.kind === 'window') assert.ok(moved > 0.2, `walked through window ${o.id}`);
      else if (o.width > 0.7) assert.ok(moved < 0.05, `door ${o.id} (${o.width.toFixed(2)} m) is blocked`);
      void n;
    }
  });

  test(`${name}: furniture fits the rooms and keeps doors and windows clear`, () => {
    const m = M.build(plan);
    assert.ok(m.furniture.length >= 8, 'too little furniture');
    const byRoom = t => m.furniture.filter(f => m.rooms.find(r => r.id === f.room).type === t).map(f => f.type);
    assert.ok(byRoom('bedroom').filter(t => t === 'bed').length >= 2, 'beds');
    assert.ok(byRoom('living').includes('sofa'), 'sofa');
    assert.ok(byRoom('kitchen').includes('counter'), 'kitchen counter');
    assert.ok(byRoom('bath').includes('wc'), 'wc');
    for (const f of m.furniture) {
      const room = m.rooms.find(r => r.id === f.room);
      const s = [Math.cos(f.angle), -Math.sin(f.angle)], fr = [Math.sin(f.angle), Math.cos(f.angle)];
      const cs = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [f.center[0] + s[0] * a * f.size[0] / 2 + fr[0] * b * f.size[1] / 2, f.center[1] + s[1] * a * f.size[0] / 2 + fr[1] * b * f.size[1] / 2]);
      for (const c of cs) assert.ok(M.inside(c, room.polygon), `${f.type} sticks out of ${room.name}`);
      if (f.type === 'rug' || f.type === 'upper') continue;
      for (const o of m.openings.filter(o => o.kind !== 'window')) {
        const d = Math.min(...cs.map(c => Math.hypot(c[0] - o.center[0], c[1] - o.center[1])), Math.hypot(f.center[0] - o.center[0], f.center[1] - o.center[1]));
        assert.ok(d > o.width * 0.5 + 0.2, `${f.type} in ${room.name} blocks door ${o.id}`);
      }
    }
  });
}

test('no scale, no model: the user is asked for it first', () => {
  const plan = JSON.parse(JSON.stringify(PLANS['2bhk'])); plan.scale.px_per_unit = null;
  assert.equal(M.build(plan), null);
  assert.equal(M.metresPerPx(plan), null);
});

test('heights are cleaned: in range and doors under the ceiling', () => {
  assert.deepEqual(M.cleanHeights({}), M.DEFAULT_HEIGHTS);
  const h = M.cleanHeights({ ceiling: 2.4, door: 2.9, sill: 'x', windowTop: 9 });
  assert.equal(h.ceiling, 2.4); assert.ok(h.door < 2.4 && h.windowTop < 2.4); assert.equal(h.sill, 0.9);
  const m = M.build(PLANS['2bhk'], { heights: { ceiling: 3.6 } });
  assert.ok(Math.abs(Math.max(...m.groups.wall.pos.filter((_, i) => i % 3 === 1)) - 3.6) < 1e-6);
});

test('room types from names', () => {
  for (const [n, t] of [['Master Bedroom', 'bedroom'], ['Living / Dining', 'living'], ['Toilet 2', 'bath'], ['Kitchen', 'kitchen'], ['Pooja', 'pooja'], ['Balcony', 'balcony'], ['Store', 'utility'], ['', 'other']])
    assert.equal(M.roomType(n), t, n);
});

test('L-shaped rooms get a floor that covers exactly their area', () => {
  const m = M.build(PLANS.lshape);
  const living = m.rooms.find(r => r.type === 'living');
  assert.equal(living.polygon.length, 6);
  const tris = M.triangulate(living.polygon);
  const area = tris.reduce((s, [a, b, c]) => s + Math.abs(M.area2([living.polygon[a], living.polygon[b], living.polygon[c]])), 0);
  assert.ok(Math.abs(area - living.area) < 1e-6);
  assert.ok(M.inside(living.label, living.polygon));
});
