<script setup>
/**
 * PagesPanel — page list + page settings.
 *
 * - Lists every page with its compiled route, kind and status.
 * - Add static pages or collection templates; rename, duplicate, delete.
 * - Edit slug, parent, draft/published status and SEO title/description/social image.
 * - Routes shown here come from the same resolver the compiler uses
 *   (resolveStaticRoutes), so what you see is what gets exported.
 */
import { computed, reactive, ref, watch } from 'vue';
import { useSiteStore } from '../composables/useSiteStore.js';
import { resolveStaticRoutes, parseInternalPath } from '../services/SiteSchema.js';
import { buildRoutePlan } from '../services/SiteCompiler.js';
import SfIcon from './SfIcon.vue';

const store = useSiteStore();
const st = store.state;

const expandedId = ref(null);
const draft = reactive({ title: '', slug: '', parentPageId: '', status: 'draft', seoTitle: '', seoDescription: '', socialImageAssetId: '' });
const error = ref('');
const showAdd = ref(false);
const newPage = reactive({ title: '', kind: 'static', collectionId: '', parentPageId: '' });

const routes = computed(() => resolveStaticRoutes(st.site || { pages: [] }));

const plan = computed(() => (st.site ? buildRoutePlan(st.site, { includeDrafts: true }) : { routes: [], warnings: [] }));

const routeOfPage = computed(() => {
  const map = new Map();
  for (const r of plan.value.routes) {
    if (r.kind === 'static' && r.pageId) map.set(r.pageId, r);
  }
  return map;
});

const orderv = computed(() => {
  if (!st.site) return [];
  // Home first, then pages sorted by their resolved path.
  const pages = st.site.pages.slice();
  pages.sort((a, b) => {
    if (a.id === st.site.homePageId) return -1;
    if (b.id === st.site.homePageId) return 1;
    if (a.kind !== b.kind) return a.kind === 'static' ? -1 : 1;
    const ra = routes.value.get(a.id);
    const rb = routes.value.get(b.id);
    return String(ra?.path || a.title).localeCompare(String(rb?.path || b.title));
  });
  return pages;
});

function isHome(page) {
  return page.id === st.site?.homePageId;
}

function routeLabel(page) {
  const r = routes.value.get(page.id);
  if (!r) return '';
  return r.error ? `⚠ ${r.error}` : r.path;
}

function toggle(page) {
  if (expandedId.value === page.id) {
    expandedId.value = null;
    return;
  }
  expandedId.value = page.id;
  error.value = '';
  const r = routes.value.get(page.id);
  draft.title = page.title || '';
  draft.slug = page.kind === 'static' ? (page.slug || '') : '';
  draft.parentPageId = page.parentPageId || st.site.homePageId;
  draft.status = page.status || 'draft';
  draft.seoTitle = page.seo?.title || '';
  draft.seoDescription = page.seo?.description || '';
  draft.socialImageAssetId = page.seo?.socialImageAssetId || '';
  if (!isHome(page) && page.kind === 'static') {
    // show effective path for clarity
    draft.slug = page.slug || '';
  }
  void r;
}

function previewPathForSlug(slug) {
  const page = st.site?.pages.find((p) => p.id === expandedId.value);
  if (!page) return '';
  if (isHome(page)) return '/';
  const segs = [];
  let cursor = draft.parentPageId;
  const seen = new Set([page.id]);
  while (cursor && cursor !== st.site.homePageId && !seen.has(cursor)) {
    seen.add(cursor);
    const parent = st.site.pages.find((p) => p.id === cursor);
    if (!parent) break;
    segs.unshift(parent.slug || '?');
    cursor = parent.parentPageId;
  }
  segs.push(slug || '?');
  return `/${segs.join('/')}/`;
}

async function save(page) {
  error.value = '';
  const patch = {
    title: draft.title,
    status: draft.status,
    seo: {
      title: draft.seoTitle,
      description: draft.seoDescription,
      socialImageAssetId: draft.socialImageAssetId || null,
    },
  };
  if (page.kind === 'static' && !isHome(page)) {
    patch.slug = draft.slug;
    patch.parentPageId = draft.parentPageId;
  }
  const res = await store.updatePage(page.id, patch);
  if (!res.ok) {
    error.value = res.error;
    return;
  }
  store.toast(`Saved “${page.title}”.`, 'success', 2400);
  expandedId.value = null;
}

async function setAsHome(page) {
  if (page.kind !== 'static' || isHome(page)) return;
  const res = await store.applyRepair({
    repair: {
      type: 'setHomePage',
      params: { pageId: page.id },
    },
  });
  if (!res.ok) store.toast(res.error, 'error');
  else store.toast(`“${page.title}” is now the home page.`, 'success');
}

async function duplicate(page) {
  const res = await store.duplicatePage(page.id);
  if (!res.ok) store.toast(res.error, 'error');
}

const deleteTarget = ref(null);
const deleteBlocked = computed(() => {
  if (!deleteTarget.value) return '';
  const page = deleteTarget.value;
  if (isHome(page)) return 'The home page cannot be deleted. Set another page as home first.';
  if (st.site.pages.some((p) => p.parentPageId === page.id)) return 'Move or delete its child pages first — deleting it would orphan them.';
  return '';
});

async function confirmDelete() {
  const page = deleteTarget.value;
  if (!page) return;
  const res = await store.deletePage(page.id);
  if (!res.ok) {
    store.toast(res.error, 'error');
    return;
  }
  deleteTarget.value = null;
  expandedId.value = null;
  store.toast(`Deleted “${page.title}”. Links pointing to it are now reported by the Doctor.`, 'success', 4200);
}

const parentChoices = computed(() => {
  const current = st.site?.pages.find((p) => p.id === expandedId.value);
  return (st.site?.pages || []).filter((p) => p.kind === 'static' && p.id !== current?.id);
});

const templateCollections = computed(() => st.site?.collections || []);

function openAdd() {
  newPage.title = '';
  newPage.kind = 'static';
  newPage.collectionId = templateCollections.value[0]?.id || '';
  newPage.parentPageId = st.site?.homePageId || '';
  showAdd.value = true;
}

async function confirmAdd() {
  const res = await store.addPage({
    title: newPage.title,
    kind: newPage.kind,
    collectionId: newPage.kind === 'collectionTemplate' ? newPage.collectionId : null,
    parentPageId: newPage.kind === 'static' ? (newPage.parentPageId || st.site.homePageId) : null,
  });
  if (!res.ok) {
    store.toast(res.error, 'error');
    return;
  }
  showAdd.value = false;
  store.toast(`Added page “${res.page.title}”.`, 'success');
}

watch(
  () => st.selectedPageId,
  () => {
    // keep expansion in sync only when the selection changes from outside
  }
);

const siteAssets = computed(() => st.site?.assets || []);
</script>

<template>
  <div class="pages-panel">
    <div class="sf-panel-title">
      <span>Pages</span>
      <button class="sf-btn small primary" title="Add a page" @click="openAdd"><SfIcon name="plus" :size="13" /> Page</button>
    </div>

    <div class="sf-scroll sf-grow">
      <div v-if="orderv.length === 0" class="sf-empty">No pages yet. Add your first page.</div>

      <div v-for="page in orderv" :key="page.id" class="page-item" :class="{ active: st.selectedPageId === page.id, expanded: expandedId === page.id }">
        <div class="page-row" role="button" tabindex="0" @click="store.previewPage(page.id)" @keydown.enter="store.previewPage(page.id)">
          <SfIcon :name="page.kind === 'collectionTemplate' ? 'cms' : 'pages'" :size="15" />
          <div class="sf-grow">
            <div class="page-title sf-truncate">
              {{ page.title || 'Untitled' }}
              <span v-if="isHome(page)" class="sf-chip accent tiny-chip">HOME</span>
              <span v-if="page.kind === 'collectionTemplate'" class="sf-chip info tiny-chip">TEMPLATE</span>
            </div>
            <div class="page-route sf-mono sf-truncate" :class="{ 'danger-text': routes.get(page.id)?.error }">{{ routeLabel(page) }}</div>
          </div>
          <span class="sf-chip tiny-chip" :class="page.status === 'published' ? 'ok' : ''">{{ page.status === 'published' ? 'Published' : 'Draft' }}</span>
          <button
            class="sf-btn icon ghost small"
            :title="expandedId === page.id ? 'Close page settings' : 'Page settings'"
            :aria-label="expandedId === page.id ? 'Close page settings' : `Page settings for ${page.title}`"
            @click.stop="toggle(page)"
          >
            <SfIcon :name="expandedId === page.id ? 'chevronUp' : 'edit'" :size="13" />
          </button>
        </div>

        <div v-if="expandedId === page.id" class="page-editor">
          <div class="sf-field">
            <label :for="`pt-${page.id}`">Title</label>
            <input :id="`pt-${page.id}`" v-model="draft.title" class="sf-input" maxlength="120" />
          </div>

          <template v-if="page.kind === 'static'">
            <div class="sf-field">
              <label :for="`ps-${page.id}`">Slug {{ isHome(page) ? '(home — fixed empty)' : '' }}</label>
              <input :id="`ps-${page.id}`" v-model="draft.slug" class="sf-input mono" :disabled="isHome(page)" placeholder="about" maxlength="48" />
              <span v-if="isHome(page)" class="sf-hint">The home page always lives at the site root.</span>
              <span v-else class="sf-hint">Lowercase letters, digits and single hyphens. Result: <code>{{ previewPathForSlug(draft.slug) }}</code></span>
            </div>
            <div v-if="!isHome(page)" class="sf-field">
              <label :for="`pp-${page.id}`">Parent page</label>
              <select :id="`pp-${page.id}`" v-model="draft.parentPageId" class="sf-select">
                <option v-for="p in parentChoices" :key="p.id" :value="p.id">{{ p.title }}</option>
              </select>
            </div>
          </template>

          <div class="sf-field">
            <label :for="`pst-${page.id}`">Status</label>
            <select :id="`pst-${page.id}`" v-model="draft.status" class="sf-select">
              <option value="draft">Draft (noindex, excluded from navigation hints)</option>
              <option value="published">Published</option>
            </select>
          </div>

          <div v-if="page.kind === 'static'" class="sf-field">
            <label :for="`pseo-t-${page.id}`">SEO title</label>
            <input :id="`pseo-t-${page.id}`" v-model="draft.seoTitle" class="sf-input" maxlength="160" placeholder="Shown in search results and browser tabs" />
          </div>
          <div v-if="page.kind === 'static'" class="sf-field">
            <label :for="`pseo-d-${page.id}`">Meta description</label>
            <textarea :id="`pseo-d-${page.id}`" v-model="draft.seoDescription" class="sf-textarea" maxlength="320" placeholder="A short summary for search engines (150–160 characters works best)"></textarea>
          </div>
          <div v-if="page.kind === 'static'" class="sf-field">
            <label :for="`pseo-i-${page.id}`">Social share image</label>
            <select :id="`pseo-i-${page.id}`" v-model="draft.socialImageAssetId" class="sf-select">
              <option value="">None</option>
              <option v-for="a in siteAssets" :key="a.id" :value="a.id">{{ a.filename }}</option>
            </select>
            <span v-if="draft.socialImageAssetId && !siteAssets.some((a) => a.id === draft.socialImageAssetId)" class="sf-hint warn-text">This image is missing from the asset library.</span>
          </div>

          <div v-if="page.kind === 'collectionTemplate'" class="sf-banner info">
            <SfIcon name="info" :size="14" />
            <div>
              This template renders one page per published entry in
              <strong>{{ templateCollections.find((c) => c.id === page.collectionId)?.name || 'its collection' }}</strong>.
              Bind fields with <code v-pre>{{fieldId}}</code> in text props. Preview shows the first entry.
            </div>
          </div>

          <div v-if="error" class="sf-error mb8" role="alert">{{ error }}</div>

          <div class="row gap">
            <button class="sf-btn primary small" @click="save(page)"><SfIcon name="check" :size="13" /> Save page</button>
            <button class="sf-btn small" :disabled="page.kind !== 'static' || isHome(page)" :title="isHome(page) ? 'Already the home page' : 'Make this the home page'" @click="setAsHome(page)">
              <SfIcon name="sparkles" :size="13" /> Set as home
            </button>
            <button class="sf-btn small" @click="duplicate(page)"><SfIcon name="copy" :size="13" /> Duplicate</button>
            <button class="sf-btn small danger" :disabled="Boolean(deleteBlocked)" :title="deleteBlocked || 'Delete this page'" @click="deleteTarget = page">
              <SfIcon name="trash" :size="13" /> Delete
            </button>
          </div>
          <p v-if="deleteBlocked" class="sf-hint mt4">{{ deleteBlocked }}</p>
        </div>
      </div>
    </div>

    <!-- Add page dialog -->
    <div v-if="showAdd" class="sf-modal-backdrop" role="dialog" aria-modal="true" aria-label="Add a page" @click.self="showAdd = false">
      <div class="sf-modal" style="width: min(440px, 100%)">
        <div class="sf-modal-head">
          <span>Add a page</span>
          <button class="sf-btn icon ghost small" aria-label="Close" @click="showAdd = false"><SfIcon name="close" :size="14" /></button>
        </div>
        <div class="sf-modal-body">
          <div class="sf-field">
            <label for="np-title">Page title</label>
            <input id="np-title" v-model="newPage.title" class="sf-input" placeholder="About" maxlength="120" autofocus />
          </div>
          <div class="sf-field">
            <label for="np-kind">Page kind</label>
            <select id="np-kind" v-model="newPage.kind" class="sf-select">
              <option value="static">Static page (own route and content)</option>
              <option value="collectionTemplate" :disabled="templateCollections.length === 0">Collection detail template (one page per entry)</option>
            </select>
            <span v-if="templateCollections.length === 0" class="sf-hint">Create a collection in the CMS panel to enable detail templates.</span>
          </div>
          <div v-if="newPage.kind === 'collectionTemplate'" class="sf-field">
            <label for="np-coll">Collection</label>
            <select id="np-coll" v-model="newPage.collectionId" class="sf-select">
              <option v-for="c in templateCollections" :key="c.id" :value="c.id">{{ c.name }} (/{{ c.slug }}/)</option>
            </select>
          </div>
          <div v-if="newPage.kind === 'static'" class="sf-field">
            <label for="np-parent">Parent page</label>
            <select id="np-parent" v-model="newPage.parentPageId" class="sf-select">
              <option v-for="p in parentChoices" :key="p.id" :value="p.id">{{ p.title }}</option>
            </select>
            <span class="sf-hint">Leave as Home for a top-level page; the slug is generated from the title and you can change it after.</span>
          </div>
        </div>
        <div class="sf-modal-foot">
          <button class="sf-btn" @click="showAdd = false">Cancel</button>
          <button class="sf-btn primary" @click="confirmAdd">Add page</button>
        </div>
      </div>
    </div>

    <!-- Delete confirm -->
    <div v-if="deleteTarget" class="sf-modal-backdrop" role="dialog" aria-modal="true" aria-label="Delete page" @click.self="deleteTarget = null">
      <div class="sf-modal" style="width: min(420px, 100%)">
        <div class="sf-modal-head">
          <span>Delete “{{ deleteTarget.title }}”?</span>
          <button class="sf-btn icon ghost small" aria-label="Close" @click="deleteTarget = null"><SfIcon name="close" :size="14" /></button>
        </div>
        <div class="sf-modal-body">
          <p>The page and its blocks are removed from this site. You can undo immediately afterwards, and revisions saved earlier are kept.</p>
          <p class="sf-hint">Links that pointed at this page will be reported by the Site Integrity Doctor.</p>
        </div>
        <div class="sf-modal-foot">
          <button class="sf-btn" @click="deleteTarget = null">Cancel</button>
          <button class="sf-btn danger" @click="confirmDelete">Delete page</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.pages-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
}
.page-item {
  border-bottom: 1px solid var(--border);
}
.page-item.active > .page-row {
  background: var(--accent-soft);
}
.page-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 8px 7px 10px;
  cursor: pointer;
}
.page-row:hover {
  background: var(--bg-hover);
}
.page-title {
  font-size: 12.5px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 5px;
}
.page-route {
  font-size: 10.5px;
  color: var(--text-faint);
}
.tiny-chip {
  padding: 0 5px;
  font-size: 9px;
  letter-spacing: 0.05em;
}
.page-editor {
  padding: 8px 10px 12px;
  background: var(--bg-panel);
  border-top: 1px dashed var(--border);
}
.row.gap {
  gap: 6px;
  flex-wrap: wrap;
}
</style>
