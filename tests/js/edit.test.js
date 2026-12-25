// Step 08: the browser's word rules give the same answers as the server's (same phrases as
// server/tests/test_edits.py), so a building change is caught before any request is sent.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const design = JSON.parse(fs.readFileSync(path.join(ROOT, 'server/brixine/data/design.json'), 'utf8'));
const cases = JSON.parse(fs.readFileSync(path.join(ROOT, 'server/tests/fixtures/edit_cases.json'), 'utf8')).cases;
const R = require(path.join(ROOT, 'js/steps/edit-rules.js'))(design.edit);

test('building changes go to the step that owns them', () => {
  for (const c of cases) assert.strictEqual(R.structural(c.text), c.go, c.text);
});

test('the parts that may change are guessed from the words', () => {
  for (const c of cases.filter(c => c.go === null)) assert.deepStrictEqual(R.guessAreas(c.text), c.areas, c.text);
});

test('suggestions are allowed edits with a part to change', () => {
  for (const t of R.suggestions) {
    assert.strictEqual(R.structural(t), null, t);
    assert.ok(R.guessAreas(t).length, t);
  }
});

test('the browser copy carries the same rules', () => {
  const src = fs.readFileSync(path.join(ROOT, 'js/steps/design-data.js'), 'utf8');
  const data = JSON.parse(src.slice(src.indexOf('{'), src.lastIndexOf('}') + 1));
  assert.deepStrictEqual(data.edit, design.edit);
});
