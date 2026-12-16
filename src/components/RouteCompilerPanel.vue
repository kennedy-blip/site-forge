<script setup>
/**
 * RouteCompilerPanel — CMS Route Compiler.
 *
 * Shows the exact route plan the compiler will emit (pages, collection
 * listings, collection detail pages) with the file each route writes, its
 * status, and any skipped routes / warnings. The plan is recomputed from the
 * live project so it is always what export would produce.
 */
import { computed, ref } from 'vue';
import { useSiteStore } from '../composables/useSiteStore.js';
import { buildRoutePlan } from '../services/SiteCompiler.js';
import SfIcon from './SfIcon.vue';

const store = useSiteStore();
const st = store.state;

const includeDrafts = ref(false);
const kindFilter = ref('all');

const plan = computed(() => {
  if (!st.site) return { routes: [], skipped: [], warnings: [] };
  try {
    return buildRoutePlan(st.site, { includeDrafts: includeDrafts.value });
  } catch (err) {
    return { routes: [], skipped: [], warnings: [`Route plan failed: ${err && err.message ? err.message : 'unknown error'}`] };
  }
});

const KIND_LABEL = {
  static: 'Page',
  collectionList: 'Collection listing',
  collectionDetail: 'Entry detail',
};

const routes = computed(() => {
  const list = plan.value.routes || [];
  if (kindFilter.value === 'all') return list;
  return list.filter((r) => r.kind === kindFilter.value);
});

const counts = computed(() => {
  const c = { static: 0, collectionList: 0, collectionDetail: 0 };
  for (const r of plan.value.routes || []) c[r.kind] = (c[r.kind] || 0) + 1;
  return c;
});

function previewRoute(route) {
  if (route.kind === 'static') {
    store.previewPage(null, { pageId: route.pageId });
  } else if (route.kind === 'collectionList') {
    store.previewPage(null, { collectionId: route.collectionId });
  } else if (route.kind === 'collectionDetail') {
    // preview the template page with this entry
    const template = (st.site?.pages || []).find((p) => p.kind === 'collectionTemplate' && p.collectionId === route.collectionId);
    if (template) {
      store.previewPage(null, { collectionId: route.collectionId, entryId: route.entryId, pageId: template.id });
    }
  }
  store.setInspectorTab('design');
}

function revealRoute(route) {
  if (route.kind === 'static') store.reveal({ pageId: route.pageId });
  else if (route.collectionId) store.reveal({ collectionId: route.collectionId, entryId: route.entryId });
}

const totalFiles = computed(() => (plan.value.routes || []).length + 5); // + site.css, site-runtime.js, robots, sitemap, manifest
</script>

<template>
  <div class="routes-panel">
    <div class="sf-panel-title">
      <span>CMS Route Compiler</span>
      <span class="sf-chip" title="Routes in this plan">{{ (plan.routes || []).length }} routes</span>
    </div>

    <div class="route-controls">
      <div class="route-stats">
        <button class="stat-pill" :class="{ active: kindFilter === 'all' }" @click="kindFilter = 'all'">All {{ (plan.routes || []).length }}</button>
        <button class="stat-pill" :class="{ active: kindFilter === 'static' }" @click="kindFilter = 'static'">Pages {{ counts.static }}</button>
        <button class="stat-pill" :class="{ active: kindFilter === 'collectionList' }" @click="kindFilter = 'collectionList'">Listings {{ counts.collectionList }}</button>
        <button class="stat-pill" :class="{ active: kindFilter === 'collectionDetail' }" @click="kindFilter = 'collectionDetail'">Entries {{ counts.collectionDetail }}</button>
      </div>
      <label class="check-row">
        <input v-model="includeDrafts" type="checkbox" />
        <span>Include drafts in the plan</span>
      </label>
      <p class="sf-hint">Drafts are excluded from the public export by default. “Include drafts” shows what would be added if the export option is enabled.</p>
    </div>

    <div class="sf-scroll sf-grow">
      <div v-if="(plan.routes || []).length === 0" class="sf-empty">
        <p>No routes can be compiled yet.</p>
        <p class="sf-hint mt4">A page needs a valid slug (or be the home page) to produce a route. Check the Doctor for slug issues.</p>
      </div>

      <div v-for="route in routes" :key="route.file" class="route-card" :class="route.kind">
        <div class="route-main">
          <div class="route-title sf-truncate">
            <SfIcon :name="route.kind === 'static' ? 'pages' : route.kind === 'collectionList' ? 'cms' : 'file'" :size="14" />
            {{ route.title }}
          </div>
          <div class="route-path sf-mono">{{ route.path }}</div>
          <div class="route-file sf-mono sf-faint">→ {{ route.file }}</div>
        </div>
        <div class="route-side">
          <span class="sf-chip tiny-chip" :class="{ ok: route.status === 'published', info: route.status === 'generated' }">{{ route.status }}</span>
          <div class="route-actions">
            <button class="sf-btn icon ghost small" title="Preview this route" aria-label="Preview route" @click="previewRoute(route)"><SfIcon name="eye" :size="13" /></button>
            <button class="sf-btn icon ghost small" title="Open in editor" aria-label="Open in editor" @click="revealRoute(route)"><SfIcon name="edit" :size="13" /></button>
          </div>
        </div>
      </div>

      <div v-if="(plan.skipped || []).length > 0" class="plan-section">
        <div class="plan-title warn-text"><SfIcon name="warning" :size="13" /> Skipped routes ({{ plan.skipped.length }})</div>
        <div v-for="(s, i) in plan.skipped" :key="i" class="skip-row">
          <strong>{{ s.title || s.pageId || 'Route' }}</strong> — {{ s.reason }}
        </div>
      </div>

      <div v-if="(plan.warnings || []).length > 0" class="plan-section">
        <div class="plan-title warn-text"><SfIcon name="info" :size="13" /> Compiler warnings ({{ plan.warnings.length }})</div>
        <div v-for="(w, i) in plan.warnings" :key="i" class="skip-row">{{ w }}</div>
      </div>

      <div class="plan-section output-note">
        <div class="plan-title"><SfIcon name="package" :size="13" /> Output</div>
        <p class="sf-hint">
          Each route writes an <code>index.html</code> at its path (pretty URLs, no server needed). Alongside them the export includes
          <code>assets/site.css</code>, <code>assets/site-runtime.js</code>, referenced images under <code>assets/</code>,
          <code>robots.txt</code>, <code>accessibility-report.json</code>, <code>site-manifest.json</code><template v-if="st.site?.baseUrl">, and <code>sitemap.xml</code></template>.
        </p>
        <p class="sf-hint">Internal links are rewritten to relative file paths so the ZIP works from any folder or static host.</p>
      </div>
    </div>

    <div class="routes-foot">
      <button class="sf-btn small primary" @click="store.openModal('export')"><SfIcon name="export" :size="13" /> Open export</button>
      <span class="sf-hint">The export re-runs the compiler and the Doctor before packaging.</span>
    </div>
  </div>
</template>

<style scoped>
.routes-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
}
.route-controls {
  padding: 0 10px 8px;
}
.route-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-bottom: 6px;
}
.stat-pill {
  padding: 3px 8px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--border);
  background: var(--bg-panel);
  font-size: 11px;
  font-weight: 600;
  color: var(--text-dim);
}
.stat-pill:hover {
  border-color: var(--accent);
}
.stat-pill.active {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent);
}
.check-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  margin-bottom: 4px;
}
.route-card {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 10px 6px;
  padding: 7px 9px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--bg-panel);
}
.route-card.collectionDetail {
  border-left: 3px solid var(--accent-2);
}
.route-card.collectionList {
  border-left: 3px solid var(--info);
}
.route-card.static {
  border-left: 3px solid var(--accent);
}
.route-main {
  flex: 1 1 auto;
  min-width: 0;
}
.route-title {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 12.5px;
  font-weight: 600;
}
.route-path {
  font-size: 11px;
  color: var(--text-dim);
  margin-top: 1px;
}
.route-file {
  font-size: 10px;
}
.route-side {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 3px;
  flex: 0 0 auto;
}
.route-actions {
  display: flex;
  gap: 2px;
}
.tiny-chip {
  padding: 0 5px;
  font-size: 9px;
  letter-spacing: 0.03em;
}
.plan-section {
  margin: 8px 10px 0;
  padding: 8px 9px;
  border-radius: var(--radius-md);
  border: 1px dashed var(--border);
  background: var(--bg-panel);
}
.plan-title {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  margin-bottom: 4px;
}
.skip-row {
  font-size: 11.5px;
  line-height: 1.45;
  padding: 2px 0;
  color: var(--text-dim);
}
.output-note {
  margin-bottom: 12px;
}
.routes-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-top: 1px solid var(--border);
  background: var(--bg-panel);
  flex-wrap: wrap;
}
</style>
