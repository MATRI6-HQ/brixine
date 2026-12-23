// Step 03 editor helpers: snapping, set-scale-by-measuring, typed sizes, ids, and the live checks.
// Run: node --test tests/js
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../../js/plan-editor/geometry.js');
globalThis.PlanGeo = G;
const C = require('../../js/plan-editor/checks.js');

const plan = () => ({
  image: { width: 1000, height: 800, page: 0 }, units: 'mm', area_unit: 'm²',
  scale: { px_per_unit: 0.1, source: 'user', confidence: 1 },          // 0.1 px per mm: 100 px = 1 m
  walls: [{ id: 'w1', a: [100, 100], b: [500, 100], thickness: 15 }, { id: 'w2', a: [500, 100], b: [500, 400], thickness: 15 }],
  rooms: [], openings: [],
});

test('snapping prefers corners, then straight lines, then walls, then the grid', () => {
  const p = plan();
  assert.deepEqual(G.snapPoint([503, 97], p, { tol: 10 }), { p: [500, 100], kind: 'end' });
  const o = G.snapPoint([300, 340], p, { tol: 10, anchor: [304, 100], grid: 5 });
  assert.equal(o.kind, 'ortho'); assert.equal(o.p[0], 304); assert.equal(o.p[1], 340);
  const w = G.snapPoint([300, 104], p, { tol: 10 });
  assert.equal(w.kind, 'wall'); assert.deepEqual(w.p, [300, 100]);
  assert.deepEqual(G.snapPoint([212, 233], p, { tol: 10, grid: 5 }), { p: [210, 235], kind: 'grid' });
  assert.deepEqual(G.snapPoint([503, 97], p, { tol: 10, on: false }), { p: [503, 97], kind: null });
  assert.equal(G.snapPoint([503, 97], p, { tol: 10, exclude: [[500, 100]] }).kind, 'wall');   // a dragged corner doesn't snap to itself
});

test('set the scale from a marked line and its real length', () => {
  assert.deepEqual(G.scaleFromLength(360, '3.6 m'), { px_per_unit: 100, units: 'm' });
  assert.deepEqual(G.scaleFromLength(360, '3600 mm'), { px_per_unit: 0.1, units: 'mm' });
  assert.deepEqual(G.scaleFromLength(120, "12'"), { px_per_unit: 10, units: 'ft' });
  assert.equal(G.scaleFromLength(360, 'long'), null);
  assert.equal(G.scaleFromLength(0, '3 m'), null);
});

test('typed sizes become plan pixels only when there is a scale', () => {
  const p = plan();
  assert.equal(G.pxForText('2.5 m', p), 250);
  assert.equal(G.pxForText('900 mm', p), 90);
  assert.ok(Math.abs(G.pxForText("10'", p) - 304.8) < 1e-9);
  p.scale.px_per_unit = null;
  assert.equal(G.pxForText('2.5 m', p), null);
});

test('new ids never clash, thickness defaults to the plan\'s walls', () => {
  const p = plan();
  assert.equal(G.nextId(p.walls, 'w'), 'w3');
  assert.equal(G.nextId([{ id: 'r2' }, { id: 'room-x' }], 'r'), 'r3');
  assert.equal(G.defaultThickness(p), 15);
  assert.equal(G.defaultThickness({ ...p, walls: [] }), 15);              // 0.15 m at this scale
});

test('point in polygon and centroid', () => {
  const sq = [[0, 0], [10, 0], [10, 10], [0, 10]];
  assert.ok(G.inside([5, 5], sq)); assert.ok(!G.inside([15, 5], sq));
  assert.deepEqual(G.centroid(sq), [5, 5]);
});

test('room-size and door checks are warnings, marked unverified, with their source', () => {
  const p = plan();
  p.rooms = [{ id: 'r1', name: 'BEDROOM 2', polygon: [[100, 100], [330, 100], [330, 360], [100, 360]] },   // 2.3 x 2.6 m
             { id: 'r2', name: 'T&B', polygon: [[330, 100], [500, 100], [500, 260], [330, 260]] }];        // 1.7 x 1.6 m
  p.walls.push({ id: 'w3', a: [330, 100], b: [330, 360], thickness: 10 });
  p.openings = [{ id: 'o1', kind: 'door', wall_id: 'w3', t: 0.3, width: 65, confidence: 1 }];            // 0.65 m into the T&B
  G.recomputeAreas(p);
  const w = C.checkAll(p);
  const codes = w.map(x => `${x.code}:${x.target.id}`).sort();
  assert.deepEqual(codes, ['door_width:o1', 'min_area:r1', 'min_area:r2', 'min_width:r1']);
  assert.ok(w.every(x => x.verified === false && x.source && x.note));
  assert.equal(C.doorKind(p, p.openings[0]), 'bath');
  p.scale.px_per_unit = null; G.recomputeAreas(p);
  assert.deepEqual(C.checkAll(p), []);                                    // no scale, no checks
});

test('reader warnings are kept, size and door checks are recomputed', () => {
  const p = plan();
  p.warnings = [{ code: 'not_enclosed', text: 'Porch is not enclosed' }, { code: 'min_area', text: 'stale', target: { type: 'room', id: 'gone' } }];
  assert.deepEqual(C.refresh(p).map(x => x.code), ['not_enclosed']);
});

test('room kinds follow the server rules', () => {
  assert.equal(C.roomKind('Master Bedroom'), 'habitable');
  assert.equal(C.roomKind('T&B'), 'bath_wc');
  assert.equal(C.roomKind('KITCHEN'), 'kitchen');
  assert.equal(C.roomKind('W.C.'), 'wc');
  assert.equal(C.roomKind('Porch'), null);
  assert.equal(C.nameKey('BEDROOM 3'), 'bedroom');
});
