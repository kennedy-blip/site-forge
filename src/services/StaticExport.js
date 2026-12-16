/**
 * SITE-FORGE — StaticExport.
 *
 * Turns the compiler output into real downloadable archives using fflate:
 *   - Static site ZIP (HTML, CSS, runtime, assets, robots.txt, sitemap.xml,
 *     site-manifest.json, accessibility-report.json)
 *   - Project archive (.sfpack.zip): project JSON + pack string + assets
 *   - Canonical JSON document
 *
 * Every archive is produced with a fixed DOS timestamp (2000-01-01) so the
 * same project bytes always produce the same ZIP and the same SHA-256.
 */
import { zipSync, strToU8 } from 'fflate';
import { compileSite, EXPORT_VERSION } from './SiteCompiler.js';
import {
  normalizeProject,
  canonicalStringify,
  canonicalProjectJson,
  serializeSitePack,
  sha256Hex,
  bytesToBase64,
  APP_VERSION,
} from './CanonicalSitePack.js';

/** Fixed timestamp used for every ZIP entry: 2000-01-01T00:00:00Z (UTC). */
export const DETERMINISTIC_ZIP_MTIME = Date.UTC(2000, 0, 1, 0, 0, 0);

const ZIP_LEVEL = 6;

/**
 * Build a deterministic ZIP from a path → bytes map.
 * @param {Map<string, Uint8Array> | Record<string, Uint8Array>} entries
 * @returns {{zip: Uint8Array, fileCount: number, byteLength: number, sha256: string, files: Array<{path:string, bytes:number, sha256:string}>}}
 */
export function buildDeterministicZip(entries) {
  const map = entries instanceof Map ? entries : new Map(Object.entries(entries || {}));
  const paths = Array.from(map.keys()).sort((a, b) => (a === b ? 0 : a < b ? -1 : 1));
  const zipInput = {};
  const files = [];
  for (const path of paths) {
    const raw = map.get(path);
    const bytes = raw instanceof Uint8Array ? raw : strToU8(String(raw));
    zipInput[path] = [bytes, { level: ZIP_LEVEL, mtime: DETERMINISTIC_ZIP_MTIME }];
    files.push({ path, bytes: bytes.length, sha256: sha256Hex(bytes) });
  }
  const zipped = zipSync(zipInput, { level: ZIP_LEVEL, mtime: DETERMINISTIC_ZIP_MTIME });
  return {
    zip: zipped,
    fileCount: files.length,
    byteLength: zipped.length,
    sha256: sha256Hex(zipped),
    files,
  };
}

/**
 * Export a complete static website ZIP.
 *
 * @param {object} rawSite
 * @param {object} [opts]
 * @param {boolean} [opts.includeDrafts=false]
 * @param {Map<string, Uint8Array>|Record<string, Uint8Array>} [opts.assetData]  assetId → original bytes
 * @param {(progress: {step:string, percent:number}) => void} [opts.onProgress]
 * @returns {{
 *   ok: true,
 *   filename: string,
 *   zip: Uint8Array,
 *   byteLength: number,
 *   sha256: string,
 *   fileCount: number,
 *   files: Array<{path:string, bytes:number, sha256:string}>,
 *   routes: Array,
 *   manifest: object,
 *   warnings: string[],
 *   compiledAt?: never
 * } | {ok:false, error:string}}
 */
export function buildStaticExportZip(rawSite, opts = {}) {
  const progress = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};
  try {
    progress({ step: 'Validating project', percent: 5 });
    const site = normalizeProject(rawSite);
    progress({ step: 'Compiling pages, CMS routes and CSS', percent: 20 });
    const compiled = compileSite(site, { includeDrafts: opts.includeDrafts === true });

    progress({ step: 'Attaching local assets', percent: 50 });
    const assetData = opts.assetData instanceof Map
      ? opts.assetData
      : new Map(Object.entries(opts.assetData || {}));
    const missingAssets = [];
    for (const af of compiled.assetFiles) {
      const bytes = assetData.get(af.assetId);
      if (bytes instanceof Uint8Array) {
        compiled.files.set(af.path, bytes);
      } else {
        missingAssets.push(af.filename);
      }
    }
    if (missingAssets.length > 0) {
      compiled.warnings.push(`Missing asset bytes for: ${missingAssets.join(', ')}. Those files were omitted from the ZIP.`);
    }

    progress({ step: 'Packing ZIP archive', percent: 75 });
    const zipped = buildDeterministicZip(compiled.files);

    const slug = slugifyFileName(site.title);
    const filename = `${slug}-static-site-v${EXPORT_VERSION}.zip`;
    progress({ step: 'Done', percent: 100 });

    return {
      ok: true,
      filename,
      zip: zipped.zip,
      byteLength: zipped.byteLength,
      sha256: zipped.sha256,
      fileCount: zipped.fileCount,
      files: zipped.files,
      routes: compiled.routes.map((r) => ({ path: r.path, file: r.file, kind: r.kind, title: r.title, status: r.status })),
      manifest: compiled.manifest,
      accessibility: compiled.accessibility,
      warnings: compiled.warnings,
      skipped: compiled.skipped,
    };
  } catch (err) {
    return { ok: false, error: `Static export failed: ${err && err.message ? err.message : String(err)}` };
  }
}

/**
 * Build the project archive (.sfpack.zip): canonical project JSON, portable
 * pack string, README, and asset bytes — everything needed to restore or
 * transfer a project offline.
 */
export function buildProjectArchiveZip(rawSite, opts = {}) {
  const site = normalizeProject(rawSite);
  const assetData = opts.assetData instanceof Map ? opts.assetData : new Map(Object.entries(opts.assetData || {}));
  const assetRecords = [];
  const files = new Map();

  for (const asset of site.assets || []) {
    const bytes = assetData.get(asset.id);
    if (!(bytes instanceof Uint8Array)) continue;
    assetRecords.push({ ...asset, data: bytes });
    const ext = (asset.filename || '').split('.').pop() || 'bin';
    files.set(`assets/${asset.sha256 || asset.id}.${ext}`, bytes);
  }

  const projectJson = canonicalProjectJson(site);
  files.set('project.json', strToU8(projectJson));
  files.set('site-forge.pack.txt', strToU8(serializeSitePack(site, assetRecords)));
  files.set('README.txt', strToU8(
    `SITE-FORGE project archive\n` +
    `Project: ${site.title}\n` +
    `App version: ${APP_VERSION}\n` +
    `Export version: ${EXPORT_VERSION}\n\n` +
    `Files:\n` +
    `  project.json        Canonical project data (JSON)\n` +
    `  site-forge.pack.txt Portable pack string: SITE-FORGE://v1:...\n` +
    `  assets/             Original local asset bytes, content-addressed by SHA-256\n\n` +
    `Import the pack string or project.json through File > Import Project Pack.\n` +
    `No server, account or network connection is required.\n`
  ));

  const zipped = buildDeterministicZip(files);
  return {
    ok: true,
    filename: `${slugifyFileName(site.title)}-project-archive-v${EXPORT_VERSION}.zip`,
    zip: zipped.zip,
    byteLength: zipped.byteLength,
    sha256: zipped.sha256,
    fileCount: zipped.fileCount,
    files: zipped.files,
    packString: serializeSitePack(site, assetRecords),
  };
}

/** Canonical JSON document for the project (downloadable). */
export function buildCanonicalJsonExport(rawSite) {
  const site = normalizeProject(rawSite);
  const text = canonicalProjectJson(site);
  const bytes = strToU8(text);
  return {
    ok: true,
    filename: `${slugifyFileName(site.title)}-canonical.json`,
    bytes,
    byteLength: bytes.length,
    sha256: sha256Hex(bytes),
    text,
  };
}

/** Canonical sitemap XML (matching what the static export writes). */
export function buildSitemapExport(rawSite) {
  const site = normalizeProject(rawSite);
  const compiled = compileSite(site, {});
  const sitemapBytes = compiled.files.get('sitemap.xml');
  if (!sitemapBytes) {
    return {
      ok: false,
      error: 'No sitemap was generated: set a valid public base URL (https://…) in Site Settings first.',
    };
  }
  return {
    ok: true,
    filename: `${slugifyFileName(site.title)}-sitemap.xml`,
    bytes: sitemapBytes,
    byteLength: sitemapBytes.length,
    sha256: sha256Hex(sitemapBytes),
    text: new TextDecoder().decode(sitemapBytes),
  };
}

/** Canonical JSON string of the current project (for comparisons / revisions). */
export function canonicalProjectDigest(rawSite) {
  const site = normalizeProject(rawSite);
  const canonical = canonicalStringify(site);
  return { canonical, sha256: sha256Hex(canonical) };
}

export function slugifyFileName(title) {
  const base = String(title || 'site')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return base || 'site';
}

/** Base64 view of a Uint8Array — used by the Android share bridge. */
export function zipToBase64(bytes) {
  return bytesToBase64(bytes);
}
