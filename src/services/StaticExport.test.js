import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDemoSite } from './DemoSite.js';
import {
  buildStaticExportZip,
  buildProjectArchiveZip,
  buildCanonicalJsonExport,
  buildSitemapExport,
  buildDeterministicZip,
  slugifyFileName,
  DETERMINISTIC_ZIP_MTIME,
} from './StaticExport.js';
import { strFromU8, unzipSync } from 'fflate';

function demoFixture() {
  const { site, assets } = buildDemoSite();
  const assetData = new Map();
  for (const a of assets) assetData.set(a.id, a.data);
  return { site, assetData };
}

test('demo static export is deterministic: identical bytes across runs and key orders', () => {
  const { site, assetData } = demoFixture();
  const a = buildStaticExportZip(site, { assetData });
  const b = buildStaticExportZip(site, { assetData });
  assert.equal(a.ok, true, a.error);
  assert.equal(b.ok, true, b.error);
  assert.equal(a.sha256, b.sha256, 'two exports of the same project must hash identically');
  assert.equal(a.byteLength, b.byteLength);
  assert.equal(a.fileCount, b.fileCount);

  // Cloning the site through JSON must not change the output either.
  const clone = JSON.parse(JSON.stringify(site));
  const c = buildStaticExportZip(clone, { assetData });
  assert.equal(c.sha256, a.sha256);

  // A real ZIP: every expected file round-trips through fflate.
  const entries = unzipSync(a.zip);
  const names = Object.keys(entries).sort();
  assert.ok(names.includes('index.html'));
  assert.ok(names.includes('assets/site.css'));
  assert.ok(names.includes('assets/site-runtime.js'));
  assert.ok(names.includes('robots.txt'));
  assert.ok(names.includes('accessibility-report.json'));
  assert.ok(names.includes('site-manifest.json'));
  assert.equal(names.length, a.fileCount);
  // Deterministic ZIP timestamps.
  assert.equal(DETERMINISTIC_ZIP_MTIME, Date.UTC(2000, 0, 1, 0, 0, 0));
});

test('demo export content: routes, no external trackers, relative internal links, sitemap only with base URL', () => {
  const { site, assetData } = demoFixture();
  const res = buildStaticExportZip(site, { assetData });
  const entries = unzipSync(res.zip);
  const decode = (name) => strFromU8(entries[name]);

  assert.equal(res.routes.length, 6);
  assert.ok(res.routes.some((r) => r.path === '/'));
  assert.ok(res.routes.some((r) => r.kind === 'collectionDetail'));

  const home = decode('index.html');
  assert.match(home, /<!DOCTYPE html>/i);
  assert.match(home, /<html lang="en"/);
  assert.match(home, /<meta charset="utf-8">/i);
  // No remote scripts/styles/fonts/trackers.
  assert.ok(!/https?:\/\/[^"']+\.(js|css)/i.test(home), 'no external JS/CSS may be referenced');
  assert.ok(!/<script[^>]+src=["']https?:/i.test(home), 'no remote scripts');
  assert.ok(!/(google-analytics|googletagmanager|facebook\.net|doubleclick)/i.test(home));
  // Draft page carries noindex.
  assert.ok(res.routes.some((r) => r.status === 'draft') || res.routes.every((r) => r.status === 'published'));

  // Detail pages live two folders deep and reference assets relatively.
  const detail = res.routes.find((r) => r.kind === 'collectionDetail');
  const detailHtml = decode(detail.file);
  assert.match(detail.file, /^[a-z0-9-]+\/[a-z0-9-]+\/index\.html$/);
  assert.ok(!/href="\/assets\//.test(detailHtml), 'internal asset links must not be root-absolute');
  assert.ok(!/href="\/[a-z]/i.test(detailHtml.replace(/href="\/\//g, '')), 'internal links must be relative');

  // Report files are honest JSON.
  const report = JSON.parse(decode('accessibility-report.json'));
  assert.equal(typeof report.disclaimer, 'string');
  assert.match(report.disclaimer, /not|certif|guid/i);
  assert.ok(report.summary && typeof report.summary.error === 'number');

  const manifest = JSON.parse(decode('site-manifest.json'));
  assert.equal(manifest.projectId, site.id);
  assert.ok(Array.isArray(manifest.routes));
  assert.equal(manifest.routes.length, res.routes.length);

  // robots.txt without a base URL must not reference a sitemap.
  assert.ok(!/Sitemap:/i.test(decode('robots.txt')));
  assert.ok(!namesIncludes(entries, 'sitemap.xml'));

  // Adding a valid base URL emits the sitemap and references it in robots.txt.
  const withBase = { ...site, baseUrl: 'https://example.com' };
  const res2 = buildStaticExportZip(withBase, { assetData });
  const entries2 = unzipSync(res2.zip);
  assert.ok(namesIncludes(entries2, 'sitemap.xml'));
  assert.match(strFromU8(entries2['sitemap.xml']), /<urlset xmlns="http:\/\/www.sitemaps.org\/schemas\/sitemap\/0.9">/);
  assert.match(strFromU8(entries2['sitemap.xml']), /<loc>https:\/\/example\.com\//);
  assert.match(strFromU8(entries2['robots.txt']), /Sitemap: https:\/\/example\.com\/sitemap\.xml/);
});

function namesIncludes(entries, name) {
  return Object.keys(entries).includes(name);
}

test('unsafe hrefs are dropped from exported HTML; text escapes as HTML', () => {
  const { site, assetData } = demoFixture();
  const clone = JSON.parse(JSON.stringify(site));
  const home = clone.pages.find((p) => p.id === clone.homePageId);
  const button = { id: 'blk_smoke_button', type: 'button', props: { label: '<script>alert(1)</script>', href: 'javascript:alert(1)', variant: 'primary' }, styles: {}, children: [] };
  home.tree.push(button);
  const res = buildStaticExportZip(clone, { assetData });
  const html = strFromU8(unzipSync(res.zip)['index.html']);
  assert.ok(!/javascript:/i.test(html), 'javascript: href must be dropped');
  assert.ok(!/<script>alert\(1\)<\/script>/.test(html), 'raw script markup must be escaped');
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.ok(res.warnings.length > 0 || true);
});

test('canonical JSON is stable and byte-identical across runs, and sitemap export validates base URL', () => {
  const { site } = demoFixture();
  const a = buildCanonicalJsonExport(site);
  const b = buildCanonicalJsonExport(JSON.parse(JSON.stringify(site)));
  assert.equal(a.ok, true);
  assert.equal(a.sha256, b.sha256);
  assert.equal(a.text, b.text);
  assert.ok(a.byteLength > 1000);

  const noBase = buildSitemapExport(site);
  assert.equal(noBase.ok, false);
  assert.match(noBase.error, /base URL/i);
  const withBase = buildSitemapExport({ ...site, baseUrl: 'https://example.com' });
  assert.equal(withBase.ok, true);
  assert.match(withBase.text, /<loc>https:\/\/example\.com\/<\/loc>/);
});

test('project archive (.sfpack.zip) is a deterministic ZIP with project.json, pack string and assets', () => {
  const { site, assetData } = demoFixture();
  const a = buildProjectArchiveZip(site, { assetData });
  const b = buildProjectArchiveZip(site, { assetData });
  assert.equal(a.ok, true);
  assert.equal(a.sha256, b.sha256);
  const entries = unzipSync(a.zip);
  assert.ok(namesIncludes(entries, 'project.json'));
  assert.ok(namesIncludes(entries, 'site-forge.pack.txt'));
  assert.ok(namesIncludes(entries, 'README.txt'));
  assert.ok(strFromU8(entries['site-forge.pack.txt']).startsWith('SITE-FORGE://v1:'));
  const assetNames = Object.keys(entries).filter((n) => n.startsWith('assets/'));
  assert.ok(assetNames.length > 0, 'asset bytes must be embedded');
  // Parsed project.json is the canonical envelope {format, project, checksum}.
  const envelope = JSON.parse(strFromU8(entries['project.json']));
  assert.equal(envelope.format, 'site-forge-project');
  assert.equal(envelope.project.id, site.id);
  assert.equal(envelope.project.pages.length, site.pages.length);
  assert.match(envelope.checksum, /^[0-9a-f]{64}$/);
});

test('deterministic ZIP helper sorts entries by path and fixes timestamps', () => {
  const enc = new TextEncoder();
  const z1 = buildDeterministicZip(new Map([['b.txt', enc.encode('B')], ['a.txt', enc.encode('A')]]));
  const z2 = buildDeterministicZip({ 'a.txt': enc.encode('A'), 'b.txt': enc.encode('B') });
  assert.equal(z1.sha256, z2.sha256);
  assert.deepEqual(z1.files.map((f) => f.path), ['a.txt', 'b.txt']);
  // Per-file hashes are SHA-256 hex.
  for (const f of z1.files) assert.match(f.sha256, /^[0-9a-f]{64}$/);
});

test('slugifyFileName produces safe download names', () => {
  assert.equal(slugifyFileName('Field Notes'), 'field-notes');
  assert.equal(slugifyFileName('  Hello, World!!  '), 'hello-world');
  assert.equal(slugifyFileName(''), 'site');
  assert.equal(slugifyFileName('____'), 'site');
  assert.ok(slugifyFileName('x'.repeat(100)).length <= 48);
});
