import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vault, VaultError, DB_NAME, DB_VERSION, STORE_NAMES, VAULT_STORE_DOCS } from './VaultStorage.js';

test('vault always exposes exactly the five canonical stores', () => {
  assert.equal(DB_NAME, 'site_forge_db');
  assert.equal(DB_VERSION, 1);
  assert.deepEqual([...STORE_NAMES], ['projects', 'site_entities', 'assets', 'revisions', 'sync_queue']);
  assert.equal(Object.keys(VAULT_STORE_DOCS).length, 5);
  for (const name of STORE_NAMES) assert.equal(typeof VAULT_STORE_DOCS[name].contents, 'string');
});

test('memory-backed vault opens in Node and reports its backend truthfully', async () => {
  const vault = await Vault.open({ forceMemory: true });
  assert.equal(vault.meta.backend, 'memory');
  assert.ok(vault.meta.note.length > 0);
  assert.deepEqual(await vault.inspectStores(), [...STORE_NAMES]);
});

test('unknown store names are rejected with the canonical message', async () => {
  const vault = await Vault.open({ forceMemory: true });
  await assert.rejects(() => vault.put('not_a_store', { id: 'x' }), (err) => {
    assert.ok(err instanceof VaultError);
    assert.equal(err.code, 'UNKNOWN_STORE');
    return true;
  });
  await assert.rejects(() => vault.list('nope'), /exactly five stores/);
});

test('project save/load round-trips pages, components and collections in order', async () => {
  const vault = await Vault.open({ forceMemory: true });
  const site = makeProject();
  const saved = await vault.saveProject(site);
  assert.equal(saved.counts.pages, 2);
  assert.equal(saved.counts.components, 1);
  assert.equal(saved.counts.collections, 1);

  const loaded = await vault.loadProject(site.id);
  assert.equal(loaded.id, site.id);
  assert.equal(loaded.title, site.title);
  assert.deepEqual(loaded.pages.map((p) => p.id), ['page_home', 'page_about']);
  assert.equal(loaded.pages[0].tree[0].props.text, 'Hello');
  assert.deepEqual(loaded.components.map((c) => c.id), ['comp_nav']);
  assert.deepEqual(loaded.collections.map((c) => c.id), ['coll_notes']);
  assert.equal(loaded.collections[0].entries.length, 1);
  assert.deepEqual(loaded.assets.map((a) => a.id), ['asset_1']);

  // Saving again replaces the entity rows rather than duplicating them.
  site.title = 'Renamed';
  await vault.saveProject(site);
  const entities = await vault.list('site_entities');
  assert.equal(entities.filter((e) => e.siteId === site.id).length, 4);
  const reloaded = await vault.loadProject(site.id);
  assert.equal(reloaded.title, 'Renamed');
});

test('saving an updated page tree replaces the old tree (no stale entity rows)', async () => {
  const vault = await Vault.open({ forceMemory: true });
  const site = makeProject();
  await vault.saveProject(site);
  site.pages[0].tree = [{ id: 'blk_new', type: 'heading', props: { text: 'Replaced' }, styles: {}, children: [] }];
  await vault.saveProject(site);
  const loaded = await vault.loadProject(site.id);
  assert.equal(loaded.pages[0].tree.length, 1);
  assert.equal(loaded.pages[0].tree[0].id, 'blk_new');
});

test('listing projects orders by updatedAt and deleting requires explicit confirmation', async () => {
  const vault = await Vault.open({ forceMemory: true });
  const a = makeProject({ id: 'site_a', updatedAt: 1000 });
  const b = makeProject({ id: 'site_b', updatedAt: 2000 });
  await vault.saveProject(a);
  await vault.saveProject(b);
  const list = await vault.listProjects();
  assert.deepEqual(list.map((p) => p.id), ['site_b', 'site_a']);

  await assert.rejects(() => vault.deleteProject('site_a'), (err) => {
    assert.equal(err.code, 'CONFIRMATION_REQUIRED');
    return true;
  });
  // Unconfirmed delete must not have removed anything.
  assert.ok(await vault.loadProject('site_a'));

  const result = await vault.deleteProject('site_b', { confirmed: true });
  assert.equal(result.deletedEntities, 4);
  assert.equal(await vault.loadProject('site_b'), null);
  assert.ok(await vault.loadProject('site_a'));
});

test('deleting a project removes its revisions and queued operations, not other sites’ records', async () => {
  const vault = await Vault.open({ forceMemory: true });
  await vault.saveProject(makeProject({ id: 'site_a' }));
  await vault.saveProject(makeProject({ id: 'site_b' }));
  await vault.putRevision({ revisionId: 'rev_a1', siteId: 'site_a', name: 'A1', createdAt: 1, snapshot: {} });
  await vault.putRevision({ revisionId: 'rev_b1', siteId: 'site_b', name: 'B1', createdAt: 2, snapshot: {} });
  await vault.putOperation({ operationId: 'op_a', siteId: 'site_a', lamport: 1, actorId: 'x' });
  await vault.putOperation({ operationId: 'op_b', siteId: 'site_b', lamport: 2, actorId: 'x' });
  const res = await vault.deleteProject('site_a', { confirmed: true });
  assert.equal(res.deletedRevisions, 1);
  assert.equal(res.deletedOperations, 1);
  assert.deepEqual((await vault.listRevisions('site_b')).map((r) => r.revisionId), ['rev_b1']);
  assert.deepEqual((await vault.listOperations('site_b')).map((o) => o.operationId), ['op_b']);
});

test('asset records store and retrieve bytes, and list newest first', async () => {
  const vault = await Vault.open({ forceMemory: true });
  const bytes = new Uint8Array([1, 2, 3, 4]);
  await vault.putAsset({ assetId: 'asset_old', siteId: 'site_a', filename: 'old.png', mime: 'image/png', bytes: 4, sha256: 'a'.repeat(64), blob: new Blob([bytes]), createdAt: 10 });
  await vault.putAsset({ assetId: 'asset_new', siteId: 'site_a', filename: 'new.png', mime: 'image/png', bytes: 4, sha256: 'b'.repeat(64), blob: new Blob([bytes]), createdAt: 20 });
  const got = await vault.getAsset('asset_new');
  assert.equal(got.filename, 'new.png');
  assert.ok(got.blob instanceof Blob);
  assert.equal(got.blob.size, 4);
  assert.deepEqual((await vault.listAssets()).map((a) => a.assetId), ['asset_new', 'asset_old']);

  await assert.rejects(() => vault.putAsset({ filename: 'no-id.png' }), /needs an assetId/);
  await vault.deleteAsset('asset_old');
  assert.equal(await vault.getAsset('asset_old'), null);
});

test('revisions are scoped per site and sorted newest first', async () => {
  const vault = await Vault.open({ forceMemory: true });
  await vault.putRevision({ revisionId: 'r1', siteId: 's1', name: 'First', createdAt: 100 });
  await vault.putRevision({ revisionId: 'r2', siteId: 's1', name: 'Second', createdAt: 200 });
  await vault.putRevision({ revisionId: 'r3', siteId: 's2', name: 'Other', createdAt: 300 });
  const r1 = await vault.listRevisions('s1');
  assert.deepEqual(r1.map((r) => r.revisionId), ['r2', 'r1']);
  assert.equal((await vault.listRevisions()).length, 3);
  await vault.deleteRevision('r2');
  assert.deepEqual((await vault.listRevisions('s1')).map((r) => r.revisionId), ['r1']);
});

test('operations sort by lamport then actor; corrupt non-object records are dropped on read', async () => {
  const vault = await Vault.open({ forceMemory: true });
  await vault.putOperation({ operationId: 'o2', siteId: 's', lamport: 2, actorId: 'a' });
  await vault.putOperation({ operationId: 'o1', siteId: 's', lamport: 1, actorId: 'b' });
  await vault.putOperation({ operationId: 'o3', siteId: 's', lamport: 1, actorId: 'a' });
  const ops = await vault.listOperations('s');
  assert.deepEqual(ops.map((o) => o.operationId), ['o3', 'o1', 'o2']);

  // A stray primitive record must be filtered, not crash the reader.
  await vault.backend.put('projects', 42);
  const projects = await vault.list('projects');
  assert.ok(Array.isArray(projects));
  assert.ok(!projects.includes(42));
});

test('storage estimate degrades honestly outside the browser', async () => {
  const vault = await Vault.open({ forceMemory: true });
  const est = await vault.storageEstimate();
  assert.equal(typeof est.supported, 'boolean');
  assert.ok('usage' in est && 'quota' in est);
});

test('counts and clearStore operate per store without touching others', async () => {
  const vault = await Vault.open({ forceMemory: true });
  await vault.saveProject(makeProject({ id: 'site_a' }));
  await vault.putRevision({ revisionId: 'r1', siteId: 'site_a', createdAt: 1 });
  const c1 = await vault.counts();
  assert.equal(c1.projects, 1);
  assert.equal(c1.revisions, 1);
  assert.equal(c1.site_entities, 4);
  await vault.clearStore('revisions');
  const c2 = await vault.counts();
  assert.equal(c2.revisions, 0);
  assert.equal(c2.projects, 1);
  assert.equal(c2.site_entities, 4);
});

function makeProject(overrides = {}) {
  return {
    schemaVersion: 1,
    id: 'site_roundtrip',
    title: 'Roundtrip',
    homePageId: 'page_home',
    createdAt: 1,
    updatedAt: 2,
    revision: 3,
    locale: 'en',
    baseUrl: '',
    tokens: { colors: {}, fonts: {}, spacingPx: {}, maxContentWidthPx: 1120 },
    pages: [
      {
        id: 'page_home',
        siteId: 'site_roundtrip',
        kind: 'static',
        title: 'Home',
        slug: '',
        parentPageId: null,
        status: 'published',
        seo: { title: '', description: '', socialImageAssetId: null },
        tree: [{ id: 'blk_hello', type: 'heading', props: { text: 'Hello', level: 1 }, styles: {}, children: [] }],
      },
      {
        id: 'page_about',
        siteId: 'site_roundtrip',
        kind: 'static',
        title: 'About',
        slug: 'about',
        parentPageId: 'page_home',
        status: 'draft',
        seo: { title: '', description: '', socialImageAssetId: null },
        tree: [],
      },
    ],
    components: [
      { id: 'comp_nav', siteId: 'site_roundtrip', name: 'Nav', props: [{ id: 'brand', type: 'text', default: 'Site' }], tree: [] },
    ],
    collections: [
      { id: 'coll_notes', siteId: 'site_roundtrip', name: 'Notes', slug: 'notes', fields: [{ id: 'title', label: 'Title', type: 'text', required: true }], entries: [{ id: 'entry_1', slug: 'one', published: true, values: { title: 'One' } }] },
    ],
    assets: [
      { id: 'asset_1', filename: 'asset_1.png', mime: 'image/png', bytes: 4, sha256: 'c'.repeat(64), width: 2, height: 2 },
    ],
    ...overrides,
  };
}
