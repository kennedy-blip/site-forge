/**
 * SITE-FORGE — CanonicalSitePack.
 *
 * Canonical JSON serialization, SHA-256 hashing, ID generation, project
 * factories and the portable offline pack format:
 *
 *     SITE-FORGE://v1:<base64url(JSON)>
 *
 * The pack embeds the full site project plus every referenced asset's bytes,
 * so it can be imported offline with no server and no network access.
 */
import { sha256 as nobleSha256 } from '@noble/hashes/sha256';
import { bytesToHex as nobleBytesToHex, hexToBytes as nobleHexToBytes, utf8ToBytes } from '@noble/hashes/utils';

export const PACK_PREFIX = 'SITE-FORGE://v1:';
export const SCHEMA_VERSION = 1;
export const APP_VERSION = '1.0.0-build.72';

/* ------------------------------------------------------------------ */
/* Bytes, encoding, hashing                                            */
/* ------------------------------------------------------------------ */

export function utf8Encode(text) {
  return new TextEncoder().encode(String(text));
}

export function utf8Decode(bytes) {
  return new TextDecoder().decode(bytes);
}

export function bytesToHex(bytes) {
  return nobleBytesToHex(bytes);
}

export function hexToBytes(hex) {
  return nobleHexToBytes(hex);
}

export function sha256Bytes(data) {
  const input = typeof data === 'string' ? utf8Encode(data) : data;
  return nobleSha256(input);
}

export function sha256Hex(data) {
  return bytesToHex(sha256Bytes(data));
}

export function bytesToBase64(bytes) {
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(base64) {
  const clean = String(base64).replace(/\s+/g, '');
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return new Uint8Array(Buffer.from(clean, 'base64'));
  }
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

export function bytesToBase64Url(bytes) {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlToBytes(text) {
  let base64 = String(text).replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4 !== 0) base64 += '=';
  return base64ToBytes(base64);
}

export function bytesToBase64UrlOfText(text) {
  return bytesToBase64Url(utf8Encode(text));
}

export function base64UrlToText(text) {
  return utf8Decode(base64UrlToBytes(text));
}

/* ------------------------------------------------------------------ */
/* IDs                                                                 */
/* ------------------------------------------------------------------ */

const ID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

export function randomHex(byteCount = 8) {
  const bytes = new Uint8Array(byteCount);
  const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    cryptoObj.getRandomValues(bytes);
  } else {
    for (let i = 0; i < byteCount; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return bytesToHex(bytes);
}

/** Generate a collision-resistant local ID such as `page_home_a1b2c3d4`. */
export function newId(prefix = 'id') {
  const bytes = new Uint8Array(8);
  const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    cryptoObj.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 8; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  let out = '';
  for (let i = 0; i < 8; i += 1) out += ID_ALPHABET[bytes[i] % 36];
  return `${prefix}_${out}`;
}

/* ------------------------------------------------------------------ */
/* Canonical JSON                                                      */
/* ------------------------------------------------------------------ */

/**
 * Deterministic JSON: object keys sorted with code-unit (ASCII) order, no
 * whitespace, `undefined` values dropped, `-0` normalized and non-finite
 * numbers rejected.
 */
export function canonicalStringify(value) {
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'boolean') return value ? 'true' : 'false';
  if (type === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('canonicalStringify: non-finite number');
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (type === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    const items = value.map((item) => (item === undefined ? 'null' : canonicalStringify(item)));
    return `[${items.join(',')}]`;
  }
  if (type === 'object') {
    if (typeof value.toJSON === 'function' && !(value instanceof Date)) {
      return canonicalStringify(value.toJSON());
    }
    if (value instanceof Date) return JSON.stringify(value.toISOString());
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined && typeof value[key] !== 'function')
      .sort((a, b) => (a === b ? 0 : a < b ? -1 : 1));
    const parts = keys.map((key) => `${JSON.stringify(key)}:${canonicalStringify(value[key])}`);
    return `{${parts.join(',')}}`;
  }
  return 'null';
}

export function canonicalSha256(value) {
  return sha256Hex(canonicalStringify(value));
}

/* ------------------------------------------------------------------ */
/* Project defaults                                                    */
/* ------------------------------------------------------------------ */

export const DEFAULT_BREAKPOINTS = Object.freeze({ mobileMaxPx: 767, tabletMaxPx: 1023 });

export const DEFAULT_TOKENS = Object.freeze({
  colors: {
    ink: '#17202a',
    paper: '#fffdf8',
    accent: '#447a68',
    muted: '#5c6b78',
    surface: '#f1ece0',
    line: '#d8d0bd',
  },
  fonts: {
    body: 'system-ui',
    heading: 'system-ui',
  },
  spacingPx: {
    xs: 8,
    sm: 16,
    md: 24,
    lg: 40,
    xl: 64,
  },
  maxContentWidthPx: 1120,
});

export const TOKEN_COLOR_NAMES = Object.freeze(['ink', 'paper', 'accent', 'muted', 'surface', 'line']);

export function cloneJson(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

/**
 * Create a new site project record.
 * @param {string} title
 * @param {object} [opts]
 */
export function createSiteProject(title, opts = {}) {
  const now = opts.now ?? Date.now();
  const id = opts.id || newId('site');
  const homePageId = opts.homePageId || newId('page');
  return {
    schemaVersion: SCHEMA_VERSION,
    id,
    title: String(title || 'Untitled Site').trim() || 'Untitled Site',
    homePageId,
    createdAt: now,
    updatedAt: now,
    revision: 1,
    locale: opts.locale || 'en',
    baseUrl: opts.baseUrl || '',
    breakpoints: { ...DEFAULT_BREAKPOINTS },
    tokens: cloneJson(DEFAULT_TOKENS),
    pages: [
      {
        id: homePageId,
        siteId: id,
        kind: 'static',
        title: 'Home',
        slug: '',
        parentPageId: null,
        status: 'draft',
        seo: { title: '', description: '', socialImageAssetId: null },
        tree: [],
      },
    ],
    components: [],
    collections: [],
    assets: [],
    demo: Boolean(opts.demo),
    assistMode: opts.assistMode || 'guided',
    theme: opts.theme || 'obsidian',
    role: opts.role || 'standard',
  };
}

/** Deep-normalize an imported project so missing collections/fields get defaults. */
export function normalizeProject(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Project must be an object');
  const site = cloneJson(raw);
  site.schemaVersion = Number.isInteger(site.schemaVersion) ? site.schemaVersion : SCHEMA_VERSION;
  if (typeof site.id !== 'string' || !site.id) site.id = newId('site');
  if (typeof site.title !== 'string' || !site.title) site.title = 'Untitled Site';
  if (typeof site.locale !== 'string' || !site.locale) site.locale = 'en';
  if (typeof site.baseUrl !== 'string') site.baseUrl = '';
  site.createdAt = Number.isFinite(site.createdAt) ? site.createdAt : 0;
  site.updatedAt = Number.isFinite(site.updatedAt) ? site.updatedAt : 0;
  site.revision = Number.isFinite(site.revision) ? site.revision : 1;

  const bp = site.breakpoints && typeof site.breakpoints === 'object' ? site.breakpoints : {};
  const mobileMaxPx = Number.isInteger(bp.mobileMaxPx) ? bp.mobileMaxPx : DEFAULT_BREAKPOINTS.mobileMaxPx;
  const tabletMaxPx = Number.isInteger(bp.tabletMaxPx) ? bp.tabletMaxPx : DEFAULT_BREAKPOINTS.tabletMaxPx;
  site.breakpoints = { mobileMaxPx, tabletMaxPx };

  const tokens = site.tokens && typeof site.tokens === 'object' ? site.tokens : {};
  site.tokens = {
    colors: { ...DEFAULT_TOKENS.colors, ...(tokens.colors || {}) },
    fonts: { ...DEFAULT_TOKENS.fonts, ...(tokens.fonts || {}) },
    spacingPx: { ...DEFAULT_TOKENS.spacingPx, ...(tokens.spacingPx || {}) },
    maxContentWidthPx: Number.isFinite(tokens.maxContentWidthPx)
      ? tokens.maxContentWidthPx
      : DEFAULT_TOKENS.maxContentWidthPx,
  };

  site.pages = Array.isArray(site.pages) ? site.pages : [];
  site.components = Array.isArray(site.components) ? site.components : [];
  site.collections = Array.isArray(site.collections) ? site.collections : [];
  site.assets = Array.isArray(site.assets) ? site.assets : [];

  for (const page of site.pages) {
    page.kind = page.kind === 'collectionTemplate' ? 'collectionTemplate' : 'static';
    if (typeof page.title !== 'string') page.title = 'Untitled';
    if (page.kind === 'static') {
      if (typeof page.slug !== 'string') page.slug = '';
      if (page.parentPageId === undefined) page.parentPageId = null;
    } else if (typeof page.collectionId !== 'string') {
      page.collectionId = '';
    }
    if (page.seo === undefined || page.seo === null) {
      page.seo = { title: '', description: '', socialImageAssetId: null };
    } else {
      page.seo = {
        title: typeof page.seo.title === 'string' ? page.seo.title : '',
        description: typeof page.seo.description === 'string' ? page.seo.description : '',
        socialImageAssetId: page.seo.socialImageAssetId ?? null,
      };
    }
    if (typeof page.status !== 'string') page.status = 'draft';
    if (!Array.isArray(page.tree)) page.tree = [];
    page.siteId = site.id;
  }

  for (const comp of site.components) {
    comp.siteId = site.id;
    if (typeof comp.name !== 'string') comp.name = 'Component';
    if (!Array.isArray(comp.props)) comp.props = [];
    if (!Array.isArray(comp.tree)) comp.tree = [];
  }

  for (const coll of site.collections) {
    coll.siteId = site.id;
    if (typeof coll.name !== 'string') coll.name = 'Collection';
    if (typeof coll.slug !== 'string') coll.slug = '';
    if (!Array.isArray(coll.fields)) coll.fields = [];
    if (!Array.isArray(coll.entries)) coll.entries = [];
    for (const entry of coll.entries) {
      if (typeof entry.slug !== 'string') entry.slug = '';
      entry.published = entry.published !== false;
      if (!entry.values || typeof entry.values !== 'object') entry.values = {};
    }
  }

  if (typeof site.homePageId !== 'string' || !site.homePageId) {
    const home = site.pages.find((p) => p.kind === 'static' && p.slug === '');
    site.homePageId = home ? home.id : site.pages[0]?.id || '';
  }
  if (!site.pages.some((p) => p.id === site.homePageId)) {
    // Guarantee a home page entry exists so the editor always has a canvas.
    const homePage = {
      id: site.homePageId || newId('page'),
      siteId: site.id,
      kind: 'static',
      title: 'Home',
      slug: '',
      parentPageId: null,
      status: 'draft',
      seo: { title: '', description: '', socialImageAssetId: null },
      tree: [],
    };
    site.homePageId = homePage.id;
    site.pages.unshift(homePage);
  }

  for (const asset of site.assets) {
    if (typeof asset.id !== 'string' || !asset.id) asset.id = newId('asset');
  }

  return site;
}

/* ------------------------------------------------------------------ */
/* Portable site packs: SITE-FORGE://v1:<base64url(JSON)>              */
/* ------------------------------------------------------------------ */

/**
 * Serialize a project + its assets (with bytes) into a portable pack string.
 * @param {object} site project
 * @param {Array<{id:string, filename:string, mime:string, sha256:string, bytes:number, width?:number, height?:number, attribution?:string, createdAt?:number, data:Uint8Array}>} assets
 * @returns {string}
 */
export function serializeSitePack(site, assets = []) {
  const project = normalizeProject(site);
  const assetRecords = assets
    .filter((a) => a && typeof a.data !== 'undefined' && a.data !== null)
    .map((a) => ({
      id: a.id,
      filename: a.filename || `${a.sha256}.${a.ext || 'png'}`,
      mime: a.mime || 'application/octet-stream',
      sha256: a.sha256,
      bytes: a.bytes ?? a.data.length,
      width: a.width ?? null,
      height: a.height ?? null,
      attribution: a.attribution || '',
      createdAt: a.createdAt ?? 0,
      base64: bytesToBase64(a.data instanceof Uint8Array ? a.data : new Uint8Array(a.data)),
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const payload = {
    format: 'site-forge-pack',
    version: 1,
    appVersion: APP_VERSION,
    project,
    assets: assetRecords,
  };
  payload.checksum = canonicalSha256({ project: payload.project, assets: payload.assets });
  const json = JSON.stringify(payload);
  return PACK_PREFIX + bytesToBase64Url(utf8Encode(json));
}

/**
 * Parse and validate a portable pack string.
 * @param {string} text
 * @returns {{ok:true, project:object, assets:Array, appVersion:string, checksum:string} | {ok:false, error:string}}
 */
export function parseSitePack(text) {
  if (typeof text !== 'string') return { ok: false, error: 'Pack must be text.' };
  const trimmed = text.trim();
  if (!trimmed.startsWith(PACK_PREFIX)) {
    return {
      ok: false,
      error: `Pack must start with "${PACK_PREFIX}". Imported source code or HTML is never executed by SITE-FORGE.`,
    };
  }
  let payload;
  try {
    const body = trimmed.slice(PACK_PREFIX.length);
    const bytes = base64UrlToBytes(body);
    payload = JSON.parse(utf8Decode(bytes));
  } catch (err) {
    return { ok: false, error: `Pack is not valid base64 JSON: ${err.message}` };
  }
  if (!payload || typeof payload !== 'object') return { ok: false, error: 'Pack payload is empty.' };
  if (payload.format !== 'site-forge-pack') return { ok: false, error: 'Pack format is not "site-forge-pack".' };
  if (payload.version !== 1) return { ok: false, error: `Unsupported pack version ${payload.version}.` };
  if (!payload.project || typeof payload.project !== 'object') return { ok: false, error: 'Pack has no project.' };

  let checksum;
  try {
    checksum = canonicalSha256({ project: payload.project, assets: payload.assets || [] });
  } catch (err) {
    return { ok: false, error: `Pack checksum could not be computed: ${err.message}` };
  }
  if (payload.checksum !== checksum) {
    return { ok: false, error: 'Pack checksum mismatch — the file is corrupted or was modified.' };
  }

  const assets = [];
  for (const raw of payload.assets || []) {
    if (!raw || typeof raw !== 'object' || typeof raw.base64 !== 'string') {
      return { ok: false, error: 'Pack contains a malformed asset record.' };
    }
    let data;
    try {
      data = base64UrlSafeToBytes(raw.base64);
    } catch (err) {
      return { ok: false, error: `Pack asset ${raw.id || '?'} is not valid base64.` };
    }
    if (typeof raw.sha256 === 'string' && raw.sha256.length === 64) {
      const actual = sha256Hex(data);
      if (actual !== raw.sha256) {
        return { ok: false, error: `Pack asset ${raw.id || '?'} failed its SHA-256 integrity check.` };
      }
    }
    assets.push({ ...raw, data, base64: undefined });
  }

  let project;
  try {
    project = normalizeProject(payload.project);
  } catch (err) {
    return { ok: false, error: `Pack project could not be normalized: ${err.message}` };
  }
  return {
    ok: true,
    project,
    assets,
    appVersion: typeof payload.appVersion === 'string' ? payload.appVersion : 'unknown',
    checksum,
  };
}

function base64UrlSafeToBytes(text) {
  // Standard base64 produced by bytesToBase64 (uses + / =) — tolerate URL-safe too.
  const normalized = String(text).replace(/-/g, '+').replace(/_/g, '/');
  return base64ToBytes(normalized);
}

/** Canonical JSON text of the project itself (for the "canonical JSON" export). */
export function canonicalProjectJson(site) {
  const project = normalizeProject(site);
  const payload = {
    format: 'site-forge-project',
    schemaVersion: project.schemaVersion,
    appVersion: APP_VERSION,
    project,
    checksum: canonicalSha256(project),
  };
  return JSON.stringify(payload, null, 2);
}
