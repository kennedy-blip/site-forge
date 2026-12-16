/**
 * SITE-FORGE — SyncQueue (local-only CRDT operation log).
 *
 * The vault is offline-first: editing and export never wait for networking.
 * Unless the user explicitly configures an endpoint:
 *   - status is LOCAL ONLY and no sync request is ever made
 *   - operations are still recorded locally (so nothing is lost if they later
 *     configure an endpoint)
 *
 * Operation shape (stored in the `sync_queue` object store):
 *   { operationId, siteId, actorId, lamport, entityType, entityId, kind,
 *     payload, timestamp, status, retryCount, nextRetryAt, lastError }
 *
 * Conflict resolution is deterministic: independent field changes are ordered
 * by (lamport, actorId). Nothing is auto-merged across incompatible roots;
 * conflicting operations are surfaced for the user to compare.
 */
import { newId, canonicalSha256 } from './CanonicalSitePack.js';
import { asciiCompare } from './SiteIntegrityMirror.js';

export const SYNC_RETRY_BASE_MS = 2000;
export const SYNC_RETRY_CAP_MS = 5 * 60 * 1000;

export const OPERATION_KINDS = Object.freeze([
  'site.create',
  'site.rename',
  'site.delete',
  'page.create',
  'page.update',
  'page.delete',
  'block.create',
  'block.update',
  'block.move',
  'block.delete',
  'component.save',
  'component.delete',
  'collection.create',
  'collection.update',
  'collection.delete',
  'entry.create',
  'entry.update',
  'entry.delete',
  'asset.attach',
  'asset.detach',
]);

/**
 * Compute retry delay with exponential backoff and deterministic jitter
 * (jitter derived from the operation id so it is testable, never random).
 */
export function backoffDelayMs(retryCount, operationId = '') {
  const exp = Math.min(SYNC_RETRY_CAP_MS, SYNC_RETRY_BASE_MS * Math.pow(2, Math.max(0, retryCount)));
  const hash = canonicalSha256(String(operationId)).slice(0, 8);
  const fraction = parseInt(hash, 16) / 0xffffffff; // deterministic 0..1
  const jittered = Math.floor(exp * (0.5 + fraction * 0.5));
  return Math.min(SYNC_RETRY_CAP_MS, Math.max(0, jittered));
}

/**
 * Create an operation record with a Lamport timestamp.
 * @param {object} fields { siteId, actorId, lamport, entityType, entityId, kind, payload }
 */
export function createOperation(fields) {
  const now = fields.timestamp ?? Date.now();
  return {
    operationId: fields.operationId || newId('op'),
    siteId: fields.siteId,
    actorId: fields.actorId || 'local',
    lamport: Number.isInteger(fields.lamport) ? fields.lamport : 0,
    entityType: fields.entityType || 'site',
    entityId: fields.entityId || fields.siteId,
    kind: fields.kind,
    payload: fields.payload ?? null,
    timestamp: now,
    status: 'pending',
    retryCount: 0,
    nextRetryAt: 0,
    lastError: '',
  };
}

/** Deterministic order of operations: (lamport, actorId, operationId). */
export function compareOperations(a, b) {
  return (
    (a.lamport - b.lamport) ||
    asciiCompare(String(a.actorId), String(b.actorId)) ||
    asciiCompare(String(a.operationId), String(b.operationId))
  );
}

/**
 * Resolve independent field changes deterministically using (Lamport, actorId).
 * Input: two or more operations touching the same field path.
 * Returns the winning operation (last in deterministic order) and the losers.
 */
export function resolveFieldConflict(operations) {
  const sorted = operations.slice().sort(compareOperations);
  return { winner: sorted[sorted.length - 1], losers: sorted.slice(0, -1) };
}

/**
 * Detect conflicts among a set of operations: two operations conflict when
 * they touch the same (entityType, entityId, field) with different payload
 * values and neither is a descendant of the other (independent concurrent
 * edits from different actors).
 */
export function detectConflicts(operations) {
  const byTarget = new Map();
  for (const op of operations) {
    const field = op.payload && typeof op.payload === 'object' ? (op.payload.field || op.payload.path || '*') : '*';
    const key = `${op.entityType}:${op.entityId}:${field}`;
    if (!byTarget.has(key)) byTarget.set(key, []);
    byTarget.get(key).push(op);
  }
  const conflicts = [];
  for (const [key, ops] of byTarget.entries()) {
    if (ops.length < 2) continue;
    const values = new Set(ops.map((o) => canonicalSha256(o.payload ?? null)));
    if (values.size < 2) continue;
    const actors = new Set(ops.map((o) => o.actorId));
    if (actors.size < 2) continue; // same-actor edits are sequential, not conflicts
    const resolved = resolveFieldConflict(ops);
    conflicts.push({
      key,
      operations: ops.slice().sort(compareOperations),
      winner: resolved.winner,
      losers: resolved.losers,
      resolution: `Resolved by (Lamport counter, actorId): ${resolved.winner.actorId}@${resolved.winner.lamport} wins.`,
    });
  }
  return conflicts.sort((a, b) => asciiCompare(a.key, b.key));
}

/* ------------------------------------------------------------------ */
/* Queue manager                                                       */
/* ------------------------------------------------------------------ */

export class SyncQueue {
  /**
   * @param {object} vault Vault instance
   * @param {object} [opts] { endpoint: string, actorId: string }
   */
  constructor(vault, opts = {}) {
    this.vault = vault;
    this.actorId = opts.actorId || 'local';
    this.endpoint = normalizeEndpoint(opts.endpoint || '');
    this.lamport = 0;
    this.timers = new Map();
    this.onChange = typeof opts.onChange === 'function' ? opts.onChange : () => {};
  }

  get mode() {
    return this.endpoint ? 'ENDPOINT CONFIGURED' : 'LOCAL ONLY';
  }

  /** Load the highest Lamport counter from the stored queue (monotonic restart). */
  async hydrate() {
    try {
      const ops = await this.vault.list('sync_queue');
      let max = 0;
      for (const op of ops) if (Number.isInteger(op.lamport) && op.lamport > max) max = op.lamport;
      this.lamport = Math.max(this.lamport, max);
    } catch {
      /* an unreadable queue must never block editing */
    }
  }

  /**
   * Record an operation locally. This never performs network I/O.
   * @returns {Promise<object>} the stored operation
   */
  async record(fields) {
    this.lamport += 1;
    const op = createOperation({ ...fields, actorId: fields.actorId || this.actorId, lamport: this.lamport });
    try {
      await this.vault.putOperation(op);
    } catch {
      /* quota or transient vault errors must not break editing */
    }
    this.onChange();
    if (this.endpoint) this.scheduleRetry(op);
    return op;
  }

  /**
   * Explicit user action only: configure the sync endpoint. The caller must
   * have shown the disclosure (what project data would be sent) and obtained
   * consent before calling this.
   */
  configureEndpoint(endpoint, { consented = false } = {}) {
    const normalized = normalizeEndpoint(endpoint);
    if (normalized && !consented) {
      return { ok: false, error: 'Consent required: disclose what project data would be sent before configuring an endpoint.' };
    }
    this.endpoint = normalized;
    this.onChange();
    return { ok: true, endpoint: this.endpoint };
  }

  /**
   * Attempt to send one operation. Only ever called when an endpoint is
   * configured — otherwise returns {skipped:true, reason:'LOCAL ONLY'} without
   * touching the network.
   */
  async attemptSend(operationId) {
    if (!this.endpoint) return { skipped: true, reason: 'LOCAL ONLY' };
    const op = await this.vault.get('sync_queue', operationId).catch(() => null);
    if (!op) return { skipped: true, reason: 'operation missing' };
    try {
      const res = await fetch(this.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation: op, sentAt: Date.now() }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const acked = { ...op, status: 'acknowledged', lastError: '', nextRetryAt: 0 };
      // Preserve deletion tombstones in storage but mark acknowledged.
      await this.vault.putOperation(acked);
      this.clearTimer(operationId);
      this.onChange();
      return { ok: true };
    } catch (err) {
      const retryCount = (op.retryCount || 0) + 1;
      const delay = backoffDelayMs(retryCount, operationId);
      const failed = {
        ...op,
        status: 'retry-wait',
        retryCount,
        nextRetryAt: Date.now() + delay,
        lastError: err && err.message ? err.message : 'network error',
      };
      await this.vault.putOperation(failed).catch(() => {});
      this.scheduleRetry(failed);
      this.onChange();
      return { ok: false, error: failed.lastError, retryInMs: delay };
    }
  }

  scheduleRetry(op) {
    if (!this.endpoint) return;
    if (this.timers.has(op.operationId)) return;
    const delay = Math.max(0, (op.nextRetryAt || 0) - Date.now());
    const timer = setTimeout(() => {
      this.timers.delete(op.operationId);
      this.attemptSend(op.operationId);
    }, Math.min(delay, SYNC_RETRY_CAP_MS));
    if (timer && typeof timer.unref === 'function') timer.unref();
    this.timers.set(op.operationId, timer);
  }

  clearTimer(operationId) {
    const timer = this.timers.get(operationId);
    if (timer) clearTimeout(timer);
    this.timers.delete(operationId);
  }

  stop() {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  /** Diagnostics summary for the Admin Inspector. */
  async summary() {
    const ops = await this.vault.list('sync_queue').catch(() => []);
    const pending = ops.filter((o) => o.status === 'pending').length;
    const retry = ops.filter((o) => o.status === 'retry-wait').length;
    const acknowledged = ops.filter((o) => o.status === 'acknowledged').length;
    const tombstones = ops.filter((o) => o.kind && o.kind.endsWith('.delete')).length;
    const conflicts = detectConflicts(ops);
    return {
      mode: this.mode,
      endpoint: this.endpoint,
      total: ops.length,
      pending,
      retry,
      acknowledged,
      tombstones,
      conflicts,
      lamport: this.lamport,
      actorId: this.actorId,
      retryPolicy: `exponential backoff, base ${SYNC_RETRY_BASE_MS} ms, cap ${SYNC_RETRY_CAP_MS} ms, deterministic jitter`,
    };
  }

  /** Clear acknowledged operations (tombstones are kept until acknowledged then may be purged). */
  async purgeAcknowledged() {
    const ops = await this.vault.list('sync_queue');
    let removed = 0;
    for (const op of ops) {
      if (op.status === 'acknowledged') {
        await this.vault.deleteOperation(op.operationId);
        removed += 1;
      }
    }
    this.onChange();
    return removed;
  }
}

export function normalizeEndpoint(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (!/^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/[A-Za-z0-9._~\-/%]*)?$/.test(trimmed)) return '';
  return trimmed;
}

/* ------------------------------------------------------------------ */
/* Isolated simulator (no network requests, ever)                      */
/* ------------------------------------------------------------------ */

/**
 * Run a deterministic local sync simulation against isolated fixture data.
 * It NEVER performs network I/O: fictional peers are generated in memory to
 * demonstrate deterministic conflict resolution.
 *
 * @returns {{mode: 'SIMULATOR ACTIVE — NO NETWORK REQUESTS', operations: Array, conflicts: Array, resolved: Array}}
 */
export function runLocalSyncSimulation(options = {}) {
  const siteId = options.siteId || 'site_simulator_fixture';
  // Isolated fixtures — never read from or written to the user's real vault.
  const ops = [
    createOperation({ operationId: 'op_sim_001', siteId, actorId: 'device-a', lamport: 1, entityType: 'page', entityId: 'page_home', kind: 'page.update', payload: { field: 'title', value: 'Home', timestamp: 1000 }, timestamp: 1000 }),
    createOperation({ operationId: 'op_sim_002', siteId, actorId: 'device-b', lamport: 2, entityType: 'page', entityId: 'page_home', kind: 'page.update', payload: { field: 'title', value: 'Start Here', timestamp: 2000 }, timestamp: 2000 }),
    createOperation({ operationId: 'op_sim_003', siteId, actorId: 'device-a', lamport: 2, entityType: 'page', entityId: 'page_home', kind: 'page.update', payload: { field: 'title', value: 'Welcome', timestamp: 2500 }, timestamp: 2500 }),
    createOperation({ operationId: 'op_sim_004', siteId, actorId: 'device-b', lamport: 1, entityType: 'block', entityId: 'blk_demo_home_title', kind: 'block.update', payload: { field: 'text', value: 'Notes from the field', timestamp: 900 }, timestamp: 900 }),
    createOperation({ operationId: 'op_sim_005', siteId, actorId: 'device-c', lamport: 1, entityType: 'page', entityId: 'page_about', kind: 'page.delete', payload: { tombstone: true, timestamp: 1200 }, timestamp: 1200 }),
  ];
  const conflicts = detectConflicts(ops.filter((o) => !(o.payload && o.payload.tombstone)));
  const resolved = conflicts.map((c) => ({
    key: c.key,
    winner: { operationId: c.winner.operationId, actorId: c.winner.actorId, lamport: c.winner.lamport, value: c.winner.payload?.value },
    losers: c.losers.map((l) => ({ operationId: l.operationId, actorId: l.actorId, lamport: l.lamport, value: l.payload?.value })),
    rule: c.resolution,
  }));
  return {
    mode: 'SIMULATOR ACTIVE — NO NETWORK REQUESTS',
    networkRequests: 0,
    siteId,
    operations: ops.map((o) => ({ operationId: o.operationId, actorId: o.actorId, lamport: o.lamport, entityType: o.entityType, entityId: o.entityId, kind: o.kind })),
    conflicts: conflicts.map((c) => ({ key: c.key, resolution: c.resolution })),
    resolved,
    tombstones: ops.filter((o) => o.kind.endsWith('.delete')).map((o) => o.operationId),
  };
}

/** Human-readable explanation of what a configured endpoint would receive. */
export const SYNC_ENDPOINT_DISCLOSURE =
  'If you configure a sync endpoint, SITE-FORGE would send your project operations (site and page titles, block content and props, CMS field values, component definitions, asset metadata, and timestamps) as JSON to that URL. Image bytes, project packs, and exports are never sent automatically. Nothing is sent until you enter an endpoint here and confirm — without one, SITE-FORGE stays LOCAL ONLY and makes no network requests.';
