// Static production pages should work without mounting an app or running a build.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, existsSync } = require('node:fs');
const { resolve } = require('node:path');
const root = resolve(__dirname, '../..');
const read = file => readFileSync(resolve(root, file), 'utf8');
const origin = 'https://brixine.matri6.com';
const posts = [
  'ai-floor-plan-to-3d-converter', '2d-floor-plan-to-3d-house-model',
  'ai-architectural-visualization', 'real-estate-visualization-software',
  'ai-tools-for-architects-and-interior-designers'
].map(slug => 'blog/' + slug + '.html');
const priceGuide = '3d-rendering-cost-india/index.html';
const cardsInOrder = [...posts.slice(0, 4), priceGuide, posts[4]];
const files = ['index.html', 'lab.html', 'what-is-brixine/index.html', 'floor-plan-guide/index.html',
  'real-estate-visualization/index.html', priceGuide, ...posts];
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
    if (file.endsWith('/index.html')) {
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

test('blog cards, list schema and directly readable articles agree', () => {
  const home = read('index.html');
  const listed = JSON.parse(home.match(/<script type="application\/ld\+json">([\s\S]+?)<\/script>/)[1])
    ['@graph'].find(item => item['@type'] === 'ItemList').itemListElement;
  assert.deepEqual(listed.map(item => item.url), cardsInOrder.map(file => origin + route(file)));
  const cards = [...home.matchAll(/<a class="post-card" href="([^"]+)"[^>]*>([\s\S]+?)<\/a>/g)];
  assert.deepEqual(cards.map(card => card[1]), cardsInOrder.map(route));
  for (const [i, file] of cardsInOrder.entries()) {
    const html = read(file);
    const node = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]+?)<\/script>/)[1])
      ['@graph'].find(item => item['@type'] === (file === priceGuide ? 'Article' : 'BlogPosting'));
    assert.equal(node.url, origin + route(file));
    assert.match(html, /<article class="post-content">/);
    assert.equal(html.match(/<h1[^>]*>(.+?)<\/h1>/)[1].replace(/<[^>]+>/g, ''), node.headline);
    assert.ok(cards[i][2].includes('<h3>' + listed[i].name + '</h3>'));
    const src = 'src="' + new URL([].concat(node.image)[0]).pathname + '"';
    assert.ok(cards[i][2].includes(src) && html.includes(src));
    for (const [, link] of html.matchAll(/href="(\/blog\/[^"]+)"/g)) {
      assert.ok(existsSync(resolve(root, link.slice(1))) || posts.map(route).includes(link), link);
    }
  }
});

test('one India price guide retains the worked quote and redirects legacy links', () => {
  const retired = '/blog/3d-house-rendering-cost-india';
  const destination = route(priceGuide);
  const guide = read(priceGuide);
  assert.match(guide, /id="four-view-budget"/);
  assert.match(guide, /₹32,500/);
  assert.match(guide, /<blockquote>Please quote two daylight exterior views/);
  const redirects = read('_redirects').split('\n').map(line => line.trim().split(/\s+/));
  for (const path of [retired, retired + '.html']) {
    assert.deepEqual(redirects.find(rule => rule[0] === path), [path, destination, '301!']);
  }
  for (const file of [...files, 'llms.txt', 'sitemap.xml']) {
    assert.ok(!read(file).includes(retired), file);
  }
});

test('the blog precedes the early-access form and footer', () => {
  const home = read('index.html');
  const offsets = ['id="blog"', 'id="access"', 'id="leadForm"', '<footer'].map(token => home.indexOf(token));
  assert.ok(offsets.every((offset, i) => offset >= 0 && (!i || offset > offsets[i - 1])));
});
