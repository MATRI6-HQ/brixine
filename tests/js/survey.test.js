// Step 05 survey: city and climate from the project location. Run: node --test tests/js
const test = require('node:test');
const assert = require('node:assert/strict');
globalThis.window = globalThis;
window.BrixineSteps = { register() {} };
window.BrixineDesign = require('../../server/brixine/data/design.json');
require('../../js/steps/survey.js');
const { placeFrom, answerText } = window.BrixineSurvey;

test('city and climate come from the project location', () => {
  assert.deepEqual(placeFrom('Baner, Pune, Maharashtra 411045'), { city: 'Pune', climate: 'warm_humid' });
  assert.deepEqual(placeFrom('Sector 62, NOIDA'), { city: 'Noida', climate: 'composite' });
  assert.deepEqual(placeFrom('Whitefield, Bengaluru'), { city: 'Bengaluru', climate: 'temperate' });
  assert.deepEqual(placeFrom('Navi Mumbai'), { city: 'Navi Mumbai', climate: 'warm_humid' }, 'the longest name wins');
  assert.deepEqual(placeFrom('https://www.google.com/maps/place/Jaipur,+Rajasthan/@26.9,75.8,12z'), { city: 'Jaipur', climate: 'hot_dry' });
});

test('an unknown place keeps the text and leaves the climate to the user', () => {
  assert.deepEqual(placeFrom('Kalyani Nagar'), { city: 'Kalyani Nagar', climate: null });
  assert.equal(placeFrom('https://maps.app.goo.gl/abc123'), null, 'a short map link has no name in it');
  assert.equal(placeFrom(''), null);
  assert.equal(placeFrom(null), null);
  assert.ok(placeFrom('x'.repeat(200)).city.length <= window.BrixineDesign.city_max);
});

test('answers read back as plain text', () => {
  const Q = Object.fromEntries(window.BrixineDesign.survey.map(q => [q.id, q]));
  assert.equal(answerText(Q.buyer, 'nri'), 'NRI buyers');
  assert.equal(answerText(Q.colours, ['greys', 'greens']), 'Greys and charcoal, Sage and olive');
  assert.equal(answerText(Q.place, { city: 'Pune', climate: 'warm_humid' }), 'Pune · Warm and humid');
  assert.equal(answerText(Q.mood, []), '');
  assert.equal(answerText(Q.notes, null), '');
});
