// Step 03: the interactive 2D plan editor. Renders a brixine.plan/1 JSON as SVG and lets the user fix it.
// Coordinates are page-image pixels (same as the server), so the original upload lines up underneath.
// Plain JS, no libraries. Mouse, pen and touch (pinch to zoom, two fingers to pan).
(function () {
  const G = window.PlanGeo;
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clone = o => JSON.parse(JSON.stringify(o));
  const r1 = v => Math.round(v * 10) / 10;
  const pt1 = p => [r1(p[0]), r1(p[1])];
  const JOIN = 1.5, ROOM_JOIN = 4, DRAG_START = 4;   // DRAG_START in screen pixels
  const coarse = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

  class PlanEditor {
    constructor(svg, opts = {}) {
      this.svg = svg;
      this.on = Object.assign({ change() {}, select() {}, editRoom() {}, measure() {}, tool() {}, view() {} }, opts);
      this.tool = 'select'; this.sel = null; this.hoverRoom = null; this.locked = false;
      this.snapOn = true; this.dims = true; this.overlay = { href: null, opacity: 0.3 };
      this.view = null; this.drag = null; this.pointers = new Map(); this.pinch = null;
      this.draw = null;        // wall / room / measure in progress: { pts: [...], cursor }
      this.measureLine = null; // last measured line, for "set scale"
      this.snapMark = null;
      svg.addEventListener('pointerdown', e => this._down(e));
      svg.addEventListener('pointermove', e => this._move(e));
      svg.addEventListener('pointerup', e => this._up(e));
      svg.addEventListener('pointercancel', e => this._up(e, true));
      svg.addEventListener('pointerleave', () => { if (!this.drag && this.draw) { this.draw.cursor = null; this.render(); } });
      svg.addEventListener('wheel', e => this._wheel(e), { passive: false });
      svg.addEventListener('dblclick', e => this._dbl(e));
      svg.addEventListener('contextmenu', e => { if (this.draw) { e.preventDefault(); this.finishDraw(); } });
      if (typeof ResizeObserver === 'function') new ResizeObserver(() => this.render()).observe(svg);
    }

    load(plan, { keepView = false } = {}) {
      this.plan = G.recomputeAreas(clone(plan));
      this.history = new PlanHistory(this.plan);
      this.sel = null; this.draw = null; this.measureLine = null;
      if (!keepView || !this.view) this.fit(false);
      this.render(); this._emit();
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

    setTool(t) {
      this.tool = t; this.svg.dataset.tool = t; this.draw = null; this.snapMark = null;
      if (t !== 'measure') this.measureLine = null;
      this.render(); this.on.tool(t);
    }
    select(sel) { this.sel = sel; this.render(); this.on.select(sel); }
    highlightRoom(id) { this.hoverRoom = id; this.render(); }
    setSnap(v) { this.snapOn = !!v; }
    setDims(v) { this.dims = !!v; this.render(); }
    setOverlay(href) { this.overlay.href = href || null; this.render(); }
    setOverlayOpacity(v) { this.overlay.opacity = Math.max(0, Math.min(1, +v)); this.render(); }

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
      this.on.select(null);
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
    toggleExterior() {
      const s = this.sel; if (!s || s.kind !== 'wall') return;
      this.apply(p => { const w = this._find(p, s); if (w) w.exterior = !w.exterior; });
    }
    // Typed sizes ("3.6 m"). Each returns an error message or null.
    setWallLength(text) {
      const s = this.sel, w = s && s.kind === 'wall' && this._find(this.plan, s);
      if (!w) return 'Select a wall first.';
      const px = G.pxForText(text, this.plan);
      if (!px) return this.plan.scale.px_per_unit ? "Type a length like 3.6 m or 12'." : 'Set the scale first.';
      const L = G.dist(w.a, w.b) || 1, nb = pt1([w.a[0] + (w.b[0] - w.a[0]) / L * px, w.a[1] + (w.b[1] - w.a[1]) / L * px]);
      const from = w.b.slice();
      this.apply(p => this._moveEndpoint(p, from, nb));
      return null;
    }
    setWallThickness(text) {
      const s = this.sel, w = s && s.kind === 'wall' && this._find(this.plan, s);
      if (!w) return 'Select a wall first.';
      const px = G.pxForText(text, this.plan);
      if (!px) return this.plan.scale.px_per_unit ? 'Type a thickness like 230 mm or 0.23 m.' : 'Set the scale first.';
      this.apply(p => { const x = this._find(p, s); x.thickness = r1(px); });
      return null;
    }
    setOpeningWidth(text) {
      const s = this.sel, o = s && s.kind === 'opening' && this._find(this.plan, s);
      if (!o) return 'Select a door or window first.';
      const px = G.pxForText(text, this.plan);
      if (!px) return this.plan.scale.px_per_unit ? 'Type a width like 0.9 m.' : 'Set the scale first.';
      const w = this.plan.walls.find(w => w.id === o.wall_id), L = w ? G.dist(w.a, w.b) : Infinity;
      if (px > L) return 'That is wider than its wall.';
      this.apply(p => {
        const x = this._find(p, s); x.width = r1(px);
        if (w) { const half = px / 2 / L; x.t = Math.round(Math.max(half, Math.min(1 - half, x.t ?? 0.5)) * 10000) / 10000; }
      });
      return null;
    }
    // "The selected wall is 4.2 m" -> scale. Returns an error message or null.
    setScaleFromWall(wallId, text) {
      const w = this.plan.walls.find(w => w.id === wallId);
      if (!w) return 'Select a wall first, then type its real length.';
      return this._setScale(G.dist(w.a, w.b), text, `You set the wall ${wallId} to ${String(text).trim()}`);
    }
    // The line marked with the Measure tool is `text` long -> scale.
    setScaleFromMeasure(text) {
      if (!this.measureLine) return 'Mark a line on the plan first: click its two ends.';
      const err = this._setScale(G.dist(this.measureLine.a, this.measureLine.b), text, `You marked a line of ${String(text).trim()}`);
      if (!err) { this.measureLine = null; this.render(); }
      return err;
    }
    _setScale(px, text, basis) {
      const sc = G.scaleFromLength(px, text);
      if (!sc) return "Type a length like 4.2 m, 4200 mm or 13'6\".";
      this.apply(p => { p.units = sc.units; p.scale = { ...p.scale, px_per_unit: sc.px_per_unit, source: 'user', confidence: 1, basis }; });
      return null;
    }
    setUnits(u) { this.apply(p => { p.units = u || null; }); }

    flagged() {
      const p = this.plan; if (!p) return [];
      return [...p.rooms.filter(x => x.flag).map(x => ({ kind: 'room', id: x.id })),
              ...p.walls.filter(x => x.flag).map(x => ({ kind: 'wall', id: x.id })),
              ...p.openings.filter(x => x.flag || x.kind === 'opening').map(x => ({ kind: 'opening', id: x.id }))];
    }
    // Select the next item marked as unsure and bring it into view.
    nextFlagged() {
      const list = this.flagged(); if (!list.length) return null;
      const i = this.sel ? list.findIndex(s => s.kind === this.sel.kind && s.id === this.sel.id) : -1;
      const s = list[(i + 1) % list.length];
      this.select(s); this.zoomTo(s);
      return s;
    }

    // ---------------------------------------------------------------- view: zoom and pan
    fit(render = true) {
      const { width: W, height: H } = this.plan.image, m = Math.max(W, H) * 0.03;
      this.view = { x: -m, y: -m, w: W + 2 * m, h: H + 2 * m };
      if (render) this.render();
    }
    zoom(f, at) {
      const v = this.view; if (!v) return;
      const { width: W, height: H } = this.plan.image, big = Math.max(W, H);
      const nw = Math.max(big / 60, Math.min(big * 4, v.w / f)), k = nw / v.w;
      const c = at || [v.x + v.w / 2, v.y + v.h / 2];
      this.view = { x: c[0] - (c[0] - v.x) * k, y: c[1] - (c[1] - v.y) * k, w: v.w * k, h: v.h * k };
      this.render(); this.on.view(this.view);
    }
    zoomTo(s) {
      const p = this.plan, x = this._find(p, s); if (!x) return;
      const pts = s.kind === 'room' ? x.polygon : s.kind === 'wall' ? [x.a, x.b] : (G.openingSegment(p, x) || []);
      if (!pts.length) return;
      const xs = pts.map(q => q[0]), ys = pts.map(q => q[1]), big = Math.max(p.image.width, p.image.height);
      const w = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), big / 8) * 2.2;
      const cx = (Math.max(...xs) + Math.min(...xs)) / 2, cy = (Math.max(...ys) + Math.min(...ys)) / 2;
      const ar = this._aspect();
      this.view = { x: cx - w / 2, y: cy - w / ar / 2, w, h: w / ar };
      this.render();
    }
    _aspect() { const r = this.svg.getBoundingClientRect(); return r.width && r.height ? r.width / r.height : 4 / 3; }
    // plan pixels per screen pixel (the SVG keeps its aspect ratio, so the larger ratio wins)
    _upp() {
      const r = this.svg.getBoundingClientRect(), v = this.view;
      return r.width && r.height ? Math.max(v.w / r.width, v.h / r.height) : v.w / 800;
    }

    // ---------------------------------------------------------------- pointer handling
    _pt(e) {
      const m = this.svg.getScreenCTM(); if (!m) return [0, 0];
      const pt = this.svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY;
      const q = pt.matrixTransform(m.inverse());
      return [q.x, q.y];
    }
    _tol() { return (coarse() ? 18 : 10) * this._upp(); }
    _grid() { return G.pxForMetres(0.05, this.plan) || 0; }
    _snap(p, opts = {}) {
      const r = G.snapPoint(p, this.plan, { tol: this._tol(), grid: this._grid(), on: this.snapOn && !this._alt, ...opts });
      this.snapMark = r.kind && r.kind !== 'grid' ? { p: r.p, kind: r.kind } : null;
      return pt1(r.p);
    }

    _wheel(e) {
      e.preventDefault();
      const f = Math.exp(-(e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY) * 0.0015);
      this.zoom(f, this._pt(e));
    }

    _down(e) {
      if (!this.plan) return;
      // No follow-up mouse events: on phones they would steal focus from the room-name box.
      // A typing box that is open elsewhere is closed (and saved) by blurring it on purpose.
      e.preventDefault();
      const ae = document.activeElement;
      if (ae && ae !== document.body && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName)) ae.blur();
      this._alt = e.altKey;
      this.pointers.set(e.pointerId, [e.clientX, e.clientY]);
      try { this.svg.setPointerCapture(e.pointerId); } catch {}
      if (this.pointers.size === 2) {               // two fingers: pinch zoom + pan, cancel any drag
        if (this.drag && this.drag.moved) { this.plan = clone(this.history.present); G.recomputeAreas(this.plan); }
        this.drag = null;
        const [a, b] = [...this.pointers.values()];
        this.pinch = { d: Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], view: { ...this.view } };
        return;
      }
      if (this.pointers.size > 2) return;
      if (e.button === 1 || (e.button === 0 && this._space)) return this._startPan(e);
      if (e.button > 0) return;
      const p = this._pt(e), t = e.target.closest('[data-kind]');
      if (this.locked) return this._startPan(e);
      if (this.tool === 'door' || this.tool === 'window') return this._addOpening(p);
      if (this.tool === 'wall' || this.tool === 'room' || this.tool === 'measure') return this._drawClick(p, e);
      // select tool
      const kind = t && t.dataset.kind;
      if (kind === 'handle' || kind === 'vertex') {
        e.preventDefault();
        const at = [+t.dataset.x, +t.dataset.y];
        this.drag = { mode: kind === 'handle' ? 'joint' : 'vertex', at, room: t.dataset.room, i: +t.dataset.i, start: [e.clientX, e.clientY], moved: false };
        return;
      }
      if (kind === 'wall' || kind === 'opening') {
        this.select({ kind, id: t.dataset.id });
        this.drag = { mode: kind, id: t.dataset.id, p0: p, start: [e.clientX, e.clientY], base: clone(this.plan), moved: false };
        return;
      }
      if (kind === 'room' || kind === 'label') {
        const was = this._is('room', t.dataset.id);
        this.select({ kind: 'room', id: t.dataset.id });
        if (was) { this.drag = { mode: 'room', id: t.dataset.id, p0: p, start: [e.clientX, e.clientY], base: clone(this.plan), moved: false }; return; }
        return this._startPan(e, true);
      }
      this.select(null);
      this._startPan(e);
    }
    _startPan(e, quiet) { this.drag = { mode: 'pan', start: [e.clientX, e.clientY], view: { ...this.view }, moved: false, quiet }; }

    _move(e) {
      if (!this.plan) return;
      if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, [e.clientX, e.clientY]);
      if (this.pinch && this.pointers.size === 2) return this._pinchMove();
      const d = this.drag;
      if (!d) {                                       // hover while drawing: preview follows the pointer
        if (this.draw) { this._alt = e.altKey; this.draw.cursor = this._snap(this._pt(e), { anchor: this.draw.pts.at(-1) || null }); this.render(); }
        return;
      }
      const sx = e.clientX - d.start[0], sy = e.clientY - d.start[1];
      if (!d.moved && Math.hypot(sx, sy) < DRAG_START) return;
      d.moved = true;
      this._alt = e.altKey;
      if (d.mode === 'pan') {
        const k = this._upp();
        this.view = { ...d.view, x: d.view.x - sx * k, y: d.view.y - sy * k };
        this.render(); return;
      }
      const p = this._pt(e);
      if (d.mode === 'joint') {
        const q = this._snap(p, { exclude: [d.at], anchor: this._otherEnd(d.at) });
        if (G.dist(q, d.at) < 0.05) return;
        this._moveEndpoint(this.plan, d.at, q); d.at = q;
      } else if (d.mode === 'vertex') {
        const r = this.plan.rooms.find(r => r.id === d.room); if (!r) return;
        const q = this._snap(p, { exclude: [r.polygon[d.i]] });
        r.polygon[d.i] = q;
      } else if (d.mode === 'wall') this._dragWall(d, p, e.shiftKey);
      else if (d.mode === 'opening') this._dragOpening(d, p);
      else if (d.mode === 'room') this._dragRoom(d, p);
      G.recomputeAreas(this.plan); this.render(); this._emit(true);
    }

    _up(e, cancel) {
      this.pointers.delete(e.pointerId);
      if (this.pinch) { if (this.pointers.size < 2) { this.pinch = null; this.on.view(this.view); } return; }
      const d = this.drag; if (!d) return;
      this.drag = null; this.snapMark = null;
      if (d.mode === 'pan') { if (!d.moved && !d.quiet && this.sel) this.select(null); this.on.view(this.view); return; }
      if (cancel && d.moved) { this.plan = clone(this.history.present); G.recomputeAreas(this.plan); this.render(); this._emit(); return; }
      if (d.moved) {
        for (const w of this.plan.walls) if (d.mode === 'joint' && (G.dist(w.a, d.at) < 0.01 || G.dist(w.b, d.at) < 0.01) && w.flag) { w.flag = false; w.confidence = 1; }
        if (this.history.commit(this.plan)) this._emit();
      }
      this.render();
    }

    _pinchMove() {
      const [a, b] = [...this.pointers.values()], P = this.pinch;
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const r = this.svg.getBoundingClientRect(), v0 = P.view, big = Math.max(this.plan.image.width, this.plan.image.height);
      const k0 = Math.max(v0.w / r.width, v0.h / r.height);
      const nw = Math.max(big / 60, Math.min(big * 4, v0.w * P.d / d)), k1 = k0 * nw / v0.w;
      // the plan point under the first midpoint stays under the fingers
      const ox = (r.width - v0.w / k0) / 2, oy = (r.height - v0.h / k0) / 2;
      const px = v0.x + (P.mid[0] - r.left - ox) * k0, py = v0.y + (P.mid[1] - r.top - oy) * k0;
      const nh = v0.h * nw / v0.w, ox1 = (r.width - nw / k1) / 2, oy1 = (r.height - nh / k1) / 2;
      this.view = { x: px - (mid[0] - r.left - ox1) * k1, y: py - (mid[1] - r.top - oy1) * k1, w: nw, h: nh };
      this.render();
    }

    _dbl(e) {
      if (this.draw) { e.preventDefault(); this.finishDraw(); return; }
      const t = e.target.closest('[data-kind=room],[data-kind=label]');
      if (t && this.tool === 'select') this.on.editRoom(t.dataset.id);
    }

    // ---------------------------------------------------------------- drawing tools
    _drawClick(p, e) {
      const d = this.draw || (this.draw = { pts: [], cursor: null });
      const last = d.pts.at(-1) || null;
      const q = this._snap(p, { anchor: last });
      if (this.tool === 'measure') {
        if (d.pts.length === 0) { d.pts.push(q); this.measureLine = null; }
        else {
          this.measureLine = { a: d.pts[0], b: q }; this.draw = null;
          this.on.measure(G.dist(this.measureLine.a, this.measureLine.b), G.fmtLength(G.dist(this.measureLine.a, this.measureLine.b), this.plan));
        }
        this.render(); return;
      }
      if (this.tool === 'room' && d.pts.length >= 3 && G.dist(q, d.pts[0]) < this._tol()) { this.finishDraw(); return; }
      if (last && G.dist(q, last) < this._tol() * 0.5) {            // tap on the last point again: finish
        if (e.detail >= 2 || this.tool === 'wall') this.finishDraw();
        return;
      }
      if (this.tool === 'wall' && last) {
        const id = G.nextId(this.plan.walls, 'w'), th = r1(G.defaultThickness(this.plan));
        this.apply(pl => pl.walls.push({ id, a: last, b: q, thickness: th, exterior: false, confidence: 1, flag: false }));
      }
      this.draw = d; d.pts.push(q); d.cursor = q;
      this.render();
    }
    // Esc / double-click / Enter / right-click: end the wall chain, or close the room outline.
    finishDraw() {
      const d = this.draw; this.draw = null; this.snapMark = null;
      if (d && this.tool === 'room') {
        const pts = d.pts.filter((q, i) => i === 0 || G.dist(q, d.pts[i - 1]) > 0.5);
        if (pts.length >= 3 && G.shoelace(pts) > 4) {
          const id = G.nextId(this.plan.rooms, 'r'), n = this.plan.rooms.length + 1;
          this.apply(pl => pl.rooms.push({ id, name: `Room ${n}`, polygon: pts, confidence: 1, name_confidence: 1, flag: false }));
          this.select({ kind: 'room', id });
          this.on.editRoom(id);
        }
      }
      this.render();
    }
    cancelDraw() { this.draw = null; this.measureLine = null; this.snapMark = null; this.render(); }

    _addOpening(p) {
      let best = null, bd = Math.max(this._tol() * 2, 12), bt = 0.5;
      for (const w of this.plan.walls) { const { t, d } = G.project(p, w.a, w.b); if (d < bd) { bd = d; best = w; bt = t; } }
      if (!best) { this.on.select({ kind: 'hint', text: 'Tap on a wall to place it.' }); return; }
      const kind = this.tool, L = G.dist(best.a, best.b);
      const width = Math.min(L * 0.8, G.pxForMetres(kind === 'door' ? 0.9 : 1.2, this.plan) || Math.max(24, Math.min(this.plan.image.width, this.plan.image.height) * 0.05));
      const half = width / 2 / L, t = Math.max(half, Math.min(1 - half, bt));
      const id = G.nextId(this.plan.openings, 'o');
      this.apply(pl => pl.openings.push({ id, kind, wall_id: best.id, t: Math.round(t * 10000) / 10000, width: r1(width),
                                          a: null, b: null, swing: 'left', confidence: 1, flag: false }));
      this.select({ kind: 'opening', id });
    }

    // ---------------------------------------------------------------- dragging items
    _otherEnd(at) {
      const w = this.plan.walls.find(w => G.dist(w.a, at) <= JOIN || G.dist(w.b, at) <= JOIN);
      return w ? (G.dist(w.a, at) <= JOIN ? w.b : w.a) : null;
    }
    // Move every wall end and room corner that sits on `from` to `to`.
    _moveEndpoint(plan, from, to) {
      for (const w of plan.walls) for (const k of ['a', 'b']) if (G.dist(w[k], from) <= JOIN) w[k] = pt1(to);
      for (const r of plan.rooms) r.polygon = r.polygon.map(v => (G.dist(v, from) <= ROOM_JOIN ? pt1(to) : v));
    }
    // A wall slides sideways (Shift: any direction); walls joined to it stretch to follow.
    _dragWall(d, p, free) {
      const base = d.base, w0 = base.walls.find(w => w.id === d.id); if (!w0) return;
      let dx = p[0] - d.p0[0], dy = p[1] - d.p0[1];
      if (!free) {
        const L = G.dist(w0.a, w0.b) || 1, nx = -(w0.b[1] - w0.a[1]) / L, ny = (w0.b[0] - w0.a[0]) / L, s = dx * nx + dy * ny;
        dx = nx * s; dy = ny * s;
      }
      const g = this.snapOn && !this._alt ? this._grid() : 0;
      if (g) { const a = [w0.a[0] + dx, w0.a[1] + dy]; dx += Math.round(a[0] / g) * g - a[0]; dy += Math.round(a[1] / g) * g - a[1]; if (!free) { const L = G.dist(w0.a, w0.b) || 1, nx = -(w0.b[1] - w0.a[1]) / L, ny = (w0.b[0] - w0.a[0]) / L, s = dx * nx + dy * ny; dx = nx * s; dy = ny * s; } }
      const plan = clone(base);
      for (const end of [w0.a, w0.b]) this._moveEndpoint(plan, end, [end[0] + dx, end[1] + dy]);
      this.plan = plan;
    }
    // A door or window slides along its wall, or jumps to another wall it is dragged onto.
    _dragOpening(d, p) {
      const o = this.plan.openings.find(o => o.id === d.id); if (!o) return;
      let w = this.plan.walls.find(w => w.id === o.wall_id), best = w, bt = w ? G.project(p, w.a, w.b).t : 0.5;
      let bd = w ? G.project(p, w.a, w.b).d : Infinity;
      for (const x of this.plan.walls) { const { t, d: dd } = G.project(p, x.a, x.b); if (dd < bd - this._tol()) { bd = dd; best = x; bt = t; } }
      if (!best) return;
      const L = G.dist(best.a, best.b) || 1;
      if (o.width > L) return;
      const half = o.width / 2 / L;
      o.wall_id = best.id; o.a = null; o.b = null;
      o.t = Math.round(Math.max(half, Math.min(1 - half, bt)) * 10000) / 10000;
    }
    _dragRoom(d, p) {
      const r0 = d.base.rooms.find(r => r.id === d.id), r = this.plan.rooms.find(r => r.id === d.id); if (!r0 || !r) return;
      let dx = p[0] - d.p0[0], dy = p[1] - d.p0[1];
      const g = this.snapOn && !this._alt ? this._grid() : 0;
      if (g) { dx = Math.round(dx / g) * g; dy = Math.round(dy / g) * g; }
      r.polygon = r0.polygon.map(v => pt1([v[0] + dx, v[1] + dy]));
    }

    // ---------------------------------------------------------------- rendering
    _find(p, s) { return s && ({ wall: p.walls, opening: p.openings, room: p.rooms }[s.kind] || []).find(x => x.id === s.id); }
    _fixSel() { if (this.sel && !this._find(this.plan, this.sel)) this.sel = null; }
    _emit(live) { this.on.change(this.plan, { live: !!live, canUndo: this.history.canUndo, canRedo: this.history.canRedo }); }
    _is(kind, id) { return this.sel && this.sel.kind === kind && this.sel.id === id; }

    render() {
      const p = this.plan; if (!p || !this.view) return;
      const { width: W, height: H } = p.image, v = this.view, u = this._upp();
      this.svg.setAttribute('viewBox', `${v.x} ${v.y} ${v.w} ${v.h}`);
      const out = [];
      out.push(`<rect class="paper" x="0" y="0" width="${W}" height="${H}"/>`);
      if (this.overlay.href && this.overlay.opacity > 0)
        out.push(`<image class="orig" href="${esc(this.overlay.href)}" x="0" y="0" width="${W}" height="${H}" opacity="${this.overlay.opacity}" preserveAspectRatio="none"/>`);
      out.push('<g class="rooms">');
      for (const r of p.rooms) {
        const cls = ['room', r.flag && 'flag', this._is('room', r.id) && 'sel', this.hoverRoom === r.id && 'hover'].filter(Boolean).join(' ');
        out.push(`<polygon class="${cls}" data-kind="room" data-id="${esc(r.id)}" points="${r.polygon.map(q => q.join(',')).join(' ')}"/>`);
      }
      out.push('</g><g class="walls">');
      for (const w of p.walls) {
        const cls = ['wall', w.exterior && 'ext', w.flag && 'flag', this._is('wall', w.id) && 'sel'].filter(Boolean).join(' ');
        out.push(`<line class="${cls}" data-kind="wall" data-id="${esc(w.id)}" x1="${w.a[0]}" y1="${w.a[1]}" x2="${w.b[0]}" y2="${w.b[1]}" style="stroke-width:${Math.max(2.5 * u, w.thickness)}"/>`);
      }
      for (const w of p.walls)
        out.push(`<line class="hit" data-kind="wall" data-id="${esc(w.id)}" x1="${w.a[0]}" y1="${w.a[1]}" x2="${w.b[0]}" y2="${w.b[1]}" style="stroke-width:${Math.max((coarse() ? 26 : 14) * u, w.thickness + 6 * u)}"/>`);
      out.push('</g><g class="openings">');
      for (const o of p.openings) out.push(this._opening(p, o, u));
      out.push('</g>');
      if (this.dims) out.push(this._dims(p, u));
      out.push('<g class="labels">');
      for (const r of p.rooms) {
        const c = G.centroid(r.polygon), area = r.area_override ?? r.area;
        const fs = Math.max(11 * u, Math.min(22 * u, Math.sqrt(G.shoelace(r.polygon)) / 9));
        out.push(`<g class="label${r.flag ? ' flag' : ''}" data-kind="label" data-id="${esc(r.id)}" transform="translate(${c[0]},${c[1]})">
          <text class="nm" y="${-fs * 0.2}" style="font-size:${fs}px">${esc(r.name || 'Unnamed room')}</text>
          <text class="ar" y="${fs * 1.05}" style="font-size:${fs * 0.72}px">${area != null ? area.toFixed(1) + ' ' + esc(p.area_unit || '') : 'no scale'}</text></g>`);
      }
      out.push('</g>');
      if (this.sel && this.sel.kind === 'wall') {
        const w = p.walls.find(w => w.id === this.sel.id), len = w && G.fmtLength(G.dist(w.a, w.b), p);
        if (w && len) out.push(this._tag(G.lerp(w.a, w.b, 0.5), len, u, -22));
      }
      if (!this.locked && this.tool === 'select') out.push(this._handles(p, u));
      out.push(this._drawing(p, u));
      if (this.snapMark) out.push(`<circle class="snapmark ${this.snapMark.kind}" cx="${this.snapMark.p[0]}" cy="${this.snapMark.p[1]}" r="${7 * u}"/>`);
      out.push(this._scaleBar(p, u));
      this.svg.innerHTML = out.join('');
    }

    _tag(at, text, u, dy = 0) {
      const w = (text.length * 7.4 + 14) * u;
      return `<g class="dimtag" transform="translate(${at[0]},${at[1] + dy * u})"><rect x="${-w / 2}" y="${-10 * u}" width="${w}" height="${20 * u}" rx="${3 * u}"/><text y="${4.5 * u}" style="font-size:${12 * u}px">${esc(text)}</text></g>`;
    }

    // wall lengths written along each wall, outside the plan's centre
    _dims(p, u) {
      if (!p.scale.px_per_unit || !p.units || !p.walls.length) return '';
      const xs = p.walls.flatMap(w => [w.a[0], w.b[0]]), ys = p.walls.flatMap(w => [w.a[1], w.b[1]]);
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
      const out = ['<g class="dims">'];
      for (const w of p.walls) {
        const L = G.dist(w.a, w.b); if (L < 46 * u) continue;
        const text = G.fmtLength(L, p); if (!text) continue;
        const m = G.lerp(w.a, w.b, 0.5);
        let nx = -(w.b[1] - w.a[1]) / L, ny = (w.b[0] - w.a[0]) / L;
        if ((m[0] - cx) * nx + (m[1] - cy) * ny < 0) { nx = -nx; ny = -ny; }
        const off = w.thickness / 2 + 9 * u;
        let ang = Math.atan2(w.b[1] - w.a[1], w.b[0] - w.a[0]) * 180 / Math.PI;
        if (ang > 90) ang -= 180; if (ang <= -90) ang += 180;
        out.push(`<text transform="translate(${m[0] + nx * off},${m[1] + ny * off}) rotate(${ang})" dy="${3.5 * u}" style="font-size:${10.5 * u}px">${esc(text)}</text>`);
      }
      return out.join('') + '</g>';
    }

    _handles(p, u) {
      const out = ['<g class="handles">'], seen = new Set(), r = (coarse() ? 5 : 4.5) * u, hit = (coarse() ? 16 : 8) * u;   // small dot, big touch target
      const sw = this.sel && this.sel.kind === 'wall' ? p.walls.find(w => w.id === this.sel.id) : null;
      for (const w of p.walls) for (const k of ['a', 'b']) {
        const key = w[k].map(Math.round).join(','); if (seen.has(key)) continue; seen.add(key);
        const on = sw && (G.dist(sw.a, w[k]) < JOIN || G.dist(sw.b, w[k]) < JOIN);
        out.push(`<circle class="handle-hit" data-kind="handle" data-x="${w[k][0]}" data-y="${w[k][1]}" cx="${w[k][0]}" cy="${w[k][1]}" r="${hit}"/>` +
                 `<circle class="handle${on ? ' on' : ''}" cx="${w[k][0]}" cy="${w[k][1]}" r="${on ? r * 1.35 : r}"/>`);
      }
      const sr = this.sel && this.sel.kind === 'room' ? p.rooms.find(x => x.id === this.sel.id) : null;
      if (sr) sr.polygon.forEach((q, i) => out.push(`<circle class="handle-hit" data-kind="vertex" data-room="${esc(sr.id)}" data-i="${i}" data-x="${q[0]}" data-y="${q[1]}" cx="${q[0]}" cy="${q[1]}" r="${hit}"/>` +
        `<rect class="vertex" x="${q[0] - r}" y="${q[1] - r}" width="${2 * r}" height="${2 * r}"/>`));
      return out.join('') + '</g>';
    }

    _drawing(p, u) {
      const out = [];
      const ml = this.measureLine;
      if (ml) {
        const len = G.fmtLength(G.dist(ml.a, ml.b), p);
        out.push(`<g class="measure"><line x1="${ml.a[0]}" y1="${ml.a[1]}" x2="${ml.b[0]}" y2="${ml.b[1]}"/><circle cx="${ml.a[0]}" cy="${ml.a[1]}" r="${4 * u}"/><circle cx="${ml.b[0]}" cy="${ml.b[1]}" r="${4 * u}"/></g>`);
        out.push(this._tag(G.lerp(ml.a, ml.b, 0.5), len || `${Math.round(G.dist(ml.a, ml.b))} px`, u, -18));
      }
      const d = this.draw; if (!d || !d.pts.length) return out.join('');
      const pts = d.cursor ? [...d.pts, d.cursor] : d.pts, last = d.pts.at(-1);
      if (this.tool === 'room') {
        out.push(`<polygon class="draft-room" points="${pts.map(q => q.join(',')).join(' ')}"/>`);
        out.push(`<circle class="draft-start" cx="${d.pts[0][0]}" cy="${d.pts[0][1]}" r="${(coarse() ? 11 : 7) * u}"/>`);
      } else if (d.cursor) {
        const th = this.tool === 'wall' ? Math.max(2.5 * u, G.defaultThickness(p)) : 2 * u;
        out.push(`<line class="draft-${this.tool}" x1="${last[0]}" y1="${last[1]}" x2="${d.cursor[0]}" y2="${d.cursor[1]}" style="stroke-width:${th}"/>`);
      }
      for (const q of d.pts) out.push(`<circle class="draft-pt" cx="${q[0]}" cy="${q[1]}" r="${3.5 * u}"/>`);
      if (d.cursor && last) {
        const len = G.fmtLength(G.dist(last, d.cursor), p);
        if (len && G.dist(last, d.cursor) > 20 * u) out.push(this._tag(G.lerp(last, d.cursor, 0.5), len, u, -18));
      }
      return out.join('');
    }

    _opening(p, o, u) {
      const seg = G.openingSegment(p, o); if (!seg) return '';
      const [a, b] = seg, w = p.walls.find(w => w.id === o.wall_id), th = w ? Math.max(2.5 * u, w.thickness) : 6 * u;
      const cls = ['op', o.kind, o.flag && 'flag', this._is('opening', o.id) && 'sel'].filter(Boolean).join(' ');
      const id = esc(o.id), L = G.dist(a, b) || 1, nx = -(b[1] - a[1]) / L, ny = (b[0] - a[0]) / L;
      let g = `<g class="${cls}" data-kind="opening" data-id="${id}"><line class="gap" x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" style="stroke-width:${th + 2 * u}"/>`;
      if (o.kind === 'door') {
        const hinge = o.swing === 'right' ? b : a, free = o.swing === 'right' ? a : b, s = o.swing === 'right' ? -1 : 1;
        const leaf = [hinge[0] + nx * L * s, hinge[1] + ny * L * s];
        const sweep = (free[0] - hinge[0]) * (leaf[1] - hinge[1]) - (free[1] - hinge[1]) * (leaf[0] - hinge[0]) > 0 ? 1 : 0;
        g += `<path class="swing-hit" d="M${hinge[0]},${hinge[1]} L${free[0]},${free[1]} A${L},${L} 0 0 ${sweep} ${leaf[0]},${leaf[1]} Z"/>`;
        g += `<line class="leaf" x1="${hinge[0]}" y1="${hinge[1]}" x2="${leaf[0]}" y2="${leaf[1]}"/>`;
        g += `<path class="swing" d="M${free[0]},${free[1]} A${L},${L} 0 0 ${sweep} ${leaf[0]},${leaf[1]}"/>`;
      } else if (o.kind === 'window') {
        for (const k of [-0.3, 0.3]) g += `<line class="pane" x1="${a[0] + nx * th * k}" y1="${a[1] + ny * th * k}" x2="${b[0] + nx * th * k}" y2="${b[1] + ny * th * k}"/>`;
      } else {
        g += `<line class="unsure" x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}"/>`;
      }
      return g + `<line class="hit" x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" style="stroke-width:${Math.max((coarse() ? 26 : 16) * u, th + 8 * u)}"/></g>`;
    }

    // a scale bar pinned to the bottom-left of the view, sized in real units
    _scaleBar(p, u) {
      const one = G.pxForMetres(1, p); if (!one) return '';
      const v = this.view, maxLen = Math.min(v.w * 0.25, 220 * u);
      let m = 0.5; for (const c of [0.5, 1, 2, 5, 10, 20, 50]) if (c * one <= maxLen) m = c;
      const len = m * one, x = v.x + 18 * u, y = v.y + v.h - 18 * u;
      const label = p.units === 'ft' ? `${(m * 3.28084).toFixed(1)} ft` : `${m} m`;
      return `<g class="scalebar"><rect class="bg" x="${x - 8 * u}" y="${y - 26 * u}" width="${len + 16 * u}" height="${34 * u}" rx="${3 * u}"/><rect x="${x}" y="${y - 6 * u}" width="${len / 2}" height="${6 * u}"/><rect class="alt" x="${x + len / 2}" y="${y - 6 * u}" width="${len / 2}" height="${6 * u}"/><text x="${x}" y="${y - 11 * u}" style="font-size:${10.5 * u}px">0</text><text x="${x + len}" y="${y - 11 * u}" style="font-size:${10.5 * u}px">${label}</text></g>`;
    }
  }

  window.PlanEditor = PlanEditor;
})();
