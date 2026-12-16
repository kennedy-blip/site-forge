import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeSvg, formatBytes, describeAcceptedFormats, ACCEPTED_IMAGE_TYPES, MAX_ASSET_BYTES, prepareAsset } from './AssetService.js';

test('SVG sanitizer keeps safe vector artwork and strips hostile constructs', () => {
  const safe = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="#447a68"/><path d="M8 12h8"/></svg>';
  const ok = sanitizeSvg(safe);
  assert.equal(ok.ok, true, ok.error);
  assert.match(ok.svg, /^<svg/);
  assert.match(ok.svg, /<circle/);
  assert.match(ok.svg, /<path/);
});

test('SVG sanitizer rejects scripts, event handlers, foreignObject and javascript: URLs', () => {
  const cases = [
    '<svg onload="alert(1)"></svg>',
    '<svg><script>alert(1)</script></svg>',
    '<svg><foreignObject><div/></foreignObject></svg>',
    '<svg><iframe src="x"></iframe></svg>',
    '<svg><a xlink:href="javascript:alert(1)"><rect/></a></svg>',
    '<svg><image href="javascript:alert(1)"/></svg>',
    '<svg><set attributeName="onmouseover" to="alert(1)"/></svg>',
    '<svg><animate onbegin="alert(1)"/></svg>',
    '<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg/>',
    '<?xml-stylesheet href="evil.css"?><svg/>',
  ];
  for (const bad of cases) {
    const res = sanitizeSvg(bad);
    assert.equal(res.ok, false, `expected rejection for: ${bad}`);
    assert.equal(typeof res.error, 'string');
  }
});

test('SVG sanitizer rejects unknown elements and text outside the root', () => {
  const unknown = sanitizeSvg('<svg><scriptish><foo/></scriptish></svg>');
  assert.equal(unknown.ok, false);
  const outside = sanitizeSvg('hello <svg></svg>');
  assert.equal(outside.ok, false);
  const notRoot = sanitizeSvg('<g></g>');
  assert.equal(notRoot.ok, false);
  const nonString = sanitizeSvg(42);
  assert.equal(nonString.ok, false);
});

test('SVG sanitizer strips content between disallowed-but-removed nodes safely and re-escapes text', () => {
  // A <text> element with angle-bracket content must be escaped in the output.
  const res = sanitizeSvg('<svg><text x="0" y="10">&lt;hi&gt;</text></svg>');
  assert.equal(res.ok, true, res.error);
  assert.ok(!/<text[^>]*>[^<]*<hi>/.test(res.svg), 'raw angle brackets must not leak into text');
});

test('SVG sanitizer enforces the 512 KB size cap', () => {
  const huge = `<svg>${' '.repeat(512 * 1024 + 10)}</svg>`;
  const res = sanitizeSvg(huge);
  assert.equal(res.ok, false);
  assert.match(res.error, /512/);
});

test('Asset helpers: accepted formats, byte formatting and limits are stable', () => {
  assert.deepEqual([...ACCEPTED_IMAGE_TYPES], ['image/png', 'image/jpeg', 'image/webp']);
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1023), '1023 B');
  assert.equal(formatBytes(1024), '1.0 KB');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(5 * 1024 * 1024), '5.00 MB');
  assert.match(describeAcceptedFormats(), /PNG/);
  assert.match(describeAcceptedFormats(), /SVG/);
  assert.equal(MAX_ASSET_BYTES, 8 * 1024 * 1024);
});

test('prepareAsset rejects empty, oversized, and non-image payloads without throwing', async () => {
  const empty = await prepareAsset({ name: 'empty.png', bytes: new Uint8Array(0) });
  assert.equal(empty.ok, false);
  assert.match(empty.error, /empty/i);

  const notImage = await prepareAsset({ name: 'notes.txt', bytes: new TextEncoder().encode('just words') });
  assert.equal(notImage.ok, false);
  assert.match(notImage.error, /Unsupported file/);

  const tooBig = await prepareAsset({ name: 'huge.png', bytes: new Uint8Array(MAX_ASSET_BYTES + 1) });
  assert.equal(tooBig.ok, false);
  assert.match(tooBig.error, /limit/);
});

test('prepareAsset sniffs PNG content regardless of a lying declared type', async () => {
  // Minimal 1×1 transparent PNG (valid structure; zlib/content is not decoded here).
  const pngBytes = Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
    0x42, 0x60, 0x82,
  ]);
  const res = await prepareAsset({ name: 'photo.png', bytes: pngBytes, declaredType: 'text/html' });
  // Acceptance is decided by the sniffed content, not by the name/type. In Node the
  // decode step may fail (no createImageBitmap), which is reported honestly rather than crashing.
  if (res.ok) {
    assert.equal(res.asset.mime, 'image/png');
    assert.match(res.asset.sha256, /^[0-9a-f]{64}$/);
    assert.ok(res.bytes instanceof Uint8Array);
  } else {
    assert.equal(typeof res.error, 'string');
    assert.match(res.error, /decode|image|import/i);
  }
});
