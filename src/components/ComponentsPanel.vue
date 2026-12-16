<script setup>
/**
 * ComponentsPanel — reusable components and their instances.
 *
 * Features:
 *   - Create component from the current selection (or from scratch)
 *   - Rename, describe, edit props (id, type, default)
 *   - Edit the component's tree in place (switches the Build tree scope)
 *   - Insert an instance on the current page; nested inserts from inside a
 *     component are cycle-checked with `wouldCreateComponentCycle`
 *   - Edit per-instance prop overrides (`{{prop}}` tokens)
 *   - See where a component is used before deleting; delete offers explicit
 *     detach semantics when instances exist.
 */
import { computed, reactive, ref, watch } from 'vue';
import { useSiteStore } from '../composables/useSiteStore.js';
import { extractBindingTokens } from '../services/CmsRenderer.js';
import SfIcon from './SfIcon.vue';

const store = useSiteStore();
const st = store.state;

const selectedId = ref(null);
const error = ref('');
const showNew = ref(false);
const newComp = reactive({ name: '' });
const propDraft = reactive({ id: '', type: 'text', default: '' });
const propError = ref('');
const confirmDelete = ref(null);
const deleteError = ref('');
const editingMeta = ref(false);
const metaDraft = reactive({ name: '', description: '' });
const insertError = ref('');

const components = computed(() => st.site?.components || []);

const selected = computed(() => components.value.find((c) => c.id === selectedId.value) || components.value[0] || null);

watch(
  () => st.selectedComponentId,
  (id) => {
    if (id && components.value.some((c) => c.id === id)) selectedId.value = id;
  },
  { immediate: true }
);

watch(
  () => components.value.length,
  () => {
    if (!selected.value) selectedId.value = components.value[0]?.id || null;
  }
);

function pick(comp) {
  selectedId.value = comp.id;
  error.value = '';
  propError.value = '';
  confirmDelete.value = null;
  deleteError.value = '';
  insertError.value = '';
  editingMeta.value = false;
  st.selectedComponentId = comp.id;
}

const usages = computed(() => (selected.value ? store.componentUsages(selected.value.id) : []));

/** Tokens actually used in the component's tree (to suggest as props). */
const usedTokens = computed(() => {
  const tokens = new Set();
  if (!selected.value) return [];
  const walk = (nodes) => {
    for (const n of nodes || []) {
      const props = n.props || {};
      for (const key of Object.keys(props)) {
        const val = props[key];
        if (typeof val === 'string') for (const t of extractBindingTokens(val)) tokens.add(t);
        else if (Array.isArray(val)) {
          for (const item of val) {
            if (item && typeof item === 'object') {
              for (const k of Object.keys(item)) if (typeof item[k] === 'string') for (const t of extractBindingTokens(item[k])) tokens.add(t);
            }
          }
        }
      }
      if (Array.isArray(n.children)) walk(n.children);
    }
  };
  walk(selected.value.tree);
  return [...tokens].sort();
});

const unusedProps = computed(() => {
  if (!selected.value) return [];
  const declared = new Set((selected.value.props || []).map((p) => p.id));
  return usedTokens.value.filter((t) => !declared.has(t));
});

const possibleNestedTargets = computed(() => {
  if (!selected.value) return [];
  return components.value.filter((c) => c.id !== selected.value.id);
});

function openNew() {
  newComp.name = '';
  error.value = '';
  showNew.value = true;
}

async function createFromScratch() {
  error.value = '';
  const name = newComp.name.trim();
  if (!name) {
    error.value = 'Give the component a name.';
    return;
  }
  // A component from scratch starts with a simple paragraph block so it is visible; created via saveComponent on a synthetic block is not possible, so build the object here through the store API.
  const res = await store.createEmptyComponent(name);
  if (!res.ok) {
    error.value = res.error;
    return;
  }
  showNew.value = false;
  selectedId.value = res.component.id;
  store.toast(`Created component “${res.component.name}”. Add blocks while it is open in Build.`, 'success', 4200);
  store.setEditingScope('component', res.component.id);
  store.setPanel('blocks');
}

async function createFromSelection() {
  const res = await store.createComponentFromSelection(newComp.name);
  if (!res.ok) {
    error.value = res.error;
    return;
  }
  showNew.value = false;
  selectedId.value = res.component.id;
}

const canUseSelection = computed(() => Boolean(st.selectedBlockId) && st.editingScope === 'page');

async function createFromSelectionClick() {
  await createFromSelection();
}

async function createScratchClick() {
  await createFromScratch();
}

function openEditMeta() {
  if (!selected.value) return;
  metaDraft.name = selected.value.name;
  metaDraft.description = selected.value.description || '';
  editingMeta.value = true;
  error.value = '';
}

async function saveMeta() {
  if (!selected.value) return;
  const res = await store.updateComponent(selected.value.id, { name: metaDraft.name, description: metaDraft.description });
  if (!res.ok) {
    error.value = res.error;
    return;
  }
  editingMeta.value = false;
}

async function addProp() {
  propError.value = '';
  if (!selected.value) return;
  const id = propDraft.id.trim();
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(id)) {
    propError.value = 'Prop id must start with a letter and contain only letters, digits, _ or -.';
    return;
  }
  if ((selected.value.props || []).some((p) => p.id === id)) {
    propError.value = `Prop “${id}” already exists.`;
    return;
  }
  const next = [...(selected.value.props || []).map((p) => ({ ...p })), { id, type: propDraft.type, default: propDraft.default }];
  const res = await store.updateComponent(selected.value.id, { props: next });
  if (!res.ok) {
    propError.value = res.error;
    return;
  }
  propDraft.id = '';
  propDraft.default = '';
  store.toast(`Added prop “${id}”. Use {{${id}}} in text props.`, 'success', 3600);
}

async function updateProp(prop, patch) {
  if (!selected.value) return;
  const next = (selected.value.props || []).map((p) => (p.id === prop.id ? { ...p, ...patch } : { ...p }));
  await store.updateComponent(selected.value.id, { props: next });
}

async function removeProp(prop) {
  if (!selected.value) return;
  const next = (selected.value.props || []).filter((p) => p.id !== prop.id).map((p) => ({ ...p }));
  await store.updateComponent(selected.value.id, { props: next });
}

function addSuggestedProp(token) {
  propDraft.id = token;
  propDraft.type = 'text';
  propDraft.default = '';
}

function editTree() {
  if (!selected.value) return;
  store.setEditingScope('component', selected.value.id);
  store.setPanel('blocks');
}

async function insertIntoPage() {
  insertError.value = '';
  if (!selected.value) return;
  if (!st.selectedPageId) {
    insertError.value = 'Open a page first, then insert.';
    return;
  }
  const res = await store.insertComponent(selected.value.id, st.selectedPageId, {}, {});
  if (!res.ok) {
    insertError.value = res.error;
    return;
  }
  store.setPanel('blocks');
  store.toast(`Inserted “${selected.value.name}” on “${store.activePage?.title || 'page'}”.`, 'success');
}

/** Nested insertion while editing a component (cycle-checked). */
const nestedTarget = ref('');
const nestedError = ref('');
async function insertNested() {
  nestedError.value = '';
  if (!selected.value || !nestedTarget.value) return;
  const cycle = store.wouldCreateComponentCycle(selected.value.id, nestedTarget.value);
  if (cycle) {
    nestedError.value = cycle;
    return;
  }
  const res = await store.addComponentBlock(selected.value.id, null, 'componentInstance', { componentId: nestedTarget.value, overrides: {} });
  if (!res.ok) {
    nestedError.value = res.error;
    return;
  }
  nestedTarget.value = '';
  store.toast('Inserted nested component instance.', 'success');
}

async function askDelete() {
  deleteError.value = '';
  if (!selected.value) return;
  const res = await store.deleteComponent(selected.value.id);
  if (!res.ok) {
    if (res.needsConfirm) {
      confirmDelete.value = { component: selected.value, usages: res.usages, message: res.error };
      return;
    }
    deleteError.value = res.error;
    return;
  }
  selectedId.value = components.value[0]?.id || null;
  store.toast(`Deleted component “${selected.value?.name || ''}”.`, 'success');
}

async function confirmDetachDelete() {
  if (!confirmDelete.value) return;
  const comp = confirmDelete.value.component;
  const res = await store.deleteComponent(comp.id, { detach: true });
  if (!res.ok) {
    deleteError.value = res.error;
    return;
  }
  confirmDelete.value = null;
  selectedId.value = components.value[0]?.id || null;
  store.toast(`Deleted component “${comp.name}” and detached ${res.detached} instance(s).`, 'success', 4200);
}

// Per-instance overrides live in the Inspector (EditBlock), not here.
</script>

<template>
  <div class="components-panel">
    <div class="sf-panel-title">
      <span>Components</span>
      <button class="sf-btn small primary" title="Create a reusable component" @click="openNew"><SfIcon name="plus" :size="13" /> New</button>
    </div>

    <div class="sf-scroll sf-grow">
      <div v-if="components.length === 0" class="sf-empty">
        <p>No reusable components yet.</p>
        <p class="mt4">Select one or more blocks on a page and press <strong>Save as component</strong> in the tree toolbar — or create an empty component here.</p>
      </div>

      <div v-for="comp in components" :key="comp.id" class="comp-item" :class="{ active: selected?.id === comp.id }">
        <button class="comp-row" @click="pick(comp)">
          <SfIcon name="components" :size="15" />
          <span class="sf-grow sf-truncate">{{ comp.name }}</span>
          <span class="sf-chip tiny-chip" :title="`${(comp.props || []).length} prop(s)`">{{ (comp.props || []).length }} props</span>
          <span class="sf-chip tiny-chip" :title="`${store.componentUsages(comp.id).length} instance(s)`">{{ store.componentUsages(comp.id).length }} uses</span>
        </button>

        <div v-if="selected?.id === comp.id" class="comp-detail">
          <template v-if="!editingMeta">
            <p v-if="comp.description" class="sf-hint mb8">{{ comp.description }}</p>
            <div class="row gap mb8">
              <button class="sf-btn small" @click="editTree"><SfIcon name="edit" :size="13" /> Edit content tree</button>
              <button class="sf-btn small" @click="openEditMeta">Rename</button>
              <button class="sf-btn small danger" @click="askDelete"><SfIcon name="trash" :size="13" /> Delete</button>
            </div>
          </template>
          <template v-else>
            <div class="sf-field">
              <label :for="`cn-${comp.id}`">Name</label>
              <input :id="`cn-${comp.id}`" v-model="metaDraft.name" class="sf-input" maxlength="80" />
            </div>
            <div class="sf-field">
              <label :for="`cd-${comp.id}`">Description (optional)</label>
              <input :id="`cd-${comp.id}`" v-model="metaDraft.description" class="sf-input" maxlength="240" />
            </div>
            <div class="row gap mb8">
              <button class="sf-btn primary small" @click="saveMeta">Save</button>
              <button class="sf-btn small" @click="editingMeta = false">Cancel</button>
            </div>
          </template>
          <p v-if="error" class="sf-error mb8" role="alert">{{ error }}</p>

          <!-- props -->
          <div class="subhead">Props</div>
          <div v-for="prop in comp.props || []" :key="prop.id" class="prop-row">
            <span class="sf-mono prop-id">{{ prop.id }}</span>
            <select class="sf-select small-select" :value="prop.type" aria-label="Prop type" @change="updateProp(prop, { type: $event.target.value })">
              <option value="text">text</option>
              <option value="url">url</option>
              <option value="number">number</option>
              <option value="boolean">boolean</option>
              <option value="image">image</option>
            </select>
            <input class="sf-input small-input" :value="prop.default" placeholder="default" aria-label="Prop default value" @change="updateProp(prop, { default: $event.target.value })" />
            <button class="sf-btn icon ghost small danger" title="Remove prop" aria-label="Remove prop" @click="removeProp(prop)"><SfIcon name="close" :size="12" /></button>
          </div>
          <div v-if="(comp.props || []).length === 0" class="sf-hint mb8">No props yet. Use <code v-pre>{{token}}</code> inside the component's text props to create overridable values.</div>

          <div v-if="unusedProps.length > 0" class="suggest-row">
            <span class="sf-hint">Used in content but not declared:</span>
            <button v-for="t in unusedProps" :key="t" class="sf-chip accent" :title="`Add prop ${t}`" @click="addSuggestedProp(t)">{{ t }} +</button>
          </div>

          <div class="prop-add">
            <input v-model="propDraft.id" class="sf-input small-input" placeholder="propId" maxlength="40" aria-label="New prop id" @keyup.enter="addProp" />
            <select v-model="propDraft.type" class="sf-select small-select" aria-label="New prop type">
              <option value="text">text</option>
              <option value="url">url</option>
              <option value="number">number</option>
              <option value="boolean">boolean</option>
              <option value="image">image</option>
            </select>
            <input v-model="propDraft.default" class="sf-input small-input" placeholder="default" aria-label="New prop default" @keyup.enter="addProp" />
            <button class="sf-btn small primary" @click="addProp">Add</button>
          </div>
          <p v-if="propError" class="sf-error">{{ propError }}</p>

          <!-- insert -->
          <div class="subhead">Insert</div>
          <div class="row gap">
            <button class="sf-btn small primary" :disabled="!st.selectedPageId" title="Insert an instance on the current page" @click="insertIntoPage">
              <SfIcon name="plus" :size="13" /> Insert on page
            </button>
          </div>
          <p class="sf-hint mt4">The instance is added after the selected block (or at the end of the page). Edit overrides in the Design inspector once selected.</p>
          <p v-if="insertError" class="sf-error">{{ insertError }}</p>

          <template v-if="possibleNestedTargets.length > 0">
            <div class="subhead">Nest another component</div>
            <div class="row gap">
              <select v-model="nestedTarget" class="sf-select small-select sf-grow" aria-label="Component to nest">
                <option value="">Choose a component…</option>
                <option v-for="t in possibleNestedTargets" :key="t.id" :value="t.id">{{ t.name }}</option>
              </select>
              <button class="sf-btn small" :disabled="!nestedTarget" @click="insertNested">Add instance</button>
            </div>
            <p class="sf-hint mt4">Circular references are rejected automatically (a component can never contain itself, directly or indirectly).</p>
            <p v-if="nestedError" class="sf-error">{{ nestedError }}</p>
          </template>

          <!-- usages -->
          <div class="subhead">Used in ({{ usages.length }})</div>
          <div v-if="usages.length === 0" class="sf-hint">Not used anywhere yet.</div>
          <ul v-else class="usage-list">
            <li v-for="u in usages" :key="`${u.kind}-${u.id}-${u.blockId}`">
              <span class="sf-chip tiny-chip">{{ u.kind }}</span>
              <span class="sf-truncate">{{ u.label }}</span>
              <button class="sf-btn ghost small" title="Go to this block" @click="store.reveal(u.kind === 'page' ? { pageId: u.id, blockId: u.blockId } : { componentId: u.id, blockId: u.blockId })">Go</button>
            </li>
          </ul>

          <div v-if="confirmDelete" class="sf-banner error mt8">
            <SfIcon name="warning" :size="14" />
            <div class="sf-grow">
              <div>{{ confirmDelete.message }}</div>
              <ul class="usage-list mt4">
                <li v-for="u in confirmDelete.usages" :key="`${u.kind}-${u.id}-${u.blockId}`">
                  <span class="sf-chip tiny-chip">{{ u.kind }}</span> <span class="sf-truncate">{{ u.label }}</span>
                </li>
              </ul>
              <div class="row gap mt8">
                <button class="sf-btn danger small" @click="confirmDetachDelete">Detach instances and delete</button>
                <button class="sf-btn small" @click="confirmDelete = null">Cancel</button>
              </div>
            </div>
          </div>
          <p v-if="deleteError" class="sf-error mt4">{{ deleteError }}</p>
        </div>
      </div>
    </div>

    <!-- New component modal -->
    <div v-if="showNew" class="sf-modal-backdrop" role="dialog" aria-modal="true" aria-label="New component" @click.self="showNew = false">
      <div class="sf-modal" style="width: min(440px, 100%)">
        <div class="sf-modal-head">
          <span>New component</span>
          <button class="sf-btn icon ghost small" aria-label="Close" @click="showNew = false"><SfIcon name="close" :size="14" /></button>
        </div>
        <div class="sf-modal-body">
          <div class="sf-field">
            <label for="ncomp-name">Component name</label>
            <input id="ncomp-name" v-model="newComp.name" class="sf-input" placeholder="Article Card" maxlength="80" autofocus @keyup.enter="createFromScratchClick" />
          </div>
          <div class="sf-banner info">
            <SfIcon name="info" :size="14" />
            <div>
              Start from scratch (a component with a starting paragraph you then edit in Build), or turn the currently selected page block into the component.
            </div>
          </div>
          <div class="row gap mt8">
            <button class="sf-btn primary" @click="createScratchClick"><SfIcon name="plus" :size="13" /> Create empty component</button>
            <button class="sf-btn" :disabled="!canUseSelection" :title="canUseSelection ? 'Use the block selected on the current page' : 'Select a block on a page first'" @click="createFromSelectionClick">
              <SfIcon name="components" :size="13" /> Use selected block
            </button>
          </div>
          <p v-if="error" class="sf-error mt8" role="alert">{{ error }}</p>
        </div>
        <div class="sf-modal-foot">
          <button class="sf-btn" @click="showNew = false">Cancel</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.components-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
}
.comp-item {
  border-bottom: 1px solid var(--border);
}
.comp-row {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 8px 10px;
  text-align: left;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
}
.comp-row:hover {
  background: var(--bg-hover);
}
.comp-item.active > .comp-row {
  background: var(--accent-soft);
  color: var(--accent);
}
.comp-detail {
  padding: 4px 10px 12px;
  background: var(--bg-panel);
  border-top: 1px dashed var(--border);
}
.subhead {
  margin: 10px 0 5px;
  font-size: 10.5px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-faint);
}
.row.gap {
  gap: 6px;
  flex-wrap: wrap;
}
.tiny-chip {
  padding: 0 5px;
  font-size: 9.5px;
}
.prop-row {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-bottom: 4px;
}
.prop-id {
  flex: 0 0 78px;
  font-size: 11.5px;
  color: var(--accent);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.small-select {
  min-height: 26px;
  padding: 2px 4px;
  font-size: 11.5px;
  width: auto;
  flex: 0 0 auto;
}
.small-input {
  min-height: 26px;
  padding: 2px 6px;
  font-size: 11.5px;
  min-width: 0;
}
.prop-add {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
  margin-top: 6px;
}
.prop-add .small-input {
  flex: 1 1 70px;
}
.suggest-row {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  margin-bottom: 4px;
}
.usage-list {
  list-style: none;
  margin: 0;
  padding: 0;
  font-size: 11.5px;
}
.usage-list li {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 3px 0;
  border-bottom: 1px dashed var(--border);
}
.sf-error {
  font-size: 11px;
}
</style>
