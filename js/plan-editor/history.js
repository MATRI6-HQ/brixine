// Undo / redo as a stack of whole-plan snapshots. Plans are small (a few KB), so this is simple and exact.
(function (root) {
  class History {
    constructor(initial, limit = 100) { this.limit = limit; this.reset(initial); }
    reset(state) { this.past = []; this.future = []; this.present = clone(state); }
    // Record the current state, then replace it with `next`.
    commit(next) {
      const n = clone(next);
      if (JSON.stringify(n) === JSON.stringify(this.present)) return false;
      this.past.push(this.present);
      if (this.past.length > this.limit) this.past.shift();
      this.present = n; this.future = [];
      return true;
    }
    undo() { if (!this.past.length) return null; this.future.push(this.present); this.present = this.past.pop(); return clone(this.present); }
    redo() { if (!this.future.length) return null; this.past.push(this.present); this.present = this.future.pop(); return clone(this.present); }
    get canUndo() { return this.past.length > 0; }
    get canRedo() { return this.future.length > 0; }
  }
  const clone = s => JSON.parse(JSON.stringify(s));
  if (typeof module !== 'undefined' && module.exports) module.exports = { History }; else root.PlanHistory = History;
})(typeof window !== 'undefined' ? window : globalThis);
