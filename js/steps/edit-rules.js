// Step 08 word rules, read from design.json's "edit" section (the same rules the server applies).
// structural(text) -> 3 or 4 when the words ask to change the building (never sent to the AI), else null.
// guessAreas(text) -> the parts that may change, in a fixed order.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.BrixineEditRules = factory(root.BrixineDesign.edit);
})(typeof self !== 'undefined' ? self : this, function (rules) {
  const ORDER = ['floor', 'wall', 'ceiling', 'furniture', 'door', 'window', 'lighting'];
  const rx = s => new RegExp(s, 'i');
  const tidy = t => String(t || '').replace(/\s+/g, ' ').trim();
  return {
    ORDER,
    maxLen: rules.max_len,
    structural(text) {
      const t = tidy(text);
      for (const r of rules.structural) if (rx(r.re).test(t)) return r.go;
      return null;
    },
    structuralText: go => rules.structural_text[String(go)],
    guessAreas(text) {
      const t = tidy(text), found = new Set();
      for (const w of rules.words) if (rx(w.re).test(t)) w.areas.forEach(a => found.add(a));
      return ORDER.filter(a => found.has(a));
    },
    areas: rules.areas,
    suggestions: rules.suggestions,
  };
});
