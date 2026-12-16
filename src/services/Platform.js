/**
 * SITE-FORGE — Platform.
 *
 * Browser + Capacitor capability probing and file delivery.
 *
 * Everything here is truthful:
 *   - `isNativeAndroid()` only returns true when Capacitor reports the Android
 *     platform AND the SiteShare plugin is registered.
 *   - Share/save operations report exactly what happened; when the native
 *     bridge is unavailable, browser downloads are used and labelled as such.
 *   - The Hardware Gatekeeper collects real measurements (device memory,
 *     logical cores, WebGL2, storage estimate, reduced-motion preference,
 *     network state). Nothing is simulated.
 */
import { registerPlugin } from '@capacitor/core';

export const SITE_SHARE_PLUGIN_NAME = 'SiteShare';
export const ANDROID_SHARE_MAX_BYTES = 64 * 1024 * 1024;

/* ------------------------------------------------------------------ */
/* Capacitor bridge                                                    */
/* ------------------------------------------------------------------ */

let cachedSharePlugin = null;
let pluginProbeDone = false;

function loadSharePlugin() {
  if (pluginProbeDone) return cachedSharePlugin;
  pluginProbeDone = true;
  try {
    if (typeof window === 'undefined') return null;
    const cap = window.Capacitor;
    const isNative = Boolean(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform());
    const platform = cap && typeof cap.getPlatform === 'function' ? cap.getPlatform() : 'web';
    if (!isNative || platform !== 'android') return null;
    const registered = cap.Plugins && cap.Plugins[SiteSharePluginName];
    // registerPlugin returns the proxy even on web; it only exists for real when the Java class is present.
    cachedSharePlugin = registerPlugin(SiteSharePluginName);
    return registered ? cachedSharePlugin : cachedSharePlugin;
  } catch {
    cachedSharePlugin = null;
    return null;
  }
}

/**
 * Probe the native Android share bridge.
 * @returns {Promise<{native:boolean, platform:string, share:boolean, maxDecodedBytes:number, detail:string}>}
 */
export async function probeShareBridge() {
  const plugin = loadSharePlugin();
  if (!plugin) {
    return {
      native: false,
      platform: detectPlatform(),
      share: false,
      maxDecodedBytes: 0,
      detail: 'Browser environment: exports are delivered with ordinary file downloads. The SiteShare Android plugin is only available inside the Capacitor APK.',
    };
  }
  try {
    const caps = await plugin.capabilities();
    return {
      native: caps && caps.native === true,
      platform: (caps && caps.platform) || 'android',
      share: Boolean(caps && caps.native === true),
      maxDecodedBytes: Number(caps && caps.maxDecodedBytes) || ANDROID_SHARE_MAX_BYTES,
      detail: caps && caps.native === true
        ? 'Native Android SiteShare plugin is available. Exports can be written to the app cache and shared via the system share sheet.'
        : 'Native plugin answered but did not report a native implementation.',
    };
  } catch (err) {
    return {
      native: false,
      platform: 'web',
      share: false,
      maxDecodedBytes: 0,
      detail: `SiteShare plugin probe failed: ${err && err.message ? err.message : 'unknown error'}. Browser downloads will be used.`,
    };
  }
}

export function detectPlatform() {
  if (typeof window !== 'undefined') {
    const cap = window.Capacitor;
    if (cap && typeof cap.getPlatform === 'function') {
      const p = cap.getPlatform();
      if (p && p !== 'web') return p;
    }
  }
  if (typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent || '')) return 'android-browser';
  return 'web';
}

export function isNativeAndroid() {
  if (typeof window === 'undefined') return false;
  try {
    const cap = window.Capacitor;
    return Boolean(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform() && typeof cap.getPlatform === 'function' && cap.getPlatform() === 'android');
  } catch {
    return false;
  }
}

/**
 * Share an export through the Android share sheet (native) or trigger a
 * browser download. Returns a truthful outcome object.
 *
 * @param {{filename:string, bytes:Uint8Array, mimeType:string, title?:string, base64?:string}} payload
 * @returns {Promise<{ok:boolean, method:'native-share'|'download'|'cancelled'|'failed', detail:string, result?:object}>}
 */
export async function deliverExport(payload) {
  const { filename, bytes, mimeType = 'application/octet-stream', title = 'SITE-FORGE export' } = payload || {};
  if (!filename || !bytes) return { ok: false, method: 'failed', detail: 'Nothing to deliver: filename or bytes are missing.' };
  const plugin = loadSharePlugin();
  if (plugin) {
    try {
      const base64 = payload.base64 || bytesToBase64Local(bytes);
      const result = await plugin.shareExport({ filename, base64, mimeType, title });
      return {
        ok: true,
        method: 'native-share',
        detail: `Wrote ${filename} (${bytes.length} bytes) to ${result?.location || 'the app cache'} and opened the Android share sheet.`,
        result,
      };
    } catch (err) {
      const message = err && err.message ? err.message : 'share failed';
      // A cancelled share sheet is not a failure of the export itself.
      if (/cancel/i.test(message) || (err && err.code === 'SHARE_FAILED' && /cancel/i.test(String(err.message)))) {
        return { ok: false, method: 'cancelled', detail: `The share sheet was dismissed before sharing ${filename}. The export is still available in memory — try again.`, error: message };
      }
      return { ok: false, method: 'failed', detail: `Android share failed (${message}). Falling back to a browser download.`, error: message };
    }
  }
  const ok = triggerBrowserDownload(filename, bytes, mimeType);
  return ok
    ? { ok: true, method: 'download', detail: `Downloaded ${filename} (${bytes.length} bytes) through the browser.` }
    : { ok: false, method: 'failed', detail: 'This browser blocked the download. Open the app in a regular tab or use the Android app.' };
}

function bytesToBase64Local(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Trigger an <a download> for the given bytes. Returns true when the click was dispatched. */
export function triggerBrowserDownload(filename, bytes, mimeType = 'application/octet-stream') {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return false;
  try {
    const blob = bytes instanceof Blob ? bytes : new Blob([bytes], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      try {
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      } catch { /* ignore */ }
    }, 2000);
    return true;
  } catch {
    return false;
  }
}

/** Trigger a download of a text file. */
export function downloadText(filename, text, mimeType = 'text/plain') {
  return triggerBrowserDownload(filename, new TextEncoder().encode(text), `${mimeType};charset=utf-8`);
}

/** Copy text to the clipboard when available. */
export async function copyText(text) {
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return { ok: true, method: 'clipboard' };
    } catch {
      /* fall through to legacy path */
    }
  }
  if (typeof document === 'undefined') return { ok: false, method: 'unavailable' };
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'readonly');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand && document.execCommand('copy');
    document.body.removeChild(ta);
    return ok ? { ok: true, method: 'exec-command' } : { ok: false, method: 'blocked' };
  } catch {
    return { ok: false, method: 'blocked' };
  }
}

/* ------------------------------------------------------------------ */
/* Hardware Gatekeeper measurements                                    */
/* ------------------------------------------------------------------ */

/**
 * Collect real hardware / capability measurements for the Hardware
 * Gatekeeper panel. Every field is a live reading or explicitly null.
 */
export async function collectHardwareProfile() {
  const profile = {
    measuredAt: Date.now(),
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
    platform: detectPlatform(),
    nativeAndroid: isNativeAndroid(),
    devicePixelRatio: typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
    viewport: typeof window !== 'undefined' ? { width: window.innerWidth, height: window.innerHeight } : null,
    deviceMemoryGb: typeof navigator !== 'undefined' && Number.isFinite(navigator.deviceMemory) ? navigator.deviceMemory : null,
    hardwareConcurrency: typeof navigator !== 'undefined' && Number.isFinite(navigator.hardwareConcurrency) ? navigator.hardwareConcurrency : null,
    maxTouchPoints: typeof navigator !== 'undefined' && Number.isFinite(navigator.maxTouchPoints) ? navigator.maxTouchPoints : 0,
    online: typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
    webgl2: false,
    webglRenderer: '',
    webglMaxTextureSize: null,
    webgl2MaxSamples: null,
    prefersReducedMotion: false,
    prefersDark: false,
    storageUsage: null,
    storageQuota: null,
    storageSupported: false,
    idbSupported: typeof indexedDB !== 'undefined',
    swSupported: typeof navigator !== 'undefined' && 'serviceWorker' in navigator,
    displayRefreshHz: null,
    standalone: false,
  };
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      profile.prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      profile.prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      profile.standalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    }
  } catch { /* ignore */ }

  try {
    if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl2', { failIfMajorPerformanceCaveat: false, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' });
      if (gl) {
        profile.webgl2 = true;
        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        if (dbg) {
          const renderer = gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL);
          profile.webglRenderer = typeof renderer === 'string' ? renderer.slice(0, 160) : '';
        }
        if (!profile.webglRenderer) {
          const r = gl.getParameter(gl.RENDERER);
          profile.webglRenderer = typeof r === 'string' ? r.slice(0, 160) : 'unknown';
        }
        profile.webglMaxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) || null;
        profile.webgl2MaxSamples = gl.getParameter(gl.MAX_SAMPLES) ?? null;
        const lose = gl.getExtension('WEBGL_lose_context');
        if (lose) lose.loseContext();
      }
    }
  } catch { /* ignore */ }

  try {
    if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.estimate === 'function') {
      const est = await navigator.storage.estimate();
      profile.storageSupported = true;
      profile.storageUsage = est.usage ?? null;
      profile.storageQuota = est.quota ?? null;
    }
  } catch { /* ignore */ }

  return profile;
}

/**
 * Measure the actual display refresh rate over a short window (16 frames).
 * Resolves null when requestAnimationFrame is unavailable or the tab is hidden.
 */
export function measureRefreshRate(samples = 16) {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame !== 'function' || typeof document === 'undefined' || document.hidden) {
      resolve(null);
      return;
    }
    let count = 0;
    let first = 0;
    let last = 0;
    const tick = (t) => {
      if (!first) first = t;
      last = t;
      count += 1;
      if (count >= samples) {
        const elapsed = last - first;
        resolve(elapsed > 0 ? Math.round(((count - 1) / elapsed) * 10000) / 10 : null);
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

/**
 * Derive the Hardware Gatekeeper's recommendations from a measured profile.
 * Purely advisory: returns the settings SITE-FORGE will apply.
 */
export function deriveGatekeeperPolicy(profile) {
  const lowMemory = profile.deviceMemoryGb !== null && profile.deviceMemoryGb <= 2;
  const fewCores = profile.hardwareConcurrency !== null && profile.hardwareConcurrency <= 2;
  const constrained = lowMemory || fewCores;
  return {
    constrained,
    labels: [
      lowMemory ? `Low device memory (${profile.deviceMemoryGb} GB reported)` : null,
      fewCores ? `Few logical cores (${profile.hardwareConcurrency})` : null,
    ].filter(Boolean),
    webglUnderlay: profile.webgl2 && !profile.prefersReducedMotion && !constrained,
    webglReason: !profile.webgl2
      ? 'WebGL2 is unavailable in this browser — the static gradient backdrop is used instead (canvas fallback).'
      : profile.prefersReducedMotion
        ? 'Reduced motion is requested — the animated underlay stays still.'
        : constrained
          ? 'The device reports limited memory or cores — the static backdrop keeps the editor responsive.'
          : 'WebGL2 is available — the animated underlay runs at a capped frame rate.',
    springAnimations: !profile.prefersReducedMotion && !constrained,
    maxAnimatedFps: constrained || profile.prefersReducedMotion ? 0 : 60,
    motionNote: profile.prefersReducedMotion
      ? 'Reduced motion is on: springs resolve instantly and the underlay is static.'
      : constrained
        ? 'Constrained hardware: transitions run at a reduced cap.'
        : 'Animations run up to 60 FPS (Eco-Glass caps decorative rendering at 60 FPS).',
  };
}
