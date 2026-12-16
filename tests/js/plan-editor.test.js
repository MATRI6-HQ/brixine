// Unit tests for the browser plan editor's pure modules.  Run: node --test tests/js
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../../js/plan-editor/geometry.js');
const { History } = require('../../js/plan-editor/history.js');

const near = (seg, want) => seg.flat().forEach((v, i) => assert.ok(Math.abs(v - want.flat()[i]) < 1e-9, `${v} != ${want.flat()[i]}`));
const square = (s) => [[0, 0], [s, 0], [s, s], [0, s]];

test('areas follow the scale and units, like the server', () => {
  const plan = { units: 'm', scale: { px_per_unit: 50 }, rooms: [{ polygon: square(200) }] };
  G.recomputeAreas(plan);
  assert.equal(plan.rooms[0].area, 16);          // 4 m x 4 m
  assert.equal(plan.area_unit, 'm²');
  plan.units = 'mm'; plan.scale.px_per_unit = 0.05; G.recomputeAreas(plan);
  assert.equal(plan.rooms[0].area, 16);          // 4000 mm x 4000 mm
  plan.scale.px_per_unit = null; G.recomputeAreas(plan);
  assert.equal(plan.rooms[0].area, null);        // no scale -> no area, never a guess
});

test('length parsing covers metric and imperial input', () => {
  assert.deepEqual(G.parseLength('4.2 m'), { value: 4.2, unit: 'm' });
  assert.deepEqual(G.parseLength('420cm'), { value: 4.2, unit: 'm' });
  assert.deepEqual(G.parseLength('4200 mm'), { value: 4200, unit: 'mm' });
  assert.deepEqual(G.parseLength("13'6\""), { value: 13.5, unit: 'ft' });
  assert.deepEqual(G.parseLength('12 ft'), { value: 12, unit: 'ft' });
  assert.deepEqual(G.parseLength('4,5'), { value: 4.5, unit: 'm' });
  assert.equal(G.parseLength('about four'), null);
});

test('openings on a wall follow the wall', () => {
  const plan = { walls: [{ id: 'w1', a: [0, 0], b: [100, 0] }] };
  const o = { wall_id: 'w1', t: 0.5, width: 20 };
  near(G.openingSegment(plan, o), [[40, 0], [60, 0]]);
  plan.walls[0].b = [200, 0];                    // wall dragged longer: door stays centred
  near(G.openingSegment(plan, o), [[90, 0], [110, 0]]);
});

test('length formatting', () => {
  assert.equal(G.fmtLength(210, { units: 'm', scale: { px_per_unit: 50 } }), '4.20 m');
  assert.equal(G.fmtLength(135, { units: 'ft', scale: { px_per_unit: 10 } }), "13' 6\"");
  assert.equal(G.fmtLength(10, { units: null, scale: {} }), null);
});

test('undo/redo restores exact states and skips no-op commits', () => {
  const h = new History({ n: 1 });
  assert.equal(h.canUndo, false);
  h.commit({ n: 2 }); h.commit({ n: 2 });        // second is a no-op
  h.commit({ n: 3 });
  assert.deepEqual(h.undo(), { n: 2 });
  assert.deepEqual(h.undo(), { n: 1 });
  assert.equal(h.undo(), null);
  assert.deepEqual(h.redo(), { n: 2 });
  h.commit({ n: 9 });                            // a new edit clears the redo stack
  assert.equal(h.canRedo, false);
});

test('history states are copies, not shared references', () => {
  const s = { rooms: [{ name: 'A' }] };
  const h = new History(s);
  s.rooms[0].name = 'changed outside';
  h.commit({ rooms: [{ name: 'B' }] });
  assert.equal(h.undo().rooms[0].name, 'A');
});

test('history is capped', () => {
  const h = new History(0, 3);
  for (let i = 1; i <= 10; i++) h.commit(i);
  let n = 0; while (h.undo() !== null) n++;
  assert.equal(n, 3);
});
