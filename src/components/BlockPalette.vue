<script setup>
/**
 * BlockPalette — the block catalog, grouped, with one-click insert.
 *
 * Insertion rules:
 *   - If a container block is selected, the new block is inserted inside it.
 *   - If a leaf block is selected, the new block is inserted after it (same parent).
 *   - Otherwise it is appended to the root of the current page or component.
 * Every block type in BLOCK_CATALOG is offered (componentInstance is inserted
 * via the Components panel so circular references are checked there).
 */
import { computed, ref } from 'vue';
import { useSiteStore } from '../composables/useSiteStore.js';
import { BLOCK_CATALOG, isContainerType } from '../services/SiteSchema.js';
import SfIcon from './SfIcon.vue';

const store = useSiteStore();
const st = store.state;

const filter = ref('');

const INSERTABLE = Object.keys(BLOCK_CATALOG).filter((t) => t !== 'componentInstance');

const groups = computed(() => {
  const q = filter.value.trim().toLowerCase();
  const out = new Map();
  for (const type of INSERTABLE) {
    const def = BLOCK_CATALOG[type];
    if (q && !def.label.toLowerCase().includes(q) && !def.description.toLowerCase().includes(q) && !def.group.toLowerCase().includes(q)) continue;
    if (!out.has(def.group)) out.set(def.group, []);
    out.get(def.group).push({ type, ...def });
  }
  return [...out.entries()].map(([group, items]) => ({ group, items }));
});

const scopeLabel = computed(() => {
  if (st.editingScope === 'component') return store.activeComponent ? `component "${store.activeComponent.name}"` : 'component';
  return store.activePage ? `page "${store.activePage.title}"` : 'page';
});

const scopeEmpty = computed(() => !store.activeTree);

const insertionHint = computed(() => {
  if (scopeEmpty.value) return 'Open a page or component first.';
  const sel = store.selectedBlockInfo;
  if (!sel) return `New blocks are appended to the end of ${scopeLabel.value}.`;
  const label = BLOCK_CATALOG[sel.node.type]?.label || sel.node.type;
  if (isContainerType(sel.node.type)) return `New blocks are added inside the selected ${label}.`;
  return `New blocks are added after the selected ${label}. Select a container (Section, Container, Stack, Grid) to add inside it.`;
});

async function insert(type) {
  if (!store.activeTree) return;
  const isComponent = st.editingScope === 'component';
  const sel = store.selectedBlockInfo;
  let parentId = null;
  let index = null;
  if (sel) {
    if (isContainerType(sel.node.type)) {
      parentId = sel.node.id;
    } else {
      parentId = sel.parent ? sel.parent.id : null;
      // Insert directly after the selected leaf.
      index = sel.index + 1;
    }
  }
  const res = await store.addBlock(
    isComponent ? null : st.selectedPageId,
    parentId,
    type,
    defaultPropsFor(type),
    { index, ...(isComponent ? { componentId: st.selectedComponentId } : {}) }
  );
  if (!res.ok && res.error) store.toast(res.error, 'error');
}

/** Sensible initial props so an inserted block looks right immediately. */
function defaultPropsFor(type) {
  switch (type) {
    case 'heading':
      return { text: 'New heading', level: 2 };
    case 'paragraph':
      return { text: 'Write a short paragraph here.' };
    case 'button':
      return { label: 'Get started', href: '/', variant: 'primary' };
    case 'link':
      return { label: 'Read more', href: '/' };
    case 'collectionList':
      return { collectionId: st.selectedCollectionId || st.site?.collections[0]?.id || '', heading: '' };
    default:
      return {};
  }
}

function insertDisabled(type) {
  if (!store.activeTree) return true;
  if (type === 'collectionList') {
    // Collection list needs at least one collection; the compiler tolerates a dangling ref but it is a doctor error.
    return (st.site?.collections || []).length === 0;
  }
  return false;
}

function disabledReason(type) {
  if (type === 'collectionList' && (st.site?.collections || []).length === 0) return 'Create a collection in the CMS panel first.';
  return '';
}
</script>

<template>
  <div class="block-palette">
    <div class="sf-panel-title">
      <span>Blocks</span>
      <span class="sf-chip" title="All block types come from the validated block catalog">{{ INSERTABLE.length }} types</span>
    </div>

    <div class="palette-search">
      <SfIcon name="search" :size="14" />
      <input v-model="filter" class="sf-input" type="search" placeholder="Filter blocks…" aria-label="Filter block types" />
    </div>

    <p class="palette-hint" :class="{ warn: !store.activeTree }">{{ insertionHint }}</p>

    <div class="sf-scroll sf-grow">
      <div v-for="g in groups" :key="g.group" class="palette-group">
        <h4>{{ g.group }}</h4>
        <div class="palette-grid">
          <button
            v-for="item in g.items"
            :key="item.type"
            class="palette-item"
            :disabled="insertDisabled(item.type)"
            :title="disabledReason(item.type) || item.description"
            @click="insert(item.type)"
          >
            <SfIcon :name="item.type" :size="15" />
            <span class="sf-truncate">{{ item.label }}</span>
          </button>
        </div>
      </div>
      <div v-if="groups.length === 0" class="sf-empty">No block types match “{{ filter }}”.</div>
    </div>
  </div>
</template>

<style scoped>
.block-palette {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
}
.palette-search {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 10px 8px;
  color: var(--text-faint);
}
.palette-search input {
  min-height: 28px;
}
.palette-hint {
  margin: 0 10px 8px;
  font-size: 11px;
  line-height: 1.4;
  color: var(--text-faint);
}
.palette-hint.warn {
  color: var(--warn);
}
.palette-item:disabled {
  opacity: 0.45;
}
</style>
