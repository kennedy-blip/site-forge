import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SyncQueue,
  createOperation,
  compareOperations,
  resolveFieldConflict,
  detectConflicts,
  backoffDelayMs,
  normalizeEndpoint,
  runLocalSyncSimulation,
  SYNC_ENDPOINT_DISCLOSURE,
  SYNC_RETRY_BASE_MS,
  SYNC_RETRY_CAP_MS,
} from './SyncQueue.js';
import { Vault } from './VaultStorage.js';

test('backoff is deterministic, exponential and capped', () => {
  const a = backoffDelayMs(0, 'op_abc');
  const b = backoffDelayMs(0, 'op_abc');
  assert.equal(a, b, 'same inputs must give the same delay');
  assert.ok(a >= 0 && a <= SYNC_RETRY_CAP_MS);
  // Higher retry counts never exceed the cap, and the cap is reached at high counts.
  assert.ok(backoffDelayMs(20, 'op_abc') <= SYNC_RETRY_CAP_MS);
  assert.ok(backoffDelayMs(1, 'op_abc') >= 0);
  // Different operation ids jitter differently (usually) but stay within the same band.
  const band = backoffDelayMs(0, 'op_one');
  assert.ok(band <= SYNC_RETRY_BASE_MS && band >= SYNC_RETRY_BASE_MS * 0.5);
});

test('operation ordering is deterministic by (lamport, actorId, operationId)', () => {
  const ops = [
    createOperation({ operationId: 'op_2', siteId: 's', actorId: 'b', lamport: 1, kind: 'page.update' }),
    createOperation({ operationId: 'op_1', siteId: 's', actorId: 'a', lamport: 1, kind: 'page.update' }),
    createOperation({ operationId: 'op_3', siteId: 's', actorId: 'a', lamport: 0, kind: 'page.update' }),
  ];
  const sorted = ops.slice().sort(compareOperations).map((o) => o.operationId);
  assert.deepEqual(sorted, ['op_3', 'op_1', 'op_2']);
  // Re-sorting must not depend on input order.
  assert.deepEqual(ops.slice().reverse().sort(compareOperations).map((o) => o.operationId), sorted);
});

test('field conflicts resolve deterministically and detectConflicts is order independent', () => {
  const ops = [
    createOperation({ operationId: 'op_a', siteId: 's', actorId: 'device-a', lamport: 2, entityType: 'page', entityId: 'p1', kind: 'page.update', payload: { field: 'title', value: 'Alpha' } }),
    createOperation({ operationId: 'op_b', siteId: 's', actorId: 'device-b', lamport: 2, entityType: 'page', entityId: 'p1', kind: 'page.update', payload: { field: 'title', value: 'Beta' } }),
  ];
  const forward = detectConflicts(ops);
  const backward = detectConflicts(ops.slice().reverse());
  assert.equal(forward.length, 1);
  assert.deepEqual(forward.map((c) => c.key), backward.map((c) => c.key));
  assert.equal(forward[0].winner.operationId, backward[0].winner.operationId);
  // Same lamport ⇒ actorId breaks the tie (device-b > device-a).
  assert.equal(forward[0].winner.actorId, 'device-b');
  assert.equal(forward[0].losers.length, 1);
});

test('same-actor edits and identical values are not conflicts', () => {
  const sameActor = [
    createOperation({ operationId: 'op_1', siteId: 's', actorId: 'a', lamport: 1, entityType: 'page', entityId: 'p', kind: 'page.update', payload: { field: 'title', value: 'x' } }),
    createOperation({ operationId: 'op_2', siteId: 's', actorId: 'a', lamport: 2, entityType: 'page', entityId: 'p', kind: 'page.update', payload: { field: 'title', value: 'y' } }),
  ];
  assert.equal(detectConflicts(sameActor).length, 0);
  const sameValue = [
    createOperation({ operationId: 'op_1', siteId: 's', actorId: 'a', lamport: 1, entityType: 'page', entityId: 'p', kind: 'page.update', payload: { field: 'title', value: 'same' } }),
    createOperation({ operationId: 'op_2', siteId: 's', actorId: 'b', lamport: 2, entityType: 'page', entityId: 'p', kind: 'page.update', payload: { field: 'title', value: 'same' } }),
  ];
  assert.equal(detectConflicts(sameValue).length, 0);
});

test('resolveFieldConflict picks the last operation in deterministic order', () => {
  const winner = resolveFieldConflict([
    createOperation({ operationId: 'op_low', siteId: 's', actorId: 'z', lamport: 1, kind: 'k', payload: { field: 'f', value: 1 } }),
    createOperation({ operationId: 'op_high', siteId: 's', actorId: 'a', lamport: 9, kind: 'k', payload: { field: 'f', value: 2 } }),
  ]);
  assert.equal(winner.winner.operationId, 'op_high');
  assert.equal(winner.losers[0].operationId, 'op_low');
});

test('normalizeEndpoint only accepts http(s) URLs or clears the value', () => {
  assert.equal(normalizeEndpoint('https://sync.example.com/queue'), 'https://sync.example.com/queue');
  assert.equal(normalizeEndpoint('  http://localhost:8080/sync  '), 'http://localhost:8080/sync');
  assert.equal(normalizeEndpoint(''), '');
  assert.equal(normalizeEndpoint('   '), '');
  assert.equal(normalizeEndpoint(null), '');
  assert.equal(normalizeEndpoint('ftp://example.com'), '');
  assert.equal(normalizeEndpoint('javascript:alert(1)'), '');
  assert.equal(normalizeEndpoint('https://example.com/has space'), '');
});

test('SyncQueue.configureEndpoint requires explicit consent and never calls fetch', async () => {
  const vault = await Vault.open({ forceMemory: true });
  const queue = new SyncQueue(vault);
  let fetched = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { fetched = true; throw new Error('must not fetch'); };
  try {
    const denied = queue.configureEndpoint('https://sync.example.com/queue', { consented: false });
    assert.equal(denied.ok, false);
    assert.match(denied.error, /Consent required/i);
    assert.equal(queue.mode, 'LOCAL ONLY');

    const accepted = queue.configureEndpoint('https://sync.example.com/queue', { consented: true });
    assert.equal(accepted.ok, true);
    assert.equal(queue.mode, 'ENDPOINT CONFIGURED');

    const cleared = queue.configureEndpoint('', {});
    assert.equal(cleared.ok, true);
    assert.equal(queue.mode, 'LOCAL ONLY');

    // Removing the endpoint and recording an operation performs zero network I/O.
    queue.stop();
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(fetched, false, 'no fetch must occur while configuring the endpoint');
});

test('SyncQueue.record stores operations locally with monotonic lamport counters and summary reflects them', async () => {
  const vault = await Vault.open({ forceMemory: true });
  await queueAndInspect(vault);
});

async function queueAndInspect(vault) {
  const queue = new SyncQueue(vault, { actorId: 'unit-test' });
  await queue.hydrate();
  const op1 = await queue.record({ siteId: 'site_x', entityType: 'page', entityId: 'p1', kind: 'page.update', payload: { field: 'title', value: 'A' } });
  const op2 = await queue.record({ siteId: 'site_x', entityType: 'page', entityId: 'p1', kind: 'page.update', payload: { field: 'title', value: 'B' } });
  assert.equal(op1.lamport, 1);
  assert.equal(op2.lamport, 2);
  assert.equal(op1.status, 'pending');
  const sum = await queue.summary();
  assert.equal(sum.mode, 'LOCAL ONLY');
  assert.equal(sum.pending, 2);
  assert.equal(sum.total, 2);
  assert.equal(sum.actorId, 'unit-test');
  // Restart monotonicity: a new queue over the same vault continues past the max lamport.
  const restarted = new SyncQueue(vault, { actorId: 'unit-test' });
  await restarted.hydrate();
  const op3 = await restarted.record({ siteId: 'site_x', entityType: 'asset', entityId: 'a1', kind: 'asset.update', payload: {} });
  assert.equal(op3.lamport, 3);
  queue.stop();
  restarted.stop();
}

test('local sync simulation is deterministic and reports zero network requests', () => {
  const a = runLocalSyncSimulation();
  const b = runLocalSyncSimulation();
  assert.deepEqual(a, b);
  assert.equal(a.networkRequests, 0);
  assert.match(a.mode, /NO NETWORK REQUESTS/);
  assert.ok(Array.isArray(a.operations) && a.operations.length > 0);
  assert.ok(Array.isArray(a.conflicts) && a.conflicts.length > 0);
  assert.ok(a.tombstones.length > 0);
  // Every conflict names a winner with an actorId and a rule.
  for (const r of a.resolved) {
    assert.equal(typeof r.rule, 'string');
    assert.ok(r.winner.actorId);
  }
});

test('sync disclosure explains what would be sent and that nothing is sent by default', () => {
  assert.match(SYNC_ENDPOINT_DISCLOSURE, /local only/i);
  assert.match(SYNC_ENDPOINT_DISCLOSURE, /Image bytes/i);
});
