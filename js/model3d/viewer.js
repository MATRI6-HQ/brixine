// Step 04 viewer: draws the model from js/model3d/build.js with three.js (vendor/three.min.js).
// Views: dollhouse (orbit), top, walk (eye level, wall collision) and room (a still camera for step 07).
// Renders only when something changes, so it stays light on phones.
(function () {
  const T = window.THREE, M = window.BrixineModel;
  const mobile = matchMedia('(pointer: coarse)').matches || Math.min(screen.width, screen.height) < 700;

  /* ------------------------------------------------------------ procedural textures (made here, no files) */
  function canvasTex(size, draw, metres) {
    const c = document.createElement('canvas'); c.width = c.height = size;
    draw(c.getContext('2d'), size);
    const t = new T.CanvasTexture(c);
    t.wrapS = t.wrapT = T.RepeatWrapping; t.colorSpace = T.SRGBColorSpace; t.anisotropy = 4;
    t.repeat.set(1 / metres, 1 / metres);
    return t;
  }
  let seed = 7;
  const rnd = () => ((seed = Math.imul(1664525, seed) + 1013904223 >>> 0) / 4294967296);
  function noise(g, s, n, a, scale = 1) {
    for (let i = 0; i < n; i++) { const v = rnd(); g.fillStyle = `rgba(${v > .5 ? 255 : 0},${v > .5 ? 255 : 0},${v > .5 ? 255 : 0},${a * rnd()})`; g.fillRect(rnd() * s, rnd() * s, scale * (1 + rnd() * 2), scale * (1 + rnd() * 2)); }
  }
  const TEX = {
    wood: () => canvasTex(1024, (g, s) => {             // planks 0.2 m x 1.6 m, texture covers 1.6 m
      g.fillStyle = '#fff'; g.fillRect(0, 0, s, s);
      const rows = 8, h = s / rows;
      for (let r = 0; r < rows; r++) {
        const off = (r % 3) * s / 3;
        for (let k = -1; k < 2; k++) {
          const x0 = off + k * s, base = 225 + rnd() * 30;
          g.fillStyle = `rgb(${base},${base},${base})`; g.fillRect(x0, r * h, s, h);
          for (let i = 0; i < 26; i++) { g.strokeStyle = `rgba(0,0,0,${0.03 + rnd() * 0.05})`; g.lineWidth = 1 + rnd() * 2; g.beginPath(); const y = r * h + rnd() * h; g.moveTo(x0, y); g.bezierCurveTo(x0 + s * .3, y + rnd() * 8 - 4, x0 + s * .6, y + rnd() * 8 - 4, x0 + s, y + rnd() * 6 - 3); g.stroke(); }
          g.fillStyle = 'rgba(0,0,0,.28)'; g.fillRect(x0, r * h, 2, h);
        }
        g.fillStyle = 'rgba(0,0,0,.22)'; g.fillRect(0, r * h, s, 2);
      }
    }, 1.6),
    tile: () => canvasTex(512, (g, s) => {              // 0.6 m tiles, texture covers 1.2 m
      g.fillStyle = '#f4f4f4'; g.fillRect(0, 0, s, s);
      for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) { const v = 238 + rnd() * 14; g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(i * s / 2 + 2, j * s / 2 + 2, s / 2 - 4, s / 2 - 4); }
      noise(g, s, 900, 0.05);
      g.fillStyle = 'rgba(0,0,0,.18)'; for (let i = 0; i <= 2; i++) { g.fillRect(i * s / 2 - 1.5, 0, 3, s); g.fillRect(0, i * s / 2 - 1.5, s, 3); }
    }, 1.2),
    stone: () => canvasTex(512, (g, s) => {             // honed stone with soft veins, covers 2 m
      g.fillStyle = '#ededeb'; g.fillRect(0, 0, s, s); noise(g, s, 2500, 0.06, 2);
      for (let i = 0; i < 7; i++) { g.strokeStyle = `rgba(90,90,90,${0.05 + rnd() * 0.08})`; g.lineWidth = 1 + rnd() * 2; g.beginPath(); let x = rnd() * s, y = 0; g.moveTo(x, y); while (y < s) { x += rnd() * 40 - 20; y += 20 + rnd() * 30; g.lineTo(x, y); } g.stroke(); }
    }, 2),
    plaster: () => canvasTex(512, (g, s) => { g.fillStyle = '#f5f5f5'; g.fillRect(0, 0, s, s); noise(g, s, 4000, 0.025, 1.5); }, 2.5),
    fabric: () => canvasTex(256, (g, s) => { g.fillStyle = '#eee'; g.fillRect(0, 0, s, s); for (let i = 0; i < s; i += 3) { g.fillStyle = `rgba(0,0,0,${0.03 + rnd() * 0.03})`; g.fillRect(i, 0, 1, s); g.fillRect(0, i, s, 1); } }, 0.3),
  };

  /* ------------------------------------------------------------ palette (step 06 styles can change it) */
  const DEFAULT_PALETTE = {
    wall: '#ece6dc', ceiling: '#f6f3ee', wood: '#b98a5e', tile: '#e4e0d8', stone: '#d9d4cb', slab: '#cfc8bc', ground: '#c9c3b5',
    frame: '#3b3f44', door: '#a77b52', fabric: '#8f9a92', fabric2: '#c9b9a3', cushion: '#e9e1d3', woodF: '#9a6c45', woodDark: '#4a3a2e',
    woodLight: '#d8c3a5', metal: '#2f3236', stoneF: '#e8e4dc', rug: '#b9a184', accent: '#a03617', plant: '#4f6b45',
  };
  const CLASS_COLOR = { wall: 0xff0000, floor: 0x00ff00, ceiling: 0x0000ff, door: 0xffff00, window: 0x00ffff, furniture: 0xff00ff };

  class ModelViewer {
    constructor(host, opts = {}) {
      this.host = host; this.opts = opts; this.mode = 'dollhouse'; this.palette = { ...DEFAULT_PALETTE };
      this.canvas = document.createElement('canvas'); this.canvas.className = 'm3-canvas'; this.canvas.tabIndex = 0;
      this.canvas.setAttribute('aria-label', '3D model of your plan. Drag to turn, scroll or pinch to zoom.');
      host.append(this.canvas);
      this.labels = document.createElement('div'); this.labels.className = 'm3-labels'; host.append(this.labels);
      const r = this.renderer = new T.WebGLRenderer({ canvas: this.canvas, antialias: true, powerPreference: 'high-performance' });
      r.setPixelRatio(Math.min(devicePixelRatio || 1, mobile ? 1.5 : 2));
      r.outputColorSpace = T.SRGBColorSpace; r.toneMapping = T.ACESFilmicToneMapping; r.toneMappingExposure = 1.05;
      r.shadowMap.enabled = true; r.shadowMap.type = T.PCFSoftShadowMap; r.shadowMap.autoUpdate = false;
      this.scene = new T.Scene();
      this.camera = new T.PerspectiveCamera(45, 1, 0.05, 400);
      this.env();
      this.hemi = new T.HemisphereLight(0xf3f6ff, 0xd8cdbd, 0.9);
      this.sun = new T.DirectionalLight(0xfff1dc, 2.4);
      this.sun.castShadow = true; this.sun.shadow.mapSize.set(mobile ? 1024 : 2048, mobile ? 1024 : 2048);
      this.sun.shadow.bias = -0.0004; this.sun.shadow.normalBias = 0.03; this.sun.shadow.radius = 3;
      this.scene.add(this.hemi, this.sun, this.sun.target);
      this.root = new T.Group(); this.scene.add(this.root);
      this.tex = Object.fromEntries(Object.keys(TEX).map(k => [k, TEX[k]()]));
      this.mats = this.makeMaterials();
      this.orbit = { yaw: -0.75, pitch: 0.72, dist: 20, target: new T.Vector3() };
      this.walk = { pos: [0, 0], yaw: 0, pitch: -0.05, eye: 1.6, fov: 62 };
      this.keys = new Set(); this.dirty = true; this.showFurniture = opts.furniture !== false;
      this.bindInput(); this.applyTheme();
      addEventListener('brixine:theme', () => { this.applyTheme(); this.request(); });
      this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(host);
      this.resize(); this.loop = this.loop.bind(this); requestAnimationFrame(this.loop);
    }

    env() {   // soft studio reflections from a tiny procedural room (no image files)
      const pm = new T.PMREMGenerator(this.renderer), s = new T.Scene();
      const box = new T.Mesh(new T.BoxGeometry(10, 6, 10), new T.MeshBasicMaterial({ color: 0x8a8580, side: T.BackSide }));
      s.add(box);
      const panel = (x, y, z, w, h, c, ry = 0, rx = 0) => { const m = new T.Mesh(new T.PlaneGeometry(w, h), new T.MeshBasicMaterial({ color: c })); m.position.set(x, y, z); m.rotation.set(rx, ry, 0); s.add(m); };
      panel(0, 2.9, 0, 6, 6, 0xffffff, 0, Math.PI / 2); panel(-4.9, 1.5, 0, 4, 2.4, 0xfff2df, Math.PI / 2); panel(4.9, 1.2, 1, 3, 2, 0xd9e6ff, -Math.PI / 2);
      this.scene.environment = pm.fromScene(s, 0.04).texture;
      pm.dispose();
    }

    makeMaterials() {
      const P = this.palette, t = this.tex;
      const std = (o) => new T.MeshStandardMaterial({ roughness: 0.85, metalness: 0, envMapIntensity: 0.6, ...o });
      return {
        wall: std({ color: P.wall, map: t.plaster, roughness: 0.92 }),
        skirting: std({ color: P.woodDark, roughness: 0.6 }),
        floor_wood: std({ color: P.wood, map: t.wood, roughness: 0.55, envMapIntensity: 0.9 }),
        floor_tile: std({ color: P.tile, map: t.tile, roughness: 0.35, envMapIntensity: 1 }),
        floor_stone: std({ color: P.stone, map: t.stone, roughness: 0.4, envMapIntensity: 1 }),
        slab: std({ color: P.slab, roughness: 0.95 }),
        ceiling: std({ color: P.ceiling, roughness: 0.95 }),
        glass: new T.MeshStandardMaterial({ color: 0xcfe6ee, roughness: 0.05, metalness: 0.1, transparent: true, opacity: 0.22, depthWrite: false, envMapIntensity: 1.6 }),
        frame: std({ color: P.frame, roughness: 0.45, metalness: 0.3 }),
        door: std({ color: P.door, roughness: 0.5 }), doorframe: std({ color: P.woodLight, roughness: 0.55 }),
        ground: std({ color: P.ground, roughness: 1 }),
        // furniture
        fabric: std({ color: P.fabric, map: t.fabric, roughness: 0.95 }), fabric2: std({ color: P.fabric2, map: t.fabric, roughness: 0.95 }),
        cushion: std({ color: P.cushion, map: t.fabric, roughness: 0.95 }), white: std({ color: '#f1efe9', map: t.fabric, roughness: 0.9 }),
        wood: std({ color: P.woodF, roughness: 0.5 }), woodDark: std({ color: P.woodDark, roughness: 0.5 }), woodLight: std({ color: P.woodLight, roughness: 0.55 }),
        metal: std({ color: P.metal, roughness: 0.35, metalness: 0.8 }), steel: std({ color: '#c9ccce', roughness: 0.3, metalness: 0.7 }),
        brass: std({ color: '#b08a4a', roughness: 0.3, metalness: 0.9 }), stone: std({ color: P.stoneF, map: t.stone, roughness: 0.3 }),
        ceramic: std({ color: '#f7f7f5', roughness: 0.15, envMapIntensity: 1.2 }), mirror: std({ color: '#dfe7ea', roughness: 0.02, metalness: 1 }),
        glassP: new T.MeshStandardMaterial({ color: 0xdfeff2, roughness: 0.05, transparent: true, opacity: 0.18, depthWrite: false }),
        screen: std({ color: '#111315', roughness: 0.2, metalness: 0.2 }), shade: std({ color: '#f3ead9', roughness: 0.9, emissive: '#3a2f1e' }),
        rug: std({ color: P.rug, map: t.fabric, roughness: 1 }), plant: std({ color: P.plant, roughness: 0.8 }), pot: std({ color: '#d7cdbd', roughness: 0.7 }),
        books: std({ color: '#7d6a58', roughness: 0.8 }),
      };
    }
    setPalette(p) {
      Object.assign(this.palette, DEFAULT_PALETTE, p || {});
      const P = this.palette, m = this.mats, set = (k, c) => m[k] && m[k].color.set(c);
      set('wall', P.wall); set('ceiling', P.ceiling); set('floor_wood', P.wood); set('floor_tile', P.tile); set('floor_stone', P.stone);
      set('frame', P.frame); set('door', P.door); set('fabric', P.fabric); set('fabric2', P.fabric2); set('cushion', P.cushion);
      set('wood', P.woodF); set('woodDark', P.woodDark); set('woodLight', P.woodLight); set('skirting', P.woodDark); set('metal', P.metal);
      set('stone', P.stoneF); set('rug', P.rug); set('plant', P.plant);
      this.request(true);
    }

    applyTheme() {
      const light = document.documentElement.dataset.theme === 'light';
      this.bg = new T.Color(light ? 0xe9e3d8 : 0x152031);
      this.sky = new T.Color(0xdfe9f0);
      this.scene.background = this.mode === 'walk' || this.mode === 'room' ? this.sky : this.bg;
      if (this.ground) this.ground.material.color.set(light ? '#d8d0c1' : '#2a3648');
      this.fogFor();
    }

    /* ------------------------------------------------------------ build */
    load(plan, opts = {}) {
      this.clear();
      const model = this.model = M.build(plan, { heights: opts.heights, furniture: true });
      if (!model) return null;
      const g = model.groups;
      for (const [k, grp] of Object.entries(g)) {
        if (!grp.pos.length) continue;
        const geo = new T.BufferGeometry();
        geo.setAttribute('position', new T.Float32BufferAttribute(grp.pos, 3));
        geo.setAttribute('normal', new T.Float32BufferAttribute(grp.nor, 3));
        geo.setAttribute('uv', new T.Float32BufferAttribute(grp.uv, 2));
        const mesh = new T.Mesh(geo, this.mats[k]);
        mesh.userData.cls = grp.cls; mesh.userData.key = k;
        mesh.castShadow = k !== 'glass' && !k.startsWith('floor') && k !== 'slab';
        mesh.receiveShadow = k !== 'glass';
        if (k === 'ceiling') { this.ceiling = mesh; mesh.visible = false; }
        this.root.add(mesh);
      }
      // ground outside the house
      const s = Math.max(model.size.x, model.size.z) * 4 + 20;
      this.ground = new T.Mesh(new T.PlaneGeometry(s, s), this.mats.ground.clone());
      this.ground.rotation.x = -Math.PI / 2; this.ground.position.y = -0.121; this.ground.receiveShadow = true; this.ground.userData.cls = 'floor';
      this.root.add(this.ground); this.applyTheme();
      this.furniture = this.buildFurniture(model.furniture); this.furniture.visible = this.showFurniture; this.root.add(this.furniture);
      // sun from the south-west, its shadow box fitted to the house
      const R = Math.hypot(model.size.x, model.size.z) / 2 + 2;
      this.sun.position.set(-R * 0.9, R * 1.6, R * 0.7); this.sun.target.position.set(0, 0, 0);
      Object.assign(this.sun.shadow.camera, { left: -R, right: R, top: R, bottom: -R, near: 0.5, far: R * 5 });
      this.sun.shadow.camera.updateProjectionMatrix(); this.renderer.shadowMap.needsUpdate = true;
      // labels
      this.labels.innerHTML = model.rooms.map(r => `<span data-id="${r.id}">${esc(r.name || 'Room')}</span>`).join('');
      this.labelEls = [...this.labels.children];
      this.orbit.dist = Math.max(model.size.x, model.size.z) * 1.35 + 4; this.orbit.target.set(0, 0, 0);
      if (!this.walkPlaced) this.placeWalker();
      this.setMode(this.mode); this.request(true);
      return model;
    }
    clear() {
      for (const o of [...this.root.children]) { this.root.remove(o); o.traverse(x => { if (x.geometry) x.geometry.dispose(); }); }
      if (this.ground) this.ground.material.dispose();
      this.ceiling = null; this.model = null;
    }
    // Furniture: every part transformed and merged into one mesh per material (few draw calls).
    buildFurniture(items) {
      const grp = new T.Group(), acc = {};
      const unitBox = new T.BoxGeometry(1, 1, 1).toNonIndexed(), unitCyl = new T.CylinderGeometry(1, 1, 1, 18).toNonIndexed();
      const mItem = new T.Matrix4(), mPart = new T.Matrix4(), q = new T.Quaternion(), e = new T.Euler();
      for (const it of items) {
        mItem.compose(new T.Vector3(it.center[0], 0, it.center[1]), q.setFromEuler(e.set(0, it.angle, 0)), new T.Vector3(1, 1, 1));
        for (const p of it.parts) {
          const geo = (p.shape === 'cyl' ? unitCyl : unitBox).clone();
          const scale = p.shape === 'cyl' ? new T.Vector3(1, 1, 1) : new T.Vector3(...p.size);
          if (p.shape === 'cyl') {   // radius top / bottom
            const pos = geo.attributes.position;
            for (let i = 0; i < pos.count; i++) { const top = pos.getY(i) > 0, r = top ? p.size[0] : p.size[2]; pos.setXYZ(i, pos.getX(i) * r, pos.getY(i) * p.size[1], pos.getZ(i) * r); }
            geo.computeVertexNormals();
          }
          const pq = new T.Quaternion().setFromEuler(new T.Euler(p.rotX ? Math.PI / 2 : 0, p.rot || 0, 0));
          mPart.compose(new T.Vector3(...p.pos), pq, scale);
          geo.applyMatrix4(new T.Matrix4().multiplyMatrices(mItem, mPart));
          (acc[p.mat] ||= []).push(geo);
        }
      }
      for (const [mat, list] of Object.entries(acc)) {
        const n = list.reduce((s, g) => s + g.attributes.position.count, 0);
        const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3);
        let o = 0;
        for (const g of list) { pos.set(g.attributes.position.array, o * 3); nor.set(g.attributes.normal.array, o * 3); o += g.attributes.position.count; g.dispose(); }
        const geo = new T.BufferGeometry(); geo.setAttribute('position', new T.BufferAttribute(pos, 3)); geo.setAttribute('normal', new T.BufferAttribute(nor, 3));
        const uv = new Float32Array(n * 2); for (let i = 0; i < n; i++) { uv[i * 2] = pos[i * 3] + pos[i * 3 + 2]; uv[i * 2 + 1] = pos[i * 3 + 1]; }
        geo.setAttribute('uv', new T.BufferAttribute(uv, 2));
        const mesh = new T.Mesh(geo, this.mats[mat] || this.mats.wood); mesh.castShadow = mat !== 'rug' && mat !== 'glassP'; mesh.receiveShadow = true; mesh.userData.cls = 'furniture';
        grp.add(mesh);
      }
      return grp;
    }
    setFurniture(on) { this.showFurniture = on; if (this.furniture) this.furniture.visible = on; this.request(true); }

    /* ------------------------------------------------------------ views */
    setMode(mode) {
      this.mode = mode;
      const inside = mode === 'walk' || mode === 'room';
      if (this.ceiling) this.ceiling.visible = inside;
      this.scene.background = inside ? this.sky : this.bg;
      this.camera.fov = inside ? this.walk.fov : mode === 'top' ? 35 : 45;
      // indoors the sun mostly comes through the windows; the sky light fills the room
      this.hemi.intensity = inside ? 1.7 : 0.9; this.renderer.toneMappingExposure = inside ? 1.15 : 1.05;
      this.canvas.dataset.mode = mode; this.fogFor();
      this.renderer.shadowMap.needsUpdate = true;
      this.request();
    }
    // Fade the ground into the background outside, so its edge never shows.
    fogFor() {
      const m = this.model, inside = this.mode === 'walk' || this.mode === 'room';
      if (!m) return;
      const R = Math.max(m.size.x, m.size.z);
      this.scene.fog = new T.Fog(inside ? this.sky : this.bg, inside ? R * 1.5 + 15 : R * 1.6 + 8, inside ? R * 4 + 40 : R * 3.2 + 30);
    }
    placeWalker() {   // start in the biggest room, at a sensible spot
      const m = this.model; if (!m || !m.rooms.length) return;
      const r = m.rooms.slice().sort((a, b) => b.area - a.area)[0];
      const v = this.autoView(r.id);
      if (v) Object.assign(this.walk, { pos: [v.pos[0], v.pos[2]], yaw: v.yaw, pitch: -0.05 });
      this.walkPlaced = true;
    }
    // A good still camera for one room: tries spots near the corners and edges, and headings all
    // round; keeps the one that sees the most floor (and windows and doors) from inside the room.
    autoView(roomId) {
      const m = this.model, room = m && m.rooms.find(r => r.id === roomId); if (!room) return null;
      const poly = room.polygon, c = room.label, fovH = 1.25, inset = 0.45;
      const samples = [];
      const xs = poly.map(p => p[0]), zs = poly.map(p => p[1]);
      for (let x = Math.min(...xs); x <= Math.max(...xs); x += 0.35) for (let z = Math.min(...zs); z <= Math.max(...zs); z += 0.35) if (M.inside([x, z], poly)) samples.push([x, z]);
      const feats = m.openings.filter(o => poly.some((p, i) => M.distSeg(o.center, p, poly[(i + 1) % poly.length]).d < 0.4));
      const spots = [];
      for (let i = 0; i < poly.length; i++) {
        const p = poly[i], q = poly[(i + 1) % poly.length];
        for (const t of [0.12, 0.5, 0.88]) {
          const e = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t], d = [c[0] - e[0], c[1] - e[1]], L = Math.hypot(...d) || 1;
          const s = [e[0] + d[0] / L * inset * (t === 0.5 ? 1.2 : 1.6), e[1] + d[1] / L * inset * (t === 0.5 ? 1.2 : 1.6)];
          if (M.inside(s, poly)) spots.push(M.collide(s, 0.3, m.segments));
        }
      }
      let best = null;
      for (const s of spots) {
        if (!M.inside(s, poly)) continue;
        for (let k = 0; k < 32; k++) {
          const yaw = k / 32 * Math.PI * 2, f = [Math.sin(yaw), Math.cos(yaw)];
          let score = 0;
          for (const p of samples) {
            const v = [p[0] - s[0], p[1] - s[1]], L = Math.hypot(...v); if (L < 0.6) continue;
            const a = Math.acos(Math.max(-1, Math.min(1, (v[0] * f[0] + v[1] * f[1]) / L)));
            if (a < fovH / 2) score += Math.min(L, 6);
          }
          for (const o of feats) {
            const v = [o.center[0] - s[0], o.center[1] - s[1]], L = Math.hypot(...v) || 1;
            if (Math.acos(Math.max(-1, Math.min(1, (v[0] * f[0] + v[1] * f[1]) / L))) < fovH / 2) score += o.kind === 'window' ? 14 : 6;
          }
          if (!best || score > best.score) best = { score, s, yaw };
        }
      }
      if (!best) best = { s: c, yaw: 0 };
      // yaw 0 looks along +z; three cameras look down -z, so heading = yaw + PI
      return { room: roomId, pos: [best.s[0], 1.45, best.s[1]], yaw: best.yaw, pitch: -0.1, fov: 62 };
    }
    setView(v) {   // a camera from autoView() or a saved one
      this.walk.pos = [v.pos[0], v.pos[2]]; this.walk.eye = v.pos[1]; this.walk.yaw = v.yaw; this.walk.pitch = v.pitch ?? -0.1; this.walk.fov = v.fov || 62;
      this.setMode('room');
    }
    getView() { return { pos: [this.walk.pos[0], this.walk.eye, this.walk.pos[1]], yaw: this.walk.yaw, pitch: this.walk.pitch, fov: this.walk.fov }; }
    setFov(f) { this.walk.fov = Math.max(40, Math.min(90, f)); this.camera.fov = this.walk.fov; this.request(); }

    updateCamera() {
      const cam = this.camera;
      if (this.mode === 'walk' || this.mode === 'room') {
        const w = this.walk, f = [Math.sin(w.yaw) * Math.cos(w.pitch), Math.sin(w.pitch), Math.cos(w.yaw) * Math.cos(w.pitch)];
        cam.position.set(w.pos[0], w.eye, w.pos[1]); cam.up.set(0, 1, 0);
        cam.lookAt(w.pos[0] + f[0], w.eye + f[1], w.pos[1] + f[2]);
        cam.fov = w.fov;
      } else {
        const o = this.orbit, pitch = this.mode === 'top' ? Math.PI / 2 - 0.0001 : o.pitch, yaw = this.mode === 'top' ? 0 : o.yaw;
        const fit = Math.max(1, 1.3 / Math.max(0.3, cam.aspect));   // portrait screens: step back so the house fits
        const dist = (this.mode === 'top' ? o.dist * 1.25 : o.dist) * fit;
        cam.position.set(o.target.x + dist * Math.cos(pitch) * Math.sin(yaw), o.target.y + dist * Math.sin(pitch), o.target.z + dist * Math.cos(pitch) * Math.cos(yaw));
        cam.up.set(0, 1, 0); if (this.mode === 'top') cam.up.set(0, 0, -1);
        cam.lookAt(o.target);
      }
      cam.updateProjectionMatrix();
    }

    /* ------------------------------------------------------------ input: mouse, touch, keys */
    bindInput() {
      const c = this.canvas, pts = new Map();
      let last = null, pinch = null;
      c.addEventListener('pointerdown', e => { c.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); last = [e.clientX, e.clientY, e.button, e.shiftKey]; if (pts.size === 2) pinch = this.pinchState(pts); });
      c.addEventListener('pointermove', e => {
        if (!pts.has(e.pointerId)) return;
        const prev = pts.get(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]);
        if (pts.size === 2 && pinch) { const now = this.pinchState(pts); this.zoomBy(pinch.d / now.d); this.panBy(now.c[0] - pinch.c[0], now.c[1] - pinch.c[1]); pinch = now; return; }
        const dx = e.clientX - prev[0], dy = e.clientY - prev[1];
        if (this.mode === 'walk' || this.mode === 'room') { this.walk.yaw -= dx * 0.005; this.walk.pitch = Math.max(-1.2, Math.min(1.2, this.walk.pitch - dy * 0.004)); }
        else if (this.mode === 'top' || last[2] === 2 || last[3]) this.panBy(dx, dy);
        else { this.orbit.yaw -= dx * 0.006; this.orbit.pitch = Math.max(0.12, Math.min(1.45, this.orbit.pitch + dy * 0.005)); }
        this.request(); this.opts.onMove && this.opts.onMove();
      });
      const up = e => { pts.delete(e.pointerId); if (pts.size < 2) pinch = null; };
      c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
      c.addEventListener('contextmenu', e => e.preventDefault());
      c.addEventListener('wheel', e => {
        e.preventDefault();
        if (this.mode === 'walk' || this.mode === 'room') this.step(e.deltaY < 0 ? 0.4 : -0.4, 0); else this.zoomBy(Math.exp(e.deltaY * 0.0012));
      }, { passive: false });
      c.addEventListener('keydown', e => { const k = e.key.toLowerCase(); if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'q', 'e'].includes(k)) { e.preventDefault(); this.keys.add(k); this.request(); } });
      c.addEventListener('keyup', e => this.keys.delete(e.key.toLowerCase()));
      c.addEventListener('blur', () => this.keys.clear());
    }
    pinchState(pts) { const [a, b] = [...pts.values()]; return { d: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, c: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] }; }
    zoomBy(f) {
      if (this.mode === 'walk' || this.mode === 'room') { this.step((1 - f) * 3, 0); return; }
      const m = this.model, max = m ? Math.max(m.size.x, m.size.z) * 3 + 10 : 80;
      this.orbit.dist = Math.max(3, Math.min(max, this.orbit.dist * f)); this.request();
    }
    panBy(dx, dy) {
      if (this.mode === 'walk' || this.mode === 'room') return;
      const s = this.orbit.dist / this.canvas.clientHeight * 0.9, yaw = this.mode === 'top' ? 0 : this.orbit.yaw;
      const right = [Math.cos(yaw), -Math.sin(yaw)], fwd = [-Math.sin(yaw), -Math.cos(yaw)];
      this.orbit.target.x -= (right[0] * dx - fwd[0] * dy) * s; this.orbit.target.z -= (right[1] * dx - fwd[1] * dy) * s;
      const b = this.model && this.model.bounds;
      if (b) { this.orbit.target.x = Math.max(b.minX, Math.min(b.maxX, this.orbit.target.x)); this.orbit.target.z = Math.max(b.minZ, Math.min(b.maxZ, this.orbit.target.z)); }
      this.request();
    }
    // Walk: forward/back and sideways in metres, stopped by walls.
    step(fwd, side) {
      if (!this.model) return;
      const w = this.walk, f = [Math.sin(w.yaw), Math.cos(w.yaw)], r = [-f[1], f[0]];
      const want = [w.pos[0] + f[0] * fwd - r[0] * side, w.pos[1] + f[1] * fwd - r[1] * side];
      w.pos = M.collide(want, 0.28, this.model.segments);
      const b = this.model.bounds; w.pos[0] = Math.max(b.minX - 3, Math.min(b.maxX + 3, w.pos[0])); w.pos[1] = Math.max(b.minZ - 3, Math.min(b.maxZ + 3, w.pos[1]));
      this.request(); this.opts.onMove && this.opts.onMove();
    }
    turn(a) { this.walk.yaw += a; this.request(); this.opts.onMove && this.opts.onMove(); }

    /* ------------------------------------------------------------ frame loop */
    request(shadows) { this.dirty = true; if (shadows) this.renderer.shadowMap.needsUpdate = true; }
    resize() {
      const w = this.host.clientWidth || 1, h = this.host.clientHeight || 1;
      this.renderer.setSize(w, h, false); this.camera.aspect = w / h; this.request();
    }
    loop(t) {
      requestAnimationFrame(this.loop);
      const dt = Math.min(0.05, (t - (this.lastT || t)) / 1000); this.lastT = t;
      if (this.keys.size && (this.mode === 'walk' || this.mode === 'room')) {
        const k = this.keys, sp = 2.2 * dt;
        const f = (k.has('w') || k.has('arrowup') ? 1 : 0) - (k.has('s') || k.has('arrowdown') ? 1 : 0);
        const s = (k.has('d') ? 1 : 0) - (k.has('a') ? 1 : 0);
        const turn = (k.has('arrowleft') || k.has('q') ? 1 : 0) - (k.has('arrowright') || k.has('e') ? 1 : 0);
        if (f || s) this.step(f * sp, s * sp);
        if (turn) this.turn(turn * 1.6 * dt);
      } else if (this.keys.size) {
        const k = this.keys;
        if (k.has('arrowleft') || k.has('a')) this.orbit.yaw += 1.2 * dt;
        if (k.has('arrowright') || k.has('d')) this.orbit.yaw -= 1.2 * dt;
        if (k.has('arrowup') || k.has('w')) this.zoomBy(1 - dt);
        if (k.has('arrowdown') || k.has('s')) this.zoomBy(1 + dt);
        this.request();
      }
      if (this.hold) { this.hold(dt); }
      if (!this.dirty || !this.model) return;
      this.dirty = false;
      this.updateCamera();
      this.renderer.render(this.scene, this.camera);
      this.placeLabels();
    }
    placeLabels() {
      if (!this.labelEls) return;
      const show = this.mode !== 'room', W = this.canvas.clientWidth, H = this.canvas.clientHeight, v = new T.Vector3();
      this.labels.hidden = !show; if (!show) return;
      this.model.rooms.forEach((r, i) => {
        const el = this.labelEls[i];
        v.set(r.label[0], this.mode === 'walk' ? 1.2 : 0.05, r.label[1]).project(this.camera);
        const vis = v.z < 1 && Math.abs(v.x) < 1.05 && Math.abs(v.y) < 1.05 && (this.mode !== 'walk' || this.camera.position.distanceTo(new T.Vector3(r.label[0], 1.2, r.label[1])) < 9);
        el.style.transform = `translate(${(v.x + 1) / 2 * W}px, ${(1 - v.y) / 2 * H}px) translate(-50%, -50%)`;
        el.style.opacity = vis ? 1 : 0;
      });
    }

    /* ------------------------------------------------------------ capture for step 07 */
    // Renders the current room camera at w x h: the shaded view (JPEG) and the ID mask (PNG) where
    // every pixel is exactly one class colour. Returns data URLs and the camera.
    capture(w = 1184, h = 888) {
      const r = this.renderer, cam = this.camera.clone();
      cam.aspect = w / h; this.updateCamera(); cam.position.copy(this.camera.position); cam.quaternion.copy(this.camera.quaternion); cam.fov = this.camera.fov; cam.updateProjectionMatrix();
      const ss = mobile ? 1 : 2;
      const view = this.renderTarget(cam, w * ss, h * ss, false, w, h, 'image/jpeg', 0.9);
      const mask = this.renderTarget(cam, w, h, true, w, h, 'image/png');
      this.request(true);
      return { view, mask, camera: this.getView(), width: w, height: h };
    }
    renderTarget(cam, W, H, asMask, outW, outH, type, q) {
      const r = this.renderer, rt = new T.WebGLRenderTarget(W, H, { samples: 0, colorSpace: asMask ? T.NoColorSpace : T.SRGBColorSpace });
      const keep = { tm: r.toneMapping, bg: this.scene.background, env: this.scene.environment, pr: r.getPixelRatio() };
      const swapped = [];
      if (asMask) {
        r.toneMapping = T.NoToneMapping; this.scene.background = new T.Color(0, 0, 0); this.scene.environment = null;
        this.scene.traverse(o => {
          if (!o.isMesh || !o.visible) return;
          const cls = o.userData.cls || 'wall';
          swapped.push([o, o.material]);
          o.material = new T.MeshBasicMaterial({ color: CLASS_COLOR[cls] ?? 0, side: T.DoubleSide });
        });
        this.hemi.visible = this.sun.visible = false;
      }
      r.setRenderTarget(rt); r.render(this.scene, cam); r.setRenderTarget(null);
      const px = new Uint8Array(W * H * 4); r.readRenderTargetPixels(rt, 0, 0, W, H, px);
      for (const [o, m] of swapped) { o.material.dispose(); o.material = m; }
      r.toneMapping = keep.tm; this.scene.background = keep.bg; this.scene.environment = keep.env; this.hemi.visible = this.sun.visible = true;
      rt.dispose();
      const c = document.createElement('canvas'); c.width = W; c.height = H;
      const g = c.getContext('2d'), img = g.createImageData(W, H);
      for (let y = 0; y < H; y++) img.data.set(px.subarray((H - 1 - y) * W * 4, (H - y) * W * 4), y * W * 4);   // flip
      if (asMask) for (let i = 3; i < img.data.length; i += 4) img.data[i] = 255;
      g.putImageData(img, 0, 0);
      if (W === outW) return c.toDataURL(type, q);
      const o = document.createElement('canvas'); o.width = outW; o.height = outH;
      const og = o.getContext('2d'); og.imageSmoothingQuality = 'high'; og.drawImage(c, 0, 0, outW, outH);
      return o.toDataURL(type, q);
    }
    // A plain screenshot of what is on screen (for thumbnails).
    snapshot(type = 'image/jpeg', q = 0.85) { this.updateCamera(); this.renderer.render(this.scene, this.camera); return this.canvas.toDataURL(type, q); }
    // Move the viewer to another element (steps 04 and 07 share one WebGL context).
    attach(host) {
      if (host === this.host) return;
      this.ro.unobserve(this.host); this.host = host;
      host.prepend(this.labels); host.prepend(this.canvas); this.ro.observe(host); this.resize();
    }
    dispose() { this.ro.disconnect(); this.clear(); this.renderer.dispose(); this.canvas.remove(); this.labels.remove(); }
  }
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  ModelViewer.CLASS_COLOR = CLASS_COLOR; ModelViewer.DEFAULT_PALETTE = DEFAULT_PALETTE; ModelViewer.mobile = mobile;
  window.ModelViewer = ModelViewer;
})();
