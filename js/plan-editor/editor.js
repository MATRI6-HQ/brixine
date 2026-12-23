// Phase 3: the 2D plan editor. Renders a brixine.plan/1 JSON as SVG and lets the user fix it.
// Coordinates are page-image pixels (same as the server), so the original upload lines up underneath.
(function () {
  const G = window.PlanGeo, NS = 'http://www.w3.org/2000/svg';
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clone = o => JSON.parse(JSON.stringify(o));
  const r1 = v => Math.round(v * 10) / 10;
  const SNAP = 10, JOIN = 1.5, ROOM_JOIN = 4;

  class PlanEditor {
    constructor(svg, { onChange = () => {}, onSelect = () => {}, onEditRoom = () => {} } = {}) {
      this.svg = svg; this.onChange = onChange; this.onSelect = onSelect; this.onEditRoom = onEditRoom;
      this.tool = 'select'; this.sel = null; this.drag = null; this.hoverRoom = null; this.locked = false;
      svg.addEventListener('pointerdown', e => this._down(e));
      svg.addEventListener('pointermove', e => this._move(e));
      svg.addEventListener('pointerup', e => this._up(e));
      svg.addEventListener('pointercancel', e => this._up(e));
      svg.addEventListener('dblclick', e => {
        const t = e.target.closest('[data-kind=room],[data-kind=label]');
        if (t) this.onEditRoom(t.dataset.id);
      });
    }

    load(plan) {
      this.plan = G.recomputeAreas(clone(plan));
      this.history = new PlanHistory(this.plan);
      this.sel = null; this.render(); this._emit();
    }

    // ---------------------------------------------------------------- edits (all undoable)
    apply(fn, { keepSel = true } = {}) {
      if (this.locked) return;
      const next = clone(this.plan);
      fn(next);
      G.recomputeAreas(next);
      if (this.history.commit(next)) { this.plan = next; if (!keepSel) this.sel = null; this._fixSel(); this.render(); this._emit(); }
    }
    undo() { const p = this.history.undo(); if (p) { this.plan = p; this._fixSel(); this.render(); this._emit(); } }
    redo() { const p = this.history.redo(); if (p) { this.plan = p; this._fixSel(); this.render(); this._emit(); } }

    setTool(t) { this.tool = t; this.svg.dataset.tool = t; this.render(); }
    select(sel) { this.sel = sel; this.render(); this.onSelect(sel); }
    highlightRoom(id) { this.hoverRoom = id; this.render(); }

    renameRoom(id, name) {
      this.apply(p => { const r = p.rooms.find(r => r.id === id); if (r) Object.assign(r, { name: name.slice(0, 80), name_confidence: 1, flag: false }); });
    }
    deleteSelected() {
      const s = this.sel; if (!s) return;
      this.apply(p => {
        if (s.kind === 'wall') { p.walls = p.walls.filter(w => w.id !== s.id); p.openings = p.openings.filter(o => o.wall_id !== s.id); }
        if (s.kind === 'opening') p.openings = p.openings.filter(o => o.id !== s.id);
        if (s.kind === 'room') p.rooms = p.rooms.filter(r => r.id !== s.id);
      }, { keepSel: false });
      this.onSelect(null);
    }
    markChecked() {
      const s = this.sel; if (!s) return;
      this.apply(p => {
        const x = this._find(p, s);
        if (x) { x.confidence = 1; if ('name_confidence' in x) x.name_confidence = 1; x.flag = false; }
      });
    }
    setOpeningKind(kind) {
      const s = this.sel; if (!s || s.kind !== 'opening') return;
      this.apply(p => { const o = this._find(p, s); if (o) Object.assign(o, { kind, confidence: 1, flag: false }); });
    }
    flipSwing() {
      const s = this.sel; if (!s || s.kind !== 'opening') return;
      this.apply(p => { const o = this._find(p, s); if (o) o.swing = o.swing === 'left' ? 'right' : 'left'; });
    }
    // "The selected wall is 4.2 m" -> scale. Returns an error message or null.
    setScaleFromWall(wallId, text) {
      const w = this.plan.walls.find(w => w.id === wallId);
      if (!w) return 'Select a wall first, then type its real length.';
      const L = G.parseLength(text);
      if (!L || L.value <= 0) return "Type a length like 4.2 m, 4200 mm or 13'6\".";
      this.apply(p => {
        p.units = L.unit;
        p.scale = { ...p.scale, px_per_unit: Math.round(G.dist(w.a, w.b) / L.value * 10000) / 10000, source: 'user', confidence: 1,
                    basis: `You set the wall ${wallId} to ${text.trim()}` };
      });
      return null;
    }
    setUnits(u) { this.apply(p => { p.units = u || null; }); }

    // ---------------------------------------------------------------- pointer handling
    _pt(e) {
      const pt = this.svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY;
      const q = pt.matrixTransform(this.svg.getScreenCTM().inverse());
      return [q.x, q.y];
    }
    _down(e) {
      if (this.locked || e.button > 0) return;
      const p = this._pt(e), t = e.target.closest('[data-kind]');
      if (this.tool === 'door' || this.tool === 'window') return this._addOpening(p);
      if (t && t.dataset.kind === 'handle') {
        e.preventDefault();
        this.svg.setPointerCapture(e.pointerId);
        const at = [+t.dataset.x, +t.dataset.y];
        this.drag = { at, from: at, moved: false };
        return;
      }
      if (t && t.dataset.kind !== 'label') this.select({ kind: t.dataset.kind, id: t.dataset.id });
      else if (t && t.dataset.kind === 'label') this.select({ kind: 'room', id: t.dataset.id });
      else this.select(null);
    }
    _move(e) {
      if (!this.drag) return;
      const p = this._snap(this._pt(e), this.drag.from);
      if (G.dist(p, this.drag.at) < 0.5) return;
      this._moveEndpoint(this.plan, this.drag.at, p);
      this.drag.at = p; this.drag.moved = true;
      G.recomputeAreas(this.plan); this.render(); this._emit(true);
    }
    _up() {
      if (!this.drag) return;
      const moved = this.drag.moved; this.drag = null;
      if (moved && this.history.commit(this.plan)) this._emit();
      this.render();
    }
    // Move every wall end and room corner that sits on `from` to `to`.
    _moveEndpoint(plan, from, to) {
      for (const w of plan.walls) for (const k of ['a', 'b']) if (G.dist(w[k], from) <= JOIN) w[k] = [r1(to[0]), r1(to[1])];
      for (const r of plan.rooms) r.polygon = r.polygon.map(v => (G.dist(v, from) <= ROOM_JOIN ? [r1(to[0]), r1(to[1])] : v));
      for (const w of plan.walls) if (w.flag && (G.dist(w.a, to) < 0.01 || G.dist(w.b, to) < 0.01)) { w.flag = false; w.confidence = 1; }
    }
    // Snap to other wall ends, then square up with the wall's other end (keeps walls straight).
    _snap(p, origin) {
      const ends = [];
      for (const w of this.plan.walls) for (const k of ['a', 'b']) if (G.dist(w[k], this.drag.at) > JOIN) ends.push(w[k]);
      let best = null, bd = SNAP;
      for (const q of ends) { const d = G.dist(p, q); if (d < bd) { bd = d; best = q; } }
      if (best) return [best[0], best[1]];
      const w = this.plan.walls.find(w => G.dist(w.a, this.drag.at) <= JOIN || G.dist(w.b, this.drag.at) <= JOIN);
      if (w) {
        const other = G.dist(w.a, this.drag.at) <= JOIN ? w.b : w.a;
        if (Math.abs(p[0] - other[0]) < 8) p = [other[0], p[1]];
        if (Math.abs(p[1] - other[1]) < 8) p = [p[0], other[1]];
      }
      return p;
    }
    _addOpening(p) {
      let best = null, bd = 28, bt = 0.5;
      for (const w of this.plan.walls) { const { t, d } = G.project(p, w.a, w.b); if (d < bd) { bd = d; best = w; bt = t; } }
      if (!best) { this.onSelect({ kind: 'hint', text: 'Click on a wall to place it.' }); return; }
      const kind = this.tool, L = G.dist(best.a, best.b);
      const width = Math.min(L * 0.8, G.pxForMetres(kind === 'door' ? 0.9 : 1.2, this.plan) || Math.max(24, Math.min(this.plan.image.width, this.plan.image.height) * 0.05));
      const half = width / 2 / L, t = Math.max(half, Math.min(1 - half, bt));
      const n = 1 + Math.max(0, ...this.plan.openings.map(o => +String(o.id).replace(/\D/g, '') || 0));
      const id = 'o' + n;
      this.apply(pl => pl.openings.push({ id, kind, wall_id: best.id, t: Math.round(t * 10000) / 10000, width: r1(width),
                                          a: null, b: null, swing: 'left', confidence: 1, flag: false }));
      this.select({ kind: 'opening', id });
    }

    // ---------------------------------------------------------------- rendering
    _find(p, s) { return s && ({ wall: p.walls, opening: p.openings, room: p.rooms }[s.kind] || []).find(x => x.id === s.id); }
    _fixSel() { if (this.sel && !this._find(this.plan, this.sel)) this.sel = null; }
    _emit(live) { this.onChange(this.plan, { live: !!live, canUndo: this.history.canUndo, canRedo: this.history.canRedo }); }
    _is(kind, id) { return this.sel && this.sel.kind === kind && this.sel.id === id; }

    render() {
      const p = this.plan; if (!p) return;
      const { width: W, height: H } = p.image, u = Math.max(W, H) / 1000;
      this.svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
      const out = [];
      out.push(`<rect class="paper" x="0" y="0" width="${W}" height="${H}"/>`);
      out.push('<g class="rooms">');
      for (const r of p.rooms) {
        const cls = ['room', r.flag && 'flag', this._is('room', r.id) && 'sel', this.hoverRoom === r.id && 'hover'].filter(Boolean).join(' ');
        out.push(`<polygon class="${cls}" data-kind="room" data-id="${esc(r.id)}" points="${r.polygon.map(v => v.join(',')).join(' ')}"/>`);
      }
      out.push('</g><g class="walls">');
      for (const w of p.walls) {
        const cls = ['wall', w.exterior && 'ext', w.flag && 'flag', this._is('wall', w.id) && 'sel'].filter(Boolean).join(' ');
        out.push(`<line class="${cls}" data-kind="wall" data-id="${esc(w.id)}" x1="${w.a[0]}" y1="${w.a[1]}" x2="${w.b[0]}" y2="${w.b[1]}" style="stroke-width:${Math.max(3 * u, w.thickness)}"/>`);
        out.push(`<line class="hit" data-kind="wall" data-id="${esc(w.id)}" x1="${w.a[0]}" y1="${w.a[1]}" x2="${w.b[0]}" y2="${w.b[1]}" style="stroke-width:${Math.max(18 * u, w.thickness + 10)}"/>`);
      }
      out.push('</g><g class="openings">');
      for (const o of p.openings) out.push(this._opening(p, o, u));
      out.push('</g><g class="labels">');
      for (const r of p.rooms) {
        const c = centroid(r.polygon), area = r.area_override ?? r.area;
        const fs = Math.max(11 * u, Math.min(22 * u, Math.sqrt(G.shoelace(r.polygon)) / 9));
        out.push(`<g class="label${r.flag ? ' flag' : ''}" data-kind="label" data-id="${esc(r.id)}" transform="translate(${c[0]},${c[1]})">
          <text class="nm" y="${-fs * 0.2}" style="font-size:${fs}px">${esc(r.name || 'Unnamed room')}</text>
          <text class="ar" y="${fs * 1.05}" style="font-size:${fs * 0.72}px">${area != null ? area.toFixed(1) + ' ' + esc(p.area_unit || '') : 'no scale'}</text></g>`);
      }
      out.push('</g>');
      if (this.sel && this.sel.kind === 'wall') {
        const w = p.walls.find(w => w.id === this.sel.id), len = w && G.fmtLength(G.dist(w.a, w.b), p);
        if (w && len) { const m = G.lerp(w.a, w.b, 0.5); out.push(`<g class="dimtag" transform="translate(${m[0]},${m[1]})"><rect x="${-34 * u}" y="${-30 * u}" width="${68 * u}" height="${20 * u}" rx="${3 * u}"/><text y="${-16 * u}" style="font-size:${12 * u}px">${esc(len)}</text></g>`); }
      }
      if (this.tool === 'select' && !this.locked) {
        out.push('<g class="handles">');
        const seen = new Set();
        for (const w of p.walls) for (const k of ['a', 'b']) {
          const key = w[k].map(Math.round).join(','); if (seen.has(key)) continue; seen.add(key);
          const on = this.sel && this.sel.kind === 'wall' && (w.id === this.sel.id);
          out.push(`<circle class="handle${on ? ' on' : ''}" data-kind="handle" data-x="${w[k][0]}" data-y="${w[k][1]}" cx="${w[k][0]}" cy="${w[k][1]}" r="${(on ? 7 : 4.5) * u}"/>`);
        }
        out.push('</g>');
      }
      out.push(this._scaleBar(p, W, H, u));
      this.svg.innerHTML = out.join('');
    }

    _opening(p, o, u) {
      const seg = G.openingSegment(p, o); if (!seg) return '';
      const [a, b] = seg, w = p.walls.find(w => w.id === o.wall_id), th = w ? Math.max(3 * u, w.thickness) : 6 * u;
      const cls = ['op', o.kind, o.flag && 'flag', this._is('opening', o.id) && 'sel'].filter(Boolean).join(' ');
      const id = esc(o.id), L = G.dist(a, b) || 1, nx = -(b[1] - a[1]) / L, ny = (b[0] - a[0]) / L;
      let g = `<g class="${cls}" data-kind="opening" data-id="${id}"><line class="gap" x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" style="stroke-width:${th + 2 * u}"/>`;
      if (o.kind === 'door') {
        const hinge = o.swing === 'right' ? b : a, free = o.swing === 'right' ? a : b, s = o.swing === 'right' ? -1 : 1;
        const leaf = [hinge[0] + nx * L * s, hinge[1] + ny * L * s];
        // arc centred on the hinge: pick the sweep direction from the turn free -> leaf (SVG y points down)
        const sweep = (free[0] - hinge[0]) * (leaf[1] - hinge[1]) - (free[1] - hinge[1]) * (leaf[0] - hinge[0]) > 0 ? 1 : 0;
        // invisible quarter-circle so a tap anywhere inside the swing selects the door
        g += `<path class="swing-hit" d="M${hinge[0]},${hinge[1]} L${free[0]},${free[1]} A${L},${L} 0 0 ${sweep} ${leaf[0]},${leaf[1]} Z"/>`;
        g += `<line class="leaf" x1="${hinge[0]}" y1="${hinge[1]}" x2="${leaf[0]}" y2="${leaf[1]}"/>`;
        g += `<path class="swing" d="M${free[0]},${free[1]} A${L},${L} 0 0 ${sweep} ${leaf[0]},${leaf[1]}"/>`;
      } else if (o.kind === 'window') {
        for (const k of [-0.3, 0.3]) g += `<line class="pane" x1="${a[0] + nx * th * k}" y1="${a[1] + ny * th * k}" x2="${b[0] + nx * th * k}" y2="${b[1] + ny * th * k}"/>`;
      }
      return g + `<line class="hit" x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" style="stroke-width:${Math.max(16 * u, th + 8)}"/></g>`;
    }

    _scaleBar(p, W, H, u) {
      const one = G.pxForMetres(1, p); if (!one) return '';
      let m = 1; for (const c of [1, 2, 5, 10]) if (c * one <= W * 0.22) m = c;
      const len = m * one, x = 24 * u, y = H - 24 * u, label = p.units === 'ft' ? `${(m * 3.28084).toFixed(1)} ft` : `${m} m`;
      return `<g class="scalebar"><rect x="${x}" y="${y - 6 * u}" width="${len / 2}" height="${6 * u}"/><rect class="alt" x="${x + len / 2}" y="${y - 6 * u}" width="${len / 2}" height="${6 * u}"/><text x="${x}" y="${y - 12 * u}" style="font-size:${11 * u}px">0</text><text x="${x + len}" y="${y - 12 * u}" style="font-size:${11 * u}px">${label}</text></g>`;
    }
  }

  function centroid(poly) {
    let x = 0, y = 0, a = 0;
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i], q = poly[(i + 1) % poly.length], c = p[0] * q[1] - q[0] * p[1];
      a += c; x += (p[0] + q[0]) * c; y += (p[1] + q[1]) * c;
    }
    if (Math.abs(a) < 1e-6) return poly.reduce((s, p) => [s[0] + p[0] / poly.length, s[1] + p[1] / poly.length], [0, 0]);
    return [x / (3 * a), y / (3 * a)];
  }

  window.PlanEditor = PlanEditor;
})();
