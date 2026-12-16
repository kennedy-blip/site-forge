<script setup>
/**
 * CommandPalette — Ctrl+K launcher.
 *
 * Searches the site content (pages, blocks, components, collections, entries,
 * assets via `store.search`) and offers workspace commands. Selecting a result
 * reveals it in the editor; selecting a command runs it.
 */
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useSiteStore, THEMES } from '../composables/useSiteStore.js';
import SfIcon from './SfIcon.vue';

const store = useSiteStore();
const st = store.state;

const query = ref('');
const active = ref(0);
const inputRef = ref(null);

const KIND_LABEL = {
  page: 'Page',
  'page-seo': 'Page SEO',
  block: 'Block',
  component: 'Component',
  collection: 'Collection',
  field: 'Field',
  entry: 'Entry',
  asset: 'Asset',
  command: 'Command',
};

function commands() {
  const list = [
    { kind: 'command', id: 'cmd-panel-blocks', label: 'Open Blocks panel', context: 'Workspace', run: () => store.setPanel('blocks') },
    { kind: 'command', id: 'cmd-panel-pages', label: 'Open Pages panel', context: 'Workspace', run: () => store.setPanel('pages') },
    { kind: 'command', id: 'cmd-panel-cms', label: 'Open CMS Collections', context: 'Workspace', run: () => store.setPanel('cms') },
    { kind: 'command', id: 'cmd-panel-components', label: 'Open Components panel', context: 'Workspace', run: () => store.setPanel('components') },
    { kind: 'command', id: 'cmd-panel-assets', label: 'Open Assets library', context: 'Workspace', run: () => store.setPanel('assets') },
    { kind: 'command', id: 'cmd-tab-design', label: 'Inspector: Design', context: 'Workspace', run: () => store.setInspectorTab('design') },
    { kind: 'command', id: 'cmd-tab-doctor', label: 'Inspector: Site Integrity Doctor', context: 'Workspace', run: () => store.setInspectorTab('doctor') },
    { kind: 'command', id: 'cmd-tab-a11y', label: 'Inspector: Accessibility', context: 'Workspace', run: () => store.setInspectorTab('a11y') },
    { kind: 'command', id: 'cmd-tab-bp', label: 'Inspector: Breakpoint parity', context: 'Workspace', run: () => store.setInspectorTab('breakpoints') },
    { kind: 'command', id: 'cmd-tab-routes', label: 'Inspector: CMS routes', context: 'Workspace', run: () => store.setInspectorTab('routes') },
    { kind: 'command', id: 'cmd-tab-revisions', label: 'Inspector: Revisions', context: 'Workspace', run: () => store.setInspectorTab('revisions') },
    { kind: 'command', id: 'cmd-preview-desktop', label: 'Preview at Desktop (1440px)', context: 'Preview', run: () => (store.toggleApkFrame(false), store.setPreviewMode('desktop')) },
    { kind: 'command', id: 'cmd-preview-tablet', label: 'Preview at Tablet (768px)', context: 'Preview', run: () => (store.toggleApkFrame(false), store.setPreviewMode('tablet')) },
    { kind: 'command', id: 'cmd-preview-mobile', label: 'Preview at Mobile (390px)', context: 'Preview', run: () => (store.toggleApkFrame(false), store.setPreviewMode('mobile')) },
    { kind: 'command', id: 'cmd-preview-apk', label: 'Preview in APK frame', context: 'Preview', run: () => store.toggleApkFrame(true) },
    { kind: 'command', id: 'cmd-export', label: 'Export static site…', context: 'Export', run: () => store.openModal('export') },
    { kind: 'command', id: 'cmd-apk', label: 'Open Android APK Download Hub', context: 'Export', run: () => store.openModal('apk') },
    { kind: 'command', id: 'cmd-settings', label: 'Open Settings', context: 'Workspace', run: () => store.openModal('settings') },
    { kind: 'command', id: 'cmd-shortcuts', label: 'Show keyboard shortcuts', context: 'Help', run: () => store.openModal('shortcuts') },
    { kind: 'command', id: 'cmd-undo', label: 'Undo', context: 'History', run: () => store.undo() },
    { kind: 'command', id: 'cmd-redo', label: 'Redo', context: 'History', run: () => store.redo() },
    { kind: 'command', id: 'cmd-revision', label: 'Save a named revision…', context: 'History', run: () => store.setInspectorTab('revisions') },
    { kind: 'command', id: 'cmd-doctor-run', label: 'Run the Site Integrity Doctor', context: 'Checks', run: () => store.runDoctor() },
  ];
  for (const t of THEMES) {
    list.push({ kind: 'command', id: `cmd-theme-${t.id}`, label: `Theme: ${t.label}`, context: 'Appearance', run: () => store.setTheme(t.id) });
  }
  return list;
}

const results = computed(() => {
  const q = query.value.trim();
  const cmds = commands();
  if (!q) {
    return cmds.slice(0, 14);
  }
  const lower = q.toLowerCase();
  const matchedCmds = cmds.filter((c) => c.label.toLowerCase().includes(lower) || (c.context || '').toLowerCase().includes(lower));
  const siteHits = store.search(q);
  return [...matchedCmds.slice(0, 8), ...siteHits];
});

watch(results, () => {
  active.value = 0;
});

function close() {
  st.ui.paletteOpen = false;
  query.value = '';
  active.value = 0;
}

async function choose(item) {
  if (!item) return;
  close();
  if (item.kind === 'command') {
    item.run();
    return;
  }
  if (item.pageId && item.kind === 'page') {
    store.reveal({ pageId: item.pageId });
    return;
  }
  if (item.blockId) {
    store.reveal({ pageId: item.pageId, blockId: item.blockId });
    return;
  }
  if (item.componentId) {
    store.reveal({ componentId: item.componentId });
    return;
  }
  if (item.entryId) {
    store.reveal({ collectionId: item.collectionId, entryId: item.entryId });
    return;
  }
  if (item.collectionId) {
    store.reveal({ collectionId: item.collectionId });
    return;
  }
  if (item.assetId) {
    store.reveal({ assetId: item.assetId });
    return;
  }
  if (item.pageId) store.reveal({ pageId: item.pageId });
}

function onKeydown(e) {
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    active.value = Math.min(results.value.length - 1, active.value + 1);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    active.value = Math.max(0, active.value - 1);
  } else if (e.key === 'Enter') {
    e.preventDefault();
    choose(results.value[active.value]);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    close();
  }
}

onMounted(async () => {
  await nextTick();
  inputRef.value?.focus();
});
</script>

<template>
  <div class="sf-modal-backdrop cmdk-backdrop" role="dialog" aria-modal="true" aria-label="Command palette" @click.self="close">
    <div class="sf-modal sf-cmdk" @keydown="onKeydown">
      <div class="cmdk-input-wrap">
        <SfIcon name="search" :size="16" />
        <input
          ref="inputRef"
          v-model="query"
          type="text"
          placeholder="Search pages, blocks, entries, assets — or type a command…"
          aria-label="Search or run a command"
          autocomplete="off"
          spellcheck="false"
        />
        <span class="sf-kbd">Esc</span>
      </div>
      <div class="sf-cmdk-list" role="listbox" aria-label="Results">
        <div v-if="results.length === 0" class="sf-empty">No matches for “{{ query }}”.</div>
        <button
          v-for="(item, i) in results"
          :key="`${item.kind}-${item.id}-${i}`"
          class="sf-cmdk-item"
          :class="{ active: i === active }"
          role="option"
          :aria-selected="i === active"
          @mouseenter="active = i"
          @click="choose(item)"
        >
          <span class="kind">{{ KIND_LABEL[item.kind] || item.kind }}</span>
          <span class="sf-truncate">{{ item.label }}</span>
          <span class="ctx sf-truncate">{{ item.context }}</span>
        </button>
      </div>
      <div class="cmdk-foot sf-hint">
        <span><span class="sf-kbd">↑</span> <span class="sf-kbd">↓</span> navigate</span>
        <span><span class="sf-kbd">Enter</span> open</span>
        <span><span class="sf-kbd">Esc</span> close</span>
        <span class="sf-grow"></span>
        <span>{{ results.length }} result{{ results.length === 1 ? '' : 's' }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cmdk-backdrop {
  align-items: flex-start;
  padding-top: 10px;
}
.cmdk-input-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 12px;
  border-bottom: 1px solid var(--border);
  color: var(--text-faint);
}
.cmdk-input-wrap input {
  flex: 1 1 auto;
  padding: 12px 0;
  border: none;
  background: transparent;
  font-size: 14.5px;
  outline: none;
  color: var(--text);
}
.cmdk-foot {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 7px 12px;
  border-top: 1px solid var(--border);
  background: var(--bg-elev);
}
</style>
