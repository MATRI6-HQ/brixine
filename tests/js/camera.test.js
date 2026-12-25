// Step 04 room cameras and the room label (js/model3d/camera.js). Run: node --test tests/js
const test = require('node:test');
const assert = require('node:assert/strict');
globalThis.BrixineModel = require('../../js/model3d/build.js');
globalThis.BrixineFurniture = require('../../js/model3d/furniture.js');
const C = require('../../js/model3d/camera.js');
const M = globalThis.BrixineModel;
// lshape-read: the L-shaped sample DXF as the reader reads it in the browser (what the screenshots show)
const PLANS = { '2bhk': require('./fixtures/plan-2bhk.json'), lshape: require('./fixtures/plan-lshape.json'), 'lshape-read': require('./fixtures/plan-lshape-read.json') };
const models = Object.fromEntries(Object.entries(PLANS).map(([k, p]) => [k, M.build(p)]));

const ASPECT = 4 / 3;
const halfH = fov => Math.atan(Math.tan(fov * Math.PI / 360) * ASPECT);
const angleTo = (cam, q) => {
  const f = [Math.sin(cam.yaw), Math.cos(cam.yaw)], v = [q[0] - cam.pos[0], q[1] - cam.pos[2]], L = Math.hypot(...v);
  return { a: Math.acos(Math.max(-1, Math.min(1, (v[0] * f[0] + v[1] * f[1]) / L))), L };
};
const doorsOf = (m, room) => m.openings.filter(o => o.kind !== 'window'
  && room.polygon.some((p, i) => M.distSeg(o.center, p, room.polygon[(i + 1) % room.polygon.length]).d < 0.4));

// What each room's picture must show, by type (kitchen: counter with sink and hob; bedroom: the bed;
// bath: basin and WC), as the share of the piece's footprint points in frame.
const MUST = { kitchen: ['counter'], bedroom: ['bed'], bath: ['vanity', 'wc'], living: ['sofa'], utility: ['washer'] };

for (const [name, m] of Object.entries(models)) {
  for (const room of m.rooms) {
    test(`${name}: ${room.name} camera sees the room and its main furniture`, () => {
      const cam = C.autoView(m, room.id);
      assert.ok(cam, 'a camera');
      const p = [cam.pos[0], cam.pos[2]];
      // stands inside the room; or in its own doorway looking in (that door's leaf hidden); or, for a
      // small room, behind one of its walls with the near plane past that wall (the wall is clipped away)
      assert.ok(['in', 'door', 'clip'].includes(cam.kind), cam.kind);
      const standsIn = m.rooms.find(r => r.id !== room.id && M.inside(p, r.polygon));
      assert.ok(!(standsIn && standsIn.type === 'bath'), 'never shoots from inside a bathroom');
      if (cam.kind === 'in') assert.ok(M.inside(p, room.polygon), 'camera inside the room');
      if (cam.kind === 'door') {
        const door = doorsOf(m, room).find(o => Math.hypot(o.center[0] - p[0], o.center[1] - p[1]) < 1);
        assert.ok(door, 'doorway camera next to one of its doors');
        assert.deepEqual(cam.hide, [door.id], 'hides only the leaf of the door it stands in');
      } else assert.deepEqual(cam.hide, [], 'hides no door');
      if (cam.kind === 'clip') {
        assert.ok(room.area < 9, 'only small rooms are shot through a wall');
        assert.ok(!M.inside(p, room.polygon), 'stands outside the room');
        const edge = Math.min(...room.polygon.map((q, i) => M.distSeg(p, q, room.polygon[(i + 1) % room.polygon.length]).d));
        assert.ok(cam.near > edge + 0.1, `near plane (${cam.near}) is past the wall (${edge.toFixed(2)} m)`);
        // where the near plane cuts the frame, the frame still lies inside the room (no slivers of the next room)
        const f = [Math.sin(cam.yaw), Math.cos(cam.yaw)], side = [f[1], -f[0]], hw = cam.near * Math.tan(halfH(cam.fov)) * 0.98;
        for (const sg of [-1, 1]) {
          const q = [p[0] + f[0] * (cam.near + 0.05) + side[0] * sg * hw, p[1] + f[1] * (cam.near + 0.05) + side[1] * sg * hw];
          assert.ok(M.inside(q, room.polygon), 'frame edge at the near plane is inside the room');
        }
      } else assert.equal(cam.near, 0.05, 'normal near plane');
      assert.ok(cam.pos[1] > 1.2 && cam.pos[1] < 1.7, 'eye height');
      assert.ok(cam.fov >= 55 && cam.fov <= 85, 'a sane lens');
      // never faces its own door from inside, never a blank wall close up
      const hf = halfH(cam.fov);
      if (cam.kind === 'in') for (const o of doorsOf(m, room)) assert.ok(angleTo(cam, o.center).a > hf * 0.5, `does not face its own door ${o.id}`);
      const fw = [Math.sin(cam.yaw), Math.cos(cam.yaw)], from = cam.kind === 'clip' ? [p[0] + fw[0] * cam.near, p[1] + fw[1] * cam.near] : p;
      const ahead = C.rayWall(from, fw, m.segments);
      assert.ok(ahead >= (cam.kind === 'clip' ? 1.2 : 1.5), `open view ahead (${ahead.toFixed(2)} m)`);
      // a doorway or clip camera looks into the room
      if (cam.kind !== 'in') assert.ok(angleTo(cam, room.label).a < hf, 'looks into the room');
      // a fair share of its own floor
      assert.ok(cam.sees.floor >= 0.25, `sees ${cam.sees.floor} of the floor`);
      // the main furniture, in frame and not hidden behind a wall
      for (const type of MUST[room.type] || []) {
        if (!m.furniture.some(f => f.room === room.id && f.type === type)) continue;
        assert.ok((cam.sees.keys[type] || 0) >= 0.6, `${room.name}: sees the ${type} (${cam.sees.keys[type]})`);
        const f = m.furniture.find(x => x.room === room.id && x.type === type);
        const at = angleTo(cam, f.center);
        assert.ok(at.a < hf && C.clear(from, f.center, m.segments), `${type} centre is in the picture`);
      }
    });
  }
}

test('kitchen camera looks at the counters, not out of the window', () => {
  for (const m of Object.values(models)) {
    const room = m.rooms.find(r => r.type === 'kitchen'), cam = C.autoView(m, room.id);
    const counters = m.furniture.filter(f => f.room === room.id && f.type === 'counter');
    assert.ok(counters.length, 'kitchen has counters');
    const hf = halfH(cam.fov);
    assert.ok(counters.some(f => angleTo(cam, f.center).a < hf * 0.8), 'a counter sits well inside the frame');
  }
});

test('small rooms may use a wider lens; big rooms keep the normal one', () => {
  for (const m of Object.values(models)) for (const room of m.rooms) {
    const cam = C.autoView(m, room.id);
    if (room.area >= 10) assert.equal(cam.fov, 62, room.name);
  }
});

test('room cameras are quick enough to run on a phone', () => {
  const t = Date.now();
  for (const m of Object.values(models)) for (const room of m.rooms) C.autoView(m, room.id);
  assert.ok(Date.now() - t < 1500, `took ${Date.now() - t} ms`);
});

test('doors open into rooms, never into a passage', () => {
  const m = models.lshape, passage = m.rooms.find(r => /passage/i.test(r.name));
  for (const d of m.doors) {
    const mid = [d.hinge[0] + d.leafDir[0] * d.width * 0.5, d.hinge[1] + d.leafDir[1] * d.width * 0.5];
    assert.ok(!M.inside(mid, passage.polygon), `door ${d.id} leaf is not in the passage`);
  }
});

/* ---------------------------------------------------------------- the room label */
test('label: a tapped room is shown even from a doorway view outside it', () => {
  const m = models.lshape, bath = m.rooms.find(r => r.name === 'Bath'), passage = m.rooms.find(r => r.name === 'Passage');
  // a camera standing in the passage, just outside the bath door
  const door = doorsOf(m, bath).find(o => doorsOf(m, passage).includes(o));
  assert.ok(door, 'bath opens off the passage');
  const n = [-door.dir[1], door.dir[0]], sg = M.inside([door.center[0] + n[0] * 0.3, door.center[1] + n[1] * 0.3], passage.polygon) ? 1 : -1;
  const pos = [door.center[0] + n[0] * sg * 0.5, door.center[1] + n[1] * sg * 0.5];
  assert.ok(M.inside(pos, passage.polygon), 'test camera stands in the passage');
  assert.equal(C.hereRoom(m, pos, null).name, 'Passage', 'without a tap: where the camera stands');
  assert.equal(C.hereRoom(m, pos, { room: bath.id, pos }).name, 'Bath', 'after tapping Bath: Bath');
});

test('label: once the user walks, it shows the room they are in', () => {
  const m = models.lshape, bath = m.rooms.find(r => r.name === 'Bath'), bed = m.rooms.find(r => r.name === 'Bedroom 1');
  const pick = { room: bath.id, pos: bed.label.slice() };
  assert.equal(C.hereRoom(m, bed.label, pick).name, 'Bath', 'standing where the tap put the camera');
  const moved = [bed.label[0] + 0.4, bed.label[1]];
  assert.ok(M.inside(moved, bed.polygon));
  assert.equal(C.hereRoom(m, moved, pick).name, 'Bedroom 1', 'after walking away');
  assert.equal(C.hereRoom(m, [1e3, 1e3], null), null, 'outside the house: no room');
});

test('label: every room tapped from the list shows its own name', () => {
  for (const m of Object.values(models)) for (const room of m.rooms) {
    const cam = C.autoView(m, room.id), pos = [cam.pos[0], cam.pos[2]];
    assert.equal(C.hereRoom(m, pos, { room: room.id, pos }).id, room.id, room.name);
  }
});
