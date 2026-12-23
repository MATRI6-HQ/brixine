// Room-size and door-width checks, shown live while editing. Advice only: nothing is blocked.
// Mirrors server/brixine/read/standards.py (the server recomputes these when a plan is confirmed,
// and a test checks that both give the same answers).
(function (root) {
  const G = root.PlanGeo || (typeof require !== 'undefined' ? require('./geometry.js') : null);

  const SOURCE = 'National Building Code of India 2016 (BIS), Part 3';
  const UNVERIFIED = 'value as commonly quoted from NBC 2016; clause not yet checked against the official text';
  const RULES = {
    habitable_main: [9.5, 2.4, 'the largest habitable room'],
    habitable: [7.5, 2.1, 'a habitable room'],
    kitchen: [5.0, 1.8, 'a kitchen'],
    bath: [1.8, 1.2, 'a bathroom'],
    wc: [1.1, 0.9, 'a WC'],
    bath_wc: [2.8, 1.2, 'a combined bathroom and WC'],
  };
  const DOOR_SOURCE = 'Common Indian residential practice (often quoted with NBC 2016)';
  const DOOR_UNVERIFIED = 'typical value, not a requirement we could confirm in the official NBC 2016 text';
  const DOOR_RULES = { entrance: [1.0, 'the main entrance door'], room: [0.9, 'a room door'], bath: [0.75, 'a bathroom or WC door'] };

  const set = s => new Set(s.split(' '));
  const HABITABLE = set('bedroom bed masterbedroom mbr mbed br guestroom childrenroom kidsroom living livingroom livingarea lr liv drawingroom drawing hall lounge family familyroom dining din dr diningarea study office');
  const KITCHEN = set('kitchen kit k drykitchen wetkitchen dirtykitchen');
  const BATH = set('bath bathroom bth ba');
  const WC = set('wc toilet tlt powder pdr powderroom');
  const BATH_WC = set('tb toiletbath commontoilet attachedtoilet');

  // Same as name_key() in server/brixine/read/text.py
  const QUOTES = { '’': "'", '‘': "'", '′': "'", '”': '"', '“': '"', '″': '"', '×': 'x', 'X': 'x', '*': 'x' };
  function nameKey(text) {
    let t = String(text || '').replace(/[’‘′”“″×X*]/g, c => QUOTES[c]).trim();
    const re = /\s*[-#]?\s*(\d+|[ivx]+)\s*$/i, m = t.match(re);
    if (m && t.replace(re, '').trim()) t = t.replace(re, '');
    return [...t.toLowerCase()].filter(c => /\p{L}/u.test(c)).join('');
  }

  function roomKind(name) {
    const key = nameKey(name);
    if (BATH_WC.has(key)) return 'bath_wc';
    if (KITCHEN.has(key)) return 'kitchen';
    if (BATH.has(key)) return 'bath';
    if (WC.has(key)) return 'wc';
    if (HABITABLE.has(key) || ['bedroom', 'living', 'dining', 'drawing'].some(h => key.includes(h))) return 'habitable';
    return null;
  }

  const toM = (v, units) => ({ mm: v / 1000, m: v, ft: v * 0.3048 })[units || ''] ?? null;
  const round2 = v => Math.round(v * 100) / 100;
  const fix = (v, n) => v.toFixed(n);
  const pyNum = v => (Number.isInteger(v) ? v.toFixed(1) : String(v));   // like Python's str(5.0) == '5.0'

  function widthM(room, plan) {
    const ppu = plan.scale && plan.scale.px_per_unit;
    if (!ppu || room.polygon.length !== 4) return null;
    const xs = room.polygon.map(p => p[0]), ys = room.polygon.map(p => p[1]);
    return toM(Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / ppu, plan.units);
  }

  function warn(code, room, text, required, measured) {
    return { code, level: 'warning', target: { type: 'room', id: room.id }, text, required, measured: round2(measured),
             source: SOURCE, verified: false, note: UNVERIFIED };
  }

  function checkRooms(plan) {
    if (!(plan.scale && plan.scale.px_per_unit) || !['m²', 'ft²'].includes(plan.area_unit)) return [];
    const toM2 = plan.area_unit === 'm²' ? 1 : 0.092903;
    const rooms = plan.rooms.map(r => [r, roomKind(r.name), ((r.area_override || r.area) || 0) * toM2]);
    const hab = rooms.filter(x => x[1] === 'habitable');
    const main = hab.length ? hab.reduce((a, b) => (b[2] > a[2] ? b : a))[0].id : null;
    const out = [];
    for (const [r, kind, area] of rooms) {
      if (!kind || area <= 0) continue;
      const rule = kind === 'habitable' && r.id === main ? 'habitable_main' : kind;
      const [minA, minW, label] = RULES[rule];
      if (area < minA - 0.05) out.push(warn('min_area', r, `${r.name} measures ${fix(area, 1)} m²; NBC 2016 asks at least ${pyNum(minA)} m² for ${label}.`, minA, area));
      const w = widthM(r, plan);
      if (w !== null && w < minW - 0.02) out.push(warn('min_width', r, `${r.name} is ${fix(w, 2)} m wide; NBC 2016 asks at least ${pyNum(minW)} m for ${label}.`, minW, w));
    }
    return out;
  }

  function doorKind(plan, door) {
    const seg = G.openingSegment(plan, door); if (!seg) return null;
    const wall = plan.walls.find(w => w.id === door.wall_id) || null;
    const [[ax, ay], [bx, by]] = seg, L = Math.hypot(bx - ax, by - ay) || 1;
    const nx = -(by - ay) / L, ny = (bx - ax) / L, cx = (ax + bx) / 2, cy = (ay + by) / 2;
    const off = (wall ? wall.thickness : 0) / 2 + Math.max(L * 0.35, 4);
    const sides = [1, -1].map(s => plan.rooms.find(r => r.polygon.length >= 3 && G.inside([cx + nx * off * s, cy + ny * off * s], r.polygon)) || null);
    const kinds = sides.map(r => (r ? roomKind(r.name) : null));
    if (kinds.some(k => k === 'bath' || k === 'wc' || k === 'bath_wc')) return 'bath';
    const outside = sides.filter(s => !s).length;
    return outside === 0 ? 'room' : outside === 1 ? 'entrance' : null;
  }

  function checkDoors(plan) {
    const ppu = plan.scale && plan.scale.px_per_unit;
    if (!ppu || !['m', 'mm', 'ft'].includes(plan.units)) return [];
    const doors = [];
    for (const o of plan.openings) {
      if (o.kind !== 'door') continue;
      const k = doorKind(plan, o), w = toM((o.width || 0) / ppu, plan.units);
      if (k && w) doors.push([o, k, w]);
    }
    const ent = doors.filter(d => d[1] === 'entrance');
    const main = ent.length ? ent.reduce((a, b) => (b[2] > a[2] ? b : a))[0].id : null;
    const out = [];
    for (const [o, k, w] of doors) {
      const rule = k !== 'entrance' || o.id === main ? k : 'room';
      const [need, label] = DOOR_RULES[rule];
      if (w < need - 0.02) out.push({ code: 'door_width', level: 'warning', target: { type: 'opening', id: o.id },
        text: `A door is ${fix(w, 2)} m wide; ${fix(need, 2)} m is usual for ${label}.`, required: need, measured: round2(w),
        source: DOOR_SOURCE, verified: false, note: DOOR_UNVERIFIED });
    }
    return out;
  }

  const CODES = new Set(['min_area', 'min_width', 'door_width']);
  const checkAll = plan => [...checkRooms(plan), ...checkDoors(plan)];
  // Reader warnings that aren't size/door checks (e.g. "not enclosed") are kept; checks are recomputed.
  const refresh = plan => [...(plan.warnings || []).filter(w => w && !CODES.has(w.code)), ...checkAll(plan)];

  const api = { checkAll, checkRooms, checkDoors, refresh, roomKind, nameKey, doorKind, RULES, DOOR_RULES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.PlanChecks = api;
})(typeof window !== 'undefined' ? window : globalThis);
