<script>
/**
 * BlockTree — renders the structure tree of the current page or component.
 *
 * The recursive node is a render-function component declared in this file
 * (same SFC) so the tree can nest arbitrarily deep without adding another
 * component file. Drag state + collapse state live in a small reactive object
 * shared between the panel and its nodes (the workspace is a singleton).
 */
import { defineComponent, h, reactive, resolveComponent } from 'vue';
import { BLOCK_CATALOG, isContainerType } from '../services/SiteSchema.js';

const treeUi = reactive({
  collapsed: new Set(),
  drag: { blockId: null, overId: null, position: null },
});

function labelFor(node, site) {
  const cat = BLOCK_CATALOG[node.type];
  const p = node.props || {};
  let extra = '';
  if (node.type === 'heading' || node.type === 'paragraph') extra = (p.text || '').slice(0, 30);
  else if (node.type === 'button' || node.type === 'link') extra = p.label || '';
  else if (node.type === 'image') extra = p.alt || '';
  else if (node.type === 'quote') extra = (p.text || '').slice(0, 26);
  else if (node.type === 'collectionList') extra = p.heading || '';
  else if (node.type === 'navigation' || node.type === 'footer') extra = p.brand || p.text || '';
  else if (node.type === 'componentInstance') {
    const comp = (site?.components || []).find((c) => c.id === p.componentId);
    extra = comp ? comp.name : 'missing component';
  } else if (node.type === 'spacer') extra = `${p.sizePx || 0}px`;
  else if (node.type === 'richText') extra = `${(p.nodes || []).length} node${(p.nodes || []).length === 1 ? '' : 's'}`;
  const base = cat?.label || node.type;
  return extra ? `${base} · ${extra}` : base;
}

const BlockTreeNode = defineComponent({
  name: 'BlockTreeNode',
  props: {
    node: { type: Object, required: true },
    store: { type: Object, required: true },
  },
  setup(props) {
    return () => {
      const { node, store } = props;
      const st = store.state;
      const Icon = resolveComponent('SfIcon');
      const children = Array.isArray(node.children) ? node.children : [];
      const isContainer = isContainerType(node.type);
      const selected = st.selectedBlockId === node.id;
      const isCollapsed = treeUi.collapsed.has(node.id);
      const drop = treeUi.drag.overId === node.id ? treeUi.drag.position : null;

      const rowKids = [];
      if (isContainer) {
        rowKids.push(
          h(
            'button',
            {
              class: ['tree-caret', { open: !isCollapsed }],
              type: 'button',
              'aria-label': isCollapsed ? 'Expand container' : 'Collapse container',
              onClick: (e) => {
                e.stopPropagation();
                const next = new Set(treeUi.collapsed);
                if (next.has(node.id)) next.delete(node.id);
                else next.add(node.id);
                treeUi.collapsed = next;
              },
            },
            [h(Icon, { name: 'chevronRight', size: 11 })]
          )
        );
      } else {
        rowKids.push(h('span', { class: 'tree-caret' }));
      }
      rowKids.push(h('span', { class: 'tree-icon' }, [h(Icon, { name: node.type, size: 15 })]));
      rowKids.push(h('span', { class: 'tree-label' }, labelFor(node, st.site)));
      if (node.type === 'componentInstance') {
        rowKids.push(h('span', { class: 'tree-meta', title: 'Reusable component instance' }, '◇'));
      }
      if (children.length > 0) rowKids.push(h('span', { class: 'tree-meta' }, String(children.length)));

      const row = h(
        'div',
        {
          class: [
            'tree-row',
            {
              selected,
              'drop-into': drop === 'into',
              'drop-before': drop === 'before',
              'drop-after': drop === 'after',
            },
          ],
          role: 'treeitem',
          'aria-selected': selected ? 'true' : 'false',
          'aria-expanded': isContainer ? String(!isCollapsed) : undefined,
          tabindex: selected ? 0 : -1,
          draggable: 'true',
          title: BLOCK_CATALOG[node.type]?.description || node.type,
          onClick: (e) => {
            e.stopPropagation();
            st.selectedBlockId = node.id;
          },
          onKeydown: (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              st.selectedBlockId = node.id;
            }
          },
          onDragstart: (e) => {
            treeUi.drag = { blockId: node.id, overId: null, position: null };
            try {
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', node.id);
            } catch { /* ignore */ }
          },
          onDragover: (e) => {
            const dragging = treeUi.drag.blockId;
            if (!dragging || dragging === node.id) return;
            e.preventDefault();
            const rect = e.currentTarget.getBoundingClientRect();
            const ratio = (e.clientY - rect.top) / Math.max(1, rect.height);
            let position;
            if (isContainer && ratio > 0.28 && ratio < 0.72) position = 'into';
            else if (ratio < 0.5) position = 'before';
            else position = 'after';
            treeUi.drag = { ...treeUi.drag, overId: node.id, position };
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
          },
          onDragleave: () => {
            if (treeUi.drag.overId === node.id) treeUi.drag = { ...treeUi.drag, overId: null, position: null };
          },
          onDrop: async (e) => {
            e.preventDefault();
            e.stopPropagation();
            const { blockId, position } = treeUi.drag;
            treeUi.drag = { blockId: null, overId: null, position: null };
            if (!blockId || blockId === node.id || !position) return;
            const ops = st.editingScope === 'component' ? { componentId: st.selectedComponentId } : { pageId: st.selectedPageId };
            if (position === 'into') {
              await store.moveBlock(blockId, { parentId: node.id, index: null }, ops);
              return;
            }
            const locate = (list, parentId) => {
              for (let i = 0; i < list.length; i += 1) {
                if (list[i].id === node.id) return { parentId, index: i };
                if (Array.isArray(list[i].children)) {
                  const hit = locate(list[i].children, list[i].id);
                  if (hit) return hit;
                }
              }
              return null;
            };
            const loc = locate(store.activeTree || [], null);
            if (!loc) return;
            await store.moveBlock(blockId, { parentId: loc.parentId, index: position === 'before' ? loc.index : loc.index + 1 }, ops);
          },
        },
        rowKids
      );

      const out = [row];
      if (isContainer && !isCollapsed) {
        if (children.length > 0) {
          out.push(
            h(
              'div',
              { class: 'tree-children', role: 'group' },
              children.map((child) => h(BlockTreeNode, { node: child, store, key: child.id }))
            )
          );
        } else {
          out.push(h('div', { class: 'tree-empty-hint' }, 'Empty container — drop blocks here or add one from Blocks.'));
        }
      }
      return h('div', { class: 'tree-node' }, out);
    };
  },
});

export default { components: { BlockTreeNode } };
</script>

<script setup>
import { computed, ref, watch } from 'vue';
import { useSiteStore } from '../composables/useSiteStore.js';
import SfIcon from './SfIcon.vue';

const store = useSiteStore();
const st = store.state;

const tree = computed(() => store.activeTree || []);
const isComponentScope = computed(() => st.editingScope === 'component');
const scopeLabel = computed(() => {
  if (isComponentScope.value) return store.activeComponent ? `Component · ${store.activeComponent.name}` : 'Component';
  return store.activePage ? `Page · ${store.activePage.title}` : 'Page';
});
const hasSelection = computed(() => Boolean(st.selectedBlockId));
const blockOps = computed(() => (isComponentScope.value ? { componentId: st.selectedComponentId } : { pageId: st.selectedPageId }));

function expandAll() {
  treeUi.collapsed = new Set();
}

function collapseAll() {
  const next = new Set();
  const walk = (nodes) => {
    for (const n of nodes || []) {
      if (Array.isArray(n.children) && n.children.length > 0) next.add(n.id);
      if (Array.isArray(n.children)) walk(n.children);
    }
  };
  walk(tree.value);
  treeUi.collapsed = next;
}

function onDropAtRoot(event) {
  event.preventDefault();
  const { blockId } = treeUi.drag;
  treeUi.drag = { blockId: null, overId: null, position: null };
  if (!blockId) return;
  store.moveBlock(blockId, { parentId: null, index: null }, blockOps.value);
}

async function moveSelected(direction) {
  if (!st.selectedBlockId) return;
  const res = await store.nudgeBlock(st.selectedBlockId, direction, blockOps.value);
  if (!res.ok && res.error) store.toast(res.error, 'muted', 2200);
}

async function duplicateSelected() {
  if (!st.selectedBlockId) return;
  await store.duplicateBlock(st.selectedBlockId, blockOps.value);
}

async function deleteSelected() {
  if (!st.selectedBlockId) return;
  await store.deleteBlock(st.selectedBlockId, blockOps.value);
}

const wrapMenuOpen = ref(false);
const wrapTypes = [
  { id: 'section', label: 'Section' },
  { id: 'container', label: 'Container' },
  { id: 'stack', label: 'Stack' },
  { id: 'grid', label: 'Grid' },
];

async function wrapSelected(type) {
  wrapMenuOpen.value = false;
  if (!st.selectedBlockId) return;
  const res = await store.wrapBlock(st.selectedBlockId, type, blockOps.value);
  if (!res.ok && res.error) store.toast(res.error, 'error');
}

async function saveSelectedAsComponent() {
  if (!st.selectedBlockId || isComponentScope.value) return;
  const name = window.prompt('Component name', 'New Component');
  if (!name) return;
  await store.saveComponent([st.selectedBlockId], { name }, { pageId: st.selectedPageId, replaceWithInstance: true });
}

watch(
  () => [st.editingScope, st.selectedPageId, st.selectedComponentId],
  () => {
    treeUi.collapsed = new Set();
    treeUi.drag = { blockId: null, overId: null, position: null };
    wrapMenuOpen.value = false;
  }
);
</script>

<template>
  <div class="block-tree" role="tree" :aria-label="`Block structure for ${scopeLabel}`">
    <div class="sf-panel-title">
      <span class="sf-truncate" :title="scopeLabel">{{ scopeLabel }}</span>
      <span class="row-actions">
        <button class="sf-btn icon ghost small" title="Expand all" aria-label="Expand all blocks" @click="expandAll"><SfIcon name="chevronDown" :size="13" /></button>
        <button class="sf-btn icon ghost small" title="Collapse all" aria-label="Collapse all blocks" @click="collapseAll"><SfIcon name="chevronUp" :size="13" /></button>
      </span>
    </div>

    <div v-if="isComponentScope" class="component-scope-note">
      <SfIcon name="components" :size="13" />
      <span>Editing <strong>{{ store.activeComponent?.name }}</strong> — changes apply everywhere this component is used.</span>
      <button class="sf-btn small" @click="store.setEditingScope('page')">Back to page</button>
    </div>

    <div class="tree sf-scroll sf-grow" @dragover.prevent @drop="onDropAtRoot">
      <div v-if="tree.length === 0" class="sf-empty">
        <p>This {{ isComponentScope ? 'component' : 'page' }} has no blocks yet.</p>
        <p class="mt4">Pick a block in the <strong>Blocks</strong> panel to start building.</p>
      </div>
      <BlockTreeNode v-for="node in tree" :key="node.id" :node="node" :store="store" />
    </div>

    <div class="tree-actions">
      <button class="sf-btn small" :disabled="!hasSelection" title="Move up (Alt+↑)" @click="moveSelected('up')"><SfIcon name="arrowUp" :size="13" /> Up</button>
      <button class="sf-btn small" :disabled="!hasSelection" title="Move down (Alt+↓)" @click="moveSelected('down')"><SfIcon name="arrowDown" :size="13" /> Down</button>
      <button class="sf-btn small" :disabled="!hasSelection" title="Duplicate (Ctrl+D)" @click="duplicateSelected"><SfIcon name="copy" :size="13" /> Duplicate</button>
      <div class="wrap-wrap">
        <button class="sf-btn small" :disabled="!hasSelection" title="Wrap in a container" @click="wrapMenuOpen = !wrapMenuOpen">
          <SfIcon name="layers" :size="13" /> Wrap
        </button>
        <div v-if="wrapMenuOpen && hasSelection" class="wrap-menu">
          <button v-for="t in wrapTypes" :key="t.id" class="sf-btn small ghost block" @click="wrapSelected(t.id)">{{ t.label }}</button>
        </div>
      </div>
      <button class="sf-btn small" :disabled="!hasSelection || isComponentScope" :title="isComponentScope ? 'Save from a page instead' : 'Turn the selected block into a reusable component'" @click="saveSelectedAsComponent">
        <SfIcon name="components" :size="13" /> Save as component
      </button>
      <button class="sf-btn small danger" :disabled="!hasSelection" title="Delete (Del)" @click="deleteSelected"><SfIcon name="trash" :size="13" /> Delete</button>
    </div>
  </div>
</template>

<style scoped>
.block-tree {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
}
.row-actions {
  display: inline-flex;
  gap: 2px;
}
.component-scope-note {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin: 0 8px 6px;
  padding: 6px 8px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--accent-2);
  background: var(--accent-2-soft);
  font-size: 11.5px;
  line-height: 1.4;
}
.wrap-wrap {
  position: relative;
}
.wrap-menu {
  position: absolute;
  left: 0;
  bottom: calc(100% + 4px);
  z-index: 80;
  min-width: 120px;
  padding: 4px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-strong);
  background: var(--bg-panel);
  box-shadow: var(--shadow);
}
</style>
