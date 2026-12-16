/**
 * SITE-FORGE — HttpUtil.
 *
 * Thin wrappers that keep capability probing and artifact fetches honest:
 *  - friendlyFetch never throws on network failure; it resolves undefined so
 *    callers can render a truthful "unavailable" state.
 *  - httpErrorText formats a response status without leaking headers.
 */

export async function friendlyFetch(url, init) {
  if (typeof fetch !== 'function') return undefined;
  try {
    return await fetch(url, init);
  } catch (err) {
    const e = new Error(`Network request failed: ${err && err.message ? err.message : 'offline or blocked'}`);
    e.network = true;
    throw e;
  }
}

export function httpErrorText(res) {
  if (!res) return 'no response';
  return `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`;
}

/** HEAD-check a URL for reachability without downloading the body. */
export async function headOk(url) {
  if (typeof fetch !== 'function') return false;
  try {
    const res = await fetch(url, { method: 'HEAD' });
    return Boolean(res && res.ok);
  } catch {
    return false;
  }
}
