// Step 04 viewer: a photoreal interior of the confirmed plan, built in code (js/model3d/build.js) and
// drawn with three.js (vendor/three.min.js + vendor/three-addons.min.js). No AI.
//   - closed building: ceilings, real PBR materials (CC0 textures, assets/3d), furniture models (CC0)
//   - light: sun through the windows with soft shadows, warm ceiling lights, image-based fill light,
//     ground-truth ambient occlusion (GTAO) for contact shadows in corners and under furniture
//   - views: walk-through at eye level with wall collision, and still room views (step 07)
//   - a 2D plan map with where you are; downloads as GLB (and IFC, js/model3d/ifc.js)
// Renders only when something changes. On phones, ambient occlusion is drawn when the camera rests.
(function () {
  const T = window.THREE, M = window.BrixineModel, ASSETS = window.BrixineAssets || { models: {}, textures: {} };
  const mobile = matchMedia('(pointer: coarse)').matches || Math.min(screen.width, screen.height) < 700;
  const base = (() => { const s = document.currentScript && document.currentScript.src; return s ? s.replace(/js\/model3d\/viewer\.js.*$/, '') : ''; })();

  /* ------------------------------------------------------------ palette (step 06 styles can change it) */
  const DEFAULT_PALETTE = {
    wall: '#efe9df', ceiling: '#f7f4ef', floorWood: '#ffffff', floorStone: '#ffffff', floorTile: '#ffffff', floorOut: '#ffffff',
    frame: '#2f3337', door: '#c9a37f', skirting: '#e9e2d6', fabric: '#8e8a80', fabric2: '#d9cfc0', cushion: '#efe7da', accent: '#b5653b',
    woodF: '#ffffff', woodDark: '#ffffff', rug: '#b8a58c', ground: '#7d875c',
  };
  const CLASS_COLOR = { wall: 0xff0000, floor: 0x00ff00, ceiling: 0x0000ff, door: 0xffff00, window: 0x00ffff, furniture: 0xff00ff };
  const EYE = 1.6;

  /* ------------------------------------------------------------ textures (CC0, assets/3d/textures) */
  const texLoader = new T.TextureLoader(), texCache = {};
  let onTexture = () => {};
  function tex(key, map) {
    const spec = ASSETS.textures[key]; if (!spec) return null;
    const id = key + '_' + map;
    if (texCache[id]) return texCache[id];
    const t = texLoader.load(base + spec.base + '_' + map + '.jpg', () => onTexture());
    t.wrapS = t.wrapT = T.RepeatWrapping; t.anisotropy = mobile ? 4 : 8;
    t.colorSpace = map === 'diff' ? T.SRGBColorSpace : T.NoColorSpace;
    t.userData.mimeType = 'image/jpeg';   // GLB export keeps them as JPEG
    const s = 1 / (spec.size_m || 2); t.repeat.set(s, s);
    return (texCache[id] = t);
  }
  // A material from a CC0 texture set. noColour: keep only the surface relief (walls take the palette colour).
  function pbr(key, o = {}) {
    const { noColour, normal = 1, ...rest } = o;
    const m = new T.MeshStandardMaterial({ roughness: 1, metalness: 0, envMapIntensity: 0.55, ...rest });
    if (!noColour) m.map = tex(key, 'diff');
    m.normalMap = tex(key, 'nor'); m.normalScale = new T.Vector2(normal, normal);
    m.roughnessMap = tex(key, 'rough');
    return m;
  }
  // Sky seen through the windows: a soft gradient, sun-side warmer.
  function skyTexture() {
    const c = document.createElement('canvas'); c.width = 16; c.height = 256;
    const g = c.getContext('2d'), gr = g.createLinearGradient(0, 0, 0, 256);
    gr.addColorStop(0, '#9fc2e2'); gr.addColorStop(0.42, '#dbe8f2'); gr.addColorStop(0.5, '#f4efe6'); gr.addColorStop(0.53, '#bdb6a6'); gr.addColorStop(1, '#8f8a7e');
    g.fillStyle = gr; g.fillRect(0, 0, 16, 256);
    const t = new T.CanvasTexture(c); t.mapping = T.EquirectangularReflectionMapping; t.colorSpace = T.SRGBColorSpace;
    return t;
  }

  // What the windows look out on: sky, a soft line of trees and a garden wall, painted once on a
  // canvas and wrapped round the house far away (no fog on it, so it never reads as blank white).
  function outdoorTexture() {
    const W = 2048, H = 512, c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d'), hz = H * 0.62;
    const sky = g.createLinearGradient(0, 0, 0, hz);
    sky.addColorStop(0, '#7fa9cf'); sky.addColorStop(0.7, '#b9d0e2'); sky.addColorStop(1, '#dfe7e8');
    g.fillStyle = sky; g.fillRect(0, 0, W, hz);
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    g.fillStyle = 'rgba(255,255,255,.55)';   // a few soft clouds
    for (let i = 0; i < 14; i++) { const x = rnd() * W, y = hz * (0.15 + rnd() * 0.45), r = 30 + rnd() * 60; for (let k = 0; k < 5; k++) { g.beginPath(); g.ellipse(x + k * r * 0.6, y + (rnd() - 0.5) * 12, r, r * 0.35, 0, 0, Math.PI * 2); g.fill(); } }
    for (const [col, top, size] of [['#8fa58a', 0.78, 26], ['#6f8a66', 0.84, 34], ['#566f4e', 0.9, 44]]) {   // three tree lines
      g.fillStyle = col; g.beginPath(); g.moveTo(0, hz);
      for (let x = 0; x <= W; x += size * 0.5) g.lineTo(x, hz - hz * (1 - top) * (0.55 + rnd() * 0.9));
      g.lineTo(W, hz); g.closePath(); g.fill();
      for (let i = 0; i < W / size; i++) { const x = rnd() * W, r = size * (0.6 + rnd() * 0.8); g.beginPath(); g.arc(x, hz - hz * (1 - top) * 0.9 + r * 0.3, r, 0, Math.PI * 2); g.fill(); }
    }
    g.fillStyle = '#d8cfbf'; g.fillRect(0, hz - 26, W, 26);            // compound wall
    g.fillStyle = '#c4baa8'; g.fillRect(0, hz - 26, W, 4);
    const lawn = g.createLinearGradient(0, hz, 0, H); lawn.addColorStop(0, '#8d9a6e'); lawn.addColorStop(1, '#a3a582');
    g.fillStyle = lawn; g.fillRect(0, hz, W, H - hz);
    const t = new T.CanvasTexture(c); t.colorSpace = T.SRGBColorSpace; t.wrapS = T.RepeatWrapping; t.anisotropy = 4;
    return t;
  }

  const WOOD = new Set(['wood', 'woodLight', 'woodDark']);
  /* ------------------------------------------------------------ CC0 models (assets/3d/models) */
  const gltfLoader = new T.GLTFLoader(), modelCache = {};
  function loadModel(key) {
    const spec = ASSETS.models[key]; if (!spec) return Promise.reject(new Error('no model ' + key));
    return (modelCache[key] ||= new Promise((ok, fail) => gltfLoader.load(base + spec.file, g => {
      // the floor plant's soil is a 70k-triangle scan hidden under its leaves: a flat disc looks the same
      g.scene.traverse(o => {
        if (!o.isMesh || !/dirt|soil/i.test(o.name)) return;
        const n = (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3;
        if (n < 20000) return;
        o.geometry.computeBoundingBox(); const bb = o.geometry.boundingBox, cc = bb.getCenter(new T.Vector3());
        const disc = new T.CircleGeometry(Math.max(bb.max.x - bb.min.x, bb.max.z - bb.min.z) / 2, 32).rotateX(-Math.PI / 2).translate(cc.x, bb.max.y - (bb.max.y - bb.min.y) * 0.3, cc.z);
        o.geometry.dispose(); o.geometry = disc;
      });
      const scene = g.scene, box = new T.Box3().setFromObject(scene), c = box.getCenter(new T.Vector3());
      const holder = new T.Group();
      scene.position.set(-c.x, -box.min.y, -c.z);   // centred, base on the floor
      holder.add(scene);
      holder.userData.size = box.getSize(new T.Vector3()); holder.userData.top = box.max.y - box.min.y;
      holder.traverse(o => {
        if (!o.isMesh) return;
        o.castShadow = true; o.receiveShadow = true; o.userData.cls = 'furniture';
        const mt = o.material; if (!mt) return;
        mt.envMapIntensity = 0.6;
        for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap']) if (mt[k] && !mt.transparent && mt.alphaTest === 0) mt[k].userData.mimeType = 'image/jpeg';
      });
      ok(holder);
    }, undefined, fail)));
  }

  class ModelViewer {
    constructor(host, opts = {}) {
      this.host = host; this.opts = opts; this.mode = 'walk'; this.palette = { ...DEFAULT_PALETTE };
      this.canvas = document.createElement('canvas'); this.canvas.className = 'm3-canvas'; this.canvas.tabIndex = 0;
      this.canvas.setAttribute('aria-label', '3D walk-through of your plan. Drag to look around, double-click the floor to walk there, arrow keys or W A S D to move.');
      host.append(this.canvas);
      this.overlay = document.createElement('div'); this.overlay.className = 'm3-overlay';
      this.overlay.innerHTML = '<span class="m3-here mono"></span><div class="m3-map" aria-label="Plan map: tap a room to go there"></div><span class="m3-load mono" hidden></span>';
      host.append(this.overlay);
      this.mapEl = this.overlay.querySelector('.m3-map'); this.hereEl = this.overlay.querySelector('.m3-here'); this.loadEl = this.overlay.querySelector('.m3-load');
      const r = this.renderer = new T.WebGLRenderer({ canvas: this.canvas, antialias: true, powerPreference: 'high-performance' });
      r.setPixelRatio(Math.min(devicePixelRatio || 1, mobile ? 1.5 : 2));
      r.outputColorSpace = T.SRGBColorSpace; r.toneMapping = T.ACESFilmicToneMapping; r.toneMappingExposure = 0.92;
      r.shadowMap.enabled = true; r.shadowMap.type = T.PCFSoftShadowMap; r.shadowMap.autoUpdate = false;
      this.scene = new T.Scene();
      this.camera = new T.PerspectiveCamera(62, 1, 0.05, 300);
      const pm = new T.PMREMGenerator(r);
      this.scene.environment = pm.fromScene(new T.RoomEnvironment(r), 0.04).texture; pm.dispose();
      this.sky = skyTexture(); this.scene.background = this.sky;
      this.hemi = new T.HemisphereLight(0xeef3ff, 0xd9cbb5, 0.45);
      this.sun = new T.DirectionalLight(0xfff0d8, 3.2);
      this.sun.castShadow = true; this.sun.shadow.mapSize.set(mobile ? 1024 : 2048, mobile ? 1024 : 2048);
      this.sun.shadow.bias = -0.0003; this.sun.shadow.normalBias = 0.025; this.sun.shadow.radius = 4;
      this.scene.add(this.hemi, this.sun, this.sun.target);
      this.root = new T.Group(); this.scene.add(this.root);           // the building: exported as GLB
      this.lights = [];                                                // warm ceiling lights, moved to the nearest rooms
      for (let i = 0; i < (mobile ? 3 : 6); i++) { const l = new T.PointLight(0xffd6a8, 0, 0, 2); this.scene.add(l); this.lights.push(l); }
      this.mats = this.makeMaterials();
      this.walk = { pos: [0, 0], yaw: 0, pitch: -0.05, eye: EYE, fov: 62 };
      this.keys = new Set(); this.dirty = true; this.showFurniture = opts.furniture !== false; this.settleAt = 0;
      onTexture = () => this.request(true);
      this.initComposer();
      this.bindInput();
      this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(host);
      this.resize(); this.loop = this.loop.bind(this); requestAnimationFrame(this.loop);
    }

    initComposer() {
      try {
        const rt = new T.WebGLRenderTarget(2, 2, { type: T.HalfFloatType, samples: mobile ? 0 : 4 });
        this.composer = new T.EffectComposer(this.renderer, rt);
        this.composer.addPass(new T.RenderPass(this.scene, this.camera));
        this.gtao = new T.GTAOPass(this.scene, this.camera, 2, 2);
        this.gtao.updateGtaoMaterial({ radius: 0.45, distanceExponent: 1.6, thickness: 1.2, scale: 1.15, samples: mobile ? 8 : 16 });
        this.gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: mobile ? 8 : 16 });
        this.gtao.blendIntensity = 0.95;
        this.composer.addPass(this.gtao);
        this.composer.addPass(new T.OutputPass());
      } catch (e) { this.composer = null; }
    }

    makeMaterials() {
      const P = this.palette, std = o => new T.MeshStandardMaterial({ roughness: 0.8, metalness: 0, envMapIntensity: 0.55, ...o });
      return {
        // the building
        wall: pbr('plaster', { noColour: true, color: P.wall, normal: 0.35 }),
        tiles: pbr('wall_tiles', { roughness: 0.6, envMapIntensity: 0.8 }),
        skirting: std({ color: P.skirting, roughness: 0.5 }),
        ceiling: pbr('plaster', { noColour: true, color: P.ceiling, normal: 0.2 }),
        floor_wood: pbr('wood_floor', { color: P.floorWood, roughness: 0.75, envMapIntensity: 0.7 }),
        floor_stone: pbr('marble', { color: P.floorStone, roughness: 0.45, envMapIntensity: 0.9 }),
        floor_tile: pbr('granite', { color: P.floorTile, roughness: 0.6, envMapIntensity: 0.8 }),
        floor_out: pbr('terracotta', { color: P.floorOut, roughness: 0.9 }),
        slab: std({ color: '#cfc8bc', roughness: 0.95 }),
        glass: new T.MeshPhysicalMaterial({ color: 0xe8f2f5, roughness: 0.03, metalness: 0, transparent: true, opacity: 0.1, depthWrite: false, envMapIntensity: 0.45 }),
        frame: std({ color: P.frame, roughness: 0.4, metalness: 0.6 }),
        door: pbr('walnut', { color: P.door, roughness: 0.6 }), doorframe: pbr('oak', { roughness: 0.6 }),
        ground: std({ color: P.ground, roughness: 1 }),
        // furniture made in code
        fabric: pbr('wool', { color: P.fabric }), fabric2: pbr('linen', { color: P.fabric2 }), cushion: pbr('linen', { color: P.cushion }),
        accentF: pbr('linen', { color: P.accent }), white: pbr('linen', { color: '#f4f1ea' }), rug: pbr('wool', { color: P.rug }),
        wood: pbr('oak', { color: P.woodF, roughness: 0.65 }), woodLight: pbr('oak', { color: '#f3e7d6', roughness: 0.65 }), woodDark: pbr('walnut', { color: P.woodDark, roughness: 0.6 }),
        stone: pbr('marble', { roughness: 0.3, envMapIntensity: 1 }), granite: pbr('granite', { roughness: 0.35, envMapIntensity: 1 }),
        metal: std({ color: '#26282b', roughness: 0.45, metalness: 0.7 }), steel: std({ color: '#c8cbcd', roughness: 0.25, metalness: 1 }),
        brass: std({ color: '#c09a5b', roughness: 0.28, metalness: 1 }), ceramic: std({ color: '#f8f8f6', roughness: 0.08, envMapIntensity: 1.1 }),
        mirror: std({ color: '#e6eef0', roughness: 0.02, metalness: 1, envMapIntensity: 1.4 }),
        glassP: new T.MeshPhysicalMaterial({ color: 0xeef6f7, roughness: 0.03, transparent: true, opacity: 0.14, depthWrite: false }),
        screen: std({ color: '#0c0d0f', roughness: 0.12, metalness: 0.3 }),
        shade: std({ color: '#f5ecdc', roughness: 0.9, emissive: '#ffd9a8', emissiveIntensity: 0.6 }),
        lightDisc: std({ color: '#ffffff', emissive: '#fff1de', emissiveIntensity: 2.2 }),
        plant: std({ color: '#4f6b45', roughness: 0.8 }), pot: std({ color: '#d7cdbd', roughness: 0.7 }),
      };
    }
    setPalette(p) {
      Object.assign(this.palette, DEFAULT_PALETTE, p || {});
      const P = this.palette, m = this.mats, set = (k, c) => m[k] && m[k].color.set(c);
      set('wall', P.wall); set('ceiling', P.ceiling); set('floor_wood', P.floorWood); set('floor_stone', P.floorStone); set('floor_tile', P.floorTile);
      set('floor_out', P.floorOut); set('frame', P.frame); set('door', P.door); set('skirting', P.skirting); set('fabric', P.fabric); set('fabric2', P.fabric2);
      set('cushion', P.cushion); set('accentF', P.accent); set('wood', P.woodF); set('woodDark', P.woodDark); set('rug', P.rug);
      // a style may also swap the floor finish itself (a tint can only darken a texture): { wood: 'oak', stone: 'granite' }
      const ft = P.floorTex || {};
      for (const [k, def] of [['floor_wood', 'wood_floor'], ['floor_stone', 'marble']]) {
        const key = ft[k === 'floor_wood' ? 'wood' : 'stone'] || def;
        if (m[k] && m[k].userData.tex !== key && ASSETS.textures[key]) { m[k].map = tex(key, 'diff'); m[k].normalMap = tex(key, 'nor'); m[k].roughnessMap = tex(key, 'rough'); m[k].userData.tex = key; m[k].needsUpdate = true; }
      }
      this.request(true);
    }

    /* ------------------------------------------------------------ build */
    load(plan, opts = {}) {
      this.clear();
      const model = this.model = M.build(plan, { heights: opts.heights, furniture: true });
      if (!model) return null;
      for (const [k, grp] of Object.entries(model.groups)) {
        if (!grp.pos.length) continue;
        const geo = new T.BufferGeometry();
        geo.setAttribute('position', new T.Float32BufferAttribute(grp.pos, 3));
        geo.setAttribute('normal', new T.Float32BufferAttribute(grp.nor, 3));
        geo.setAttribute('uv', new T.Float32BufferAttribute(grp.uv, 2));
        const mesh = new T.Mesh(geo, this.mats[k] || this.mats.wall);
        mesh.name = k; mesh.userData.cls = grp.cls;
        mesh.castShadow = k !== 'glass' && !k.startsWith('floor') && k !== 'slab';
        mesh.receiveShadow = k !== 'glass';
        this.root.add(mesh);
      }
      // the world outside the windows
      const s = Math.max(model.size.x, model.size.z) * 6 + 40;
      this.ground = new T.Mesh(new T.PlaneGeometry(s, s), this.mats.ground);
      this.ground.rotation.x = -Math.PI / 2; this.ground.position.y = -0.121; this.ground.receiveShadow = true; this.ground.userData.cls = 'floor';
      this.scene.add(this.ground);
      this.scene.fog = new T.Fog(0xe6ebee, s * 0.15, s * 0.5);
      if (!this.outdoorTex) this.outdoorTex = outdoorTexture();
      const ringR = Math.min(s * 0.14, Math.hypot(model.size.x, model.size.z) / 2 + 22), ringH = ringR * 0.9;
      this.outdoor = new T.Mesh(new T.CylinderGeometry(ringR, ringR, ringH, 48, 1, true),
        new T.MeshBasicMaterial({ map: this.outdoorTex, side: T.BackSide, fog: false, toneMapped: false, color: 0xe2e2e2 }));
      this.outdoorTex.repeat.set(3, 1);
      this.outdoor.position.y = ringH * 0.12 - 0.12;   // the painted horizon (62% down) at ground level
      this.outdoor.userData.cls = 'background';
      this.scene.add(this.outdoor);
      this.furniture = this.buildFurniture(model.furniture); this.furniture.visible = this.showFurniture; this.root.add(this.furniture);
      this.fixtures = this.buildFixtures(model); this.root.add(this.fixtures);
      // sun low from the south-west, so it reaches into the rooms; shadow box fitted to the house
      const R = Math.hypot(model.size.x, model.size.z) / 2 + 1;
      this.sun.position.set(-R * 1.1, R * 0.95, R * 0.8); this.sun.target.position.set(0, 0, 0);
      Object.assign(this.sun.shadow.camera, { left: -R, right: R, top: R, bottom: -R, near: 0.5, far: R * 5 });
      this.sun.shadow.camera.updateProjectionMatrix();
      this.drawMap();
      if (!this.walkPlaced || !this.roomAt(this.walk.pos)) this.placeWalker();
      this.setMode(this.mode === 'room' ? 'room' : 'walk'); this.request(true);
      return model;
    }
    clear() {
      for (const o of [...this.root.children]) { this.root.remove(o); o.traverse(x => { if (x.geometry && !x.userData.shared) x.geometry.dispose(); }); }
      if (this.ground) { this.scene.remove(this.ground); this.ground.geometry.dispose(); this.ground = null; }
      if (this.outdoor) { this.scene.remove(this.outdoor); this.outdoor.geometry.dispose(); this.outdoor.material.dispose(); this.outdoor = null; }
      this.model = null; this.leafOrig = null; this.hiddenLeaves = [];
    }

    // Made-in-code parts are merged into one mesh per material (few draw calls); CC0 models are loaded
    // once and placed as copies, with their stand-in parts shown until they arrive.
    buildFurniture(items) {
      const grp = new T.Group(), acc = {}, pending = [];
      grp.name = 'furniture';
      const unitBox = new T.BoxGeometry(1, 1, 1).toNonIndexed(), unitCyl = new T.CylinderGeometry(1, 1, 1, 24).toNonIndexed();
      const v3 = (x, y, z) => new T.Vector3(x, y, z), qy = a => new T.Quaternion().setFromEuler(new T.Euler(0, a, 0));
      const addPart = (p, mParent) => {
        let geo, scale = v3(1, 1, 1);
        const rr = p.shape === 'rbox' ? Math.min(p.r || 0.02, p.size[0] / 2 - 1e-4, p.size[1] / 2 - 1e-4, p.size[2] / 2 - 1e-4) : 0;
        if (p.shape === 'rbox' && rr >= 0.008) {   // soft edges where they show; tiny radii are plain boxes
          geo = new T.RoundedBoxGeometry(p.size[0], p.size[1], p.size[2], rr >= 0.04 && !mobile ? 3 : 2, rr);   // already non-indexed
        } else if (p.shape === 'cyl') {
          geo = unitCyl.clone(); const pos = geo.attributes.position;
          for (let i = 0; i < pos.count; i++) { const top = pos.getY(i) > 0, rr = top ? p.size[0] : p.size[2]; pos.setXYZ(i, pos.getX(i) * rr, pos.getY(i) * p.size[1], pos.getZ(i) * rr); }
          geo.computeVertexNormals();
        } else { geo = unitBox.clone(); scale = v3(...p.size); }
        const pq = new T.Quaternion().setFromEuler(new T.Euler(p.rotX ? Math.PI / 2 : 0, p.rot || 0, 0));
        geo.applyMatrix4(new T.Matrix4().multiplyMatrices(mParent, new T.Matrix4().compose(v3(...p.pos), pq, scale)));
        (acc[p.mat] ||= []).push(geo);
      };
      for (const it of items) {
        const mItem = new T.Matrix4().compose(v3(it.center[0], 0, it.center[1]), qy(it.angle), v3(1, 1, 1));
        for (const p of it.parts) {
          if (p.shape !== 'model') { addPart(p, mItem); continue; }
          const mModel = new T.Matrix4().multiplyMatrices(mItem, new T.Matrix4().compose(v3(...p.pos), qy(p.rot || 0), v3(1, 1, 1)));
          pending.push({ p, m: mModel, item: it });
        }
      }
      const merged = new T.Group(); grp.add(merged);
      const mergeAll = (into, a) => {
        for (const [mat, list] of Object.entries(a)) {
          const geo = T.BufferGeometryUtils.mergeGeometries(list.map(g => { const out = new T.BufferGeometry(); out.setAttribute('position', g.attributes.position); out.setAttribute('normal', g.attributes.normal); return out; }));
          list.forEach(g => g.dispose());
          // UVs in metres, projected along each triangle's main axis (textures keep their real size)
          const pos = geo.attributes.position, nor = geo.attributes.normal, uv = new Float32Array(pos.count * 2);
          for (let i = 0; i < pos.count; i++) {
            const ax = Math.abs(nor.getX(i)), ay = Math.abs(nor.getY(i)), az = Math.abs(nor.getZ(i));
            if (ay >= ax && ay >= az) { uv[i * 2] = pos.getX(i); uv[i * 2 + 1] = pos.getZ(i); }
            else if (ax >= az) { uv[i * 2] = pos.getZ(i); uv[i * 2 + 1] = pos.getY(i); }
            else { uv[i * 2] = pos.getX(i); uv[i * 2 + 1] = pos.getY(i); }
            // veneer grain runs along u: on upright faces of cabinets and wardrobes it should run up
            if (WOOD.has(mat) && !(ay >= ax && ay >= az)) { const u0 = uv[i * 2]; uv[i * 2] = uv[i * 2 + 1]; uv[i * 2 + 1] = u0; }
          }
          geo.setAttribute('uv', new T.BufferAttribute(uv, 2));
          const mesh = new T.Mesh(geo, this.mats[mat] || this.mats.wood);
          mesh.castShadow = !['rug', 'glassP', 'shade'].includes(mat); mesh.receiveShadow = true; mesh.userData.cls = 'furniture'; mesh.name = 'furniture-' + mat;
          into.add(mesh);
        }
      };
      mergeAll(merged, acc);
      // stand-ins for the models (merged on their own so they can go when the models arrive)
      const altGroup = new T.Group(); grp.add(altGroup);
      for (const k of Object.keys(acc)) delete acc[k];
      for (const { p, m } of pending) for (const a of p.alt || []) addPart(a, m);
      mergeAll(altGroup, acc);
      const keys = [...new Set(pending.map(x => x.p.key))];
      if (!keys.length) return grp;
      this.loading(true);
      let left = keys.length, failed = false;
      for (const key of keys) {
        loadModel(key).then(src => {
          if (this.furniture !== grp) return;
          for (const { p, m } of pending.filter(x => x.p.key === key)) {
            const o = src.clone(); o.userData.shared = true; o.traverse(x => { x.userData.shared = true; });
            const s = p.s || 1;
            o.applyMatrix4(m); if (s !== 1) o.scale.multiplyScalar(s);
            if (p.hang) o.position.y = (this.model ? this.model.heights.ceiling : 3) - src.userData.top;
            grp.add(o);
          }
        }).catch(() => { failed = true; }).finally(() => {
          if (--left) return;
          if (this.furniture !== grp) return;
          if (!failed) { grp.remove(altGroup); altGroup.traverse(x => x.geometry && x.geometry.dispose()); }
          this.loading(false); this.request(true);
        });
      }
      return grp;
    }
    // Ceiling fans in bedrooms and living rooms, a pendant over the dining table, flush lights elsewhere.
    buildFixtures(model) {
      const grp = new T.Group(); grp.name = 'fixtures';
      const H = model.heights.ceiling;
      const disc = new T.CylinderGeometry(0.17, 0.17, 0.035, 32);
      this.lightSpots = [];
      for (const r of model.rooms) {
        const at = r.label, fan = ['bedroom', 'living', 'study'].includes(r.type) && r.area > 7;
        const dining = model.furniture.find(f => f.room === r.id && f.type === 'dining6');
        if (fan) this.hang(grp, 'fan', at[0], at[1], H);
        else { const m = new T.Mesh(disc, this.mats.lightDisc); m.position.set(at[0], H - 0.02, at[1]); m.userData.cls = 'furniture'; grp.add(m); }
        if (dining) this.hang(grp, 'pendant', dining.center[0], dining.center[1], H);
        this.lightSpots.push({ room: r.id, pos: [at[0], H - (fan ? 0.75 : 0.35), at[1]], power: Math.min(20, 3 + r.area * 0.55) });
      }
      return grp;
    }
    hang(grp, key, x, z, H) {
      loadModel(key).then(src => {
        if (!this.fixtures || !this.fixtures.parent) return;
        const o = src.clone(); o.position.set(x, H - src.userData.top, z); grp.add(o); this.request(true);
      }).catch(() => {});
    }
    loading(on) { this.loadEl.hidden = !on; this.loadEl.textContent = on ? 'Loading furniture…' : ''; }
    setFurniture(on) { this.showFurniture = on; if (this.furniture) this.furniture.visible = on; this.request(true); }

    /* ------------------------------------------------------------ views */
    setMode(mode) {
      this.mode = mode === 'room' ? 'room' : 'walk';
      this.canvas.dataset.mode = this.mode;
      this.request(true);
    }
    placeWalker() {   // start in the biggest room, at its best still view
      const m = this.model; if (!m || !m.rooms.length) return;
      const r = m.rooms.slice().sort((a, b) => b.area - a.area)[0];
      const v = this.autoView(r.id);
      if (v) Object.assign(this.walk, { pos: [v.pos[0], v.pos[2]], yaw: v.yaw, pitch: -0.05, eye: EYE });
      this.walkPlaced = true;
    }
    // The best still camera for one room (js/model3d/camera.js): sees the room's floor and main
    // furniture, never faces its own door or a blank wall; small rooms get a doorway view or a wider lens.
    autoView(roomId) { return window.BrixineCamera.autoView(this.model, roomId); }
    setView(v, { still = true } = {}) {   // a camera from autoView() or a saved one
      this.walk.pos = [v.pos[0], v.pos[2]]; this.walk.eye = v.pos[1]; this.walk.yaw = v.yaw; this.walk.pitch = v.pitch ?? -0.1; this.walk.fov = v.fov || 62; this.walk.near = v.near || 0.05; this.hideLeaves(v.hide || []);
      // the label shows the room asked for (a doorway view stands just outside it) until the user walks
      this.pick = v.room ? { room: v.room, pos: this.walk.pos.slice() } : null;
      this.goal = null;
      this.setMode(still ? 'room' : 'walk');
    }
    // Hide the leaves of some doors (a doorway view stands where its own door would swing), by folding
    // their triangles to nothing; the opening and its frame stay, so the structure is unchanged.
    hideLeaves(ids) {
      const m = this.model, mesh = m && this.root.getObjectByName('door');
      this.hiddenLeaves = ids.slice();
      if (!mesh) return;
      const pos = mesh.geometry.attributes.position;
      if (!this.leafOrig || this.leafOrig.length !== pos.array.length) this.leafOrig = pos.array.slice();
      pos.array.set(this.leafOrig);
      for (const d of m.doors) if (ids.includes(d.id) && d.verts) for (let i = d.verts[0]; i < d.verts[1]; i++) pos.array.set(this.leafOrig.subarray(d.verts[0] * 3, d.verts[0] * 3 + 3), i * 3);
      pos.needsUpdate = true; mesh.geometry.computeBoundingSphere(); this.request(true);
    }
    getView() { return { pos: [this.walk.pos[0], this.walk.eye, this.walk.pos[1]], yaw: this.walk.yaw, pitch: this.walk.pitch, fov: this.walk.fov, near: this.walk.near || 0.05, hide: (this.hiddenLeaves || []).slice() }; }
    setFov(f) { this.walk.fov = Math.max(40, Math.min(90, f)); this.request(); }
    roomAt(p) { const m = this.model; return m && m.rooms.find(r => M.inside(p, r.polygon)); }

    updateCamera(cam = this.camera) {
      const w = this.walk, f = [Math.sin(w.yaw) * Math.cos(w.pitch), Math.sin(w.pitch), Math.cos(w.yaw) * Math.cos(w.pitch)];
      cam.position.set(w.pos[0], w.eye, w.pos[1]); cam.up.set(0, 1, 0);
      cam.lookAt(w.pos[0] + f[0], w.eye + f[1], w.pos[1] + f[2]);
      cam.fov = w.fov; cam.near = w.near || 0.05; cam.updateProjectionMatrix();   // a clip view's near plane hides the wall in front
    }
    // Ceiling lights: the nearest rooms get the real lights (phones have fewer).
    updateLights() {
      if (!this.lightSpots) return;
      const p = this.walk.pos, list = this.lightSpots.slice().sort((a, b) => Math.hypot(a.pos[0] - p[0], a.pos[2] - p[1]) - Math.hypot(b.pos[0] - p[0], b.pos[2] - p[1]));
      this.lights.forEach((l, i) => { const s = list[i]; if (s) { l.position.set(...s.pos); l.intensity = s.power; } else l.intensity = 0; });
    }

    /* ------------------------------------------------------------ input: mouse, touch, keys */
    bindInput() {
      const c = this.canvas, pts = new Map();
      let pinch = null, downAt = null, lastTap = 0;
      c.addEventListener('pointerdown', e => { c.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); downAt = [e.clientX, e.clientY, performance.now()]; if (pts.size === 2) pinch = this.pinchState(pts); this.goal = null; });
      c.addEventListener('pointermove', e => {
        if (!pts.has(e.pointerId)) return;
        const prev = pts.get(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]);
        if (pts.size === 2 && pinch) { const now = this.pinchState(pts); this.step((now.d - pinch.d) * 0.012, 0); pinch = now; return; }
        const dx = e.clientX - prev[0], dy = e.clientY - prev[1];
        this.walk.yaw -= dx * 0.0045; this.walk.pitch = Math.max(-1.1, Math.min(1.1, this.walk.pitch - dy * 0.0035));
        this.moved();
      });
      const up = e => {
        pts.delete(e.pointerId); if (pts.size < 2) pinch = null;
        if (downAt && Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) < 6 && performance.now() - downAt[2] < 350) {
          const now = performance.now();
          if (now - lastTap < 380) this.walkToScreen(e.clientX, e.clientY);   // double click / double tap: walk there
          lastTap = now;
        }
        downAt = null;
      };
      c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
      c.addEventListener('contextmenu', e => e.preventDefault());
      c.addEventListener('wheel', e => { e.preventDefault(); this.step(e.deltaY < 0 ? 0.35 : -0.35, 0); }, { passive: false });
      c.addEventListener('keydown', e => { const k = e.key.toLowerCase(); if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'q', 'e'].includes(k)) { e.preventDefault(); this.keys.add(k); this.goal = null; this.request(); } });
      c.addEventListener('keyup', e => this.keys.delete(e.key.toLowerCase()));
      c.addEventListener('blur', () => this.keys.clear());
      this.mapEl.addEventListener('click', e => {
        const g = e.target.closest('[data-room]'); if (!g) return;
        const v = this.autoView(g.dataset.room); if (v) { this.setView(v, { still: false }); this.updateMap(); this.opts.onRoom && this.opts.onRoom(g.dataset.room); }
      });
    }
    pinchState(pts) { const [a, b] = [...pts.values()]; return { d: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1 }; }
    walkToScreen(x, y) {
      if (!this.model) return;
      const r = this.canvas.getBoundingClientRect(), ray = new T.Raycaster();
      this.updateCamera();
      ray.setFromCamera(new T.Vector2((x - r.left) / r.width * 2 - 1, -((y - r.top) / r.height) * 2 + 1), this.camera);
      const floors = this.root.children.filter(o => o.name && o.name.startsWith('floor'));
      const hit = ray.intersectObjects(floors, false)[0];
      if (hit) { this.goal = [hit.point.x, hit.point.z]; if (this.mode === 'room') this.setMode('walk'); this.request(); }
    }
    moved() { this.settleAt = performance.now() + 220; this.request(); this.opts.onMove && this.opts.onMove(); }
    // Walk: forward/back and sideways in metres, stopped by walls.
    step(fwd, side) {
      if (!this.model) return;
      const w = this.walk, f = [Math.sin(w.yaw), Math.cos(w.yaw)], r = [-f[1], f[0]];
      const want = [w.pos[0] + f[0] * fwd - r[0] * side, w.pos[1] + f[1] * fwd - r[1] * side];
      w.pos = M.collide(want, 0.28, this.model.segments);
      const b = this.model.bounds; w.pos[0] = Math.max(b.minX - 3, Math.min(b.maxX + 3, w.pos[0])); w.pos[1] = Math.max(b.minZ - 3, Math.min(b.maxZ + 3, w.pos[1]));
      if (this.mode === 'room' && (fwd || side)) this.mode = this.canvas.dataset.mode = 'walk';
      if ((fwd || side) && this.walk.fov !== 62) this.walk.fov = Math.max(62, this.walk.fov - 1.5);
      if (fwd || side) { this.walk.near = 0.05; if (this.hiddenLeaves && this.hiddenLeaves.length) this.hideLeaves([]); }
      this.moved();
    }
    turn(a) { this.walk.yaw += a; this.moved(); }

    /* ------------------------------------------------------------ plan map */
    drawMap() {
      const m = this.model; if (!m) { this.mapEl.innerHTML = ''; return; }
      const b = m.bounds, pad = 0.6, W = b.maxX - b.minX + pad * 2, H = b.maxZ - b.minZ + pad * 2;
      this.mapBox = { x0: b.minX - pad, z0: b.minZ - pad, W, H };
      let s = `<svg viewBox="${b.minX - pad} ${b.minZ - pad} ${W} ${H}" role="img">`;
      s += m.rooms.map(r => `<g data-room="${esc(r.id)}" tabindex="0" role="button" aria-label="Go to ${esc(r.name || 'room')}"><polygon points="${r.polygon.map(p => p.join(',')).join(' ')}"/><text x="${r.label[0]}" y="${r.label[1]}" font-size="${Math.max(0.36, Math.min(0.6, Math.max(W, H) / 26))}">${esc(shortName(r.name))}</text></g>`).join('');
      s += m.walls.map(w => `<line class="w" x1="${w.a[0]}" y1="${w.a[1]}" x2="${w.b[0]}" y2="${w.b[1]}" stroke-width="${Math.max(0.12, w.t)}"/>`).join('');
      s += m.openings.map(o => { const a = [o.center[0] - o.dir[0] * o.width / 2, o.center[1] - o.dir[1] * o.width / 2], c = [o.center[0] + o.dir[0] * o.width / 2, o.center[1] + o.dir[1] * o.width / 2]; return `<line class="${o.kind === 'window' ? 'win' : 'gap'}" x1="${a[0]}" y1="${a[1]}" x2="${c[0]}" y2="${c[1]}"/>`; }).join('');
      s += `<g class="me"><path d="M0 0 L-0.9 -1.7 A1.95 1.95 0 0 1 0.9 -1.7 Z" class="cone"/><circle r="0.28"/></g></svg>`;
      this.mapEl.innerHTML = s;
      this.meEl = this.mapEl.querySelector('.me');
    }
    updateMap() {
      if (!this.meEl) return;
      const w = this.walk, deg = 180 - w.yaw * 180 / Math.PI;
      this.meEl.setAttribute('transform', `translate(${w.pos[0]} ${w.pos[1]}) rotate(${deg})`);
      const r = window.BrixineCamera.hereRoom(this.model, w.pos, this.pick), id = r ? r.id : '';
      if (id !== this.hereId) {
        this.hereId = id; this.hereEl.textContent = r ? (r.name || 'Room') : 'Outside';
        this.mapEl.querySelectorAll('[data-room]').forEach(g => g.classList.toggle('on', g.dataset.room === id));
      }
    }

    /* ------------------------------------------------------------ frame loop */
    request(shadows) { this.dirty = true; if (shadows) this.renderer.shadowMap.needsUpdate = true; }
    resize() {
      const w = this.host.clientWidth || 1, h = this.host.clientHeight || 1;
      this.renderer.setSize(w, h, false); this.camera.aspect = w / h;
      if (this.composer) { const pr = this.renderer.getPixelRatio(); this.composer.setPixelRatio(pr); this.composer.setSize(w, h); }
      this.request();
    }
    loop(t) {
      requestAnimationFrame(this.loop);
      const dt = Math.min(0.05, (t - (this.lastT || t)) / 1000); this.lastT = t;
      if (this.keys.size) {
        const k = this.keys, sp = 2.0 * dt;
        const f = (k.has('w') || k.has('arrowup') ? 1 : 0) - (k.has('s') || k.has('arrowdown') ? 1 : 0);
        const s = (k.has('d') ? 1 : 0) - (k.has('a') ? 1 : 0);
        const turn = (k.has('arrowleft') || k.has('q') ? 1 : 0) - (k.has('arrowright') || k.has('e') ? 1 : 0);
        if (f || s) this.step(f * sp, s * sp);
        if (turn) this.turn(turn * 1.5 * dt);
      }
      if (this.goal) {   // walking to a clicked spot: turn towards it, then walk
        const w = this.walk, d = [this.goal[0] - w.pos[0], this.goal[1] - w.pos[1]], L = Math.hypot(...d);
        if (L < 0.08) this.goal = null;
        else {
          const want = Math.atan2(d[0], d[1]); let da = want - w.yaw; da = Math.atan2(Math.sin(da), Math.cos(da));
          w.yaw += da * Math.min(1, dt * 6);
          const before = w.pos.slice(); this.step(Math.min(L, 2.2 * dt) * Math.max(0, Math.cos(da)), 0);
          if (Math.hypot(w.pos[0] - before[0], w.pos[1] - before[1]) < 1e-4 && Math.abs(da) < 0.05) this.goal = null;   // a wall in the way
        }
      }
      if (this.hold) this.hold(dt);
      if (!this.model) return;
      const now = performance.now(), resting = now > this.settleAt;
      // phones: plain frames while moving, one frame with ambient occlusion once the camera rests
      const wantAO = this.composer && (!mobile || resting);
      if (!this.dirty && !(mobile && resting && this.needAO)) return;
      this.dirty = false;
      this.updateCamera(); this.updateLights(); this.updateMap();
      if (wantAO) { this.composer.render(dt); this.needAO = false; }
      else { this.renderer.render(this.scene, this.camera); this.needAO = true; }
      if (this.renderer.shadowMap.needsUpdate) this.renderer.shadowMap.needsUpdate = false;
    }

    /* ------------------------------------------------------------ capture for step 07 */
    // Renders the current room camera at w x h: the shaded view (JPEG, with ambient occlusion) and the
    // ID mask (PNG) where every pixel is exactly one class colour. Returns data URLs and the camera.
    capture(w = 1184, h = 888) {
      const r = this.renderer, ss = mobile ? 1 : 2, cam = this.camera.clone();
      cam.aspect = w / h; this.updateCamera(cam);
      this.updateLights();
      const keep = { size: r.getSize(new T.Vector2()), pr: r.getPixelRatio(), aspect: this.camera.aspect };
      r.setPixelRatio(1); r.setSize(w * ss, h * ss, false);
      let view;
      if (this.composer) {
        this.composer.setPixelRatio(1); this.composer.setSize(w * ss, h * ss);
        const passes = this.composer.passes; passes[0].camera = cam; this.gtao.camera = cam;
        this.renderer.shadowMap.needsUpdate = true;
        this.composer.render(0);
        view = this.downscale(this.canvas, w, h, 'image/jpeg', 0.9);
        passes[0].camera = this.camera; this.gtao.camera = this.camera;
      } else { r.render(this.scene, cam); view = this.downscale(this.canvas, w, h, 'image/jpeg', 0.9); }
      const mask = this.renderMask(cam, w, h);
      r.setPixelRatio(keep.pr); r.setSize(keep.size.x, keep.size.y, false); this.resize();
      this.request(true);
      return { view, mask, camera: this.getView(), width: w, height: h };
    }
    downscale(src, w, h, type, q) {
      const o = document.createElement('canvas'); o.width = w; o.height = h;
      const g = o.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(src, 0, 0, w, h);
      return o.toDataURL(type, q);
    }
    renderMask(cam, W, H) {
      const r = this.renderer, rt = new T.WebGLRenderTarget(W, H, { samples: 0, colorSpace: T.NoColorSpace });
      const keep = { tm: r.toneMapping, bg: this.scene.background, env: this.scene.environment, fog: this.scene.fog };
      const swapped = [];
      r.toneMapping = T.NoToneMapping; this.scene.background = new T.Color(0, 0, 0); this.scene.environment = null; this.scene.fog = null;
      this.scene.traverse(o => {
        if (!o.isMesh) return;
        swapped.push([o, o.material]);
        o.material = new T.MeshBasicMaterial({ color: CLASS_COLOR[o.userData.cls || 'furniture'] ?? 0, side: T.DoubleSide });
      });
      const ground = this.ground; if (ground) ground.visible = false; if (this.outdoor) this.outdoor.visible = false;
      r.setRenderTarget(rt); r.render(this.scene, cam); r.setRenderTarget(null);
      if (ground) ground.visible = true; if (this.outdoor) this.outdoor.visible = true;
      const px = new Uint8Array(W * H * 4); r.readRenderTargetPixels(rt, 0, 0, W, H, px);
      for (const [o, m] of swapped) { o.material.dispose(); o.material = m; }
      r.toneMapping = keep.tm; this.scene.background = keep.bg; this.scene.environment = keep.env; this.scene.fog = keep.fog;
      rt.dispose();
      const c = document.createElement('canvas'); c.width = W; c.height = H;
      const g = c.getContext('2d'), img = g.createImageData(W, H);
      for (let y = 0; y < H; y++) img.data.set(px.subarray((H - 1 - y) * W * 4, (H - y) * W * 4), y * W * 4);   // flip
      for (let i = 3; i < img.data.length; i += 4) img.data[i] = 255;
      g.putImageData(img, 0, 0);
      return c.toDataURL('image/png');
    }
    // A plain screenshot of what is on screen (for thumbnails).
    snapshot(type = 'image/jpeg', q = 0.85) { this.updateCamera(); if (this.composer) this.composer.render(0); else this.renderer.render(this.scene, this.camera); return this.canvas.toDataURL(type, q); }

    /* ------------------------------------------------------------ downloads */
    // The building and its furniture as one binary glTF (opens in Blender, SketchUp, Unreal, web viewers).
    async exportGLB() {
      const ex = new T.GLTFExporter(), off = [];
      // textures still loading have no pixels yet: leave them out rather than fail
      this.root.traverse(o => {
        if (!o.isMesh || !o.material) return;
        for (const mt of [].concat(o.material)) for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap']) {
          const t = mt[k], img = t && t.image;
          if (t && !(img && (img.width || img.videoWidth))) { off.push([mt, k, t]); mt[k] = null; }
        }
      });
      let data;
      try { data = await ex.parseAsync(this.root, { binary: true, onlyVisible: true, maxTextureSize: 512 }); }
      finally { for (const [mt, k, t] of off) mt[k] = t; }
      // (textures go in as JPEG; furniture copies share their meshes)
      return new Blob([data], { type: 'model/gltf-binary' });
    }

    // Move the viewer to another element (steps 04 and 07 share one WebGL context).
    attach(host) {
      if (host === this.host) return;
      this.ro.unobserve(this.host); this.host = host;
      host.prepend(this.overlay); host.prepend(this.canvas); this.ro.observe(host); this.resize();
    }
    dispose() { this.ro.disconnect(); this.clear(); this.renderer.dispose(); this.canvas.remove(); this.overlay.remove(); }
  }
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const shortName = n => { n = String(n || ''); return n.length > 14 ? n.split(/[\s/]+/)[0] : n; };
  ModelViewer.CLASS_COLOR = CLASS_COLOR; ModelViewer.DEFAULT_PALETTE = DEFAULT_PALETTE; ModelViewer.mobile = mobile;
  window.ModelViewer = ModelViewer;
})();
