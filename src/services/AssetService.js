/**
 * SITE-FORGE — AssetService.
 *
 * Local image asset pipeline. Everything happens in the browser:
 *   - Validate by actually decoding the image (createImageBitmap), never by
 *     trusting the filename or File.type.
 *   - Accept PNG, JPEG and WebP when the browser can decode them.
 *   - SVG uploads are rejected unless they pass a strict, script-free allowlist
 *     sanitizer (no scripts, events, foreignObject, external hrefs, styles
 *     with url(), entity tricks).
 *   - Store original and derived asset bytes locally; filenames are generated
 *     from the actual SHA-256 of the content.
 *   - Preserve attribution/source metadata when provided.
 *   - Never upload anything: there is no upload code path in this module.
 */
import { sha256Hex, newId } from './CanonicalSitePack.js';

export const ACCEPTED_IMAGE_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/webp']);
export const MAX_ASSET_BYTES = 8 * 1024 * 1024;
export const LARGE_ASSET_WARN_BYTES = 1_500_000;

const EXT_BY_MIME = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
};

/* ------------------------------------------------------------------ */
/* Strict SVG sanitizer (allowlist; script-free)                       */
/* ------------------------------------------------------------------ */

const SVG_ALLOWED_TAGS = new Set([
  'svg', 'g', 'defs', 'title', 'desc', 'path', 'rect', 'circle', 'ellipse', 'line',
  'polyline', 'polygon', 'text', 'tspan', 'lineargradient', 'radialgradient', 'stop',
  'clippath', 'mask', 'symbol', 'use',
]);
const SVG_ALLOWED_ATTRS = new Set([
  'xmlns', 'viewbox', 'width', 'height', 'fill', 'stroke', 'stroke-width', 'stroke-linecap',
  'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset', 'opacity',
  'fill-opacity', 'stroke-opacity', 'fill-rule', 'clip-rule', 'transform', 'd', 'x', 'y',
  'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'points', 'offset', 'stop-color',
  'stop-opacity', 'id', 'class', 'font-family', 'font-size', 'font-weight', 'text-anchor',
  'dominant-baseline', 'role', 'aria-label', 'aria-hidden', 'focusable', 'preserveaspectratio',
]);

function stripUnsafeSvgValue(value) {
  const v = String(value ?? '').trim();
  if (!v) return '';
  const lower = v.toLowerCase();
  // Reject any URL-bearing or script-bearing value outside safe local fragment refs.
  if (lower.includes('javascript:') || lower.includes('data:') || lower.includes('vbscript:')) return null;
  if (lower.includes('url(')) {
    const m = /^url\(#[-a-z0-9_]+\)$/i.exec(v);
    if (!m) return null;
  }
  if (lower.includes('expression(') || lower.includes('<') || lower.includes('&#')) return null;
  return v;
}

/**
 * Validate and sanitize an SVG string. Returns {ok, svg} or {ok:false, error}.
 * The sanitizer parses tags itself (no DOM) and rebuilds the document from the
 * allowlist — unknown elements/attributes are dropped, anything script-like
 * rejects the whole file.
 */
export function sanitizeSvg(input) {
  if (typeof input !== 'string') return { ok: false, error: 'SVG must be text.' };
  if (input.length > 512 * 1024) return { ok: false, error: 'SVG is larger than 512 KB.' };
  const text = input.trim();
  const lowerAll = text.toLowerCase();
  const hardReject = ['<script', '<foreignobject', '<iframe', '<embed', '<object', '<animate', '<set', '<handler', '<handler ', 'onload=', 'onerror=', 'onclick=', 'onmouseover=', 'javascript:', '<!entity', '<!doctype', '<?xml-stylesheet', 'xlink:href="http', "xlink:href='http"];
  for (const bad of hardReject) {
    if (lowerAll.includes(bad)) return { ok: false, error: `SVG rejected: contains forbidden construct "${bad.trim()}".` };
  }
  if (!lowerAll.startsWith('<svg')) return { ok: false, error: 'SVG must start with <svg>.' };
  if (text.includes('<!ENTITY') || text.includes('<!ENTITY'.toLowerCase())) return { ok: false, error: 'SVG rejects entity declarations.' };

  // Tokenize tags and rebuild.
  const out = [];
  let i = 0;
  let rootSeen = false;
  const stack = [];
  while (i < text.length) {
    const lt = text.indexOf('<', i);
    if (lt === -1) {
      const tail = text.slice(i).trim();
      if (tail) {
        if (stack.length === 0) return { ok: false, error: 'SVG has text outside the root element.' };
        out.push(escapeText(tail));
      }
      break;
    }
    const between = text.slice(i, lt).trim();
    if (between) {
      if (stack.length === 0) return { ok: false, error: 'SVG has text outside the root element.' };
      out.push(escapeText(between));
    }
    if (text.startsWith('<!--', lt)) {
      const end = text.indexOf('-->', lt + 4);
      if (end === -1) return { ok: false, error: 'SVG has an unterminated comment.' };
      i = end + 3;
      continue;
    }
    const gt = findTagEnd(text, lt + 1);
    if (gt === -1) return { ok: false, error: 'SVG has an unterminated tag.' };
    const raw = text.slice(lt + 1, gt).trim();
    const closing = raw.startsWith('/');
    const selfClosing = raw.endsWith('/');
    const body = raw.replace(/^\//, '').replace(/\/$/, '').trim();
    const spaceIdx = body.search(/\s/);
    const tagName = (spaceIdx === -1 ? body : body.slice(0, spaceIdx)).trim();
    const lowerTag = tagName.toLowerCase();
    if (!SVG_ALLOWED_TAGS.has(lowerTag)) {
      return { ok: false, error: `SVG rejected: element <${tagName}> is not in the allowlist.` };
    }
    if (!rootSeen && lowerTag !== 'svg') return { ok: false, error: 'SVG root element must be <svg>.' };
    if (lowerTag === 'svg') rootSeen = true;
    if (closing) {
      const top = stack.pop();
      if (top !== lowerTag) return { ok: false, error: 'SVG has mismatched closing tags.' };
      out.push(`</${lowerTag}>`);
      i = gt + 1;
      continue;
    }
    const attrText = spaceIdx === -1 ? '' : body.slice(spaceIdx + 1);
    const attrs = parseAttributes(attrText);
    if (!attrs.ok) return { ok: false, error: attrs.error };
    const cleanAttrs = [];
    for (const [name, value] of attrs.list) {
      const lname = name.toLowerCase();
      if (lname.startsWith('on') || lname === 'style' || lname === 'href' || lname === 'xlink:href' || lname === 'formaction' || lname === 'action') {
        if (lname === 'href' || lname === 'xlink:href') {
          // Allow only local fragment references for <use>.
          if (!/^#[-a-z0-9_]+$/i.test(value)) return { ok: false, error: `SVG rejected: ${name} must reference a local fragment.` };
          cleanAttrs.push(`${lname}="${escapeAttr(value)}"`);
          continue;
        }
        return { ok: false, error: `SVG rejected: attribute "${name}" is not allowed.` };
      }
      if (!SVG_ALLOWED_ATTRS.has(lname)) {
        return { ok: false, error: `SVG rejected: attribute "${name}" is not in the allowlist.` };
      }
      const safeValue = stripUnsafeSvgValue(value);
      if (safeValue === null) return { ok: false, error: `SVG rejected: unsafe value for "${name}".` };
      cleanAttrs.push(`${lname}="${escapeAttr(safeValue)}"`);
    }
    if (lowerTag === 'svg') {
      const hasXmlns = cleanAttrs.some((a) => a.startsWith('xmlns='));
      if (!hasXmlns) cleanAttrs.unshift('xmlns="http://www.w3.org/2000/svg"');
      const hasViewBox = cleanAttrs.some((a) => a.startsWith('viewbox='));
      if (!hasViewBox) cleanAttrs.push('viewBox="0 0 100 100"');
    }
    out.push(`<${lowerTag}${cleanAttrs.length ? ' ' + cleanAttrs.join(' ') : ''}${selfClosing ? '/' : ''}>`);
    if (!selfClosing) stack.push(lowerTag);
    i = gt + 1;
  }
  if (stack.length !== 0) return { ok: false, error: 'SVG has unclosed elements.' };
  if (!rootSeen) return { ok: false, error: 'SVG root element missing.' };
  return { ok: true, svg: out.join('') };
}

function findTagEnd(text, from) {
  let quote = null;
  for (let i = from; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

function parseAttributes(text) {
  const list = [];
  let i = 0;
  while (i < text.length) {
    while (i < text.length && /\s/.test(text[i])) i += 1;
    if (i >= text.length) break;
    let name = '';
    while (i < text.length && !/[\s=/>]/.test(text[i])) {
      name += text[i];
      i += 1;
    }
    if (!name) return { ok: false, error: 'SVG has malformed attribute syntax.' };
    while (i < text.length && /\s/.test(text[i])) i += 1;
    if (text[i] !== '=') return { ok: false, error: `SVG attribute "${name}" has no value.` };
    i += 1;
    while (i < text.length && /\s/.test(text[i])) i += 1;
    const quote = text[i];
    if (quote !== '"' && quote !== "'") return { ok: false, error: `SVG attribute "${name}" must be quoted.` };
    i += 1;
    let value = '';
    while (i < text.length && text[i] !== quote) {
      value += text[i];
      i += 1;
    }
    if (i >= text.length) return { ok: false, error: `SVG attribute "${name}" is unterminated.` };
    i += 1;
    list.push([name, value]);
  }
  return { ok: true, list };
}

function escapeAttr(v) {
  return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function escapeText(v) {
  return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/* ------------------------------------------------------------------ */
/* Decoding                                                            */
/* ------------------------------------------------------------------ */

function sniffImageType(bytes) {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
      && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  // SVG signature: optional BOM/whitespace then "<svg" or "<?xml ... <svg"
  let head = '';
  const probeLen = Math.min(bytes.length, 512);
  for (let i = 0; i < probeLen; i += 1) head += String.fromCharCode(bytes[i]);
  const lower = head.toLowerCase();
  if (lower.includes('<svg')) return 'image/svg+xml';
  return null;
}

async function decodeImage(bytes, mime) {
  if (mime === 'image/svg+xml') {
    // SVG sanitization is textual; dimensions come from the attributes when present.
    const text = new TextDecoder().decode(bytes);
    const sanitized = sanitizeSvg(text);
    if (!sanitized.ok) return { ok: false, error: sanitized.error };
    const widthMatch = /viewbox="0 0 ([\d.]+) ([\d.]+)"/i.exec(sanitized.svg) || /width="([\d.]+)"/i.exec(sanitized.svg);
    const w = widthMatch ? Math.round(Number(widthMatch[1])) : null;
    const hMatch = /viewbox="0 0 [\d.]+ ([\d.]+)"/i.exec(sanitized.svg) || /height="([\d.]+)"/i.exec(sanitized.svg);
    const h = hMatch ? Math.round(Number(hMatch[1])) : null;
    return {
      ok: true,
      mime: 'image/svg+xml',
      ext: 'svg',
      width: Number.isFinite(w) && w > 0 ? Math.min(4096, w) : null,
      height: Number.isFinite(h) && h > 0 ? Math.min(4096, h) : null,
      bytes: new TextEncoder().encode(sanitized.svg),
      derived: null,
    };
  }

  const blob = new Blob([bytes], { type: mime });
  // 1. Verify the browser can decode the bytes.
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob);
      const width = bitmap.width;
      const height = bitmap.height;
      let derived = null;
      // Derive a resized preview (max 512px) for the asset library and previews.
      const maxSide = 512;
      if (width > maxSide || height > maxSide) {
        const scale = maxSide / Math.max(width, height);
        try {
          const small = await createImageBitmap(blob, {
            resizeWidth: Math.max(1, Math.round(width * scale)),
            resizeHeight: Math.max(1, Math.round(height * scale)),
            resizeQuality: 'high',
          });
          derived = await bitmapToBlob(small, mime);
          if (typeof small.close === 'function') small.close();
        } catch {
          derived = null;
        }
      }
      if (typeof bitmap.close === 'function') bitmap.close();
      if (!width || !height) return { ok: false, error: 'Image decoded with zero dimensions.' };
      return { ok: true, mime, ext: EXT_BY_MIME[mime] || 'bin', width, height, bytes, derived };
    } catch (err) {
      return { ok: false, error: `The browser could not decode this image (${err && err.message ? err.message : 'decode failed'}).` };
    }
  }
  // 2. Fallback (test runtimes without createImageBitmap): parse intrinsic dimensions and sanity-check the container.
  const dims = inspectContainerDimensions(bytes, mime);
  if (!dims.ok) return { ok: false, error: dims.error };
  return { ok: true, mime, ext: EXT_BY_MIME[mime] || 'bin', width: dims.width, height: dims.height, bytes, derived: null };
}

function bitmapToBlob(bitmap, mime) {
  if (typeof OffscreenCanvas === 'function') {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(bitmap, 0, 0);
      return canvas.convertToBlob({ type: mime, quality: 0.9 });
    }
  }
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(bitmap, 0, 0);
      return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('toBlob failed'))), mime, 0.9);
      });
    }
  }
  return Promise.resolve(null);
}

function inspectContainerDimensions(bytes, mime) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (mime === 'image/png') {
    if (bytes.length < 33) return { ok: false, error: 'PNG is truncated.' };
    // Verify IHDR chunk signature
    if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) {
      return { ok: false, error: 'PNG is missing its IHDR header chunk.' };
    }
    const width = dv.getUint32(16);
    const height = dv.getUint32(20);
    if (!width || !height || width > 20000 || height > 20000) return { ok: false, error: 'PNG dimensions are invalid.' };
    return { ok: true, width, height };
  }
  if (mime === 'image/jpeg') {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) { i += 1; continue; }
      const marker = bytes[i + 1];
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        const height = dv.getUint16(i + 5);
        const width = dv.getUint16(i + 7);
        if (!width || !height) return { ok: false, error: 'JPEG dimensions are invalid.' };
        return { ok: true, width, height };
      }
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      const len = dv.getUint16(i + 2);
      if (len < 2) return { ok: false, error: 'JPEG segment length is invalid.' };
      i += 2 + len;
    }
    return { ok: false, error: 'JPEG has no frame header.' };
  }
  if (mime === 'image/webp') {
    if (bytes.length < 30) return { ok: false, error: 'WebP is truncated.' };
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === 'VP8X') {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return { ok: true, width, height };
    }
    if (chunk === 'VP8 ') {
      const width = dv.getUint16(26) & 0x3fff;
      const height = dv.getUint16(28) & 0x3fff;
      if (!width || !height) return { ok: false, error: 'WebP dimensions are invalid.' };
      return { ok: true, width, height };
    }
    if (chunk === 'VP8L') {
      const b0 = bytes[21];
      const b1 = bytes[22];
      const b2 = bytes[23];
      const b3 = bytes[24];
      const width = 1 + (((b1 & 0x3f) << 8) | b0);
      const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
      return { ok: true, width, height };
    }
    return { ok: false, error: 'Unsupported WebP chunk.' };
  }
  return { ok: false, error: 'Unsupported image format.' };
}

/* ------------------------------------------------------------------ */
/* Public pipeline                                                     */
/* ------------------------------------------------------------------ */

/**
 * Validate and prepare a local image file for import.
 *
 * @param {{name:string, bytes:Uint8Array, declaredType?:string, attribution?:string, source?:string}} input
 * @returns {Promise<{ok:true, asset:object} | {ok:false, error:string}>}
 */
export async function prepareAsset(input) {
  try {
    if (!input || !(input.bytes instanceof Uint8Array) || input.bytes.length === 0) {
      return { ok: false, error: 'The selected file is empty.' };
    }
    const bytes = input.bytes;
    if (bytes.length > MAX_ASSET_BYTES) {
      return { ok: false, error: `File is ${(bytes.length / 1024 / 1024).toFixed(1)} MB; the local asset limit is ${MAX_ASSET_BYTES / 1024 / 1024} MB.` };
    }
    const detected = sniffImageType(bytes);
    if (!detected) {
      return { ok: false, error: 'Unsupported file. SITE-FORGE accepts PNG, JPEG, WebP, and sanitized SVG images only.' };
    }
    if (input.declaredType && input.declaredType !== detected && !(input.declaredType === 'image/jpg' && detected === 'image/jpeg')) {
      // Not trusted for acceptance, but worth surfacing that the extension/type lied.
      // We proceed with the detected type — content sniffing wins.
    }
    const decoded = await decodeImage(bytes, detected);
    if (!decoded.ok) return { ok: false, error: decoded.error };

    const finalBytes = decoded.bytes;
    const sha256 = sha256Hex(finalBytes);
    const ext = decoded.ext;
    const filename = `${sha256.slice(0, 16)}.${ext}`;
    let derivedBlob = decoded.derived || null;
    let derivedSha256 = null;
    let derivedBytes = null;
    if (derivedBlob) {
      try {
        derivedBytes = new Uint8Array(await derivedBlob.arrayBuffer());
        derivedSha256 = sha256Hex(derivedBytes);
      } catch {
        derivedBlob = null;
      }
    }

    const id = `asset_${sha256.slice(0, 20)}`;
    const asset = {
      id,
      filename,
      originalName: typeof input.name === 'string' ? input.name.slice(0, 160) : filename,
      mime: decoded.mime,
      bytes: finalBytes.length,
      sha256,
      width: decoded.width,
      height: decoded.height,
      attribution: typeof input.attribution === 'string' ? input.attribution.slice(0, 240) : '',
      source: typeof input.source === 'string' ? input.source.slice(0, 240) : '',
      createdAt: Date.now(),
      derivedSha256,
      derivedBytes: derivedBytes ? derivedBytes.length : null,
      large: finalBytes.length > LARGE_ASSET_WARN_BYTES,
    };
    return {
      ok: true,
      asset,
      bytes: finalBytes,
      blob: new Blob([finalBytes], { type: decoded.mime }),
      derivedBlob,
    };
  } catch (err) {
    return { ok: false, error: `Asset import failed: ${err && err.message ? err.message : String(err)}` };
  }
}

/** Read a File/Blob into a Uint8Array (browser File objects). */
export async function readFileBytes(file) {
  const buf = await file.arrayBuffer();
  return new Uint8Array(buf);
}

/** Generate a small thumbnail data URL from a Blob (for <img> previews). */
export function blobToObjectUrl(blob) {
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    return URL.createObjectURL(blob);
  }
  return null;
}

export function revokeObjectUrl(url) {
  if (url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    try {
      URL.revokeObjectURL(url);
    } catch {
      /* ignore */
    }
  }
}

/** Human-readable byte size. */
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

/** Describe rejected file reasons for the import UI. */
export function describeAcceptedFormats() {
  return 'PNG, JPEG, WebP (decoded by the browser) and script-free SVG (strict allowlist sanitizer). Max 8 MB per image.';
}

export function newAssetHint() {
  return newId('asset');
}
