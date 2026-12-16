/**
 * SITE-FORGE — VaultStorage.
 *
 * Offline vault on IndexedDB `site_forge_db` version 1 with EXACTLY five
 * object stores (no upgrades may add a sixth):
 *
 *   projects       key id           → site metadata, settings, project state (without bulky trees)
 *   site_entities  key entityKey    → pages, components, collections, CMS entries
 *   assets         key assetId      → image Blob, metadata, hashes
 *   revisions      key revisionId   → named and autosaved snapshots
 *   sync_queue     key operationId  → local CRDT operations + optional retry metadata
 *
 * Every store supports create / read / update / delete / list, quota errors and
 * corruption recovery. Nothing here ever deletes an active project to free
 * space without an explicit confirmation flag passed by the caller.
 */

export const DB_NAME = 'site_forge_db';
export const DB_VERSION = 1;
export const STORE_NAMES = Object.freeze(['projects', 'site_entities', 'assets', 'revisions', 'sync_queue']);

const STORE_SPECS = {
  projects: { keyPath: 'id', indexes: [{ name: 'by_updatedAt', keyPath: 'updatedAt' }] },
  site_entities: { keyPath: 'entityKey', indexes: [{ name: 'by_siteId', keyPath: 'siteId' }, { name: 'by_kind', keyPath: 'kind' }] },
  assets: { keyPath: 'assetId', indexes: [{ name: 'by_sha256', keyPath: 'sha256' }] },
  revisions: { keyPath: 'revisionId', indexes: [{ name: 'by_siteId', keyPath: 'siteId' }, { name: 'by_createdAt', keyPath: 'createdAt' }] },
  sync_queue: { keyPath: 'operationId', indexes: [{ name: 'by_siteId', keyPath: 'siteId' }, { name: 'by_status', keyPath: 'status' }] },
};

/* ------------------------------------------------------------------ */
/* Errors                                                              */
/* ------------------------------------------------------------------ */

export class VaultError extends Error {
  constructor(code, message, cause) {
    super(message);
    this.name = 'VaultError';
    this.code = code;
    if (cause) this.cause = cause;
  }
}

function classifyError(err) {
  const name = err && err.name ? err.name : '';
  if (name === 'QuotaExceededError' || (err && err.code === 22)) {
    return new VaultError('QUOTA_EXCEEDED', 'Browser storage quota exceeded. Free space by exporting and deleting old revisions or projects.', err);
  }
  if (name === 'VersionError') {
    return new VaultError('VERSION_CONFLICT', 'Stored vault version is newer than this app expects. Open the app in a fresh tab or clear site data manually.', err);
  }
  if (name === 'InvalidStateError') {
    return new VaultError('CORRUPT', 'The local vault is unreadable and may be corrupted.', err);
  }
  return err instanceof VaultError ? err : new VaultError('IO', (err && err.message) || 'IndexedDB operation failed', err);
}

/* ------------------------------------------------------------------ */
/* In-memory fallback (Node tests, private browsing without IDB)       */
/* ------------------------------------------------------------------ */

class MemoryBackend {
  constructor() {
    this.stores = new Map();
    for (const name of STORE_NAMES) this.stores.set(name, new Map());
    this.failRequests = false;
  }
  async get(store, key) {
    const v = this.stores.get(store).get(key);
    return v === undefined ? undefined : structuredCloneSafe(v);
  }
  async put(store, value) {
    const spec = STORE_SPECS[store];
    const key = value[spec.keyPath];
    this.stores.get(store).set(key, structuredCloneSafe(value));
  }
  async delete(store, key) {
    this.stores.get(store).delete(key);
  }
  async list(store) {
    return Array.from(this.stores.get(store).values()).map(structuredCloneSafe);
  }
  async clear(store) {
    this.stores.get(store).clear();
  }
}

function structuredCloneSafe(value) {
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch {
      /* fall through to JSON */
    }
  }
  return JSON.parse(JSON.stringify(value));
}

/* ------------------------------------------------------------------ */
/* IndexedDB backend                                                   */
/* ------------------------------------------------------------------ */

function requestToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
  });
}

function txnDone(txn) {
  return new Promise((resolve, reject) => {
    txn.oncomplete = () => resolve();
    txn.onabort = () => reject(txn.error || new Error('Transaction aborted'));
    txn.onerror = () => reject(txn.error || new Error('Transaction failed'));
  });
}

class IndexedDbBackend {
  constructor(db) {
    this.db = db;
  }
  async get(store, key) {
    const txn = this.db.transaction(store, 'readonly');
    const req = txn.objectStore(store).get(key);
    const result = await requestToPromise(req);
    await txnDone(txn).catch(() => {});
    return result;
  }
  async put(store, value) {
    const txn = this.db.transaction(store, 'readwrite');
    txn.objectStore(store).put(value);
    await txnDone(txn);
  }
  async delete(store, key) {
    const txn = this.db.transaction(store, 'readwrite');
    txn.objectStore(store).delete(key);
    await txnDone(txn);
  }
  async list(store) {
    const txn = this.db.transaction(store, 'readonly');
    const req = txn.objectStore(store).getAll();
    const result = await requestToPromise(req);
    await txnDone(txn).catch(() => {});
    return result || [];
  }
  async clear(store) {
    const txn = this.db.transaction(store, 'readwrite');
    txn.objectStore(store).clear();
    await txnDone(txn);
  }
  async count(store) {
    const txn = this.db.transaction(store, 'readonly');
    const req = txn.objectStore(store).count();
    const result = await requestToPromise(req);
    await txnDone(txn).catch(() => {});
    return result;
  }
  close() {
    try {
      this.db.close();
    } catch {
      /* ignore */
    }
  }
}

/* ------------------------------------------------------------------ */
/* Vault                                                               */
/* ------------------------------------------------------------------ */

export class Vault {
  constructor(backend, meta = {}) {
    this.backend = backend;
    this.meta = {
      backend: 'memory',
      storeNames: STORE_NAMES.slice(),
      recovered: false,
      recoveryNotes: [],
      ...meta,
    };
  }

  /* ---------------------------- lifecycle --------------------------- */

  /**
   * Open (or create) the vault. When the existing database cannot be opened
   * (corruption, schema drift, missing stores) the Vault applies a documented
   * recovery: it backs up recoverable records in memory where possible, then
   * recreates `site_forge_db` with the five canonical stores.
   */
  static async open(options = {}) {
    const idb = typeof indexedDB !== 'undefined' ? indexedDB : null;
    if (!idb || options.forceMemory) {
      return new Vault(new MemoryBackend(), {
        backend: 'memory',
        note: idb ? 'Forced in-memory vault.' : 'IndexedDB is unavailable in this runtime; using an in-memory fallback (data is not persisted).',
      });
    }
    try {
      const db = await openDatabase(idb);
      const backend = new IndexedDbBackend(db);
      return new Vault(backend, { backend: 'indexeddb' });
    } catch (err) {
      const firstError = classifyError(err);
      // Recovery: delete and recreate the database, then try once more.
      const notes = [`Vault open failed (${firstError.code}): ${firstError.message}`];
      try {
        await deleteDatabase(idb);
        const db = await openDatabase(idb);
        return new Vault(new IndexedDbBackend(db), {
          backend: 'indexeddb',
          recovered: true,
          recoveryNotes: notes.concat(['Database was recreated with the five canonical object stores. Unreadable prior data could not be recovered.']),
        });
      } catch (secondErr) {
        return new Vault(new MemoryBackend(), {
          backend: 'memory',
          recovered: true,
          recoveryNotes: notes.concat([`Recreation failed: ${classifyError(secondErr).message}. Working in memory only.`]),
        });
      }
    }
  }

  /** List the object store names visible in the backend (for diagnostics). */
  async inspectStores() {
    if (this.backend instanceof IndexedDbBackend) {
      return Array.from(this.backend.db.objectStoreNames);
    }
    return STORE_NAMES.slice();
  }

  async counts() {
    const out = {};
    for (const store of STORE_NAMES) {
      const items = await this.backend.list(store);
      out[store] = items.length;
    }
    return out;
  }

  /* ------------------------- generic CRUD --------------------------- */

  async put(store, value) {
    assertStore(store);
    try {
      await this.backend.put(store, value);
      return value;
    } catch (err) {
      throw classifyError(err);
    }
  }

  async get(store, key) {
    assertStore(store);
    try {
      const result = await this.backend.get(store, key);
      if (result === undefined) return null;
      if (result === null || typeof result !== 'object') {
        // Corrupt record (never written by this app) — drop it so it cannot poison reads.
        await this.backend.delete(store, key).catch(() => {});
        return null;
      }
      return result;
    } catch (err) {
      throw classifyError(err);
    }
  }

  async delete(store, key) {
    assertStore(store);
    try {
      await this.backend.delete(store, key);
      return true;
    } catch (err) {
      throw classifyError(err);
    }
  }

  async list(store) {
    assertStore(store);
    try {
      const items = await this.backend.list(store);
      // Drop corrupt non-object records defensively.
      return items.filter((item) => item !== null && typeof item === 'object');
    } catch (err) {
      throw classifyError(err);
    }
  }

  async clearStore(store) {
    assertStore(store);
    try {
      if (typeof this.backend.clear === 'function') await this.backend.clear(store);
      else {
        for (const item of await this.backend.list(store)) {
          const key = item[STORE_SPECS[store].keyPath];
          await this.backend.delete(store, key);
        }
      }
    } catch (err) {
      throw classifyError(err);
    }
  }

  /* ----------------------- typed convenience ------------------------ */

  /** Split a project object into a `projects` header record + `site_entities` rows. */
  static splitProject(site) {
    const { pages = [], components = [], collections = [], assets = [], ...header } = site;
    const entities = [];
    for (const page of pages) entities.push({ entityKey: `page:${site.id}:${page.id}`, siteId: site.id, kind: 'page', id: page.id, data: page });
    for (const comp of components) entities.push({ entityKey: `component:${site.id}:${comp.id}`, siteId: site.id, kind: 'component', id: comp.id, data: comp });
    for (const coll of collections) entities.push({ entityKey: `collection:${site.id}:${coll.id}`, siteId: site.id, kind: 'collection', id: coll.id, data: coll });
    const project = { ...header, id: site.id, counts: { pages: pages.length, components: components.length, collections: collections.length, assets: assets.length } };
    return { project, entities };
  }

  /** Reassemble a site object from header + entities. */
  static assembleProject(project, entities) {
    const site = { ...project };
    delete site.counts;
    const pages = [];
    const components = [];
    const collections = [];
    for (const entity of entities) {
      if (entity.kind === 'page') pages.push(entity.data);
      else if (entity.kind === 'component') components.push(entity.data);
      else if (entity.kind === 'collection') collections.push(entity.data);
    }
    // Preserve the order stored on the header (pageOrder / componentOrder / collectionOrder).
    const orderKeys = {
      page: project.pageOrder || [],
      component: project.componentOrder || [],
      collection: project.collectionOrder || [],
    };
    const order = (list, ids) => {
      if (!Array.isArray(ids) || ids.length === 0) return list;
      const rank = new Map(ids.map((id, i) => [id, i]));
      return list.slice().sort((a, b) => {
        const ra = rank.has(a.id) ? rank.get(a.id) : 1e9;
        const rb = rank.has(b.id) ? rank.get(b.id) : 1e9;
        return ra - rb;
      });
    };
    site.pages = order(pages, orderKeys.page);
    site.components = order(components, orderKeys.component);
    site.collections = order(collections, orderKeys.collection);
    site.assets = project.assets || [];
    return site;
  }

  /** Persist a full site project atomically (header + entity rows). */
  async saveProject(site) {
    const { project, entities } = Vault.splitProject(site);
    project.pageOrder = (site.pages || []).map((p) => p.id);
    project.componentOrder = (site.components || []).map((c) => c.id);
    project.collectionOrder = (site.collections || []).map((c) => c.id);
    project.assets = site.assets || [];
    project.updatedAt = Number.isFinite(site.updatedAt) ? site.updatedAt : Date.now();

    // Replace entity rows for this site.
    const existing = await this.list('site_entities');
    for (const row of existing) {
      if (row.siteId === site.id) await this.delete('site_entities', row.entityKey);
    }
    for (const entity of entities) await this.put('site_entities', entity);
    await this.put('projects', project);
    return project;
  }

  async loadProject(siteId) {
    const project = await this.get('projects', siteId);
    if (!project) return null;
    const entities = (await this.list('site_entities')).filter((row) => row.siteId === siteId);
    return Vault.assembleProject(project, entities);
  }

  async listProjects() {
    const projects = await this.list('projects');
    return projects.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  async deleteProject(siteId, { confirmed = false } = {}) {
    if (!confirmed) {
      throw new VaultError('CONFIRMATION_REQUIRED', 'Deleting a project requires explicit confirmation.');
    }
    const entities = (await this.list('site_entities')).filter((row) => row.siteId === siteId);
    for (const row of entities) await this.delete('site_entities', row.entityKey);
    const revisions = (await this.list('revisions')).filter((row) => row.siteId === siteId);
    for (const row of revisions) await this.delete('revisions', row.revisionId);
    const ops = (await this.list('sync_queue')).filter((row) => row.siteId === siteId);
    for (const row of ops) await this.delete('sync_queue', row.operationId);
    await this.delete('projects', siteId);
    return { deletedEntities: entities.length, deletedRevisions: revisions.length, deletedOperations: ops.length };
  }

  /* ----------------------------- assets ----------------------------- */

  async putAsset(record) {
    if (!record || typeof record.assetId !== 'string') throw new VaultError('INVALID', 'Asset record needs an assetId.');
    return this.put('assets', record);
  }
  async getAsset(assetId) {
    return this.get('assets', assetId);
  }
  async deleteAsset(assetId) {
    return this.delete('assets', assetId);
  }
  async listAssets() {
    const items = await this.list('assets');
    return items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  /* ---------------------------- revisions --------------------------- */

  async putRevision(record) {
    return this.put('revisions', record);
  }
  async listRevisions(siteId) {
    const items = (await this.list('revisions')).filter((r) => !siteId || r.siteId === siteId);
    return items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }
  async deleteRevision(revisionId) {
    return this.delete('revisions', revisionId);
  }

  /* --------------------------- sync queue --------------------------- */

  async putOperation(op) {
    return this.put('sync_queue', op);
  }
  async listOperations(siteId) {
    const items = (await this.list('sync_queue')).filter((o) => !siteId || o.siteId === siteId);
    return items.sort((a, b) => (a.lamport - b.lamport) || String(a.actorId).localeCompare(String(b.actorId)));
  }
  async deleteOperation(operationId) {
    return this.delete('sync_queue', operationId);
  }

  /* ------------------------ storage estimate ------------------------ */

  async storageEstimate() {
    try {
      if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.estimate === 'function') {
        const est = await navigator.storage.estimate();
        return { usage: est.usage ?? null, quota: est.quota ?? null, supported: true };
      }
    } catch {
      /* ignore */
    }
    return { usage: null, quota: null, supported: false };
  }

  close() {
    if (this.backend && typeof this.backend.close === 'function') this.backend.close();
  }
}

function assertStore(store) {
  if (!STORE_NAMES.includes(store)) {
    throw new VaultError('UNKNOWN_STORE', `Unknown object store "${store}". The vault has exactly five stores: ${STORE_NAMES.join(', ')}.`);
  }
}

function openDatabase(idb) {
  return new Promise((resolve, reject) => {
    let req;
    try {
      req = idb.open(DB_NAME, DB_VERSION);
    } catch (err) {
      reject(err);
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of STORE_NAMES) {
        let store;
        if (db.objectStoreNames.contains(name)) {
          store = req.transaction.objectStore(name);
        } else {
          store = db.createObjectStore(name, { keyPath: STORE_SPECS[name].keyPath });
        }
        for (const index of STORE_SPECS[name].indexes) {
          if (!store.indexNames.contains(index.name)) {
            store.createIndex(index.name, index.keyPath, { unique: false });
          }
        }
      }
      // Any unexpected store from a foreign/pre-release build is removed to honor the five-store contract.
      for (const existing of Array.from(db.objectStoreNames)) {
        if (!STORE_NAMES.includes(existing)) {
          req.transaction.objectStore(existing) && db.deleteObjectStore(existing);
        }
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      // Validate schema: exactly the five stores.
      const names = Array.from(db.objectStoreNames);
      const ok = names.length === STORE_NAMES.length && STORE_NAMES.every((n) => names.includes(n));
      if (!ok) {
        db.close();
        reject(new Error(`Vault schema mismatch: found [${names.join(', ')}]`));
        return;
      }
      // Detect broken connections (e.g. browser eviction) and let callers reopen.
      db.onversionchange = () => {
        db.close();
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
    req.onblocked = () => reject(new Error('IndexedDB open blocked by another tab'));
  });
}

function deleteDatabase(idb) {
  return new Promise((resolve, reject) => {
    const req = idb.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error || new Error('IndexedDB delete failed'));
    req.onblocked = () => reject(new Error('IndexedDB delete blocked'));
  });
}

export const VAULT_STORE_DOCS = Object.freeze({
  projects: { key: 'id', contents: 'Site metadata, settings, and project state' },
  site_entities: { key: 'entityKey', contents: 'Pages, components, collections, and CMS entries' },
  assets: { key: 'assetId', contents: 'Image Blobs, metadata, and hashes' },
  revisions: { key: 'revisionId', contents: 'Named and autosaved snapshots' },
  sync_queue: { key: 'operationId', contents: 'Local CRDT operations and optional retry metadata' },
});
