/**
 * SITE-FORGE — useSiteStore.
 *
 * The single Vue 3.5 store (pure JavaScript: ref / reactive / computed / watch).
 * It owns:
 *   - the active project + selected page/block/breakpoint
 *   - preview mode, APK-frame toggle, assist mode, theme, RBAC role
 *   - undo/redo history, revisions, storage + sync status
 *   - every command listed in the build spec
 *
 * Persistence is local-first: mutations update reactive state, push an undo
 * snapshot, and schedule a debounced write to the five-store vault. Network
 * sync operations are only created when an endpoint was explicitly configured.
 */
import { ref, reactive, computed, watch } from 'vue';
import {
  createSiteProject,
  normalizeProject,
  cloneJson,
  newId,
  sha256Hex,
  canonicalStringify,
} from '../services/CanonicalSitePack.js';
import {
  createBlock,
  cloneBlockTree,
  findBlock,
  insertIntoTree,
  moveInTree,
  removeFromTree,
  updateNodeProps,
  normalizeBlockProps,
  validateStylePatch,
  validateStyleValue,
  searchSite,
  resolveStaticRoutes,
  countBlocks,
  BLOCK_CATALOG,
  BREAKPOINT_CASCADE,
  isContainerType,
  parseInternalPath,
} from '../services/SiteSchema.js';
import { auditSiteProjection, buildSiteProjection, isValidSlug, asciiCompare } from '../services/SiteIntegrityMirror.js';
import { runSiteDoctor, SUPPORTED_REPAIR_TYPES } from '../services/SiteDoctor.js';
import { runAccessibilityAudit, ACCESSIBILITY_DISCLAIMER } from '../services/Accessibility.js';
import { buildStaticExportZip, buildProjectArchiveZip, buildCanonicalJsonExport, buildSitemapExport } from '../services/StaticExport.js';
import { compilePreviewDocument, buildRoutePlan } from '../services/SiteCompiler.js';
import { validateEntry, validateFieldValue, describeTemplateBindings, publishedEntries } from '../services/CmsRenderer.js';
import { Vault, VaultError } from '../services/VaultStorage.js';
import { SyncQueue, SYNC_ENDPOINT_DISCLOSURE, runLocalSyncSimulation } from '../services/SyncQueue.js';
import { buildDemoSite, demoAssetRecordsForVault, DEMO_BUILD, DEMO_MARKER } from '../services/DemoSite.js';
import { prepareAsset, readFileBytes, LARGE_ASSET_WARN_BYTES } from '../services/AssetService.js';
import { parseSitePack, serializeSitePack, canonicalProjectJson, bytesToBase64 } from '../services/CanonicalSitePack.js';

export const ASSIST_MODES = Object.freeze([
  { id: 'guided', label: 'Guided', description: 'Concise next steps and safe defaults.' },
  { id: 'professional', label: 'Professional', description: 'The complete builder workspace.' },
  { id: 'architect', label: 'Architect', description: 'Components, design tokens, page structure and CMS schema first.' },
]);

export const RBAC_ROLES = Object.freeze([
  {
    id: 'standard',
    label: 'Standard',
    description: 'Page canvas, blocks, basic CMS, preview and export.',
    features: ['canvas', 'blocks', 'cms-basic', 'preview', 'export', 'assets-basic', 'pages'],
  },
  {
    id: 'pro',
    label: 'Pro',
    description: 'Adds advanced responsive controls, reusable component tooling, detailed revisions and asset diagnostics.',
    features: ['canvas', 'blocks', 'cms-basic', 'cms-advanced', 'preview', 'export', 'assets-basic', 'assets-diagnostics', 'pages', 'responsive-advanced', 'components', 'revisions-detailed'],
  },
  {
    id: 'admin',
    label: 'Admin',
    description: 'Adds parity boards, vault diagnostics, sync queue, stack audit and local performance telemetry.',
    features: ['canvas', 'blocks', 'cms-basic', 'cms-advanced', 'preview', 'export', 'assets-basic', 'assets-diagnostics', 'pages', 'responsive-advanced', 'components', 'revisions-detailed', 'admin'],
  },
]);

export const THEMES = Object.freeze([
  { id: 'obsidian', label: 'Dark Obsidian', description: 'Deep slate surfaces with a jade accent.' },
  { id: 'daylight', label: 'Daylight Frost', description: 'Bright frosted panels with an ink accent.' },
  { id: 'darkroom', label: 'Darkroom Amber/Red', description: 'Restrained amber/red accents (~615–625 nm).' },
  { id: 'ecoglass', label: 'Eco-Glass', description: 'Decorative rendering capped at 60 FPS.' },
]);

export const PREVIEW_MODES = Object.freeze([
  { id: 'desktop', label: 'Desktop', width: 1440, height: null },
  { id: 'tablet', label: 'Tablet', width: 768, height: null },
  { id: 'mobile', label: 'Mobile', width: 390, height: null },
]);

const HISTORY_LIMIT = 60;

function makeToastId() {
  return `toast_${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * Create an isolated store instance (used by the app singleton and by tests).
 * @param {object} [options]
 * @param {Vault} [options.vault]
 * @param {SyncQueue} [options.syncQueue]
 * @param {boolean} [options.seedDemo=true]
 */
export function createSiteStore(options = {}) {
  /* ------------------------------------------------------------ state */
  const vault = options.vault || null;
  const syncQueue = options.syncQueue || null;
  const seedDemo = options.seedDemo !== false;

  const state = reactive({
    ready: false,
    bootError: '',
    vaultBackend: 'unknown',
    vaultNotes: [],
    storeNames: [],

    projects: [], // headers: { id, title, updatedAt, revision, demo, counts }
    site: null, // active normalized project
    selectedPageId: null,
    selectedBlockId: null,
    editingScope: 'page', // 'page' | 'component'
    selectedComponentId: null,
    selectedCollectionId: null,
    selectedEntryId: null,
    activeBreakpoint: 'desktop',
    previewMode: 'mobile', // desktop | tablet | mobile
    apkFrame: false,
    previewTarget: null, // { pageId } | { collectionId, entryId } | { collectionId }
    previewHtml: '',
    previewError: '',
    assistMode: 'guided',
    theme: 'obsidian',
    role: 'admin',

    searchQuery: '',
    searchResults: [],
    doctor: null,
    a11y: null,
    lastExport: null,
    exportStatus: 'idle', // idle | running | done | error
    exportProgress: { step: '', percent: 0 },
    exportError: '',
    importStatus: 'idle',

    storage: { usage: null, quota: null, supported: false, pendingWrites: 0, lastSavedAt: 0, error: '' },
    syncSummary: null,
    syncDisclosure: SYNC_ENDPOINT_DISCLOSURE,
    revisions: [],
    revisionPreview: null,
    watchers: [],
    toasts: [],
    saveCount: 0,
    lastAction: '',

    // Screen / panel state (pure UI — never persisted into the project)
    ui: {
      panel: 'blocks', // blocks | pages | cms | components | assets
      inspectorTab: 'design', // design | doctor | a11y | breakpoints | routes | revisions
      modal: null, // export | apk | settings | shortcuts | null
      leftOpen: false, // narrow-window drawer state
      rightOpen: false,
      paletteOpen: false,
    },
  });

  const undoStack = ref([]);
  const redoStack = ref([]);
  let pendingSave = null;
  let saveTimer = null;
  let activeVault = vault;
  let activeSyncQueue = syncQueue;

  /* ------------------------------------------------------------ helpers */

  const now = () => Date.now();

  function toast(message, kind = 'info', ttl = 4200) {
    const id = makeToastId();
    state.toasts.push({ id, message, kind });
    if (ttl > 0) {
      setTimeout(() => dismissToast(id), ttl);
    }
    return id;
  }

  function dismissToast(id) {
    const idx = state.toasts.findIndex((t) => t.id === id);
    if (idx >= 0) state.toasts.splice(idx, 1);
  }

  function can(feature) {
    const role = RBAC_ROLES.find((r) => r.id === state.role) || RBAC_ROLES[0];
    return role.features.includes(feature);
  }

  function snapshot(site) {
    return canonicalStringify(site);
  }

  function pushHistory(reason = '') {
    if (!state.site) return;
    undoStack.value.push({ snap: cloneJson(state.site), label: reason, at: now() });
    if (undoStack.value.length > HISTORY_LIMIT) undoStack.value.shift();
    redoStack.value = [];
    state.lastAction = reason;
  }

  function restoreFromSnap(snap) {
    const restored = normalizeProject(snap);
    state.site = restored;
  }

  function undo() {
    if (undoStack.value.length === 0) {
      toast('Nothing to undo.', 'muted');
      return false;
    }
    const entry = undoStack.value.pop();
    redoStack.value.push({ snap: cloneJson(state.site), label: entry.label, at: now() });
    restoreFromSnap(entry.snap);
    ensureSelectionValid();
    scheduleSave();
    toast(`Undid: ${entry.label || 'change'}`, 'info', 2200);
    return true;
  }

  function redo() {
    if (redoStack.value.length === 0) {
      toast('Nothing to redo.', 'muted');
      return false;
    }
    const entry = redoStack.value.pop();
    undoStack.value.push({ snap: cloneJson(state.site), label: entry.label, at: now() });
    restoreFromSnap(entry.snap);
    ensureSelectionValid();
    scheduleSave();
    toast(`Redid: ${entry.label || 'change'}`, 'info', 2200);
    return true;
  }

  const canUndoRef = computed(() => undoStack.value.length > 0);
  const canRedoRef = computed(() => redoStack.value.length > 0);

  function touchSite() {
    if (!state.site) return;
    state.site.updatedAt = now();
    state.site.revision = (state.site.revision || 1) + 1;
  }

  function scheduleSave() {
    if (!vault || !state.site) return;
    state.storage.pendingWrites += 1;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      flushSave().catch(() => {});
    }, 120);
  }

  async function flushSave() {
    if (!vault || !state.site) return;
    try {
      const project = await vault.saveProject(state.site);
      state.projects = mergeProjectHeader(state.projects, project);
      state.storage.lastSavedAt = now();
      state.storage.error = '';
      state.saveCount += 1;
      state.storage.pendingWrites = Math.max(0, state.storage.pendingWrites - 1);
    } catch (err) {
      state.storage.error = err && err.message ? err.message : 'Save failed';
      state.storage.pendingWrites = Math.max(0, state.storage.pendingWrites - 1);
      if (err instanceof VaultError && err.code === 'QUOTA_EXCEEDED') {
        toast('Storage quota exceeded. Export your project, then delete old revisions to free space.', 'error', 7000);
      } else if (!(err instanceof VaultError && err.code === 'CONFIRMATION_REQUIRED')) {
        toast(`Could not save locally: ${state.storage.error}`, 'error', 6000);
      }
      throw err;
    }
  }

  function mergeProjectHeader(list, project) {
    const header = {
      id: project.id,
      title: project.title,
      updatedAt: project.updatedAt,
      revision: project.revision,
      demo: Boolean(project.demo),
      counts: project.counts || {},
      homePageId: project.homePageId,
    };
    const idx = list.findIndex((p) => p.id === header.id);
    const next = list.slice();
    if (idx >= 0) next[idx] = { ...next[idx], ...header };
    else next.push(header);
    next.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return next;
  }

  /** Record a sync operation ONLY when an endpoint has been explicitly configured. */
  function maybeRecordOperation(kind, entityType, entityId, payload) {
    const queue = activeSyncQueue;
    if (!queue || !state.site) return;
    if (!queue.endpoint) return; // LOCAL ONLY — no operations queued, no network
    queue
      .record({ siteId: state.site.id, entityType, entityId, kind, payload })
      .then(() => refreshSyncSummary())
      .catch(() => {});
  }

  async function refreshSyncSummary() {
    const queue = activeSyncQueue;
    if (!queue) return;
    try {
      state.syncSummary = await queue.summary();
    } catch {
      state.syncSummary = null;
    }
  }

  /* ------------------------------------------------------- selection utils */

  function ensureSelectionValid() {
    if (!state.site) return;
    const pages = state.site.pages || [];
    if (!pages.some((p) => p.id === state.selectedPageId)) {
      state.selectedPageId = state.site.homePageId || pages[0]?.id || null;
    }
    const page = pages.find((p) => p.id === state.selectedPageId);
    if (state.selectedBlockId) {
      const hit = page ? findBlock(page.tree, state.selectedBlockId) : null;
      if (!hit) state.selectedBlockId = null;
    }
  }

  function selectPage(pageId) {
    if (!state.site) return;
    const page = state.site.pages.find((p) => p.id === pageId);
    if (!page) return;
    state.selectedPageId = pageId;
    state.selectedBlockId = null;
    state.editingScope = 'page';
    state.previewTarget = { pageId };
    refreshPreview();
  }

  function selectBlock(blockId) {
    state.selectedBlockId = blockId || null;
  }

  const activePageRef = computed(() => {
    if (!state.site) return null;
    return state.site.pages.find((p) => p.id === state.selectedPageId) || null;
  });

  const activeComponentRef = computed(() => {
    if (!state.site || state.editingScope !== 'component' || !state.selectedComponentId) return null;
    return state.site.components.find((c) => c.id === state.selectedComponentId) || null;
  });

  /** The tree currently being edited (page tree, or the selected component's tree). */
  const activeTreeRef = computed(() => {
    if (state.editingScope === 'component') return activeComponentRef.value?.tree || null;
    return activePageRef.value?.tree || null;
  });

  const selectedBlockInfoRef = computed(() => {
    const tree = activeTreeRef.value;
    if (!tree || !state.selectedBlockId) return null;
    return findBlock(tree, state.selectedBlockId);
  });

  /** Enter or leave component editing (Build screen edits components in place). */
  function setEditingScope(scope, componentId = null) {
    if (scope === 'component') {
      const comp = state.site?.components.find((c) => c.id === componentId);
      if (!comp) return { ok: false, error: 'Component not found.' };
      state.editingScope = 'component';
      state.selectedComponentId = comp.id;
      state.selectedBlockId = null;
      refreshPreview();
      return { ok: true };
    }
    state.editingScope = 'page';
    state.selectedBlockId = null;
    refreshPreview();
    return { ok: true };
  }

  const selectedBlockRef = computed(() => selectedBlockInfoRef.value?.node || null);

  /* ------------------------------------------------------------ boot / init */

  async function init() {
    if (state.ready) return api;
    try {
      if (!activeVault) {
        activeVault = await Vault.open(options.vaultOptions || {});
      }
      return initWithVault(activeVault);
    } catch (err) {
      state.bootError = err && err.message ? err.message : 'Could not open the local vault.';
      state.ready = true;
      return api;
    }
  }

  let api; // forward declaration for initWithVault closure

  async function initWithVault(opened) {
    if (!activeSyncQueue) {
      activeSyncQueue = syncQueue || new SyncQueue(opened, { onChange: () => refreshSyncSummary() });
    }
    state.vaultBackend = opened.meta.backend;
    state.vaultNotes = opened.meta.recoveryNotes || [];
    try {
      state.storeNames = await opened.inspectStores();
    } catch {
      state.storeNames = [];
    }
    await activeSyncQueue.hydrate().catch(() => {});
    await refreshSyncSummary();
    await refreshStorage();

    state.projects = await opened.listProjects().catch(() => []);
    if (state.projects.length === 0 && seedDemo) {
      await seedDemoProject();
    }
    // Prefer the demo project on first open; otherwise the most recent.
    const demos = state.projects.filter((p) => p.demo);
    const target = demos[0] || state.projects[0];
    if (target) {
      await openSite(target.id, { skipHistory: true });
    } else {
      await createSite('My First Site', { silent: true });
    }
    state.ready = true;
    runDoctor();
    await refreshPreview();
    return api;
  }

  async function refreshStorage() {
    if (!api.vault) return;
    const est = await api.vault.storageEstimate().catch(() => ({ usage: null, quota: null, supported: false }));
    state.storage.usage = est.usage;
    state.storage.quota = est.quota;
    state.storage.supported = est.supported;
  }

  async function seedDemoProject() {
    const { site, assets } = buildDemoSite();
    const records = demoAssetRecordsForVault(assets);
    for (const rec of records) {
      await api.vault.putAsset({ ...rec, siteId: site.id });
    }
    await api.vault.saveProject(site);
    state.projects = mergeProjectHeader(state.projects, await api.vault.get('projects', site.id));
    return site;
  }

  async function deleteDemo() {
    const demos = state.projects.filter((p) => p.demo);
    if (demos.length === 0) {
      toast('No generated demo project is stored.', 'muted');
      return { ok: false, error: 'No demo project.' };
    }
    let removed = 0;
    for (const d of demos) {
      await api.vault.deleteProject(d.id, { confirmed: true });
      // Remove demo assets that belong only to the demo site.
      const assetRows = await api.vault.listAssets();
      for (const a of assetRows) {
        if (a.siteId === d.id) await api.vault.deleteAsset(a.assetId);
      }
      removed += 1;
    }
    state.projects = state.projects.filter((p) => !p.demo);
    if (state.site && state.site.demo) {
      const next = state.projects[0];
      if (next) await openSite(next.id, { skipHistory: true });
      else await createSite('My First Site', { silent: true });
    }
    toast(`Deleted ${removed} generated demo project${removed === 1 ? '' : 's'}.`, 'success');
    return { ok: true, removed };
  }

  /* ------------------------------------------------------------- projects */

  async function createSite(title, opts = {}) {
    const safeTitle = String(title || '').trim() || 'Untitled Site';
    const project = createSiteProject(safeTitle, { now: now() });
    project.assistMode = state.assistMode;
    project.theme = state.theme;
    project.role = state.role;
    await api.vault.saveProject(project);
    state.projects = mergeProjectHeader(state.projects, await api.vault.get('projects', project.id));
    if (!opts.silent) toast(`Created site "${project.title}".`, 'success');
    await openSite(project.id, { skipHistory: true });
    maybeRecordOperation('site.create', 'site', project.id, { title: project.title });
    return project;
  }

  async function openSite(siteId, opts = {}) {
    const loaded = await api.vault.loadProject(siteId);
    if (!loaded) {
      toast('That site could not be found in the local vault.', 'error');
      return null;
    }
    const normalized = normalizeProject(loaded);
    state.site = normalized;
    state.selectedPageId = normalized.homePageId;
    state.selectedBlockId = null;
    state.editingScope = 'page';
    state.selectedComponentId = null;
    state.selectedCollectionId = normalized.collections[0]?.id || null;
    state.selectedEntryId = null;
    state.assistMode = ASSIST_MODES.some((m) => m.id === normalized.assistMode) ? normalized.assistMode : 'guided';
    state.theme = THEMES.some((t) => t.id === normalized.theme) ? normalized.theme : 'obsidian';
    state.role = RBAC_ROLES.some((r) => r.id === normalized.role) ? normalized.role : 'standard';
    state.previewTarget = { pageId: normalized.homePageId };
    if (!opts.skipHistory) {
      undoStack.value = [];
      redoStack.value = [];
    }
    await loadRevisions();
    runDoctor();
    refreshPreview();
    return normalized;
  }

  async function renameSite(siteId, title) {
    const clean = String(title || '').trim();
    if (!clean) return { ok: false, error: 'Site title cannot be empty.' };
    if (state.site && state.site.id === siteId) {
      pushHistory('Rename site');
      state.site.title = clean;
      touchSite();
      scheduleSave();
      maybeRecordOperation('site.rename', 'site', siteId, { title: clean });
    } else {
      const header = await api.vault.get('projects', siteId);
      if (!header) return { ok: false, error: 'Site not found.' };
      header.title = clean;
      header.updatedAt = now();
      await api.vault.put('projects', header);
      state.projects = mergeProjectHeader(state.projects, header);
    }
    toast(`Renamed to "${clean}".`, 'success');
    return { ok: true };
  }

  async function deleteSite(siteId) {
    const header = await api.vault.get('projects', siteId);
    if (!header) return { ok: false, error: 'Site not found.' };
    await api.vault.deleteProject(siteId, { confirmed: true });
    const assetRows = await api.vault.listAssets();
    for (const a of assetRows) if (a.siteId === siteId) await api.vault.deleteAsset(a.assetId);
    state.projects = state.projects.filter((p) => p.id !== siteId);
    if (state.site && state.site.id === siteId) {
      const next = state.projects[0];
      if (next) await openSite(next.id, { skipHistory: true });
      else await createSite('My First Site', { silent: true });
    }
    toast(`Deleted site "${header.title}".`, 'success');
    return { ok: true };
  }

  async function duplicateSite(siteId) {
    const source = siteId === state.site?.id ? state.site : await api.vault.loadProject(siteId);
    if (!source) return { ok: false, error: 'Site not found.' };
    const copy = cloneJson(normalizeProject(source));
    copy.id = newId('site');
    copy.title = `${source.title} (copy)`;
    copy.createdAt = now();
    copy.updatedAt = now();
    copy.revision = 1;
    copy.demo = false;
    delete copy.demoLabel;
    copy.pages = copy.pages.map((p) => ({ ...p, siteId: copy.id }));
    copy.components = copy.components.map((c) => ({ ...c, siteId: copy.id }));
    copy.collections = copy.collections.map((c) => ({ ...c, siteId: copy.id }));
    // Copy referenced asset bytes into new asset IDs so deleting the source keeps this site intact.
    const assetMap = new Map();
    for (const asset of copy.assets) {
      const rec = await api.vault.getAsset(asset.id);
      if (rec && rec.blob) {
        const newAssetId = `asset_${newId('a').slice(2)}`;
        await api.vault.putAsset({ ...rec, assetId: newAssetId, siteId: copy.id, createdAt: now() });
        assetMap.set(asset.id, newAssetId);
      }
    }
    if (assetMap.size > 0) {
      const swap = (v) => (typeof v === 'string' && assetMap.has(v) ? assetMap.get(v) : v);
      copy.assets = copy.assets.map((a) => ({ ...a, id: assetMap.get(a.id) || a.id }));
      for (const p of copy.pages) {
        if (p.seo?.socialImageAssetId) p.seo.socialImageAssetId = swap(p.seo.socialImageAssetId);
        const walk = (nodes) => {
          for (const n of nodes || []) {
            if (n.type === 'image' && n.props?.assetId) n.props.assetId = swap(n.props.assetId);
            if (Array.isArray(n.children)) walk(n.children);
          }
        };
        walk(p.tree);
      }
      for (const c of copy.collections) {
        for (const e of c.entries || []) {
          for (const k of Object.keys(e.values || {})) {
            if (typeof e.values[k] === 'string' && assetMap.has(e.values[k])) e.values[k] = assetMap.get(e.values[k]);
          }
        }
      }
    }
    await api.vault.saveProject(copy);
    state.projects = mergeProjectHeader(state.projects, await api.vault.get('projects', copy.id));
    toast(`Duplicated as "${copy.title}".`, 'success');
    return { ok: true, site: copy };
  }

  /* ---------------------------------------------------------------- pages */

  async function addPage(pageData = {}) {
    if (!state.site) return { ok: false, error: 'No active site.' };
    const title = String(pageData.title || '').trim() || 'Untitled Page';
    const isTemplate = pageData.kind === 'collectionTemplate';
    const id = pageData.id || newId('page');
    let slug = typeof pageData.slug === 'string' ? pageData.slug.trim().toLowerCase() : '';
    let parentPageId = pageData.parentPageId ?? state.site.homePageId;
    let collectionId = pageData.collectionId || null;
    if (isTemplate) {
      if (!collectionId || !state.site.collections.some((c) => c.id === collectionId)) {
        return { ok: false, error: 'A collection template needs an existing collection.' };
      }
    } else {
      if (slug === '') slug = uniqueSlug(slugify(title), parentPageId);
      if (!isValidSlug(slug)) return { ok: false, error: 'Slug must be lowercase ASCII letters, digits and single hyphens.' };
      if (!state.site.pages.some((p) => p.id === parentPageId)) parentPageId = state.site.homePageId;
      const clash = state.site.pages.find((p) => p.kind === 'static' && p.parentPageId === parentPageId && p.slug === slug);
      if (clash) return { ok: false, error: `A sibling page already uses the slug "${slug}".` };
    }
    pushHistory('Add page');
    const page = {
      id,
      siteId: state.site.id,
      kind: isTemplate ? 'collectionTemplate' : 'static',
      title,
      ...(isTemplate ? { collectionId } : { slug, parentPageId }),
      status: 'draft',
      seo: { title: '', description: '', socialImageAssetId: null },
      tree: Array.isArray(pageData.tree) ? pageData.tree : [],
    };
    state.site.pages.push(page);
    touchSite();
    scheduleSave();
    state.selectedPageId = page.id;
    state.editingScope = 'page';
    state.previewTarget = { pageId: page.id };
    maybeRecordOperation('page.create', 'page', page.id, { title: page.title, kind: page.kind });
    refreshPreview();
    return { ok: true, page };
  }

  function slugify(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'page';
  }

  function uniqueSlug(base, parentPageId, ignorePageId = null) {
    const siblings = state.site.pages.filter((p) => p.kind === 'static' && p.parentPageId === parentPageId && p.id !== ignorePageId);
    const used = new Set(siblings.map((p) => p.slug));
    if (!used.has(base)) return base;
    let i = 2;
    while (used.has(`${base}-${i}`)) i += 1;
    return `${base}-${i}`;
  }

  async function updatePage(pageId, patch = {}) {
    const page = state.site?.pages.find((p) => p.id === pageId);
    if (!page) return { ok: false, error: 'Page not found.' };
    const next = { ...patch };
    if (next.slug !== undefined) {
      next.slug = String(next.slug).trim().toLowerCase();
      if (page.id === state.site.homePageId) {
        if (next.slug !== '') return { ok: false, error: 'The home page slug must stay empty.' };
      } else {
        if (!isValidSlug(next.slug)) return { ok: false, error: 'Slug must be lowercase ASCII letters, digits and single hyphens (no leading/trailing hyphen).' };
        const clash = state.site.pages.find((p) => p.id !== page.id && p.kind === 'static' && p.parentPageId === (next.parentPageId ?? page.parentPageId) && p.slug === next.slug);
        if (clash) return { ok: false, error: `Sibling page "${clash.title}" already uses the slug "${next.slug}".` };
      }
    }
    if (next.parentPageId !== undefined && next.parentPageId !== null) {
      if (!state.site.pages.some((p) => p.id === next.parentPageId)) return { ok: false, error: 'Parent page does not exist.' };
      if (next.parentPageId === page.id) return { ok: false, error: 'A page cannot be its own parent.' };
      // prevent cycles
      let cursor = next.parentPageId;
      const seen = new Set([page.id]);
      while (cursor) {
        if (seen.has(cursor)) return { ok: false, error: 'That parent choice would create a parent cycle.' };
        seen.add(cursor);
        cursor = state.site.pages.find((p) => p.id === cursor)?.parentPageId || null;
      }
      if (page.id === state.site.homePageId) return { ok: false, error: 'The home page cannot have a parent.' };
    }
    pushHistory('Update page');
    if (next.seo) {
      page.seo = {
        title: typeof next.seo.title === 'string' ? next.seo.title.slice(0, 160) : page.seo.title,
        description: typeof next.seo.description === 'string' ? next.seo.description.slice(0, 320) : page.seo.description,
        socialImageAssetId: next.seo.socialImageAssetId !== undefined ? next.seo.socialImageAssetId : page.seo.socialImageAssetId,
      };
      delete next.seo;
    }
    if (next.status !== undefined) {
      page.status = next.status === 'published' ? 'published' : 'draft';
      delete next.status;
    }
    if (next.title !== undefined) {
      const t = String(next.title).trim();
      if (!t) return { ok: false, error: 'Page title cannot be empty.' };
      page.title = t.slice(0, 120);
      delete next.title;
    }
    if (next.kind !== undefined) delete next.kind;
    if (next.id !== undefined) delete next.id;
    if (next.tree !== undefined) delete next.tree;
    Object.assign(page, next);
    touchSite();
    scheduleSave();
    maybeRecordOperation('page.update', 'page', pageId, { patch: Object.keys(patch) });
    return { ok: true, page };
  }

  async function deletePage(pageId) {
    const page = state.site?.pages.find((p) => p.id === pageId);
    if (!page) return { ok: false, error: 'Page not found.' };
    if (pageId === state.site.homePageId) return { ok: false, error: 'The home page cannot be deleted. Set another page as home first.' };
    const hasChildren = state.site.pages.some((p) => p.parentPageId === pageId);
    if (hasChildren) return { ok: false, error: 'Move or delete child pages first — deleting this page would orphan them.' };
    pushHistory('Delete page');
    state.site.pages = state.site.pages.filter((p) => p.id !== pageId);
    // Remove links pointing at the deleted page? Never silently — leave links; Doctor reports them.
    touchSite();
    scheduleSave();
    if (state.selectedPageId === pageId) {
      state.selectedPageId = state.site.homePageId;
      state.previewTarget = { pageId: state.selectedPageId };
      state.selectedBlockId = null;
    }
    maybeRecordOperation('page.delete', 'page', pageId, { title: page.title });
    refreshPreview();
    return { ok: true };
  }

  async function duplicatePage(pageId) {
    const page = state.site?.pages.find((p) => p.id === pageId);
    if (!page) return { ok: false, error: 'Page not found.' };
    if (page.kind === 'collectionTemplate') {
      return addPage({ title: `${page.title} copy`, kind: 'collectionTemplate', collectionId: page.collectionId, tree: cloneJson(page.tree) });
    }
    const slug = uniqueSlug(slugify(`${page.slug || page.title}-copy`), page.parentPageId);
    const copy = {
      ...cloneJson(page),
      id: newId('page'),
      title: `${page.title} copy`,
      slug,
      status: 'draft',
      tree: cloneJson(page.tree).map((n) => cloneBlockTree(n)),
    };
    pushHistory('Duplicate page');
    state.site.pages.push(copy);
    touchSite();
    scheduleSave();
    state.selectedPageId = copy.id;
    state.previewTarget = { pageId: copy.id };
    maybeRecordOperation('page.create', 'page', copy.id, { title: copy.title, duplicatedFrom: pageId });
    refreshPreview();
    return { ok: true, page: copy };
  }

  /* --------------------------------------------------------------- blocks */

  function requirePage(pageId) {
    return state.site?.pages.find((p) => p.id === (pageId || state.selectedPageId)) || null;
  }

  /**
   * Resolve the tree a block command should act on.
   * Explicit `pageId` → that page. Explicit `componentId` → that component.
   * Otherwise the current editing scope (page or component editor).
   * @returns {{ok:boolean, error?:string, tree?:Array, kind?:'page'|'component', owner?:object, pageId?:string|null, componentId?:string|null}}
   */
  function resolveTree(opts = {}) {
    if (!state.site) return { ok: false, error: 'No active site.' };
    if (opts.componentId) {
      const comp = state.site.components.find((c) => c.id === opts.componentId);
      if (!comp) return { ok: false, error: 'Component not found.' };
      return { ok: true, tree: comp.tree, kind: 'component', owner: comp, pageId: null, componentId: comp.id };
    }
    if (opts.pageId) {
      const page = requirePage(opts.pageId);
      if (!page) return { ok: false, error: 'Page not found.' };
      return { ok: true, tree: page.tree, kind: 'page', owner: page, pageId: page.id, componentId: null };
    }
    if (state.editingScope === 'component' && state.selectedComponentId) {
      const comp = state.site.components.find((c) => c.id === state.selectedComponentId);
      if (!comp) return { ok: false, error: 'The selected component no longer exists.' };
      return { ok: true, tree: comp.tree, kind: 'component', owner: comp, pageId: null, componentId: comp.id };
    }
    const page = requirePage();
    if (!page) return { ok: false, error: 'Select a page first.' };
    return { ok: true, tree: page.tree, kind: 'page', owner: page, pageId: page.id, componentId: null };
  }

  function blockOpMeta(ctx, extra = {}) {
    if (ctx.kind === 'component') return { componentId: ctx.componentId, ...extra };
    return { pageId: ctx.pageId, ...extra };
  }

  async function addBlock(pageId, parentId, blockType, props = {}, opts = {}) {
    const ctx = resolveTree(opts.componentId ? { componentId: opts.componentId } : (pageId ? { pageId } : {}));
    if (!ctx.ok) return ctx;
    if (!BLOCK_CATALOG[blockType]) return { ok: false, error: `Unknown block type "${blockType}".` };
    if (blockType === 'componentInstance') {
      return { ok: false, error: 'Insert reusable components through the Components panel so circular references are checked.' };
    }
    let parent = parentId ?? null;
    if (parent !== null) {
      const hit = findBlock(ctx.tree, parent);
      if (!hit) return { ok: false, error: 'Insertion target does not exist.' };
      if (!isContainerType(hit.node.type)) {
        parent = hit.parent ? hit.parent.id : null;
      }
    }
    const insertIndex = Number.isInteger(opts.index) ? opts.index : null;
    pushHistory(`Add ${BLOCK_CATALOG[blockType].label}`);
    const node = createBlock(blockType, props);
    const result = insertIntoTree(ctx.tree, parent, node, insertIndex);
    if (!result.ok) {
      undoStack.value.pop();
      return result;
    }
    touchSite();
    scheduleSave();
    if (ctx.kind === 'page') {
      state.selectedPageId = ctx.pageId;
      state.editingScope = 'page';
    }
    state.selectedBlockId = node.id;
    maybeRecordOperation('block.create', 'block', node.id, blockOpMeta(ctx, { type: blockType }));
    refreshPreview();
    return { ok: true, block: node };
  }

  async function moveBlock(blockId, destination, opts = {}) {
    const ctx = resolveTree(opts);
    if (!ctx.ok) return ctx;
    pushHistory('Move block');
    const result = moveInTree(ctx.tree, blockId, destination);
    if (!result.ok) {
      undoStack.value.pop();
      return result;
    }
    touchSite();
    scheduleSave();
    maybeRecordOperation('block.move', 'block', blockId, blockOpMeta(ctx, { destination }));
    refreshPreview();
    return { ok: true };
  }

  async function updateBlock(blockId, patch = {}, opts = {}) {
    const ctx = resolveTree(opts);
    if (!ctx.ok) return ctx;
    const hit = findBlock(ctx.tree, blockId);
    if (!hit) return { ok: false, error: 'Block not found.' };
    if (patch.props?.componentId && hit.node.type === 'componentInstance') {
      const cycle = wouldCreateComponentCycle(ctx.componentId || null, patch.props.componentId);
      if (cycle) return { ok: false, error: cycle };
    }
    // Validate styles BEFORE mutating or pushing history so a rejected edit leaves no trace.
    if (patch.styles) {
      for (const bp of Object.keys(patch.styles)) {
        if (!BREAKPOINT_CASCADE[bp] && !['desktop', 'tablet', 'mobile'].includes(bp)) continue;
        const res = validateStylePatch(patch.styles[bp]);
        if (!res.ok) {
          return { ok: false, error: `Invalid style value: ${res.errors.join(' ')}` };
        }
      }
    }
    if (!opts.noHistory) pushHistory(opts.label || `Edit ${BLOCK_CATALOG[hit.node.type]?.label || 'block'}`);
    if (patch.props) {
      const res = updateNodeProps(ctx.tree, blockId, patch.props);
      if (!res.ok) return res;
    }
    if (patch.styles) {
      for (const bp of Object.keys(patch.styles)) {
        if (!['desktop', 'tablet', 'mobile'].includes(bp)) continue;
        const res = validateStylePatch(patch.styles[bp]);
        hit.node.styles = hit.node.styles || { desktop: {}, tablet: {}, mobile: {} };
        hit.node.styles[bp] = { ...(hit.node.styles[bp] || {}), ...res.patch };
      }
    }
    touchSite();
    scheduleSave();
    maybeRecordOperation('block.update', 'block', blockId, blockOpMeta(ctx));
    refreshPreview();
    return { ok: true, node: hit.node };
  }

  async function setBlockStyle(blockId, breakpoint, key, value, opts = {}) {
    const ctx = resolveTree(opts);
    if (!ctx.ok) return ctx;
    const hit = findBlock(ctx.tree, blockId);
    if (!hit) return { ok: false, error: 'Block not found.' };
    if (!['desktop', 'tablet', 'mobile'].includes(breakpoint)) return { ok: false, error: 'Unknown breakpoint.' };
    const validation = validateStyleValue(key, value);
    if (!validation.ok) return { ok: false, error: validation.error };
    pushHistory(`Style ${key} (${breakpoint})`);
    hit.node.styles = hit.node.styles || { desktop: {}, tablet: {}, mobile: {} };
    hit.node.styles[breakpoint] = hit.node.styles[breakpoint] || {};
    if (validation.value === undefined) delete hit.node.styles[breakpoint][key];
    else hit.node.styles[breakpoint][key] = validation.value;
    touchSite();
    scheduleSave();
    refreshPreview();
    return { ok: true, value: validation.value };
  }

  async function deleteBlock(blockId, opts = {}) {
    const ctx = resolveTree(opts);
    if (!ctx.ok) return ctx;
    pushHistory('Delete block');
    const removed = removeFromTree(ctx.tree, blockId);
    if (!removed) {
      undoStack.value.pop();
      return { ok: false, error: 'Block not found.' };
    }
    if (state.selectedBlockId === blockId) state.selectedBlockId = null;
    touchSite();
    scheduleSave();
    maybeRecordOperation('block.delete', 'block', blockId, blockOpMeta(ctx));
    refreshPreview();
    return { ok: true, removed };
  }

  async function duplicateBlock(blockId, opts = {}) {
    const ctx = resolveTree(opts);
    if (!ctx.ok) return ctx;
    const hit = findBlock(ctx.tree, blockId);
    if (!hit) return { ok: false, error: 'Block not found.' };
    pushHistory('Duplicate block');
    const copy = cloneBlockTree(hit.node);
    const result = insertIntoTree(ctx.tree, hit.parent ? hit.parent.id : null, copy, hit.index + 1);
    if (!result.ok) {
      undoStack.value.pop();
      return result;
    }
    state.selectedBlockId = copy.id;
    touchSite();
    scheduleSave();
    maybeRecordOperation('block.create', 'block', copy.id, blockOpMeta(ctx, { duplicatedFrom: blockId }));
    refreshPreview();
    return { ok: true, block: copy };
  }

  /** Move a block one position up or down among its siblings. */
  async function nudgeBlock(blockId, direction, opts = {}) {
    const ctx = resolveTree(opts);
    if (!ctx.ok) return ctx;
    const hit = findBlock(ctx.tree, blockId);
    if (!hit) return { ok: false, error: 'Block not found.' };
    const targetIndex = direction === 'up' ? hit.index - 1 : hit.index + 1;
    if (targetIndex < 0 || targetIndex >= hit.siblings.length) {
      return { ok: false, error: direction === 'up' ? 'Already the first block here.' : 'Already the last block here.' };
    }
    return moveBlock(blockId, { parentId: hit.parent ? hit.parent.id : null, index: direction === 'up' ? hit.index - 1 : hit.index + 2 }, opts);
  }

  /** Wrap a block in a new container block (section / container / stack / grid). */
  async function wrapBlock(blockId, wrapperType = 'section', opts = {}) {
    const ctx = resolveTree(opts);
    if (!ctx.ok) return ctx;
    if (!isContainerType(wrapperType)) return { ok: false, error: 'Only section, container, stack and grid can wrap a block.' };
    const hit = findBlock(ctx.tree, blockId);
    if (!hit) return { ok: false, error: 'Block not found.' };
    pushHistory(`Wrap in ${BLOCK_CATALOG[wrapperType].label}`);
    const wrapper = createBlock(wrapperType);
    wrapper.children = [hit.node];
    hit.siblings[hit.index] = wrapper;
    if (ctx.kind === 'page') {
      state.selectedPageId = ctx.pageId;
      state.editingScope = 'page';
    }
    state.selectedBlockId = wrapper.id;
    touchSite();
    scheduleSave();
    maybeRecordOperation('block.create', 'block', wrapper.id, blockOpMeta(ctx, { wrapped: blockId }));
    refreshPreview();
    return { ok: true, block: wrapper };
  }

  /* ----------------------------------------------------------- components */

  function collectBlocksByIds(page, blockIds) {
    const nodes = [];
    for (const id of blockIds) {
      const hit = findBlock(page.tree, id);
      if (hit) nodes.push(cloneJson(hit.node));
    }
    return nodes;
  }

  /**
   * Save selected compatible blocks as a reusable component.
   * `definition` = { name, props? } — props can be derived from {{tokens}}.
   */
  async function saveComponent(blockIds, definition = {}, opts = {}) {
    if (!state.site) return { ok: false, error: 'No active site.' };
    const page = opts.pageId ? requirePage(opts.pageId) : requirePage();
    if (!page) return { ok: false, error: 'Select a page first.' };
    const ids = Array.isArray(blockIds) ? blockIds : [];
    if (ids.length === 0) return { ok: false, error: 'Select one or more blocks to turn into a component.' };
    // Validate: none of the selected blocks may contain a componentInstance pointing at a missing component? (allowed), and nesting selected roots must not double-add.
    const roots = [];
    for (const id of ids) {
      const hit = findBlock(page.tree, id);
      if (!hit) continue;
      const ancestorSelected = hit.ancestors.some((a) => ids.includes(a.id));
      if (!ancestorSelected) roots.push(hit);
    }
    if (roots.length === 0) return { ok: false, error: 'Selected blocks were not found on this page.' };
    // Collect tokens {{x}} in the copied blocks to derive props.
    const tokens = new Set();
    const scanTokens = (nodes) => {
      for (const n of nodes || []) {
        const props = n.props || {};
        for (const key of Object.keys(props)) {
          const val = props[key];
          if (typeof val === 'string') {
            for (const m of val.matchAll(/\{\{\s*([a-zA-Z0-9_-]+)\s*\}\}/g)) tokens.add(m[1]);
          }
          if (Array.isArray(val)) {
            for (const item of val) {
              if (item && typeof item.label === 'string') for (const m of item.label.matchAll(/\{\{\s*([a-zA-Z0-9_-]+)\s*\}\}/g)) tokens.add(m[1]);
              if (item && typeof item.href === 'string') for (const m of item.href.matchAll(/\{\{\s*([a-zA-Z0-9_-]+)\s*\}\}/g)) tokens.add(m[1]);
              if (item && typeof item.text === 'string') for (const m of item.text.matchAll(/\{\{\s*([a-zA-Z0-9_-]+)\s*\}\}/g)) tokens.add(m[1]);
            }
          }
        }
        if (Array.isArray(n.children)) scanTokens(n.children);
      }
    };
    const tree = roots.map((hit) => cloneJson(hit.node));
    scanTokens(tree);
    // Detect cycles: the new component's tree contains componentInstance refs.
    const refs = [];
    const scanRefs = (nodes) => {
      for (const n of nodes || []) {
        if (n.type === 'componentInstance' && n.props?.componentId) refs.push(n.props.componentId);
        if (Array.isArray(n.children)) scanRefs(n.children);
      }
    };
    scanRefs(tree);
    for (const ref of refs) {
      if (opts.allowNested === false) return { ok: false, error: 'Selection contains component instances; nested components are allowed but detected.' };
    }
    const name = String(definition.name || '').trim() || 'New Component';
    const props = Array.isArray(definition.props) && definition.props.length > 0
      ? definition.props.map((p) => ({
          id: String(p.id || '').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 40) || 'prop',
          type: ['text', 'url', 'number', 'boolean', 'image'].includes(p.type) ? p.type : 'text',
          default: typeof p.default === 'string' ? p.default.slice(0, 300) : '',
        }))
      : [...tokens].map((t) => ({ id: t, type: 'text', default: '' }));
    pushHistory('Save component');
    const component = {
      id: newId('component'),
      siteId: state.site.id,
      name,
      description: typeof definition.description === 'string' ? definition.description.slice(0, 240) : '',
      props,
      tree: tree.map((t) => cloneJson(t)),
    };
    state.site.components.push(component);
    if (opts.replaceWithInstance) {
      // Replace the selected roots with a single instance of the new component.
      for (const hit of roots.slice().reverse()) {
        removeFromTree(page.tree, hit.node.id);
      }
      const instance = createBlock('componentInstance', { componentId: component.id, overrides: {} });
      const first = roots[0];
      insertIntoTree(page.tree, first.parent ? first.parent.id : null, instance, first.index);
      state.selectedBlockId = instance.id;
    }
    state.selectedComponentId = component.id;
    touchSite();
    scheduleSave();
    maybeRecordOperation('component.save', 'component', component.id, { name: component.name });
    refreshPreview();
    toast(`Saved component "${component.name}".`, 'success');
    return { ok: true, component };
  }

  /** Create a component from scratch with a starting paragraph block. */
  async function createEmptyComponent(name) {
    if (!state.site) return { ok: false, error: 'No active site.' };
    const clean = String(name || '').trim();
    if (!clean) return { ok: false, error: 'Component name cannot be empty.' };
    if ((state.site.components || []).some((c) => c.name.toLowerCase() === clean.toLowerCase())) {
      return { ok: false, error: `A component named “${clean}” already exists.` };
    }
    pushHistory('Create component');
    const seed = createBlock('paragraph', { text: `This is the “${clean}” component. Edit its blocks while it is open in Build.` });
    const component = {
      id: newId('component'),
      siteId: state.site.id,
      name: clean.slice(0, 80),
      description: '',
      props: [],
      tree: [seed],
    };
    state.site.components.push(component);
    state.selectedComponentId = component.id;
    touchSite();
    scheduleSave();
    maybeRecordOperation('component.save', 'component', component.id, { name: component.name, created: true });
    refreshPreview();
    return { ok: true, component };
  }

  /** Turn the currently selected page block(s) into a component (replaceWithInstance). */
  async function createComponentFromSelection(name) {
    if (!state.site) return { ok: false, error: 'No active site.' };
    const clean = String(name || '').trim();
    if (!clean) return { ok: false, error: 'Component name cannot be empty.' };
    if (state.editingScope !== 'page' || !state.selectedBlockId) {
      return { ok: false, error: 'Select a block on a page first.' };
    }
    if ((state.site.components || []).some((c) => c.name.toLowerCase() === clean.toLowerCase())) {
      return { ok: false, error: `A component named “${clean}” already exists.` };
    }
    return saveComponent([state.selectedBlockId], { name: clean }, { pageId: state.selectedPageId, replaceWithInstance: true });
  }

  async function updateComponent(componentId, patch = {}) {
    const comp = state.site?.components.find((c) => c.id === componentId);
    if (!comp) return { ok: false, error: 'Component not found.' };
    if (!state.site.components.some((c) => c.id === componentId)) return { ok: false, error: 'Component not found.' };
    const next = { ...patch };
    if (next.name !== undefined) {
      const clean = String(next.name).trim();
      if (!clean) return { ok: false, error: 'Component name cannot be empty.' };
      pushHistory('Rename component');
      comp.name = clean.slice(0, 80);
    }
    if (next.description !== undefined) comp.description = String(next.description).slice(0, 240);
    if (Array.isArray(next.props)) {
      pushHistory('Edit component props');
      const seen = new Set();
      comp.props = next.props
        .map((p) => ({
          id: String(p.id || '').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 40),
          type: ['text', 'url', 'number', 'boolean', 'image'].includes(p.type) ? p.type : 'text',
          default: typeof p.default === 'string' ? p.default.slice(0, 300) : '',
        }))
        .filter((p) => p.id && !seen.has(p.id) && seen.add(p.id));
    }
    if (next.tree !== undefined) {
      return { ok: false, error: 'Component trees are edited through block commands, not replaced wholesale.' };
    }
    touchSite();
    scheduleSave();
    maybeRecordOperation('component.save', 'component', componentId, { name: comp.name });
    refreshPreview();
    return { ok: true, component: comp };
  }

  async function addComponentBlock(componentId, parentId, blockType, props = {}) {
    const comp = state.site?.components.find((c) => c.id === componentId);
    if (!comp) return { ok: false, error: 'Component not found.' };
    if (!BLOCK_CATALOG[blockType]) return { ok: false, error: 'Unknown block type.' };
    let parent = parentId ?? null;
    if (parent !== null) {
      const hit = findBlock(comp.tree, parent);
      if (!hit) return { ok: false, error: 'Insertion target does not exist.' };
      if (!isContainerType(hit.node.type)) parent = hit.parent ? hit.parent.id : null;
    }
    if (blockType === 'componentInstance' && props.componentId) {
      const cycle = wouldCreateComponentCycle(componentId, props.componentId);
      if (cycle) return { ok: false, error: cycle };
    }
    pushHistory('Add block to component');
    const node = createBlock(blockType, props);
    const result = insertIntoTree(comp.tree, parent, node, null);
    if (!result.ok) {
      undoStack.value.pop();
      return result;
    }
    touchSite();
    scheduleSave();
    maybeRecordOperation('component.save', 'component', componentId, { blockAdded: node.id });
    refreshPreview();
    return { ok: true, block: node };
  }

  async function updateComponentBlock(componentId, blockId, patch = {}) {
    const comp = state.site?.components.find((c) => c.id === componentId);
    if (!comp) return { ok: false, error: 'Component not found.' };
    const hit = findBlock(comp.tree, blockId);
    if (!hit) return { ok: false, error: 'Block not found.' };
    if (patch.props?.componentId && hit.node.type === 'componentInstance') {
      const cycle = wouldCreateComponentCycle(componentId, patch.props.componentId);
      if (cycle) return { ok: false, error: cycle };
    }
    pushHistory('Edit component block');
    if (patch.props) updateNodeProps(comp.tree, blockId, patch.props);
    if (patch.styles) {
      for (const bp of Object.keys(patch.styles)) {
        if (!['desktop', 'tablet', 'mobile'].includes(bp)) continue;
        const res = validateStylePatch(patch.styles[bp]);
        if (!res.ok) return { ok: false, error: res.errors.join(' ') };
        hit.node.styles = hit.node.styles || { desktop: {}, tablet: {}, mobile: {} };
        hit.node.styles[bp] = { ...(hit.node.styles[bp] || {}), ...res.patch };
      }
    }
    touchSite();
    scheduleSave();
    maybeRecordOperation('component.save', 'component', componentId, { blockUpdated: blockId });
    refreshPreview();
    return { ok: true };
  }

  async function removeComponentBlock(componentId, blockId) {
    const comp = state.site?.components.find((c) => c.id === componentId);
    if (!comp) return { ok: false, error: 'Component not found.' };
    pushHistory('Delete component block');
    const removed = removeFromTree(comp.tree, blockId);
    if (!removed) {
      undoStack.value.pop();
      return { ok: false, error: 'Block not found.' };
    }
    touchSite();
    scheduleSave();
    refreshPreview();
    return { ok: true };
  }

  /** Returns an error string when adding `refComponentId` inside `componentId` would create a cycle. */
  function wouldCreateComponentCycle(componentId, refComponentId) {
    if (componentId === refComponentId) return 'A component cannot contain an instance of itself (circular reference).';
    const byId = new Map(state.site.components.map((c) => [c.id, c]));
    const refsOf = (comp) => {
      const out = [];
      const walk = (nodes) => {
        for (const n of nodes || []) {
          if (n.type === 'componentInstance' && n.props?.componentId) out.push(n.props.componentId);
          if (Array.isArray(n.children)) walk(n.children);
        }
      };
      walk(comp.tree);
      return out;
    };
    // If refComponentId (or anything it references transitively) references componentId, cycle.
    const stack = [refComponentId];
    const seen = new Set([componentId]);
    const path = [componentId, refComponentId];
    while (stack.length > 0) {
      const cur = stack.pop();
      if (cur === componentId) {
        return `Circular reference: ${path.join(' → ')} → ${componentId}.`;
      }
      if (seen.has(cur)) continue;
      seen.add(cur);
      const comp = byId.get(cur);
      if (!comp) continue;
      for (const ref of refsOf(comp)) {
        if (ref === componentId) return `Circular reference: ${path.join(' → ')} → ${componentId}.`;
        stack.push(ref);
      }
    }
    return null;
  }

  async function insertComponent(componentId, pageId, destination = {}, overrides = {}) {
    const page = requirePage(pageId);
    if (!page) return { ok: false, error: 'Select a page first.' };
    const comp = state.site.components.find((c) => c.id === componentId);
    if (!comp) return { ok: false, error: 'Component not found.' };
    pushHistory(`Insert ${comp.name}`);
    const node = createBlock('componentInstance', { componentId, overrides: normalizeOverrides(overrides, comp) });
    const result = insertIntoTree(page.tree, destination.parentId ?? null, node, destination.index ?? null);
    if (!result.ok) {
      undoStack.value.pop();
      return result;
    }
    state.selectedPageId = page.id;
    state.editingScope = 'page';
    state.selectedBlockId = node.id;
    touchSite();
    scheduleSave();
    maybeRecordOperation('block.create', 'block', node.id, { pageId: page.id, componentId });
    refreshPreview();
    return { ok: true, block: node };
  }

  function normalizeOverrides(overrides, comp) {
    const out = {};
    const validIds = new Set((comp.props || []).map((p) => p.id));
    for (const key of Object.keys(overrides || {})) {
      if (validIds.size === 0 || validIds.has(key)) out[key] = String(overrides[key]).slice(0, 1000);
    }
    return out;
  }

  async function setInstanceOverride(blockId, propId, value, opts = {}) {
    const page = opts.pageId ? requirePage(opts.pageId) : requirePage();
    if (!page) return { ok: false, error: 'Select a page first.' };
    const hit = findBlock(page.tree, blockId);
    if (!hit || hit.node.type !== 'componentInstance') return { ok: false, error: 'Not a component instance.' };
    pushHistory('Edit component override');
    hit.node.props.overrides = { ...(hit.node.props.overrides || {}) };
    if (value === null || value === undefined || value === '') delete hit.node.props.overrides[propId];
    else hit.node.props.overrides[propId] = String(value).slice(0, 1000);
    touchSite();
    scheduleSave();
    refreshPreview();
    return { ok: true };
  }

  /** List where a component is used (pages + other components). */
  function componentUsages(componentId) {
    const usages = [];
    const scan = (tree, owner) => {
      const walk = (nodes) => {
        for (const n of nodes || []) {
          if (n.type === 'componentInstance' && n.props?.componentId === componentId) usages.push({ ...owner, blockId: n.id });
          if (Array.isArray(n.children)) walk(n.children);
        }
      };
      walk(tree);
    };
    for (const p of state.site.pages) scan(p.tree, { kind: 'page', id: p.id, label: p.title });
    for (const c of state.site.components) {
      if (c.id === componentId) continue;
      scan(c.tree, { kind: 'component', id: c.id, label: c.name });
    }
    return usages;
  }

  /**
   * Delete a component. Requires either no usages, or `detach: true` which
   * replaces every instance with a plain block wrapper (keeping children in
   * place where possible) — an explicit, reversible choice.
   */
  async function deleteComponent(componentId, { detach = false } = {}) {
    const comp = state.site?.components.find((c) => c.id === componentId);
    if (!comp) return { ok: false, error: 'Component not found.' };
    const usages = componentUsages(componentId);
    if (usages.length > 0 && !detach) {
      return {
        ok: false,
        needsConfirm: true,
        usages,
        error: `Component "${comp.name}" is used in ${usages.length} place${usages.length === 1 ? '' : 's'}. Choose "Detach instances and delete" to replace each instance with a placeholder note, or cancel.`,
      };
    }
    pushHistory('Delete component');
    if (usages.length > 0) {
      for (const usage of usages) {
        const tree = usage.kind === 'page'
          ? state.site.pages.find((p) => p.id === usage.id)?.tree
          : state.site.components.find((c) => c.id === usage.id)?.tree;
        if (!tree) continue;
        const hit = findBlock(tree, usage.blockId);
        if (!hit) continue;
        // Detach: turn the instance into a paragraph note carrying the overrides as text.
        const note = createBlock('paragraph', {
          text: `[Detached "${comp.name}"] ${Object.entries(hit.node.props?.overrides || {}).map(([k, v]) => `${k}: ${v}`).join(' · ')}`.trim(),
        });
        note.id = hit.node.id;
        hit.siblings[hit.index] = note;
      }
    }
    state.site.components = state.site.components.filter((c) => c.id !== componentId);
    if (state.selectedComponentId === componentId) state.selectedComponentId = state.site.components[0]?.id || null;
    touchSite();
    scheduleSave();
    maybeRecordOperation('component.delete', 'component', componentId, { name: comp.name, detached: usages.length });
    refreshPreview();
    toast(`Deleted component "${comp.name}"${usages.length ? ` and detached ${usages.length} instance(s)` : ''}.`, 'success');
    return { ok: true, detached: usages.length };
  }

  /* ----------------------------------------------------------- collections */

  async function createCollection(collectionData = {}) {
    if (!state.site) return { ok: false, error: 'No active site.' };
    const name = String(collectionData.name || '').trim() || 'New Collection';
    let slug = String(collectionData.slug || slugify(name)).trim().toLowerCase();
    if (!isValidSlug(slug)) return { ok: false, error: 'Collection slug must be lowercase ASCII letters, digits and single hyphens.' };
    if (state.site.collections.some((c) => c.slug === slug)) {
      let i = 2;
      while (state.site.collections.some((c) => c.slug === `${slug}-${i}`)) i += 1;
      slug = `${slug}-${i}`;
    }
    pushHistory('Create collection');
    const coll = {
      id: collectionData.id || newId('collection'),
      siteId: state.site.id,
      name: name.slice(0, 80),
      slug,
      fields: Array.isArray(collectionData.fields) ? collectionData.fields : [
        { id: 'title', label: 'Title', type: 'text', required: true },
      ],
      entries: Array.isArray(collectionData.entries) ? collectionData.entries : [],
    };
    state.site.collections.push(coll);
    state.selectedCollectionId = coll.id;
    state.selectedEntryId = null;
    touchSite();
    scheduleSave();
    maybeRecordOperation('collection.create', 'collection', coll.id, { name: coll.name });
    refreshPreview();
    return { ok: true, collection: coll };
  }

  async function updateCollection(collectionId, patch = {}) {
    const coll = state.site?.collections.find((c) => c.id === collectionId);
    if (!coll) return { ok: false, error: 'Collection not found.' };
    pushHistory('Update collection');
    if (patch.name !== undefined) {
      const clean = String(patch.name).trim();
      if (!clean) return { ok: false, error: 'Collection name cannot be empty.' };
      coll.name = clean.slice(0, 80);
    }
    if (patch.slug !== undefined) {
      const slug = String(patch.slug).trim().toLowerCase();
      if (!isValidSlug(slug)) return { ok: false, error: 'Collection slug must be lowercase ASCII letters, digits and single hyphens.' };
      if (state.site.collections.some((c) => c.id !== collectionId && c.slug === slug)) return { ok: false, error: `Another collection already uses the slug "${slug}".` };
      coll.slug = slug;
    }
    touchSite();
    scheduleSave();
    refreshPreview();
    return { ok: true, collection: coll };
  }

  async function deleteCollection(collectionId) {
    const coll = state.site?.collections.find((c) => c.id === collectionId);
    if (!coll) return { ok: false, error: 'Collection not found.' };
    // Check references: collectionList blocks and templates.
    const refs = [];
    const scan = (tree, owner) => {
      const walk = (nodes) => {
        for (const n of nodes || []) {
          if (n.type === 'collectionList' && n.props?.collectionId === collectionId) refs.push({ ...owner, blockId: n.id });
          if (Array.isArray(n.children)) walk(n.children);
        }
      };
      walk(tree);
    };
    for (const p of state.site.pages) scan(p.tree, { kind: 'page', id: p.id, label: p.title });
    for (const c of state.site.components) scan(c.tree, { kind: 'component', id: c.id, label: c.name });
    const templates = state.site.pages.filter((p) => p.kind === 'collectionTemplate' && p.collectionId === collectionId);
    if ((refs.length > 0 || templates.length > 0)) {
      return {
        ok: false,
        needsConfirm: true,
        references: { lists: refs, templates: templates.map((t) => ({ id: t.id, label: t.title })) },
        error: `Collection "${coll.name}" is referenced by ${refs.length} listing block(s) and ${templates.length} template page(s). Delete those references first (or remove them explicitly).`,
      };
    }
    pushHistory('Delete collection');
    state.site.collections = state.site.collections.filter((c) => c.id !== collectionId);
    if (state.selectedCollectionId === collectionId) {
      state.selectedCollectionId = state.site.collections[0]?.id || null;
      state.selectedEntryId = null;
    }
    touchSite();
    scheduleSave();
    maybeRecordOperation('collection.delete', 'collection', collectionId, { name: coll.name });
    refreshPreview();
    return { ok: true };
  }

  async function addCollectionField(collectionId, field = {}) {
    const coll = state.site?.collections.find((c) => c.id === collectionId);
    if (!coll) return { ok: false, error: 'Collection not found.' };
    const label = String(field.label || '').trim() || 'Field';
    let id = String(field.id || slugifyId(label)).trim();
    if (!id) id = newId('f').slice(2, 8);
    if (coll.fields.some((f) => f.id === id)) return { ok: false, error: `A field with id "${id}" already exists in this collection.` };
    if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/.test(id)) return { ok: false, error: 'Field id must start with a letter and contain only letters, digits, _ or -.' };
    const type = ['text', 'richText', 'number', 'boolean', 'date', 'url', 'image'].includes(field.type) ? field.type : 'text';
    pushHistory('Add field');
    coll.fields.push({ id, label: label.slice(0, 60), type, required: field.required === true });
    touchSite();
    scheduleSave();
    refreshPreview();
    return { ok: true, field: coll.fields[coll.fields.length - 1] };
  }

  function slugifyId(text) {
    return String(text || '').toLowerCase().replace(/[^a-z0-9]+([a-z0-9])?/g, (_, c) => (c ? c.toUpperCase() : '')).replace(/^[^a-zA-Z]+/, '') || 'field';
  }

  async function updateCollectionField(collectionId, fieldId, patch = {}) {
    const coll = state.site?.collections.find((c) => c.id === collectionId);
    if (!coll) return { ok: false, error: 'Collection not found.' };
    const field = coll.fields.find((f) => f.id === fieldId);
    if (!field) return { ok: false, error: 'Field not found.' };
    pushHistory('Update field');
    if (patch.label !== undefined) field.label = String(patch.label).trim().slice(0, 60) || field.label;
    if (patch.type !== undefined) {
      if (!['text', 'richText', 'number', 'boolean', 'date', 'url', 'image'].includes(patch.type)) return { ok: false, error: 'Unsupported field type.' };
      field.type = patch.type;
    }
    if (patch.required !== undefined) field.required = patch.required === true;
    touchSite();
    scheduleSave();
    refreshPreview();
    return { ok: true, field };
  }

  async function removeCollectionField(collectionId, fieldId, { confirmBound = false } = {}) {
    const coll = state.site?.collections.find((c) => c.id === collectionId);
    if (!coll) return { ok: false, error: 'Collection not found.' };
    const field = coll.fields.find((f) => f.id === fieldId);
    if (!field) return { ok: false, error: 'Field not found.' };
    // Find template bindings of this field.
    const bindings = [];
    for (const page of state.site.pages) {
      if (page.kind !== 'collectionTemplate' || page.collectionId !== collectionId) continue;
      for (const b of describeTemplateBindings(page)) {
        if (b.tokens.includes(fieldId)) bindings.push({ pageId: page.id, title: page.title, blockId: b.blockId, prop: b.prop });
      }
    }
    const withValues = (coll.entries || []).filter((e) => e.values && e.values[fieldId] !== undefined && e.values[fieldId] !== '').length;
    if (bindings.length > 0 && !confirmBound) {
      return {
        ok: false,
        needsConfirm: true,
        bindings,
        entryValues: withValues,
        error: `Field "${field.label}" is bound in ${bindings.length} template binding(s) (${bindings.map((b) => `${b.title} · ${b.prop}`).join(', ')}). Removing it also deletes its values in ${withValues} entr${withValues === 1 ? 'y' : 'ies'}. Confirm to remove it anyway.`,
      };
    }
    pushHistory('Remove field');
    coll.fields = coll.fields.filter((f) => f.id !== fieldId);
    for (const entry of coll.entries || []) {
      if (entry.values && entry.values[fieldId] !== undefined) delete entry.values[fieldId];
    }
    touchSite();
    scheduleSave();
    refreshPreview();
    return { ok: true, entryValuesRemoved: withValues };
  }

  async function moveCollectionField(collectionId, fieldId, direction) {
    const coll = state.site?.collections.find((c) => c.id === collectionId);
    if (!coll) return { ok: false, error: 'Collection not found.' };
    const idx = coll.fields.findIndex((f) => f.id === fieldId);
    if (idx < 0) return { ok: false, error: 'Field not found.' };
    const target = direction === 'up' ? idx - 1 : idx + 1;
    if (target < 0 || target >= coll.fields.length) return { ok: false, error: 'Already at the edge.' };
    pushHistory('Reorder fields');
    const [f] = coll.fields.splice(idx, 1);
    coll.fields.splice(target, 0, f);
    touchSite();
    scheduleSave();
    return { ok: true };
  }

  async function createCmsEntry(collectionId, entryData = {}) {
    const coll = state.site?.collections.find((c) => c.id === collectionId);
    if (!coll) return { ok: false, error: 'Collection not found.' };
    let slug = String(entryData.slug || '').trim().toLowerCase();
    const firstTextField = coll.fields.find((f) => f.type === 'text');
    const titleVal = entryData.values?.[firstTextField?.id] || entryData.values?.title || '';
    if (!slug) slug = slugify(String(titleVal || 'entry')).slice(0, 60);
    if (!isValidSlug(slug)) return { ok: false, error: 'Entry slug must be lowercase ASCII letters, digits and single hyphens.' };
    if (coll.entries.some((e) => e.slug === slug)) {
      let i = 2;
      while (coll.entries.some((e) => e.slug === `${slug}-${i}`)) i += 1;
      slug = `${slug}-${i}`;
    }
    const entry = {
      id: entryData.id || newId('entry'),
      slug,
      published: entryData.published === true,
      values: entryData.values && typeof entryData.values === 'object' ? cloneJson(entryData.values) : {},
    };
    pushHistory('Create entry');
    coll.entries.push(entry);
    state.selectedCollectionId = coll.id;
    state.selectedEntryId = entry.id;
    touchSite();
    scheduleSave();
    maybeRecordOperation('entry.create', 'entry', entry.id, { collectionId: coll.id });
    refreshPreview();
    return { ok: true, entry };
  }

  async function updateCmsEntry(collectionId, entryId, patch = {}) {
    const coll = state.site?.collections.find((c) => c.id === collectionId);
    if (!coll) return { ok: false, error: 'Collection not found.' };
    const entry = coll.entries.find((e) => e.id === entryId);
    if (!entry) return { ok: false, error: 'Entry not found.' };
    if (patch.slug !== undefined) {
      const slug = String(patch.slug).trim().toLowerCase();
      if (!isValidSlug(slug)) return { ok: false, error: 'Entry slug must be lowercase ASCII letters, digits and single hyphens.' };
      if (coll.entries.some((e) => e.id !== entryId && e.slug === slug)) return { ok: false, error: `Another entry already uses the slug "${slug}".` };
      pushHistory('Update entry slug');
      entry.slug = slug;
    }
    if (patch.published !== undefined) {
      pushHistory(patch.published ? 'Publish entry' : 'Unpublish entry');
      entry.published = patch.published === true;
    }
    if (patch.values && typeof patch.values === 'object') {
      for (const [fieldId, value] of Object.entries(patch.values)) {
        const field = coll.fields.find((f) => f.id === fieldId);
        if (!field) return { ok: false, error: `Field "${fieldId}" is not defined in this collection.` };
        const validation = validateFieldValue(field, value);
        if (!validation.ok && value !== null && value !== undefined && value !== '') {
          return { ok: false, error: validation.error };
        }
        pushHistory(`Edit ${field.label}`);
        if (value === null || value === undefined || value === '') delete entry.values[fieldId];
        else entry.values[fieldId] = cloneJson(value);
      }
    }
    touchSite();
    scheduleSave();
    maybeRecordOperation('entry.update', 'entry', entryId, { collectionId: coll.id, fields: Object.keys(patch.values || {}) });
    refreshPreview();
    return { ok: true, entry };
  }

  async function deleteCmsEntry(collectionId, entryId) {
    const coll = state.site?.collections.find((c) => c.id === collectionId);
    if (!coll) return { ok: false, error: 'Collection not found.' };
    const entry = coll.entries.find((e) => e.id === entryId);
    if (!entry) return { ok: false, error: 'Entry not found.' };
    pushHistory('Delete entry');
    coll.entries = coll.entries.filter((e) => e.id !== entryId);
    if (state.selectedEntryId === entryId) state.selectedEntryId = coll.entries[0]?.id || null;
    touchSite();
    scheduleSave();
    maybeRecordOperation('entry.delete', 'entry', entryId, { collectionId: coll.id });
    refreshPreview();
    return { ok: true };
  }

  async function duplicateCmsEntry(collectionId, entryId) {
    const coll = state.site?.collections.find((c) => c.id === collectionId);
    if (!coll) return { ok: false, error: 'Collection not found.' };
    const entry = coll.entries.find((e) => e.id === entryId);
    if (!entry) return { ok: false, error: 'Entry not found.' };
    let slug = `${entry.slug}-copy`;
    let i = 2;
    while (coll.entries.some((e) => e.slug === slug)) {
      slug = `${entry.slug}-copy-${i}`;
      i += 1;
    }
    const copy = { id: newId('entry'), slug, published: false, values: cloneJson(entry.values) };
    pushHistory('Duplicate entry');
    coll.entries.push(copy);
    state.selectedEntryId = copy.id;
    touchSite();
    scheduleSave();
    refreshPreview();
    return { ok: true, entry: copy };
  }

  /* ---------------------------------------------------------------- assets */

  async function importAsset(input, meta = {}) {
    if (!state.site) return { ok: false, error: 'No active site.' };
    let payload;
    if (input && typeof input.arrayBuffer === 'function') {
      const bytes = await readFileBytes(input);
      payload = { name: input.name || 'image', bytes, declaredType: input.type || '' };
    } else if (input instanceof Uint8Array) {
      payload = { name: meta.name || 'image', bytes: input, declaredType: meta.mime || '' };
    } else if (input && input.bytes instanceof Uint8Array) {
      payload = { name: input.name || 'image', bytes: input.bytes, declaredType: input.declaredType || '' };
    } else {
      return { ok: false, error: 'No file provided.' };
    }
    payload.attribution = meta.attribution || '';
    payload.source = meta.source || '';
    const result = await prepareAsset(payload);
    if (!result.ok) return { ok: false, error: result.error };
    const asset = result.asset;
    // Deduplicate by content hash: reuse an existing asset when identical bytes are already stored.
    const existing = state.site.assets.find((a) => a.sha256 === asset.sha256);
    if (existing) {
      return { ok: true, asset: existing, deduplicated: true };
    }
    pushHistory('Import asset');
    const record = {
      assetId: asset.id,
      siteId: state.site.id,
      filename: asset.filename,
      originalName: asset.originalName,
      mime: asset.mime,
      bytes: asset.bytes,
      sha256: asset.sha256,
      width: asset.width,
      height: asset.height,
      attribution: asset.attribution,
      source: asset.source,
      createdAt: asset.createdAt,
      derivedSha256: asset.derivedSha256,
      derivedBytes: asset.derivedBytes,
      blob: result.blob,
      derivedBlob: result.derivedBlob,
      data: bytesToBase64(result.bytes),
    };
    try {
      await api.vault.putAsset(record);
    } catch (err) {
      undoStack.value.pop();
      if (err instanceof VaultError && err.code === 'QUOTA_EXCEEDED') {
        return { ok: false, error: 'Storage quota exceeded while storing the image. Export and delete old projects or revisions to free space.' };
      }
      return { ok: false, error: err.message || 'Could not store the asset locally.' };
    }
    state.site.assets.push({
      id: asset.id,
      filename: asset.filename,
      originalName: asset.originalName,
      mime: asset.mime,
      bytes: asset.bytes,
      sha256: asset.sha256,
      width: asset.width,
      height: asset.height,
      attribution: asset.attribution,
      source: asset.source,
      createdAt: asset.createdAt,
      derivedSha256: asset.derivedSha256,
    });
    touchSite();
    scheduleSave();
    maybeRecordOperation('asset.attach', 'asset', asset.id, { filename: asset.filename, bytes: asset.bytes });
    refreshPreview();
    if (asset.bytes > LARGE_ASSET_WARN_BYTES) {
      toast(`Imported ${asset.filename} (${(asset.bytes / 1024 / 1024).toFixed(1)} MB). Large images increase the export download size.`, 'warning', 6000);
    } else {
      toast(`Imported ${asset.filename} (${asset.width || '?'}×${asset.height || '?'}).`, 'success');
    }
    return { ok: true, asset };
  }

  async function updateAssetMeta(assetId, patch = {}) {
    const asset = state.site?.assets.find((a) => a.id === assetId);
    if (!asset) return { ok: false, error: 'Asset not found.' };
    pushHistory('Update asset metadata');
    if (patch.attribution !== undefined) asset.attribution = String(patch.attribution).slice(0, 240);
    if (patch.source !== undefined) asset.source = String(patch.source).slice(0, 240);
    const record = await api.vault.getAsset(assetId);
    if (record) {
      await api.vault.putAsset({ ...record, attribution: asset.attribution, source: asset.source });
    }
    touchSite();
    scheduleSave();
    return { ok: true };
  }

  function assetUsages(assetId) {
    const usages = [];
    const scanTree = (tree, owner) => {
      const walk = (nodes) => {
        for (const n of nodes || []) {
          if (n.type === 'image' && n.props?.assetId === assetId) usages.push({ ...owner, blockId: n.id });
          if (Array.isArray(n.children)) walk(n.children);
        }
      };
      walk(tree);
    };
    for (const p of state.site.pages) {
      scanTree(p.tree, { kind: 'page', label: p.title, id: p.id });
      if (p.seo?.socialImageAssetId === assetId) usages.push({ kind: 'page-seo', label: p.title, id: p.id });
      if (p.kind === 'collectionTemplate' && p.seo?.socialImageAssetId === assetId) usages.push({ kind: 'template-seo', label: p.title, id: p.id });
    }
    for (const c of state.site.components) scanTree(c.tree, { kind: 'component', label: c.name, id: c.id });
    for (const coll of state.site.collections) {
      for (const field of coll.fields || []) {
        if (field.type !== 'image') continue;
        for (const entry of coll.entries || []) {
          if (entry.values?.[field.id] === assetId) usages.push({ kind: 'entry', label: `${coll.name} · ${entry.slug}`, id: entry.id, fieldId: field.id });
        }
      }
    }
    return usages;
  }

  async function deleteAsset(assetId) {
    const asset = state.site?.assets.find((a) => a.id === assetId);
    if (!asset) return { ok: false, error: 'Asset not found.' };
    const usages = assetUsages(assetId);
    if (usages.length > 0) {
      return {
        ok: false,
        usages,
        error: `"${asset.filename}" is used in ${usages.length} place${usages.length === 1 ? '' : 's'} (${usages.slice(0, 4).map((u) => u.label).join(', ')}${usages.length > 4 ? '…' : ''}). Replace those references first.`,
      };
    }
    pushHistory('Delete asset');
    state.site.assets = state.site.assets.filter((a) => a.id !== assetId);
    await api.vault.deleteAsset(assetId).catch(() => {});
    touchSite();
    scheduleSave();
    refreshPreview();
    maybeRecordOperation('asset.detach', 'asset', assetId, { filename: asset.filename });
    return { ok: true };
  }

  /* ----------------------------------------------------------- inspections */

  function runDoctor() {
    if (!state.site) {
      state.doctor = { findings: [], summary: { error: 0, warning: 0, info: 0 }, errors: [], warnings: [] };
      return state.doctor;
    }
    state.doctor = runSiteDoctor(state.site);
    return state.doctor;
  }

  function auditSite() {
    if (!state.site) return { parity: [], doctor: { findings: [], summary: { error: 0, warning: 0, info: 0 } } };
    const parity = auditSiteProjection(buildSiteProjection(state.site));
    const doctor = runSiteDoctor(state.site);
    state.doctor = doctor;
    state.a11y = runAccessibilityAudit(state.site);
    return { parity, doctor, a11y: state.a11y };
  }

  async function applyRepair(finding) {
    if (!finding || !finding.repair) return { ok: false, error: 'This finding has no repair.' };
    const { type, params = {} } = finding.repair;
    if (!SUPPORTED_REPAIR_TYPES.includes(type)) return { ok: false, error: 'Unsupported repair type.' };
    const site = state.site;
    switch (type) {
      case 'setHomePage': {
        const page = site.pages.find((p) => p.id === params.pageId && p.kind === 'static');
        if (!page) return { ok: false, error: 'Page not found.' };
        pushHistory('Repair: set home page');
        const prevHome = site.homePageId;
        site.homePageId = page.id;
        page.slug = '';
        page.parentPageId = null;
        if (prevHome !== page.id) {
          const old = site.pages.find((p) => p.id === prevHome);
          if (old && old.kind === 'static') {
            old.slug = isValidSlug(old.slug) && old.slug !== '' ? old.slug : uniqueSlug(slugify(old.title), page.id);
            old.parentPageId = page.id;
          }
        }
        break;
      }
      case 'setPageParent': {
        const page = site.pages.find((p) => p.id === params.pageId);
        if (!page) return { ok: false, error: 'Page not found.' };
        if (!site.pages.some((p) => p.id === params.parentPageId)) return { ok: false, error: 'Parent page not found.' };
        if (params.parentPageId === page.id) return { ok: false, error: 'A page cannot be its own parent.' };
        pushHistory('Repair: set page parent');
        page.parentPageId = params.parentPageId;
        break;
      }
      case 'removeBlock': {
        const page = site.pages.find((p) => p.id === params.pageId);
        if (!page) return { ok: false, error: 'Page not found.' };
        const hit = findBlock(page.tree, params.blockId);
        if (!hit) return { ok: false, error: 'Block not found.' };
        pushHistory('Repair: remove block');
        removeFromTree(page.tree, params.blockId);
        if (state.selectedBlockId === params.blockId) state.selectedBlockId = null;
        break;
      }
      case 'removeComponentBlock': {
        const comp = site.components.find((c) => c.id === params.componentId);
        if (!comp) return { ok: false, error: 'Component not found.' };
        if (!findBlock(comp.tree, params.blockId)) return { ok: false, error: 'Block not found.' };
        pushHistory('Repair: remove component block');
        removeFromTree(comp.tree, params.blockId);
        break;
      }
      case 'clearCollectionBinding': {
        const page = site.pages.find((p) => p.id === params.pageId);
        const hit = page ? findBlock(page.tree, params.blockId) : null;
        if (!hit) return { ok: false, error: 'Block not found.' };
        pushHistory('Repair: unbind collection');
        hit.node.props = normalizeBlockProps(hit.node.type, { ...hit.node.props, collectionId: '' });
        break;
      }
      case 'clearBlockProp': {
        const page = site.pages.find((p) => p.id === params.pageId);
        const hit = page ? findBlock(page.tree, params.blockId) : null;
        if (!hit) return { ok: false, error: 'Block not found.' };
        pushHistory(`Repair: clear ${params.key}`);
        hit.node.props = normalizeBlockProps(hit.node.type, { ...hit.node.props, [params.key]: '' });
        break;
      }
      case 'clearComponentBlockProp': {
        const comp = site.components.find((c) => c.id === params.componentId);
        const hit = comp ? findBlock(comp.tree, params.blockId) : null;
        if (!hit) return { ok: false, error: 'Block not found.' };
        pushHistory(`Repair: clear ${params.key}`);
        hit.node.props = normalizeBlockProps(hit.node.type, { ...hit.node.props, [params.key]: '' });
        break;
      }
      case 'resetStyleValue': {
        const tree = params.target === 'component'
          ? site.components.find((c) => c.id === params.componentId)?.tree
          : site.pages.find((p) => p.id === params.pageId)?.tree;
        const hit = tree ? findBlock(tree, params.blockId) : null;
        if (!hit) return { ok: false, error: 'Block not found.' };
        pushHistory(`Repair: reset ${params.key}`);
        if (hit.node.styles && hit.node.styles[params.breakpoint]) {
          delete hit.node.styles[params.breakpoint][params.key];
        }
        break;
      }
      case 'createTemplate': {
        const coll = site.collections.find((c) => c.id === params.collectionId);
        if (!coll) return { ok: false, error: 'Collection not found.' };
        if (site.pages.some((p) => p.kind === 'collectionTemplate' && p.collectionId === coll.id)) {
          return { ok: false, error: 'A detail template for this collection already exists.' };
        }
        pushHistory('Repair: create detail template');
        const textFields = (coll.fields || []).filter((f) => f.type === 'text');
        const richFields = (coll.fields || []).filter((f) => f.type === 'richText');
        const imageFields = (coll.fields || []).filter((f) => f.type === 'image');
        const titleField = textFields[0]?.id || '';
        const stack = createBlock('stack');
        stack.styles.desktop = { gapPx: 16 };
        const container = createBlock('container');
        container.styles.desktop = { maxWidthPx: 820 };
        const section = createBlock('section');
        section.styles.desktop = { paddingPx: 48 };
        section.styles.mobile = { paddingPx: 24 };
        container.children = [stack];
        section.children = [container];
        if (titleField) stack.children.push(createBlock('heading', { text: `{{${titleField}}}`, level: 1 }));
        else stack.children.push(createBlock('heading', { text: coll.name, level: 1 }));
        for (const f of imageFields.slice(0, 1)) {
          const img = createBlock('image', { assetId: '', alt: f.label || 'Cover image', caption: '' });
          img.props.assetBindingField = f.id;
          stack.children.push(img);
        }
        for (const f of richFields.slice(0, 2)) {
          stack.children.push(createBlock('richText', { nodes: [{ type: 'paragraph', text: `{{${f.id}}}` }] }));
        }
        const template = {
          id: newId('page'),
          siteId: site.id,
          kind: 'collectionTemplate',
          title: `${coll.name} Detail`,
          collectionId: coll.id,
          status: 'draft',
          seo: { title: '', description: '', socialImageAssetId: null },
          tree: [section],
        };
        site.pages.push(template);
        state.selectedPageId = template.id;
        break;
      }
      default:
        return { ok: false, error: 'Unsupported repair type.' };
    }
    touchSite();
    scheduleSave();
    runDoctor();
    refreshPreview();
    toast('Repair applied. Use Undo to revert.', 'success');
    return { ok: true };
  }

  /* ------------------------------------------------------------ UI state */

  function setPanel(panel) {
    if (!['blocks', 'pages', 'cms', 'components', 'assets'].includes(panel)) return;
    state.ui.panel = panel;
    state.ui.leftOpen = true;
    state.ui.rightOpen = false;
  }

  function setInspectorTab(tab) {
    if (!['design', 'doctor', 'a11y', 'breakpoints', 'routes', 'revisions'].includes(tab)) return;
    state.ui.inspectorTab = tab;
    if (tab === 'doctor') runDoctor();
    if (tab === 'a11y') state.a11y = state.site ? runAccessibilityAudit(state.site) : null;
    state.ui.rightOpen = true;
  }

  function openModal(name) {
    if (![null, 'export', 'apk', 'settings', 'shortcuts'].includes(name)) return;
    state.ui.modal = name;
    if (name === 'doctor') state.ui.inspectorTab = 'doctor';
  }

  function closeModal() {
    state.ui.modal = null;
  }

  /**
   * Navigate the UI to a search result / finding target.
   * Accepts { kind, pageId, blockId, componentId, collectionId, entryId, fieldId, assetId }.
   */
  function reveal(target = {}) {
    if (!state.site) return;
    if (target.assetId) {
      state.ui.panel = 'assets';
      state.ui.leftOpen = true;
      return;
    }
    if (target.componentId) {
      if (target.blockId) {
        const comp = state.site.components.find((c) => c.id === target.componentId);
        if (comp) {
          state.ui.panel = 'components';
          state.editingScope = 'component';
          state.selectedComponentId = comp.id;
          state.selectedBlockId = target.blockId;
          state.ui.inspectorTab = 'design';
          refreshPreview();
          return;
        }
      }
      state.ui.panel = 'components';
      state.selectedComponentId = target.componentId;
      state.ui.inspectorTab = 'design';
      state.ui.leftOpen = true;
      return;
    }
    if (target.collectionId) {
      state.ui.panel = 'cms';
      state.selectedCollectionId = target.collectionId;
      if (target.entryId) state.selectedEntryId = target.entryId;
      state.ui.leftOpen = true;
      return;
    }
    if (target.pageId) {
      const page = state.site.pages.find((p) => p.id === target.pageId);
      if (page) {
        state.selectedPageId = page.id;
        state.editingScope = 'page';
        state.selectedBlockId = target.blockId || null;
        state.previewTarget = { pageId: page.id };
        state.ui.inspectorTab = 'design';
        refreshPreview();
      }
    }
  }

  /* --------------------------------------------------------- search */

  function search(query) {
    state.searchQuery = query;
    state.searchResults = state.site ? searchSite(state.site, query) : [];
    return state.searchResults;
  }

  /* -------------------------------------------------------------- preview */

  let previewAssetUrls = new Map();

  /**
   * Build data: URLs for every asset so the sandboxed preview iframe can show
   * local images without blob: access. Cached by asset id until the asset list
   * changes (rebuilt when called after an import/delete).
   */
  async function buildPreviewAssetUrls() {
    if (!api.vault || !state.site) return new Map();
    const urls = new Map();
    for (const asset of state.site.assets) {
      const rec = await api.vault.getAsset(asset.id).catch(() => null);
      if (!rec) continue;
      if (!rec.data || typeof rec.data !== 'string') {
        // Records created before `data` was stored: encode the blob once and cache it.
        try {
          const blob = rec.derivedBlob || rec.blob;
          if (blob && typeof blob.arrayBuffer === 'function') {
            const bytes = new Uint8Array(await blob.arrayBuffer());
            rec.data = bytesToBase64(bytes);
          }
        } catch { /* skip asset */ }
      }
      if (rec.data) {
        const mime = rec.mime || 'application/octet-stream';
        urls.set(asset.id, `data:${mime};base64,${rec.data}`);
      }
    }
    previewAssetUrls = urls;
    return urls;
  }

  async function previewPage(pageId, targetOverride) {
    if (!state.site) {
      state.previewHtml = '';
      return { ok: false, error: 'No active site.' };
    }
    let target = targetOverride || null;
    if (!target) {
      if (pageId && pageId.pageId) target = pageId;
      else target = { pageId: pageId || state.selectedPageId };
    }
    if (target.pageId !== undefined) state.selectedPageId = target.pageId;
    state.previewTarget = target;
    return refreshPreview();
  }

  async function refreshPreview() {
    if (!state.site) return { ok: false, error: 'No active site.' };
    let target = state.previewTarget;
    if (!target) target = { pageId: state.selectedPageId || state.site.homePageId };
    // A template page previews its first published entry (or first entry) so the user sees real content.
    const page = target.pageId ? state.site.pages.find((p) => p.id === target.pageId) : null;
    if (page && page.kind === 'collectionTemplate') {
      const coll = state.site.collections.find((c) => c.id === page.collectionId);
      const entries = coll ? publishedEntries(coll) : [];
      const entry = entries[0] || coll?.entries?.[0];
      if (coll && entry) target = { collectionId: coll.id, entryId: entry.id, pageId: page.id };
      else {
        state.previewHtml = '';
        state.previewError = 'Create an entry in the bound collection (or choose another page) to preview this template.';
        return { ok: false, error: state.previewError };
      }
    }
    try {
      const assetUrls = await buildPreviewAssetUrls();
      const result = compilePreviewDocument(state.site, target, { assetUrls });
      if (!result.ok) {
        state.previewHtml = '';
        state.previewError = result.error;
        return result;
      }
      state.previewHtml = result.html;
      state.previewError = '';
      return { ok: true, html: result.html, title: result.title, route: result.route };
    } catch (err) {
      state.previewError = err && err.message ? err.message : 'Preview failed.';
      state.previewHtml = '';
      return { ok: false, error: state.previewError };
    }
  }

  /** Resolve an internal href from the preview frame to a preview target. */
  function resolvePreviewHref(href) {
    if (!state.site || typeof href !== 'string') return null;
    const plan = buildRoutePlan(state.site, {});
    const segments = parseInternalPath(href);
    if (!segments) return null;
    const file = segments.length === 0 ? 'index.html' : `${segments.join('/')}/index.html`;
    const route = plan.byFile.get(file);
    if (!route) return null;
    if (route.kind === 'static') return { pageId: route.pageId };
    if (route.kind === 'collectionList') return { collectionId: route.collectionId };
    if (route.kind === 'collectionDetail') return { collectionId: route.collectionId, entryId: route.entryId };
    return null;
  }

  /* ---------------------------------------------------------- revisions */

  async function loadRevisions() {
    if (!api.vault || !state.site) {
      state.revisions = [];
      return;
    }
    const rows = await api.vault.listRevisions(state.site.id).catch(() => []);
    state.revisions = rows.map((r) => ({
      revisionId: r.revisionId,
      siteId: r.siteId,
      name: r.name,
      createdAt: r.createdAt,
      kind: r.kind || 'named',
      bytes: r.bytes || 0,
      sha256: r.sha256 || '',
      summary: r.summary || null,
    }));
  }

  function summarizeSite(site) {
    return {
      title: site.title,
      pages: (site.pages || []).length,
      blocks: (site.pages || []).reduce((sum, p) => sum + countBlocks(p.tree), 0),
      components: (site.components || []).length,
      collections: (site.collections || []).length,
      entries: (site.collections || []).reduce((sum, c) => sum + (c.entries || []).length, 0),
      assets: (site.assets || []).length,
    };
  }

  async function saveRevision(name, opts = {}) {
    if (!state.site) return { ok: false, error: 'No active site.' };
    const label = String(name || '').trim() || (opts.autosave ? 'Autosave' : 'Revision');
    const snap = cloneJson(state.site);
    const canonical = canonicalStringify(snap);
    const record = {
      revisionId: newId(opts.autosave ? 'rev_auto' : 'rev'),
      siteId: state.site.id,
      name: label.slice(0, 80),
      kind: opts.autosave ? 'autosave' : 'named',
      createdAt: now(),
      bytes: canonical.length,
      sha256: sha256Hex(canonical),
      summary: summarizeSite(snap),
      snapshot: snap,
    };
    try {
      await api.vault.putRevision(record);
    } catch (err) {
      if (err instanceof VaultError && err.code === 'QUOTA_EXCEEDED') {
        return { ok: false, error: 'Storage quota exceeded while saving the revision. Delete older revisions first.' };
      }
      return { ok: false, error: err.message || 'Could not save the revision.' };
    }
    await loadRevisions();
    if (!opts.silent) toast(`Revision "${record.name}" saved.`, 'success');
    return { ok: true, revision: { ...record, snapshot: undefined } };
  }

  async function restoreRevision(revisionId) {
    if (!api.vault || !state.site) return { ok: false, error: 'No active site.' };
    const row = await api.vault.get('revisions', revisionId).catch(() => null);
    if (!row || !row.snapshot) return { ok: false, error: 'Revision not found or unreadable.' };
    if (row.siteId !== state.site.id) return { ok: false, error: 'That revision belongs to a different site.' };
    pushHistory(`Restore revision "${row.name}"`);
    const restored = normalizeProject(cloneJson(row.snapshot));
    // Keep the current site id (revisions are per-site).
    restored.id = state.site.id;
    state.site = restored;
    ensureSelectionValid();
    state.previewTarget = { pageId: state.site.homePageId };
    touchSite();
    await flushSave();
    await loadRevisions();
    runDoctor();
    refreshPreview();
    toast(`Restored revision "${row.name}". Undo is available.`, 'success');
    return { ok: true };
  }

  async function deleteRevision(revisionId) {
    if (!api.vault) return { ok: false, error: 'No vault.' };
    await api.vault.deleteRevision(revisionId);
    await loadRevisions();
    return { ok: true };
  }

  /** Compute a readable diff between the current project and a revision snapshot. */
  function diffWithRevision(revisionId) {
    if (!state.site) return null;
    const row = state.revisions.find((r) => r.revisionId === revisionId);
    if (!row) return null;
    return diffSites(state.revisionPreview?.snapshot || null, row.revisionId);
  }

  async function loadRevisionSnapshot(revisionId) {
    const row = await api.vault.get('revisions', revisionId).catch(() => null);
    if (!row) return null;
    state.revisionPreview = { revisionId, name: row.name, createdAt: row.createdAt, snapshot: row.snapshot };
    return state.revisionPreview;
  }

  /** Produce a structural diff between the current site and a revision snapshot. */
  function computeRevisionDiff(snapshot) {
    if (!state.site || !snapshot) return { pages: { added: [], removed: [], changed: [] }, components: { added: [], removed: [], changed: [] }, collections: { added: [], removed: [], changed: [] }, assets: { added: [], removed: [] } };
    const a = snapshot;
    const b = state.site;
    const diffList = (before, after, idKey = 'id') => {
      const added = [];
      const removed = [];
      const changed = [];
      const beforeMap = new Map((before || []).map((x) => [x[idKey], x]));
      const afterMap = new Map((after || []).map((x) => [x[idKey], x]));
      for (const [id, item] of afterMap) {
        if (!beforeMap.has(id)) added.push({ id, label: item.title || item.name || item.slug || id });
        else {
          const old = beforeMap.get(id);
          if (canonicalStringify(old) !== canonicalStringify(item)) {
            const changes = [];
            const keys = new Set([...Object.keys(old), ...Object.keys(item)]);
            for (const k of keys) {
              if (k === 'children') continue;
              if (canonicalStringify(old[k]) !== canonicalStringify(item[k])) {
                if (k === 'tree') {
                  const oldCount = countBlocks(old[k]);
                  const newCount = countBlocks(item[k]);
                  changes.push(`blocks ${oldCount} → ${newCount}`);
                } else changes.push(k);
              }
            }
            changed.push({ id, label: item.title || item.name || item.slug || id, changes });
          }
        }
      }
      for (const [id, item] of beforeMap) {
        if (!afterMap.has(id)) removed.push({ id, label: item.title || item.name || item.slug || id });
      }
      return { added, removed, changed };
    };
    return {
      pages: diffList(a.pages, b.pages),
      components: diffList(a.components, b.components),
      collections: diffList(a.collections, b.collections),
      assets: diffList(a.assets, b.assets),
    };
  }

  function diffSites(snapshot, _revisionId) {
    return computeRevisionDiff(snapshot);
  }

  /* -------------------------------------------------------------- export */

  async function collectAssetData() {
    const map = new Map();
    if (!api.vault) return map;
    for (const asset of state.site.assets || []) {
      const rec = await api.vault.getAsset(asset.id).catch(() => null);
      if (rec && rec.blob) {
        try {
          const buf = await rec.blob.arrayBuffer();
          map.set(asset.id, new Uint8Array(buf));
        } catch {
          /* skip unreadable asset */
        }
      }
    }
    return map;
  }

  /**
   * Run the Site Integrity Doctor before export and return blocking errors.
   * Export is allowed with warnings, never silently with hard errors unless
   * `options.force` is set (the UI explains what gets skipped).
   */
  async function exportStaticSite(options = {}) {
    if (!state.site) return { ok: false, error: 'No active site.' };
    if (state.exportStatus === 'running') return { ok: false, error: 'An export is already running.' };
    state.exportStatus = 'running';
    state.exportError = '';
    state.exportProgress = { step: 'Running Site Integrity Doctor', percent: 2 };
    try {
      const doctor = runSiteDoctor(state.site);
      state.doctor = doctor;
      const blockers = doctor.errors;
      if (blockers.length > 0 && !options.ignoreErrors) {
        state.exportStatus = 'error';
        state.exportError = `Export blocked: the Site Integrity Doctor reports ${blockers.length} error${blockers.length === 1 ? '' : 's'}. Open the Doctor to review and repair them.`;
        return { ok: false, error: state.exportError, doctor, blocked: true };
      }
      const assetData = await collectAssetData();
      const result = buildStaticExportZip(state.site, {
        includeDrafts: options.includeDrafts === true,
        assetData,
        onProgress: (p) => {
          state.exportProgress = { step: p.step, percent: 15 + Math.round(p.percent * 0.8) };
        },
      });
      if (!result.ok) {
        state.exportStatus = 'error';
        state.exportError = result.error;
        return result;
      }
      state.exportProgress = { step: 'Export complete', percent: 100 };
      state.exportStatus = 'done';
      state.lastExport = {
        kind: 'static-site',
        filename: result.filename,
        byteLength: result.byteLength,
        sha256: result.sha256,
        fileCount: result.fileCount,
        routeCount: result.routes.length,
        routes: result.routes,
        files: result.files,
        warnings: result.warnings,
        skipped: result.skipped,
        accessibility: result.accessibility,
        includeDrafts: options.includeDrafts === true,
        at: now(),
        baseUrl: state.site.baseUrl || '',
      };
      await saveRevision(`Autosave before export (${result.filename})`, { autosave: true, silent: true });
      maybeRecordOperation('site.export', 'site', state.site.id, { filename: result.filename, sha256: result.sha256 });
      return result;
    } catch (err) {
      state.exportStatus = 'error';
      state.exportError = err && err.message ? err.message : 'Export failed.';
      return { ok: false, error: state.exportError };
    }
  }

  async function exportProjectArchive() {
    if (!state.site) return { ok: false, error: 'No active site.' };
    const assetData = await collectAssetData();
    const result = buildProjectArchiveZip(state.site, { assetData });
    if (result.ok) {
      state.lastExport = {
        kind: 'project-archive',
        filename: result.filename,
        byteLength: result.byteLength,
        sha256: result.sha256,
        fileCount: result.fileCount,
        files: result.files,
        at: now(),
      };
    }
    return result;
  }

  function exportCanonicalJson() {
    if (!state.site) return { ok: false, error: 'No active site.' };
    const result = buildCanonicalJsonExport(state.site);
    return result;
  }

  function exportSitemap() {
    if (!state.site) return { ok: false, error: 'No active site.' };
    return buildSitemapExport(state.site);
  }

  /* -------------------------------------------------------------- import */

  async function importSitePack(text) {
    const parsed = parseSitePack(text);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    const project = parsed.project;
    // Never overwrite an existing site silently: give the imported project a fresh id if it collides.
    let idCollision = false;
    if (state.projects.some((p) => p.id === project.id) || (await api.vault.get('projects', project.id))) {
      idCollision = true;
      project.id = newId('site');
      project.title = `${project.title} (imported)`;
      for (const p of project.pages) p.siteId = project.id;
      for (const c of project.components) c.siteId = project.id;
      for (const c of project.collections) c.siteId = project.id;
    }
    project.demo = false;
    delete project.demoLabel;
    for (const asset of parsed.assets) {
      const blob = new Blob([asset.data], { type: asset.mime || 'application/octet-stream' });
      await api.vault.putAsset({
        assetId: asset.id,
        siteId: project.id,
        filename: asset.filename,
        mime: asset.mime,
        bytes: asset.bytes,
        sha256: asset.sha256,
        width: asset.width ?? null,
        height: asset.height ?? null,
        attribution: asset.attribution || '',
        createdAt: asset.createdAt || now(),
        blob,
        derivedBlob: null,
      });
    }
    await api.vault.saveProject(project);
    state.projects = mergeProjectHeader(state.projects, await api.vault.get('projects', project.id));
    await openSite(project.id, { skipHistory: true });
    toast(
      idCollision
        ? `Imported pack as "${project.title}" (a site with the same ID already existed — nothing was overwritten).`
        : `Imported pack "${project.title}" with ${parsed.assets.length} asset${parsed.assets.length === 1 ? '' : 's'}.`,
      'success'
    );
    return { ok: true, project, idCollision, assets: parsed.assets.length };
  }

  /** Export the active project as a portable SITE-FORGE://v1: pack string. */
  async function exportSitePackString() {
    if (!state.site) return { ok: false, error: 'No active site.' };
    const assetData = await collectAssetData();
    const records = [];
    for (const asset of state.site.assets) {
      const data = assetData.get(asset.id);
      if (data) records.push({ ...asset, data });
    }
    return { ok: true, pack: serializeSitePack(state.site, records), assetCount: records.length };
  }

  /* ------------------------------------------------------------- settings */

  function setRole(role) {
    if (!RBAC_ROLES.some((r) => r.id === role)) return;
    state.role = role;
    if (state.site) {
      state.site.role = role;
      scheduleSave();
    }
  }

  function setAssistMode(mode) {
    if (!ASSIST_MODES.some((m) => m.id === mode)) return;
    state.assistMode = mode;
    if (state.site) {
      state.site.assistMode = mode;
      scheduleSave();
    }
  }

  function setTheme(theme) {
    if (!THEMES.some((t) => t.id === theme)) return;
    state.theme = theme;
    if (state.site) {
      state.site.theme = theme;
      scheduleSave();
    }
  }

  function setPreviewMode(mode) {
    if (!PREVIEW_MODES.some((m) => m.id === mode)) return;
    state.previewMode = mode;
    if (mode === 'desktop' || mode === 'tablet' || mode === 'mobile') state.activeBreakpoint = mode;
    if (mode === 'mobile') state.apkFrame = state.apkFrame;
  }

  function toggleApkFrame(value) {
    state.apkFrame = typeof value === 'boolean' ? value : !state.apkFrame;
    if (state.apkFrame) {
      state.previewMode = 'mobile';
      state.activeBreakpoint = 'mobile';
    }
  }

  async function updateTokens(patch = {}) {
    if (!state.site) return { ok: false, error: 'No active site.' };
    pushHistory('Update design tokens');
    const tokens = state.site.tokens;
    if (patch.colors) {
      for (const [k, v] of Object.entries(patch.colors)) {
        if (/^#[0-9a-fA-F]{6}$/.test(v) || /^#[0-9a-fA-F]{3}$/.test(v)) tokens.colors[k] = v;
      }
    }
    if (patch.fonts) {
      for (const [k, v] of Object.entries(patch.fonts)) {
        if (typeof v === 'string' && /^[A-Za-z0-9 ,"'-]{1,120}$/.test(v.trim()) && /[A-Za-z]/.test(v)) tokens.fonts[k] = v.trim();
        else return { ok: false, error: 'Font family may only contain letters, digits, spaces, commas, quotes and hyphens.' };
      }
    }
    if (patch.spacingPx) {
      for (const [k, v] of Object.entries(patch.spacingPx)) {
        if (Number.isInteger(v) && v >= 0 && v <= 160) tokens.spacingPx[k] = v;
      }
    }
    if (patch.maxContentWidthPx !== undefined) {
      if (!Number.isInteger(patch.maxContentWidthPx) || patch.maxContentWidthPx < 480 || patch.maxContentWidthPx > 1600) {
        return { ok: false, error: 'Max content width must be a whole number between 480 and 1600.' };
      }
      tokens.maxContentWidthPx = patch.maxContentWidthPx;
    }
    touchSite();
    scheduleSave();
    refreshPreview();
    return { ok: true };
  }

  async function updateSiteSettings(patch = {}) {
    if (!state.site) return { ok: false, error: 'No active site.' };
    const next = {};
    if (patch.baseUrl !== undefined) {
      const url = String(patch.baseUrl).trim().replace(/\/+$/, '');
      if (url && !/^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/[A-Za-z0-9._~\-/]*)?$/.test(url)) {
        return { ok: false, error: 'Base URL must be a valid http(s) URL, e.g. https://example.com' };
      }
      next.baseUrl = url;
    }
    if (patch.locale !== undefined) {
      const locale = String(patch.locale).trim();
      if (!/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(locale)) return { ok: false, error: 'Locale must look like "en" or "en-GB".' };
      next.locale = locale;
    }
    if (patch.breakpoints) {
      const mobileMaxPx = patch.breakpoints.mobileMaxPx;
      const tabletMaxPx = patch.breakpoints.tabletMaxPx;
      if (!Number.isInteger(mobileMaxPx) || !Number.isInteger(tabletMaxPx) || mobileMaxPx < 0 || mobileMaxPx >= tabletMaxPx || tabletMaxPx > 4000) {
        return { ok: false, error: 'Breakpoints require whole numbers with 0 ≤ mobile max < tablet max.' };
      }
      next.breakpoints = { mobileMaxPx, tabletMaxPx };
    }
    pushHistory('Update site settings');
    Object.assign(state.site, next);
    touchSite();
    scheduleSave();
    runDoctor();
    refreshPreview();
    return { ok: true };
  }

  /* ------------------------------------------------------------- sync API */

  async function configureSyncEndpoint(endpoint, consent) {
    if (!api.syncQueue) return { ok: false, error: 'Sync queue unavailable.' };
    const res = api.syncQueue.configureEndpoint(endpoint, { consented: consent === true });
    await refreshSyncSummary();
    return res;
  }

  async function simulateSync() {
    if (!api.syncQueue) return { ok: false, error: 'Sync queue unavailable.' };
    return runLocalSyncSimulation({ siteId: 'site_simulator_fixture' });
  }

  /* ------------------------------------------------------------- assembly */

  api = {
    state,
    // handles
    get vault() {
      return activeVault;
    },
    set vault(v) {
      activeVault = v;
    },
    get syncQueue() {
      return activeSyncQueue;
    },
    set syncQueue(v) {
      activeSyncQueue = v;
    },
    undoStack,
    redoStack,
    get canUndo() {
      return canUndoRef.value;
    },
    get canRedo() {
      return canRedoRef.value;
    },
    get activePage() {
      return activePageRef.value;
    },
    get selectedBlock() {
      return selectedBlockRef.value;
    },
    get selectedBlockInfo() {
      return selectedBlockInfoRef.value;
    },
    get activeComponent() {
      return activeComponentRef.value;
    },
    get activeTree() {
      return activeTreeRef.value;
    },

    // lifecycle
    init,
    seedDemoProject,
    deleteDemo,

    // project commands
    createSite,
    openSite,
    renameSite,
    deleteSite,
    duplicateSite,
    flushSave,
    refreshStorage,

    setEditingScope,

    // pages
    addPage,
    updatePage,
    deletePage,
    duplicatePage,
    selectPage,
    selectBlock,

    // blocks
    addBlock,
    moveBlock,
    nudgeBlock,
    wrapBlock,
    updateBlock,
    setBlockStyle,
    deleteBlock,
    duplicateBlock,

    // components
    saveComponent,
    createEmptyComponent,
    createComponentFromSelection,
    updateComponent,
    addComponentBlock,
    updateComponentBlock,
    removeComponentBlock,
    insertComponent,
    setInstanceOverride,
    componentUsages,
    deleteComponent,
    wouldCreateComponentCycle,

    // collections / CMS
    createCollection,
    updateCollection,
    deleteCollection,
    addCollectionField,
    updateCollectionField,
    removeCollectionField,
    moveCollectionField,
    createCmsEntry,
    updateCmsEntry,
    deleteCmsEntry,
    duplicateCmsEntry,

    // assets
    importAsset,
    updateAssetMeta,
    deleteAsset,
    assetUsages,

    // inspection
    runDoctor,
    auditSite,
    applyRepair,

    // search
    search,

    // preview
    previewPage,
    refreshPreview,
    resolvePreviewHref,

    // revisions
    saveRevision,
    restoreRevision,
    deleteRevision,
    loadRevisions,
    loadRevisionSnapshot,
    computeRevisionDiff,

    // export / import
    exportStaticSite,
    exportProjectArchive,
    exportCanonicalJson,
    exportSitemap,
    exportSitePackString,
    importSitePack,

    // settings
    setRole,
    setAssistMode,
    setTheme,
    setPreviewMode,
    toggleApkFrame,
    updateTokens,
    updateSiteSettings,

    // sync
    configureSyncEndpoint,
    refreshSyncSummary,
    simulateSync,

    // UI state / navigation
    setPanel,
    setInspectorTab,
    openModal,
    closeModal,
    reveal,

    // misc
    toast,
    dismissToast,
    can,
    undo,
    redo,
  };

  return api;
}

/* ------------------------------------------------------------------ */
/* App singleton                                                       */
/* ------------------------------------------------------------------ */

let singleton = null;

/** The app-wide store instance. Lazily created; call `init()` once at boot. */
export function useSiteStore() {
  if (!singleton) {
    singleton = createSiteStore({});
  }
  return singleton;
}

/** Reset the singleton (tests only). */
export function __resetSiteStoreForTests(store) {
  singleton = store || null;
}

export { ACCESSIBILITY_DISCLAIMER, DEMO_MARKER, DEMO_BUILD };
