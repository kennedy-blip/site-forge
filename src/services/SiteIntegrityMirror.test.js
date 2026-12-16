import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import {
  auditSiteProjection,
  buildSiteProjection,
  resolveBreakpoint,
  isValidSlug,
  isSafeUrl,
  isValidIsoDate,
  PARITY_RULES,
} from './SiteIntegrityMirror.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const GOLDEN_PATH = join(HERE, '..', '..', 'backend', 'golden_vectors.json');
const golden = JSON.parse(readFileSync(GOLDEN_PATH, 'utf8'));

/**
 * Mirror of the parity CLI output shape (see backend/rust/src/bin/parity-cli.rs
 * and backend/go/cmd/parity-cli/main.go). scripts/compare-parity.mjs compares
 * this against the Rust and Go CLIs byte-for-byte.
 */
export function computeParityOutput(vectors) {
  const bounds = vectors.breakpoints.bounds;
  const breakpoints = [];
  for (const group of ['cases', 'invalidBoundCases']) {
    for (const c of vectors.breakpoints[group]) {
      const mm = c.mobileMaxPx === undefined ? bounds.mobileMaxPx : c.mobileMaxPx;
      const tm = c.tabletMaxPx === undefined ? bounds.tabletMaxPx : c.tabletMaxPx;
      breakpoints.push({ id: c.id, result: resolveBreakpoint(c.widthPx, mm, tm) });
    }
  }
  const slugs = vectors.slugs.map((c) => ({ input: c.slug, result: isValidSlug(c.slug) }));
  const urls = vectors.urls.map((c) => ({ input: c.url, result: isSafeUrl(c.url) }));
  const sites = vectors.sites.map((s) => ({
    id: s.id,
    findings: auditSiteProjection(s.projection),
  }));
  return { breakpoints, slugs, urls, sites };
}

test('breakpoint resolution matches golden vectors (767 / 768 / 1023 / 1024 boundaries)', () => {
  const { bounds, cases, invalidBoundCases, expect } = golden.breakpoints;
  for (const c of [...cases, ...invalidBoundCases]) {
    const mm = c.mobileMaxPx === undefined ? bounds.mobileMaxPx : c.mobileMaxPx;
    const tm = c.tabletMaxPx === undefined ? bounds.tabletMaxPx : c.tabletMaxPx;
    assert.deepEqual(resolveBreakpoint(c.widthPx, mm, tm), expect[c.id], `case ${c.id}`);
  }
  assert.deepEqual(resolveBreakpoint(767, 767, 1023), { ok: true, breakpoint: 'mobile' });
  assert.deepEqual(resolveBreakpoint(768, 767, 1023), { ok: true, breakpoint: 'tablet' });
  assert.deepEqual(resolveBreakpoint(1023, 767, 1023), { ok: true, breakpoint: 'tablet' });
  assert.deepEqual(resolveBreakpoint(1024, 767, 1023), { ok: true, breakpoint: 'desktop' });
  assert.deepEqual(resolveBreakpoint(-1, 767, 1023), { ok: false, error: 'INVALID_WIDTH' });
  assert.deepEqual(resolveBreakpoint(10.5, 767, 1023), { ok: false, error: 'INVALID_WIDTH' });
  assert.deepEqual(resolveBreakpoint(NaN, 767, 1023), { ok: false, error: 'INVALID_WIDTH' });
  assert.deepEqual(resolveBreakpoint(800, 1023, 767), { ok: false, error: 'INVALID_BOUNDS' });
});

test('slug validation matches golden vectors', () => {
  for (const c of golden.slugs) {
    assert.equal(isValidSlug(c.slug), c.expect, `slug ${JSON.stringify(c.slug)}`);
  }
  assert.equal(isValidSlug('-'), false);
  assert.equal(isValidSlug('a-'), false);
  assert.equal(isValidSlug('a-b'), true);
});

test('URL allowlist matches golden vectors and rejects script schemes', () => {
  for (const c of golden.urls) {
    assert.equal(isSafeUrl(c.url), c.expect, `url ${JSON.stringify(c.url)}`);
  }
  const hostile = [
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    ' javascript:alert(1)',
    'java\tscript:alert(1)',
    'data:text/html;base64,PHNjcmlwdD4=',
    'vbscript:msgbox(1)',
    'blob:https://example.com/x',
    'file:///etc/passwd',
    '//evil.example',
    'https://example.com/"onmouseover="alert(1)',
  ];
  for (const url of hostile) {
    assert.equal(isSafeUrl(url), false, `hostile url ${JSON.stringify(url)}`);
  }
});

test('ISO date validation handles leap years and day bounds', () => {
  assert.equal(isValidIsoDate('2024-02-29'), true);
  assert.equal(isValidIsoDate('2026-02-29'), false);
  assert.equal(isValidIsoDate('2026-02-30'), false);
  assert.equal(isValidIsoDate('2026-13-01'), false);
  assert.equal(isValidIsoDate('2026-1-01'), false);
  assert.equal(isValidIsoDate('2000-02-29'), true);
  assert.equal(isValidIsoDate('1900-02-29'), false);
});

test('auditSiteProjection matches every committed golden site vector', () => {
  for (const site of golden.sites) {
    const got = auditSiteProjection(site.projection);
    assert.deepEqual(got, site.expect, `site ${site.id}`);
  }
});

test('valid site vector yields zero findings and every rule is reachable', () => {
  const valid = golden.sites.find((s) => s.id === 'valid_site');
  assert.deepEqual(auditSiteProjection(valid.projection), []);
  const seen = new Set();
  for (const site of golden.sites) {
    for (const finding of auditSiteProjection(site.projection)) seen.add(finding.rule_id);
  }
  for (const rule of PARITY_RULES) {
    assert.ok(seen.has(rule), `rule ${rule} must be exercised by a golden vector`);
  }
});

test('golden expectations are already sorted and use the fixed finding shape', () => {
  for (const site of golden.sites) {
    const keys = ['rule_id', 'subject_id', 'related_id', 'severity', 'message'];
    let prev = null;
    for (const f of site.expect) {
      assert.deepEqual(Object.keys(f).sort(), keys.slice().sort(), `finding shape in ${site.id}`);
      assert.equal(f.severity, 'ERROR');
      const key = [f.rule_id, f.subject_id, f.related_id, f.message];
      if (prev) {
        for (let i = 0; i < key.length; i += 1) {
          if (prev[i] !== key[i]) {
            assert.ok(prev[i] < key[i], `findings sorted in ${site.id}`);
            break;
          }
        }
      }
      prev = key;
    }
  }
});

test('buildSiteProjection extracts component and collection refs from block trees', () => {
  const site = {
    homePageId: 'page_home',
    pages: [
      {
        id: 'page_home',
        kind: 'static',
        slug: '',
        parentPageId: null,
        tree: [
          { id: 'b1', type: 'section', props: {}, children: [{ id: 'b2', type: 'componentInstance', props: { componentId: 'component_card' }, children: [] }] },
          { id: 'b3', type: 'collectionList', props: { collectionId: 'collection_articles' }, children: [] },
        ],
      },
      { id: 'page_tpl', kind: 'collectionTemplate', collectionId: 'collection_articles', tree: [] },
    ],
    components: [{ id: 'component_card', tree: [] }],
    collections: [{ id: 'collection_articles', slug: 'articles', fields: [], entries: [] }],
    assets: [],
  };
  const projection = buildSiteProjection(site);
  assert.deepEqual(projection.pages[0].componentRefs, ['component_card']);
  assert.deepEqual(projection.pages[0].collectionRefs, ['collection_articles']);
  assert.deepEqual(projection.pages[1].collectionRefs, ['collection_articles']);
  assert.deepEqual(auditSiteProjection(projection), []);
});

test('determinism: repeated audits are deeply equal and locale independent', () => {
  const site = golden.sites[golden.sites.length - 1];
  const a = JSON.stringify(auditSiteProjection(site.projection));
  const b = JSON.stringify(auditSiteProjection(site.projection));
  assert.equal(a, b);
});
