// Step 06: the style folders are ranked from the survey in code, with reasons. Run: node --test tests/js
const test = require('node:test');
const assert = require('node:assert/strict');
globalThis.BrixineDesign = require('../../server/brixine/data/design.json');
const { rank } = require('../../js/steps/rank.js');
const D = globalThis.BrixineDesign;

test('six style folders, each with three pictures, palette, materials and lighting as data', () => {
  assert.equal(D.styles.length, 6);
  assert.deepEqual(D.styles.map(s => s.name), ['Indian luxury', 'Modern minimal', 'German modern', 'Warm contemporary', 'Japandi', 'Tropical']);
  const index = require('../../assets/styles/index.json');
  const vm = require('node:vm'), fs = require('node:fs'), box = { window: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('../../js/steps/design-data.js'), 'utf8'), box);
  assert.deepEqual(JSON.parse(JSON.stringify(box.window.BrixineDesign.pictures)), index, 'the browser copy carries the picture list');
  for (const s of D.styles) {
    assert.equal(s.images.length, 3, s.id);
    for (const img of s.images) {
      assert.ok(index[img.id], `${img.id} has a picture`);
      assert.match(index[img.id].file, /^assets\/styles\/[a-z_-]+\.webp$/);
      assert.ok(['3d', 'flux'].includes(index[img.id].source));
      assert.ok(index[img.id].kb < 200, `${img.id} is compressed`);
    }
    assert.ok(s.palette.length >= 4 && s.palette.every(p => /^#[0-9a-f]{6}$/.test(p.hex) && p.name));
    assert.ok(s.materials.length >= 4 && s.lighting.text && s.lighting.kelvin >= 2000 && s.lighting.kelvin <= 6500);
    assert.ok(s.prompt.length > 40 && s.prompt.length < 400);
    // weights only refer to real answers
    for (const [dim, w] of Object.entries(s.fit)) {
      const q = D.survey.find(x => x.id === (dim === 'climate' ? 'place' : dim));
      assert.ok(q, dim);
      for (const k of Object.keys(w)) assert.ok(q.options.some(o => o.id === k), `${s.id}.${dim}.${k}`);
    }
  }
});

test('with no answers: the design order, no reasons, no match badges', () => {
  const r = rank({});
  assert.deepEqual(r.map(x => x.id), D.styles.map(s => s.id));
  assert.ok(r.every(x => x.match === null && x.reasons.length === 0));
});

test('a humid-city family with earthy colours gets warm or tropical styles first, and says why', () => {
  const r = rank({ buyer: 'young_family', place: { city: 'Kochi', climate: 'warm_humid' }, budget: 'mid',
    colours: ['earthy', 'greens'], materials: ['cane', 'wood'], mood: ['airy'], musts: ['plants', 'kids'] });
  assert.equal(r[0].id, 'tropical');
  assert.equal(r[0].match, 'best');
  assert.ok(r[0].reasons.length >= 1 && r[0].reasons.length <= 3);
  assert.ok(r[0].reasons.some(t => /warm and humid climate/.test(t)), r[0].reasons.join(' | '));
  assert.ok(r[0].score > r[5].score);
});

test('a luxury buyer who wants marble and brass gets Indian luxury first', () => {
  const r = rank({ buyer: 'luxury', budget: 'luxury', colours: ['jewel', 'black_brass'], materials: ['marble', 'brass'], mood: ['grand'], musts: ['pooja'] });
  assert.equal(r[0].id, 'indian_luxury');
  assert.ok(r[0].reasons[0].length > 5);
  assert.ok(r.find(x => x.id === 'indian_luxury').reasons.some(t => /marble, brass/.test(t)));
});

test('an investor on a value budget who wants easy upkeep gets modern minimal first', () => {
  const r = rank({ buyer: 'investor', budget: 'value', colours: ['greys'], mood: ['calm'], musts: ['low_maint', 'storage'] });
  assert.equal(r[0].id, 'modern_minimal');
  assert.ok(r.find(x => x.id === 'indian_luxury').clashes.some(t => /value budget/.test(t)), 'a clash is said, not hidden');
});

test('a cold city ranks tropical last and says so', () => {
  const r = rank({ place: { city: 'Shimla', climate: 'cold' } });
  assert.equal(r[r.length - 1].id, 'tropical');
  assert.ok(r[r.length - 1].clashes.some(t => /cold climate/.test(t)));
  assert.equal(r[0].id, 'german_modern');
});

test('reasons are plain sentences without ids', () => {
  const r = rank({ buyer: 'nri', colours: ['warm_neutrals'], materials: ['wood', 'stone', 'fabric'], mood: ['cosy', 'calm'], musts: ['kids', 'entertain'] });
  for (const x of r) for (const t of [...x.reasons, ...x.clashes]) assert.doesNotMatch(t, /_|undefined/, t);
});
