// Automatic room cameras for the 3D model (step 04 room views, step 07 render views). Pure code, no
// three.js, so it is tested in node (tests/js/camera.test.js).
//
// A camera is scored by what a photographer cares about, seen from 1.45 m with real line of sight
// (walls block it, doorways do not):
//   - how much of the room's own floor is in the picture (the floor just under the frame does not count)
//   - how much of the room's main furniture is seen, and whether it sits well inside the frame
//     (kitchen: counters with sink and hob, and the fridge; bedroom: the bed; bath: basin, WC, shower)
// and never: facing the room's own door, facing a blank wall close up, or an open door leaf close up.
// Small rooms may also stand in their doorway looking in, and may use a wider lens.
(function (root) {
  const M = () => root.BrixineModel;
  const EYE = 1.45, ASPECT = 4 / 3;
  const KEYS = {
    kitchen: ['counter', 'fridge'], bedroom: ['bed'], bath: ['vanity', 'wc', 'shower'], living: ['sofa', 'tv', 'dining6'],
    dining: ['dining6'], study: ['desk'], utility: ['washer', 'drawers'], pooja: ['altar'], balcony: ['bistro'],
  };
  const hfovOf = vf => 2 * Math.atan(Math.tan(vf / 2) * ASPECT);
  const rad = d => d * Math.PI / 180;

  function cross(a, b, c, d) {   // do segments ab and cd properly cross?
    const o = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    const d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
    return ((d1 > 1e-9 && d2 < -1e-9) || (d1 < -1e-9 && d2 > 1e-9)) && ((d3 > 1e-9 && d4 < -1e-9) || (d3 < -1e-9 && d4 > 1e-9));
  }
  const clear = (a, b, segs) => !segs.some(s => cross(a, b, s.a, s.b));
  // distance along a ray to the first wall it meets (doorways let it through)
  function rayWall(p, f, segs, max = 40) {
    let best = max;
    for (const s of segs) {
      const e = [s.b[0] - s.a[0], s.b[1] - s.a[1]], den = f[0] * e[1] - f[1] * e[0];
      if (Math.abs(den) < 1e-9) continue;
      const w = [s.a[0] - p[0], s.a[1] - p[1]];
      const t = (w[0] * e[1] - w[1] * e[0]) / den, u = (w[0] * f[1] - w[1] * f[0]) / den;
      if (t > 1e-6 && u >= 0 && u <= 1 && t < best) best = t;
    }
    return best;
  }
  function itemCorners(f) {
    const s = [Math.cos(f.angle), -Math.sin(f.angle)], fr = [Math.sin(f.angle), Math.cos(f.angle)];
    return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [f.center[0] + s[0] * a * f.size[0] / 2 * 0.85 + fr[0] * b * f.size[1] / 2 * 0.85,
                                                              f.center[1] + s[1] * a * f.size[0] / 2 * 0.85 + fr[1] * b * f.size[1] / 2 * 0.85]);
  }
  function roomDoors(model, room) {
    const G = M(), poly = room.polygon;
    return model.openings.filter(o => o.kind !== 'window' && poly.some((p, i) => G.distSeg(o.center, p, poly[(i + 1) % poly.length]).d < 0.4));
  }

  // The best still camera for one room. Returns { room, pos: [x, y, z], yaw, pitch, fov, outside, score, sees }.
  // yaw 0 looks along +z (world), as in the viewer.
  function autoView(model, roomId) {
    const G = M(), room = model && model.rooms.find(r => r.id === roomId);
    if (!room) return null;
    const poly = room.polygon, segs = model.segments, c = room.label;
    const xs = poly.map(p => p[0]), zs = poly.map(p => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
    const diam = Math.hypot(x1 - x0, z1 - z0);
    const edgeDist = p => Math.min(...poly.map((q, i) => G.distSeg(p, q, poly[(i + 1) % poly.length]).d));

    // what should be seen
    const floor = [];
    for (let x = x0 + 0.15; x <= x1; x += 0.3) for (let z = z0 + 0.15; z <= z1; z += 0.3) if (G.inside([x, z], poly) && edgeDist([x, z]) > 0.12) floor.push([x, z]);
    const items = (model.furniture || []).filter(f => f.room === roomId);
    const want = KEYS[room.type] || [];
    const keys = items.filter(f => want.includes(f.type)).map(f => ({ type: f.type, pts: [f.center, ...itemCorners(f)], w: f.type === 'counter' ? 1.3 : 1 }));
    const solid = items.filter(f => f.size[2] > 0.4 && f.type !== 'rug' && f.type !== 'upper');
    const doors = roomDoors(model, room);
    const leafPts = (model.doors || []).flatMap(d => [0.35, 0.7, 1].map(t => [d.hinge[0] + d.leafDir[0] * d.width * t, d.hinge[1] + d.leafDir[1] * d.width * t]));
    const wins = model.openings.filter(o => o.kind === 'window' && poly.some((p, i) => G.distSeg(o.center, p, poly[(i + 1) % poly.length]).d < 0.4));

    // where a camera may stand: inside, clear of walls, furniture and door swings
    const blocked = p => solid.some(f => G.inside(p, itemCorners({ ...f, size: [f.size[0] / 0.85 + 0.5, f.size[1] / 0.85 + 0.5] })))
      || leafPts.some(q => Math.hypot(q[0] - p[0], q[1] - p[1]) < 0.45);
    const spots = [];
    const step = Math.max(0.3, Math.min(0.5, diam / 14));
    for (let x = x0 + 0.3; x <= x1; x += step) for (let z = z0 + 0.3; z <= z1; z += step) {
      const p = [x, z];
      if (G.inside(p, poly) && edgeDist(p) > 0.32 && !blocked(p)) spots.push({ p, outside: false });
    }
    if (room.area < 10) for (const o of doors) {   // stand in the doorway, just outside, on the latch side
      const n = [-o.dir[1], o.dir[0]], t = [o.center[0] + n[0] * 0.05, o.center[1] + n[1] * 0.05], sg = G.inside(t, poly) ? -1 : 1;
      const leaf = (model.doors || []).find(d => d.id === o.id), hinge = leaf ? leaf.hinge : o.center;
      const lat = [o.center[0] - hinge[0], o.center[1] - hinge[1]], ll = Math.hypot(...lat) || 1;
      for (const back of [0.25, 0.6]) {
        const p = [o.center[0] + lat[0] / ll * o.width * 0.2 + n[0] * sg * back, o.center[1] + lat[1] / ll * o.width * 0.2 + n[1] * sg * back];
        const from = model.rooms.find(r => r.id !== roomId && G.inside(p, r.polygon));
        if (from && from.type === 'bath') continue;   // never shoot another room from inside a bathroom
        if (G.collide(p, 0.2, segs).every((v, i) => Math.abs(v - p[i]) < 0.02)) spots.push({ p, outside: true, door: o.id });
      }
    }

    // Rooms too small to frame from inside: stand behind one of its walls and clip that wall away with
    // the camera's near plane (how interior renderers shoot bathrooms). Only walls with no tall
    // furniture against them, looked at square on, so the clipped wall leaves no sliver at the edges.
    if (room.area < 9) poly.forEach((q, i) => {
      const r = poly[(i + 1) % poly.length], L = Math.hypot(r[0] - q[0], r[1] - q[1]);
      if (L < 1.2) return;
      const e = [(r[0] - q[0]) / L, (r[1] - q[1]) / L], mid = [(q[0] + r[0]) / 2, (q[1] + r[1]) / 2];
      let nOut = [-e[1], e[0]];
      if (G.inside([mid[0] + nOut[0] * 0.1, mid[1] + nOut[1] * 0.1], poly)) nOut = [-nOut[0], -nOut[1]];
      const wall = model.walls.slice().sort((a, b) => G.distSeg(mid, a.a, a.b).d - G.distSeg(mid, b.a, b.b).d)[0];
      const t = wall ? wall.t : 0.23;
      if (items.some(f => f.size[2] > 0.95 && G.distSeg(f.center, q, r).d < Math.max(f.size[0], f.size[1]) / 2 + 0.25)) return;
      const yaw = Math.atan2(-nOut[0], -nOut[1]);
      for (const along of [0.35, 0.5, 0.65]) for (const back of [0.5, 1.0]) {
        const base = [q[0] + (r[0] - q[0]) * along, q[1] + (r[1] - q[1]) * along];
        const p = [base[0] + nOut[0] * (t / 2 + back), base[1] + nOut[1] * (t / 2 + back)];
        const near = back + Math.max(t, 0.25) + 0.03;   // well past the wall, whatever its drawn thickness
        // the frame, where the near plane cuts it, must fit between the room's side walls (else they are cut too)
        const lat = Math.min(along, 1 - along) * L - t / 2 - 0.05;
        spots.push({ p, kind: 'clip', yaws: [yaw], near, lat, vo: [base[0] - nOut[0] * 0.04, base[1] - nOut[1] * 0.04] });
      }
    });

    let best = null;
    for (const sp of spots) {
      const p = sp.p, kind = sp.kind || (sp.outside ? 'door' : 'in'), vo = sp.vo || p, near0 = sp.near || 0.05;
      const lenses = kind === 'clip' ? [62, 72] : room.area < 6 ? [62, 72, 80] : room.area < 10 ? [62, 72] : [62];
      // line of sight from this spot, once (heading does not change it); a clip view sees from just inside its wall
      const vis = q => clear(vo, q, segs);
      const fl = floor.map(q => ({ q, ok: vis(q) }));
      const ks = keys.map(k => ({ ...k, ok: k.pts.map(vis) }));
      const ws = wins.map(o => ({ q: o.center, ok: vis(o.center) }));
      // points all round each piece's footprint (a long side can cross the picture between its corners)
      const solidPts = solid.map(f => {
        const cs = itemCorners({ ...f, size: [f.size[0] / 0.85, f.size[1] / 0.85] }), out = [];
        cs.forEach((q, i) => { const r = cs[(i + 1) % 4]; for (let t = 0; t < 1; t += 0.2) out.push([q[0] + (r[0] - q[0]) * t, q[1] + (r[1] - q[1]) * t]); });
        out.low = f.size[2] <= 0.95;   // counters, WCs, beds: only too close when nearer than 0.9 m
        return out;
      }).concat((model.doors || []).filter(d => d.id !== sp.door).map(d => [0, 0.2, 0.4, 0.6, 0.8, 1].map(t => [d.hinge[0] + d.leafDir[0] * d.width * t, d.hinge[1] + d.leafDir[1] * d.width * t])));
      const yaws = sp.yaws || Array.from({ length: 40 }, (_, k) => k / 40 * Math.PI * 2);
      for (const vf of lenses) {
        const hf = hfovOf(rad(vf)) / 2, pitch = vf > 62 ? -0.16 : -0.1;
        const under = EYE / Math.tan(rad(vf) / 2 - pitch);   // floor closer than this is under the frame
        if (kind === 'clip' && near0 * Math.tan(hf) > sp.lat) continue;
        for (const yaw of yaws) {
          const f = [Math.sin(yaw), Math.cos(yaw)];
          const ang = q => { const v = [q[0] - p[0], q[1] - p[1]], L = Math.hypot(...v) || 1e-9; return [Math.acos(Math.max(-1, Math.min(1, (v[0] * f[0] + v[1] * f[1]) / L))), L]; };
          // never: a blank wall close up, or the room's own door ahead
          const ahead = rayWall(vo, f, segs);
          if (ahead < (kind === 'clip' ? 1.2 : Math.max(1.5, Math.min(3, diam * 0.45)))) continue;
          if (kind === 'in' && doors.some(o => ang(o.center)[0] < hf * 0.5)) continue;
          if (kind === 'door' && ang(c)[0] > hf * 0.6) continue;   // from a doorway, look into the room
          let seen = 0;
          for (const s of fl) { if (!s.ok) continue; const [a, L] = ang(s.q); if (a < hf && L > Math.max(under, near0)) seen++; }
          const floorFrac = floor.length ? seen / floor.length : 0;
          let keyScore = 0, allKeys = true; const keySeen = {};
          for (const kk of ks) {
            let n = 0, centred = false;
            kk.pts.forEach((q, i) => { if (!kk.ok[i]) return; const [a, L] = ang(q); if (a < hf * 0.95 && L > Math.max(0.5, near0 + 0.2)) { n++; if (i === 0 && a < hf * 0.75) centred = true; } });
            const frac = n / kk.pts.length;
            keySeen[kk.type] = Math.max(keySeen[kk.type] || 0, frac);
            keyScore += kk.w * 30 * frac * (centred ? 1 : 0.6);
            if (frac < 0.6 || !centred) allKeys = false;
          }
          let score = 40 * floorFrac + keyScore + (keys.length && allKeys ? 25 : 0);
          for (const w of ws) if (w.ok && ang(w.q)[0] < hf * 0.9) score += 2;
          // furniture or an open door right against the lens fills the picture with one surface
          // (for a clip view, distances count from the clipped wall)
          for (const cs of solidPts) {
            let d = 9; for (const q of cs) { const [a, L] = ang(q); if (a < hf) d = Math.min(d, L * Math.cos(a) - near0 + 0.05); }
            if (cs.low ? d < 0.9 : d < 1.5) score *= cs.low ? 0.5 + Math.max(0, d) * 0.55 : 0.55 + Math.max(0, d) * 0.3;
          }
          if (kind === 'door') score -= 4;
          if (kind === 'clip') score -= 3;
          score -= (vf - 62) * 0.35;
          if (!best || score > best.score) best = { score, p, yaw, pitch, fov: vf, kind, near: near0, door: sp.door, sees: { floor: +floorFrac.toFixed(2), keys: keySeen } };
        }
      }
    }
    if (!best) {   // nothing passes (a cupboard-sized room): stand at the label, face the longest view
      let yaw = 0, far = -1;
      for (let k = 0; k < 40; k++) { const a = k / 40 * Math.PI * 2, d = rayWall(c, [Math.sin(a), Math.cos(a)], segs); if (d > far) { far = d; yaw = a; } }
      best = { score: 0, p: c, yaw, pitch: -0.12, fov: 72, kind: 'in', near: 0.05, sees: { floor: 0, keys: {} } };
    }
    return {
      room: roomId, pos: [best.p[0], EYE, best.p[1]], yaw: best.yaw, pitch: best.pitch, fov: best.fov,
      near: +best.near.toFixed(3),          // a clip view hides the wall in front of it
      hide: best.kind === 'door' && best.door ? [best.door] : [],   // a doorway view: that door's leaf is pushed out of the way
      kind: best.kind, outside: best.kind !== 'in', score: +best.score.toFixed(1), sees: best.sees,
    };
  }

  // The room name to show. pick = { room, pos } is set when the user picks a room (from the map or the
  // list): that room is shown, even from a doorway view that stands just outside it, until the camera
  // moves away from where the pick put it. Otherwise: the room the camera stands in.
  function hereRoom(model, pos, pick) {
    if (!model) return null;
    if (pick && pick.room && Math.hypot(pos[0] - pick.pos[0], pos[1] - pick.pos[1]) < 0.05) {
      const r = model.rooms.find(x => x.id === pick.room); if (r) return r;
    }
    return model.rooms.find(r => M().inside(pos, r.polygon)) || null;
  }

  const api = { autoView, hereRoom, KEYS, rayWall, clear };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.BrixineCamera = api;
})(typeof window !== 'undefined' ? window : globalThis);
