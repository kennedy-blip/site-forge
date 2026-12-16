/**
 * SITE-FORGE — ApkArtifactService.
 *
 * Two honest paths for the APK Download Hub:
 *
 *  1. VERIFIED APK — when a valid artifact manifest is configured and the
 *     artifact is actually downloadable, the service fetches the bytes,
 *     computes SHA-256 over the downloaded data, compares it to the manifest
 *     and only then offers the file as verified (signed/unsigned is shown).
 *
 *  2. BOOTSTRAP PACKAGE — when no artifact exists, the hub still provides a
 *     real one-tap download: a valid ZIP built with fflate containing the
 *     package metadata, CI workflow instructions and build commands. It is a
 *     .zip, never named or described as an installable APK.
 *
 * QR codes are generated as inline SVG with the `qrcode` package from the real
 * artifact URL (or the build-instructions URL for the bootstrap package).
 */
import { zipSync, strToU8, strFromU8 } from 'fflate';
import QRCode from 'qrcode';
import { sha256Hex, utf8Encode, APP_VERSION } from './CanonicalSitePack.js';
import { friendlyFetch, httpErrorText } from './HttpUtil.js';

export const APK_PACKAGE_ID = 'com.siteforge.app';
export const APK_VERSION_NAME = APP_VERSION;
export const APK_VERSION_CODE = 72;
export const REPO_URL = 'https://github.com/kennedy-blip/site-forge';
export const WORKFLOW_URL = `${REPO_URL}/blob/main/.github/workflows/build-and-bundle-apk.yml`;
export const RELEASES_URL = `${REPO_URL}/releases`;
export const DEFAULT_ARTIFACT_MANIFEST_PATH = '/artifacts/apk-manifest.json';
export const ARTIFACT_MANIFEST_KEYS = Object.freeze(['filename', 'version', 'bytes', 'sha256', 'url', 'signed']);

/* ------------------------------------------------------------------ */
/* Manifest handling                                                   */
/* ------------------------------------------------------------------ */

/**
 * Validate an artifact manifest object.
 * @returns {{ok:true, manifest:object} | {ok:false, error:string}}
 */
export function validateArtifactManifest(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Artifact manifest is missing or not an object.' };
  }
  const filename = typeof raw.filename === 'string' ? raw.filename.trim() : '';
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.apk$/i.test(filename)) {
    return { ok: false, error: 'Manifest filename must be a plain .apk file name.' };
  }
  const version = typeof raw.version === 'string' && raw.version.trim() ? raw.version.trim() : '';
  if (!version) return { ok: false, error: 'Manifest version is missing.' };
  const bytes = Number(raw.bytes);
  if (!Number.isInteger(bytes) || bytes <= 0) return { ok: false, error: 'Manifest byte length is missing or invalid.' };
  const sha256 = typeof raw.sha256 === 'string' ? raw.sha256.trim().toLowerCase() : '';
  if (!/^[a-f0-9]{64}$/.test(sha256)) return { ok: false, error: 'Manifest SHA-256 is missing or malformed.' };
  let url = typeof raw.url === 'string' ? raw.url.trim() : '';
  if (!url) return { ok: false, error: 'Manifest has no artifact URL.' };
  // Allow https URLs and site-relative paths only.
  if (!/^https:\/\/[A-Za-z0-9.-]+/.test(url) && !(url.startsWith('/') && !url.startsWith('//'))) {
    return { ok: false, error: 'Manifest artifact URL must be https:// or a site-relative path.' };
  }
  if (url.startsWith('/')) {
    try {
      url = new URL(url, typeof location !== 'undefined' ? location.href : 'https://localhost/').href;
    } catch {
      return { ok: false, error: 'Manifest relative URL could not be resolved.' };
    }
  }
  const signed = raw.signed === true;
  return {
    ok: true,
    manifest: {
      filename,
      version,
      bytes,
      sha256,
      url,
      signed,
      signingNote: typeof raw.signingNote === 'string' ? raw.signingNote.slice(0, 240) : (signed ? 'Signed build (signing verified by CI manifest).' : 'Unsigned debug-style CI build; installs on devices that allow unknown sources.'),
      builtAt: typeof raw.builtAt === 'string' ? raw.builtAt : '',
    },
  };
}

/**
 * Try to load a committed artifact manifest from the site.
 * Returns {available:false} when none exists (the common case for this repo,
 * since APKs are built in CI and attached to releases).
 */
export async function loadArtifactManifest(opts = {}) {
  const path = opts.manifestPath || DEFAULT_ARTIFACT_MANIFEST_PATH;
  if (opts.manifest) {
    return validateArtifactManifest(opts.manifest);
  }
  try {
    const res = await friendlyFetch(path, { headers: { Accept: 'application/json' } });
    if (!res.ok) return { available: false, error: `No artifact manifest published at ${path} (${httpErrorText(res)}).` };
    const contentType = res.headers.get('content-type') || '';
    const body = await res.text();
    if (!contentType.includes('json')) return { available: false, error: 'Artifact manifest is not JSON (the dev server may have returned the SPA shell).' };
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {
      return { available: false, error: 'Artifact manifest is not valid JSON.' };
    }
    const result = validateArtifactManifest(parsed);
    if (!result.ok) return { available: false, error: result.error };
    return { available: true, manifest: result.manifest };
  } catch {
    return { available: false, error: 'Artifact manifest was not reachable.' };
  }
}

/**
 * Download an APK artifact and verify its bytes against the manifest.
 * Never resolves with verified:true unless the SHA-256 matches.
 *
 * @returns {Promise<
 *   {verified:true, blob:Blob, bytes:Uint8Array, sha256:string, byteLength:number, manifest:object} |
 *   {verified:false, error:string, stage:'download'|'size'|'hash', manifest:object, actualSha256?:string, actualBytes?:number}
 * >}
 */
export async function downloadVerifiedApk(manifest, opts = {}) {
  const fetcher = opts.fetchImpl || friendlyFetch;
  let res;
  try {
    res = await fetcher(manifest.url, { headers: { Accept: 'application/vnd.android.package-archive, application/octet-stream, */*' } });
  } catch (err) {
    return { verified: false, stage: 'download', error: `Download failed: ${err && err.message ? err.message : 'network error'}`, manifest };
  }
  if (!res.ok) {
    return { verified: false, stage: 'download', error: `Artifact URL returned ${httpErrorText(res)}. The APK may not have been published yet.`, manifest };
  }
  let bytes;
  try {
    const buf = await res.arrayBuffer();
    bytes = new Uint8Array(buf);
  } catch (err) {
    return { verified: false, stage: 'download', error: `Could not read artifact bytes: ${err && err.message ? err.message : 'read error'}`, manifest };
  }
  if (bytes.length !== manifest.bytes) {
    return {
      verified: false,
      stage: 'size',
      error: `Downloaded ${bytes.length} bytes but the manifest declares ${manifest.bytes}. The artifact does not match the manifest.`,
      manifest,
      actualBytes: bytes.length,
    };
  }
  const actualSha256 = sha256Hex(bytes);
  if (actualSha256 !== manifest.sha256) {
    return {
      verified: false,
      stage: 'hash',
      error: `SHA-256 mismatch: downloaded ${actualSha256.slice(0, 16)}… vs manifest ${manifest.sha256.slice(0, 16)}…. The file was rejected.`,
      manifest,
      actualSha256,
      actualBytes: bytes.length,
    };
  }
  return {
    verified: true,
    blob: new Blob([bytes], { type: 'application/vnd.android.package-archive' }),
    bytes,
    sha256: actualSha256,
    byteLength: bytes.length,
    manifest,
  };
}

/* ------------------------------------------------------------------ */
/* Bootstrap package (real ZIP, never called an APK)                   */
/* ------------------------------------------------------------------ */

export const BOOTSTRAP_BUILD_COMMANDS = Object.freeze([
  'git clone https://github.com/kennedy-blip/site-forge.git',
  'cd site-forge',
  'npm ci',
  'npm run build',
  'npm run android:sync',
  'cd android && ./gradlew assembleRelease',
  '# Artifact: android/app/build/outputs/apk/release/app-release-unsigned.apk',
]);

export const BOOTSTRAP_NOTES =
  'This Bootstrap Package is NOT an installable Android application. It is a ZIP archive with package metadata, CI workflow instructions and build commands so you can build the SITE-FORGE APK yourself (GitHub Actions builds it on every push).';

/**
 * Build the bootstrap ZIP deterministically.
 * @param {object} [opts] { buildInstructionsUrl, appVersion }
 * @returns {{filename:string, zip:Uint8Array, bytes:number, sha256:string, manifest:object, files:string[]}}
 */
export function buildBootstrapPackage(opts = {}) {
  const appVersion = opts.appVersion || APK_VERSION_NAME;
  const instructionsUrl = opts.buildInstructionsUrl || WORKFLOW_URL;
  const fixedTime = Date.UTC(2000, 0, 1);
  const manifest = {
    kind: 'site-forge-bootstrap-package',
    note: BOOTSTRAP_NOTES,
    isInstallableApk: false,
    package: APK_PACKAGE_ID,
    version: appVersion,
    versionCode: APK_VERSION_CODE,
    buildInstructionsUrl: instructionsUrl,
    workflow: '.github/workflows/build-and-bundle-apk.yml',
    apkArtifactPath: 'android/app/build/outputs/apk/release/app-release-unsigned.apk',
    signing: 'unsigned unless a real signing step has run and its output was verified',
  };
  const readme = [
    'SITE-FORGE — Bootstrap Package',
    '================================',
    '',
    BOOTSTRAP_NOTES,
    '',
    `Package: ${APK_PACKAGE_ID}`,
    `Version: ${appVersion} (versionCode ${APK_VERSION_CODE})`,
    '',
    'What is inside:',
    '  manifest.json         package + build metadata',
    '  BUILD-COMMANDS.txt    exact commands to build the APK locally',
    '  ci-workflow.yml       copy of the GitHub Actions workflow that bundles the APK',
    '',
    'Build with GitHub Actions (recommended):',
    `  1. Push or open a pull request on ${REPO_URL}`,
    '  2. The workflow "build-and-bundle-apk" runs the zero-TypeScript guard,',
    '     JS/Rust/Go parity tests, the Vercel web build, capacitor sync and Gradle.',
    '  3. Download the "site-forge-apk" artifact from the run.',
    '',
    'Build locally:',
    ...BOOTSTRAP_BUILD_COMMANDS.map((c) => `  ${c}`),
    '',
    'The produced APK is unsigned unless you configure a real signing step.',
    '',
  ].join('\n');
  const files = {
    'manifest.json': strToU8(`${JSON.stringify(manifest, null, 2)}\n`),
    'BUILD-COMMANDS.txt': strToU8(`${BOOTSTRAP_BUILD_COMMANDS.join('\n')}\n`),
    'README.txt': strToU8(readme),
  };
  if (typeof opts.workflowText === 'string' && opts.workflowText.trim()) {
    files['ci-workflow.yml'] = strToU8(opts.workflowText);
  }
  const zipInput = {};
  for (const [name, data] of Object.entries(files)) {
    zipInput[name] = [data, { level: 6, mtime: fixedTime }];
  }
  const zip = zipSync(zipInput, { level: 6, mtime: fixedTime });
  return {
    filename: `site-forge-bootstrap-package-v${appVersion.replace(/[^A-Za-z0-9.-]/g, '-')}.zip`,
    zip,
    bytes: zip.length,
    sha256: sha256Hex(zip),
    manifest,
    files: Object.keys(files).sort(),
  };
}

/* ------------------------------------------------------------------ */
/* QR generation (inline SVG via qrcode)                               */
/* ------------------------------------------------------------------ */

/**
 * Render a QR code as an inline SVG string using the `qrcode` package.
 * @param {string} text
 * @param {object} [opts] { dark, light, margin, width }
 * @returns {Promise<string>} SVG markup
 */
export async function renderQrSvg(text, opts = {}) {
  const svg = await QRCode.toString(String(text), {
    type: 'svg',
    errorCorrectionLevel: 'M',
    margin: opts.margin ?? 1,
    width: opts.width ?? 220,
    color: {
      dark: opts.dark || '#0b1220',
      light: opts.light || '#ffffff',
    },
  });
  // qrcode emits an XML prolog + fixed width/height; keep it responsive.
  return svg
    .replace(/<\?xml[^>]*\?>\s*/i, '')
    .replace(/<svg([^>]*?)\swidth="\d+"\s+height="\d+"/i, '<svg$1 width="100%" height="100%"')
    .replace(/<svg /, '<svg role="img" aria-label="QR code" ');
}

/**
 * The URL the hub shows in its QR card. For the bootstrap package this is the
 * build-instructions URL (or the app URL when no repo is configured) — never
 * presented as an APK download.
 */
export function qrTargetFor({ verified, manifest, appUrl }) {
  if (verified && manifest?.url) {
    return { url: manifest.url, label: `Download ${manifest.filename} (${manifest.signed ? 'signed' : 'unsigned'} APK)` };
  }
  if (WORKFLOW_URL) {
    return { url: WORKFLOW_URL, label: 'Open SITE-FORGE build instructions (not an APK download)' };
  }
  return { url: appUrl || 'https://site-forge.app', label: 'Open SITE-FORGE build instructions (not an APK download)' };
}

/** Fetch the workflow text (optional enrichment for the bootstrap ZIP). */
export async function fetchWorkflowText() {
  try {
    const res = await friendlyFetch(WORKFLOW_URL.replace('https://github.com/', 'https://raw.githubusercontent.com/').replace('/blob/', '/'));
    if (!res.ok) return '';
    const text = await res.text();
    return text.length < 200_000 ? text : '';
  } catch {
    return '';
  }
}

export { strFromU8, utf8Encode };
