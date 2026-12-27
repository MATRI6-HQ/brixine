// Static production pages should work without mounting an app or running a build.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, existsSync } = require('node:fs');
const { resolve } = require('node:path');
const root = resolve(__dirname, '../..');
const read = file => readFileSync(resolve(root, file), 'utf8');
const origin = 'https://brixine.matri6.com';
const files = ['index.html', 'lab.html', 'what-is-brixine/index.html', 'floor-plan-guide/index.html',
  'real-estate-visualization/index.html', '3d-rendering-cost-india/index.html'];
const route = file => '/' + file.replace(/index\.html$|\.html$/, '');
const urls = files.map(file => origin + route(file));

test('the sitemap and crawl files cover the public site', () => {
  const locs = Array.from(read('sitemap.xml').matchAll(/<loc>([^<]+)<\/loc>/g), m => m[1]);
  assert.deepEqual(locs.sort(), [...urls].sort());
  const robots = read('robots.txt');
  assert.ok(robots.includes('Sitemap: ' + origin + '/sitemap.xml'));
  assert.doesNotMatch(robots, /^Disallow:\s*\//im);
  for (const url of urls) assert.ok(read('llms.txt').includes('(' + url + ')'), url);
  for (const file of ['privacy.html', 'plan.html', '404.html']) {
    assert.match(read(file), /name="robots" content="noindex/);
    assert.equal(read(file).match(/<h1\b/g)?.length, 1);
  }
});

test('all sitemap pages are reachable by following static links from home', () => {
  const visited = new Set(['/']);
  for (const path of visited) {
    const file = files.find(f => route(f) === path);
    for (const [, href] of read(file).matchAll(/<a\s[^>]*?href="([^"]+)"/g)) {
      const link = new URL(href, origin + path);
      if (link.origin !== origin) continue;
      const dest = route(link.pathname.slice(1));
      if (urls.includes(origin + dest)) visited.add(dest);
    }
  }
  assert.deepEqual(visited, new Set(files.map(route)));
});

test('public pages have distinct metadata, one heading, and valid JSON-LD references', () => {
  const seen = new Set();
  for (const file of files) {
    const html = read(file);
    const url = origin + route(file);
    assert.doesNotMatch(html, /noindex/i);
    assert.equal(html.match(/rel="canonical"/g)?.length, 1);
    assert.ok(html.includes('rel="canonical" href="' + url + '"'));
    assert.equal(html.match(/<h1\b/g)?.length, 1);
    for (const pattern of [/<title>(.+?)<\/title>/, /name="description" content="([^"]+)"/, /<h1[^>]*>(.+?)<\/h1>/]) {
      const value = html.match(pattern)?.[1].replace(/<[^>]+>/g, ' ').trim();
      assert.ok(value && !seen.has(value), file + ' ' + value);
      seen.add(value);
    }
    const graph = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]+?)<\/script>/)[1])['@graph'];
    assert.ok(graph.some(node => node.url === url && node['@id'] === url + '#page'));
    if (file !== 'index.html') {
      const crumbs = graph.find(node => node['@type'] === 'BreadcrumbList');
      assert.equal(crumbs.itemListElement.at(-1).item, url);
    }
    if (file.includes('/')) {
      const faq = graph.find(node => node['@type'] === 'FAQPage');
      const body = html.split('<body>')[1];
      for (const question of faq.mainEntity) assert.ok(body.includes(question.name), question.name);
    }
    for (const [tag] of html.matchAll(/<img\b[^>]*>/g)) {
      assert.match(tag, / alt="[^"]*"/);
      const src = tag.match(/ src="([^"]+)"/)?.[1];
      if (!src) continue;
      assert.ok(existsSync(resolve(root, src.slice(1))), src);
      assert.match(src, /\.webp$/);
      assert.match(tag, /width="\d+" height="\d+"/);
    }
  }
});
