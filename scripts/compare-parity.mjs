#!/usr/bin/env node
/**
 * SITE-FORGE cross-language parity comparison.
 *
 * Runs the same committed golden vectors through:
 *   1. the JS mirror   (src/services/SiteIntegrityMirror.js)
 *   2. the Rust CLI    (backend/rust/src/bin/parity-cli.rs)
 *   3. the Go CLI      (backend/go/cmd/parity-cli/main.go)
 *
 * and fails (exit 1) if any pair diverges, or if any implementation disagrees
 * with the committed expectations inside backend/golden_vectors.json.
 *
 * The expectations are never regenerated here.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { auditSiteProjection, resolveBreakpoint, isValidSlug, isSafeUrl } from '../src/services/SiteIntegrityMirror.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const GOLDEN_PATH = join(ROOT, 'backend', 'golden_vectors.json');
const golden = JSON.parse(readFileSync(GOLDEN_PATH, 'utf8'));

function jsOutput(vectors) {
  const bounds = vectors.breakpoints.bounds;
  const breakpoints = [];
  for (const group of ['cases', 'invalidBoundCases']) {
    for (const c of vectors.breakpoints[group]) {
      const mm = c.mobileMaxPx === undefined ? bounds.mobileMaxPx : c.mobileMaxPx;
      const tm = c.tabletMaxPx === undefined ? bounds.tabletMaxPx : c.tabletMaxPx;
      breakpoints.push({ id: c.id, result: resolveBreakpoint(c.widthPx, mm, tm) });
    }
  }
  return {
    breakpoints,
    slugs: vectors.slugs.map((c) => ({ input: c.slug, result: isValidSlug(c.slug) })),
    urls: vectors.urls.map((c) => ({ input: c.url, result: isSafeUrl(c.url) })),
    sites: vectors.sites.map((s) => ({ id: s.id, findings: auditSiteProjection(s.projection) })),
  };
}

function fail(message) {
  console.error(`PARITY FAILED: ${message}`);
  process.exit(1);
}

function run(label, command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd || ROOT,
    encoding: 'utf8',
    env: { ...process.env, CARGO_TERM_COLOR: 'never' },
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) {
    fail(`${label} could not be executed (${command}): ${result.error.message}`);
  }
  if (result.status !== 0) {
    fail(
      `${label} exited with status ${result.status}\n--- stderr ---\n${(result.stderr || '').trim()}\n----------------`
    );
  }
  const stdout = (result.stdout || '').trim();
  if (!stdout) fail(`${label} produced no output`);
  return stdout;
}

const jsJson = JSON.stringify(jsOutput(golden));

// Rust: use a prebuilt binary when SF_RUST_BIN is set (CI builds it once),
// otherwise `cargo run --offline` (the crate has zero dependencies).
let rustRun;
if (process.env.SF_RUST_BIN) {
  rustRun = run('Rust parity CLI', process.env.SF_RUST_BIN, ['backend/golden_vectors.json', '--self-check']);
} else {
  rustRun = run('Rust parity CLI', 'cargo', [
    'run',
    '--offline',
    '--quiet',
    '--manifest-path',
    'backend/rust/Cargo.toml',
    '--bin',
    'parity-cli',
    '--',
    'backend/golden_vectors.json',
    '--self-check',
  ]);
}
const rustJson = JSON.stringify(JSON.parse(rustRun));

// Go: use a prebuilt binary when SF_GO_BIN is set, otherwise `go run`.
let goRun;
if (process.env.SF_GO_BIN) {
  goRun = run('Go parity CLI', process.env.SF_GO_BIN, ['backend/golden_vectors.json', '--self-check']);
} else {
  // `go run` resolves the module from the working directory, so run it in backend/go.
  goRun = run('Go parity CLI', 'go', ['run', './cmd/parity-cli', '../golden_vectors.json', '--self-check'], {
    cwd: join(ROOT, 'backend', 'go'),
  });
}
const goJson = JSON.stringify(JSON.parse(goRun));

// --- 1. byte-level CLI output comparison (Rust vs Go) ---
const details = [];

if (rustRun !== goRun) {
  fail(`Rust and Go CLI output differ (rust=${rustRun.length} bytes, go=${goRun.length} bytes)`);
}

// --- 2. structural comparison of JS mirror vs both CLIs ---
if (jsJson !== rustJson) {
  const a = JSON.parse(jsJson);
  const b = JSON.parse(rustJson);
  const diffs = [];
  for (let i = 0; i < Math.max(a.breakpoints.length, b.breakpoints.length); i += 1) {
    if (JSON.stringify(a.breakpoints[i]) !== JSON.stringify(b.breakpoints[i])) {
      diffs.push(`breakpoint #${i}: js=${JSON.stringify(a.breakpoints[i])} rust=${JSON.stringify(b.breakpoints[i])}`);
    }
  }
  for (let i = 0; i < Math.max(a.slugs.length, b.slugs.length); i += 1) {
    if (JSON.stringify(a.slugs[i]) !== JSON.stringify(b.slugs[i])) {
      diffs.push(`slug #${i}: js=${JSON.stringify(a.slugs[i])} rust=${JSON.stringify(b.slugs[i])}`);
    }
  }
  for (let i = 0; i < Math.max(a.urls.length, b.urls.length); i += 1) {
    if (JSON.stringify(a.urls[i]) !== JSON.stringify(b.urls[i])) {
      diffs.push(`url #${i}: js=${JSON.stringify(a.urls[i])} rust=${JSON.stringify(b.urls[i])}`);
    }
  }
  for (let i = 0; i < Math.max(a.sites.length, b.sites.length); i += 1) {
    if (JSON.stringify(a.sites[i]) !== JSON.stringify(b.sites[i])) {
      diffs.push(`site ${a.sites[i]?.id}: findings differ\n  js  =${JSON.stringify(a.sites[i]?.findings)}\n  rust=${JSON.stringify(b.sites[i]?.findings)}`);
    }
  }
  fail(`JS mirror and Rust CLI differ:\n${diffs.join('\n')}`);
}
if (jsJson !== goJson) {
  fail('JS mirror and Go CLI differ');
}

// --- 3. verify against committed expectations (JS side) ---
let checked = 0;
for (const site of golden.sites) {
  const got = auditSiteProjection(site.projection);
  if (JSON.stringify(got) !== JSON.stringify(site.expect)) {
    fail(`JS mirror disagrees with committed expectations for site ${site.id}`);
  }
  checked += got.length;
}
const bounds = golden.breakpoints.bounds;
for (const group of ['cases', 'invalidBoundCases']) {
  for (const c of golden.breakpoints[group]) {
    const mm = c.mobileMaxPx === undefined ? bounds.mobileMaxPx : c.mobileMaxPx;
    const tm = c.tabletMaxPx === undefined ? bounds.tabletMaxPx : c.tabletMaxPx;
    const got = resolveBreakpoint(c.widthPx, mm, tm);
    if (JSON.stringify(got) !== JSON.stringify(golden.breakpoints.expect[c.id])) {
      fail(`JS mirror disagrees with committed expectations for breakpoint case ${c.id}`);
    }
  }
}

console.log('PARITY OK — JS mirror, Rust CLI and Go CLI agree on every golden vector.');
console.log(`  breakpoint cases : ${golden.breakpoints.cases.length + golden.breakpoints.invalidBoundCases.length}`);
console.log(`  slug cases       : ${golden.slugs.length}`);
console.log(`  url cases        : ${golden.urls.length}`);
console.log(`  site projections : ${golden.sites.length}`);
console.log(`  findings checked : ${checked}`);
console.log(`  cli output bytes : rust=${rustRun.length} go=${goRun.length} (identical)`);
console.log(`  js canonical len : ${jsJson.length}`);
details.push('parity-ok');

// Optional machine-readable report used by the Vite build (__SITE_FORGE_PARITY_REPORT__)
// and shown in Settings → Diagnostics.
if (process.argv.includes('--report')) {
  const goldenSha256 = createHash('sha256').update(readFileSync(GOLDEN_PATH)).digest('hex');
  // Deterministic output (no timestamp) so the committed report only changes
  // when the golden vectors or the implementations change.
  const report = {
    generator: 'scripts/compare-parity.mjs --report',
    goldenSha256,
    cases: {
      breakpoints: golden.breakpoints.cases.length + golden.breakpoints.invalidBoundCases.length,
      slugs: golden.slugs.length,
      urls: golden.urls.length,
      sites: golden.sites.length,
    },
    findings: checked,
    cliBytes: { rust: rustRun.length, go: goRun.length },
    jsCanonicalLength: jsJson.length,
    status: 'PARITY OK',
  };
  const outPath = join(ROOT, 'backend', 'parity-report.json');
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(`  report written   : backend/parity-report.json (golden sha256 ${goldenSha256.slice(0, 16)}…)`);
}
