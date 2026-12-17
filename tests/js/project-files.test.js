const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ctx = {};
vm.runInNewContext(fs.readFileSync(require.resolve('../../js/project-files.js'), 'utf8'), ctx);

test('project cleanup removes nested previews and originals across pages', async () => {
  const removed = [];
  const entries = Array.from({length: 101}, (_, i) => ({ id: String(i), name: i + '.pdf' }));
  entries.push({ id: null, name: 'pages' });
  const bucket = {
    async list(folder, { offset, limit }) {
      if (folder === 'guest/project/pages') return { data: [{ id: 'img', name: 'page-1.png' }] };
      assert.equal(folder, 'guest/project');
      return { data: removed.length ? [] : entries.slice(offset, offset + limit) };
    },
    async remove(paths) { removed.push(...paths); return {}; }
  };
  await ctx.removeProjectFiles(bucket, 'guest', 'project');
  assert.equal(new Set(removed).size, 102);
  assert.ok(removed.includes('guest/project/pages/page-1.png'));
});

test('cleanup errors prevent deleting the database record', async () => {
  const bucket = {
    list: async () => ({ data: [{ id: 'x', name: 'plan.pdf' }] }),
    remove: async () => ({ error: new Error('offline') })
  };
  await assert.rejects(ctx.removeProjectFiles(bucket, 'guest', 'project'), /offline/);
  bucket.remove = async () => ({});
  await assert.rejects(ctx.removeProjectFiles(bucket, 'guest', 'project'), /remain/);
});
