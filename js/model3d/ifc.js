// IFC4 export of the step-04 model (js/model3d/build.js), made in the browser: opens in Revit, ArchiCAD,
// BIMcollab, BlenderBIM and other BIM tools. Holds real building elements, not a mesh:
//   IfcWall (extruded, with IfcOpeningElement voids), IfcDoor, IfcWindow, IfcSlab per room and
//   IfcSpace per room (its name and area), on one IfcBuildingStorey. Furniture is not included.
// Units are metres. Plan x -> IFC X, plan y (down the page) -> IFC -Y, so the plan is not mirrored.
(function (root) {
  const CH = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$';
  // IfcGloballyUniqueId: 128 random bits in IFC's 22-character base-64.
  function guid(rand) {
    const b = []; for (let i = 0; i < 16; i++) b.push(Math.floor(rand() * 256));
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    let n = 0n; for (const x of b) n = (n << 8n) | BigInt(x);
    let s = ''; for (let i = 0; i < 22; i++) { s = CH[Number(n & 63n)] + s; n >>= 6n; }
    return s;
  }
  // STEP strings: quotes doubled, backslashes escaped, anything outside printable ASCII as \X2\hhhh\X0\.
  function str(v) {
    if (v == null || v === '') return '$';
    let out = '';
    for (const ch of String(v)) {
      const c = ch.codePointAt(0);
      if (ch === "'") out += "''"; else if (ch === '\\') out += '\\\\';
      else if (c >= 32 && c < 127) out += ch;
      else if (c > 0xffff) { const u = ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0') + ch.charCodeAt(1).toString(16).toUpperCase().padStart(4, '0'); out += '\\X2\\' + u + '\\X0\\'; }
      else out += '\\X2\\' + c.toString(16).toUpperCase().padStart(4, '0') + '\\X0\\';
    }
    return "'" + out + "'";
  }
  const num = x => { const v = Math.round(x * 1e6) / 1e6; return Number.isInteger(v) ? v.toFixed(1) : String(v); };

  function toIFC(model, opts = {}) {
    if (!model) throw new Error('No model');
    const rand = opts.random || Math.random, H = model.heights;
    const lines = []; let id = 0;
    const E = (s) => { lines.push(`#${++id}=${s};`); return '#' + id; };
    const P3 = (x, y, z) => E(`IFCCARTESIANPOINT((${num(x)},${num(y)},${num(z)}))`);
    const P2 = (x, y) => E(`IFCCARTESIANPOINT((${num(x)},${num(y)}))`);
    const D3 = (x, y, z) => E(`IFCDIRECTION((${num(x)},${num(y)},${num(z)}))`);
    const D2 = (x, y) => E(`IFCDIRECTION((${num(x)},${num(y)}))`);
    const Z = D3(0, 0, 1);
    const ax3 = (p, xdir) => E(`IFCAXIS2PLACEMENT3D(${p},${Z},${xdir || '$'})`);
    const place = (rel, p, xdir) => E(`IFCLOCALPLACEMENT(${rel || '$'},${ax3(p, xdir)})`);
    const XY = p => [p[0], -p[1]];   // world (x, z) -> IFC (X, Y)

    // project, units, contexts
    const units = [E('IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)'), E('IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.)'), E('IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.)'), E('IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)')];
    const ua = E(`IFCUNITASSIGNMENT((${units.join(',')}))`);
    const ctx = E(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,${ax3(P3(0, 0, 0))},${D2(0, 1)})`);
    const body = E(`IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,${ctx},$,.MODEL_VIEW.,$)`);
    const project = E(`IFCPROJECT(${str(guid(rand))},$,${str(opts.name || 'Brixine plan')},${str('Made by Brixine from a confirmed floor plan (version ' + (opts.version || '?') + '). Heights are assumed unless set by the user.')},$,$,$,(${ctx}),${ua})`);
    const sitePl = place(null, P3(0, 0, 0)), site = E(`IFCSITE(${str(guid(rand))},$,'Site',$,$,${sitePl},$,$,.ELEMENT.,$,$,$,$,$)`);
    const bldPl = place(sitePl, P3(0, 0, 0)), bld = E(`IFCBUILDING(${str(guid(rand))},$,${str(opts.name || 'Building')},$,$,${bldPl},$,$,.ELEMENT.,$,$,$)`);
    const stPl = place(bldPl, P3(0, 0, 0)), storey = E(`IFCBUILDINGSTOREY(${str(guid(rand))},$,'Ground floor',$,$,${stPl},$,$,.ELEMENT.,0.)`);
    E(`IFCRELAGGREGATES(${str(guid(rand))},$,$,$,${project},(${site}))`);
    E(`IFCRELAGGREGATES(${str(guid(rand))},$,$,$,${site},(${bld}))`);
    E(`IFCRELAGGREGATES(${str(guid(rand))},$,$,$,${bld},(${storey}))`);

    const shape = (items, type = 'SweptSolid') => E(`IFCPRODUCTDEFINITIONSHAPE($,$,(${E(`IFCSHAPEREPRESENTATION(${body},'Body',${str(type)},(${items.join(',')}))`)}))`);
    // a box extruded up from z0: XDim along the local x axis starting at x0, YDim centred on y
    const boxSolid = (x0, len, y, wid, z0, h) => E(`IFCEXTRUDEDAREASOLID(${E(`IFCRECTANGLEPROFILEDEF(.AREA.,$,${E(`IFCAXIS2PLACEMENT2D(${P2(x0 + len / 2, y)},$)`)},${num(len)},${num(wid)})`)},${ax3(P3(0, 0, z0))},${Z},${num(h)})`);
    const polySolid = (poly, z0, h) => {
      const pts = poly.map(p => P2(...XY(p))); pts.push(pts[0]);
      const prof = E(`IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,${E(`IFCPOLYLINE((${pts.join(',')}))`)})`);
      return E(`IFCEXTRUDEDAREASOLID(${prof},${ax3(P3(0, 0, z0))},${Z},${num(h)})`);
    };
    const contained = [], spaces = [];
    const wallEl = {};

    // walls, with voids for every door and window
    for (const w of model.walls) {
      const a = XY(w.a), b = XY(w.b), L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (L < 0.05) continue;
      const dx = (b[0] - a[0]) / L, dy = (b[1] - a[1]) / L;
      const pl = place(stPl, P3(a[0], a[1], 0), D3(dx, dy, 0));
      const el = E(`IFCWALL(${str(guid(rand))},$,${str(w.exterior ? 'Exterior wall' : 'Interior wall')},$,$,${pl},${shape([boxSolid(0, L, 0, w.t, 0, H.ceiling)])},${str(w.id)},${w.exterior ? '.SOLIDWALL.' : '.PARTITIONING.'})`);
      wallEl[w.id] = { el, pl, t: w.t };
      contained.push(el);
      const ext = E(`IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(${w.exterior ? '.T.' : '.F.'}),$)`);
      const thick = E(`IFCPROPERTYSINGLEVALUE('Thickness',$,IFCPOSITIVELENGTHMEASURE(${num(w.t)}),$)`);
      const ps = E(`IFCPROPERTYSET(${str(guid(rand))},$,'Pset_WallCommon',$,(${ext},${thick}))`);
      E(`IFCRELDEFINESBYPROPERTIES(${str(guid(rand))},$,$,$,(${el}),${ps})`);
    }
    for (const o of model.openings) {
      const w = wallEl[o.wall]; if (!w) continue;
      const isWin = o.kind === 'window', z0 = isWin ? H.sill : 0, z1 = isWin ? H.windowTop : (o.kind === 'door' ? H.door : H.door);
      const oPl = place(w.pl, P3(o.s0, 0, 0));
      const op = E(`IFCOPENINGELEMENT(${str(guid(rand))},$,${str(isWin ? 'Window opening' : 'Door opening')},$,$,${oPl},${shape([boxSolid(0, o.width, 0, w.t + 0.04, z0, z1 - z0)])},$,.OPENING.)`);
      E(`IFCRELVOIDSELEMENT(${str(guid(rand))},$,$,$,${w.el},${op})`);
      if (o.kind === 'opening') continue;   // a plain gap: the void only
      const fPl = place(oPl, P3(0, 0, 0));
      const panel = shape([boxSolid(0, o.width, 0, isWin ? 0.06 : 0.04, z0, z1 - z0)]);
      const el = isWin
        ? E(`IFCWINDOW(${str(guid(rand))},$,'Window',$,$,${fPl},${panel},${str(o.id)},${num(z1 - z0)},${num(o.width)},.WINDOW.,.NOTDEFINED.,$)`)
        : E(`IFCDOOR(${str(guid(rand))},$,'Door',$,$,${fPl},${panel},${str(o.id)},${num(z1 - z0)},${num(o.width)},.DOOR.,.NOTDEFINED.,$)`);
      E(`IFCRELFILLSELEMENT(${str(guid(rand))},$,$,$,${op},${el})`);
      contained.push(el);
    }
    // a floor slab and a space for every room
    for (const r of model.rooms) {
      const ccw = r.polygon.slice(); { let s = 0; for (let i = 0; i < ccw.length; i++) { const p = XY(ccw[i]), q = XY(ccw[(i + 1) % ccw.length]); s += p[0] * q[1] - q[0] * p[1]; } if (s < 0) ccw.reverse(); }
      const slab = E(`IFCSLAB(${str(guid(rand))},$,${str('Floor: ' + (r.name || 'Room'))},$,$,${place(stPl, P3(0, 0, 0))},${shape([polySolid(ccw, -0.12, 0.12)])},$,.FLOOR.)`);
      contained.push(slab);
      const sp = E(`IFCSPACE(${str(guid(rand))},$,${str(r.name || 'Room')},$,$,${place(stPl, P3(0, 0, 0))},${shape([polySolid(ccw, 0, H.ceiling)])},${str(r.name || 'Room')},.ELEMENT.,.INTERNAL.,$)`);
      spaces.push(sp);
      const area = E(`IFCQUANTITYAREA('NetFloorArea',$,$,${num(r.area)},$)`);
      const q = E(`IFCELEMENTQUANTITY(${str(guid(rand))},$,'Qto_SpaceBaseQuantities',$,$,(${area}))`);
      E(`IFCRELDEFINESBYPROPERTIES(${str(guid(rand))},$,$,$,(${sp}),${q})`);
    }
    if (spaces.length) E(`IFCRELAGGREGATES(${str(guid(rand))},$,$,$,${storey},(${spaces.join(',')}))`);
    if (contained.length) E(`IFCRELCONTAINEDINSPATIALSTRUCTURE(${str(guid(rand))},$,$,$,(${contained.join(',')}),${storey})`);

    const now = (opts.now || new Date()).toISOString().slice(0, 19);
    return ['ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');",
      `FILE_NAME(${str((opts.name || 'brixine-plan') + '.ifc')},${str(now)},(''),(''),'Brixine','Brixine plan export','');`,
      "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;', ...lines, 'ENDSEC;', 'END-ISO-10303-21;', ''].join('\n');
  }

  const api = { toIFC, guid };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.BrixineIFC = api;
})(typeof window !== 'undefined' ? window : globalThis);
