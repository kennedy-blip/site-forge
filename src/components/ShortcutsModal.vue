<script setup>
/**
 * ShortcutsModal — the complete, honest keyboard shortcut reference.
 * Only lists shortcuts that are actually bound in App.vue / the store.
 */
import { useSiteStore } from '../composables/useSiteStore.js';
import SfIcon from './SfIcon.vue';

const store = useSiteStore();
const st = store.state;

const GROUPS = [
  {
    title: 'General',
    items: [
      { keys: ['Ctrl', 'K'], label: 'Open the command palette' },
      { keys: ['Ctrl', 'S'], label: 'Save the project to the local vault now' },
      { keys: ['Ctrl', 'E'], label: 'Open the export hub' },
      { keys: ['Ctrl', 'Z'], label: 'Undo' },
      { keys: ['Ctrl', 'Shift', 'Z'], label: 'Redo' },
      { keys: ['?'], label: 'Show this shortcut reference' },
      { keys: ['Esc'], label: 'Close the active modal or palette / clear selection' },
    ],
  },
  {
    title: 'Blocks',
    items: [
      { keys: ['Alt', '↑'], label: 'Move the selected block up among its siblings' },
      { keys: ['Alt', '↓'], label: 'Move the selected block down among its siblings' },
      { keys: ['Ctrl', 'D'], label: 'Duplicate the selected block' },
      { keys: ['Delete'], label: 'Delete the selected block' },
    ],
  },
  {
    title: 'Preview',
    items: [
      { keys: ['Alt', '1'], label: 'Preview at Desktop width (1440px)' },
      { keys: ['Alt', '2'], label: 'Preview at Tablet width (768px)' },
      { keys: ['Alt', '3'], label: 'Preview at Mobile width (390px)' },
    ],
  },
];

function close() {
  store.closeModal();
}
</script>

<template>
  <div class="sf-modal-backdrop" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" @click.self="close">
    <div class="sf-modal" style="width: min(560px, 100%)">
      <div class="sf-modal-head">
        <span><SfIcon name="shortcuts" :size="16" /> Keyboard shortcuts</span>
        <button class="sf-btn icon ghost small" aria-label="Close" @click="close"><SfIcon name="close" :size="15" /></button>
      </div>
      <div class="sf-modal-body">
        <div v-for="g in GROUPS" :key="g.title" class="shortcut-group">
          <div class="group-title">{{ g.title }}</div>
          <div v-for="item in g.items" :key="item.label + item.keys.join('-')" class="shortcut-row">
            <span class="keys">
              <template v-for="(k, i) in item.keys" :key="k">
                <span class="sf-kbd">{{ k }}</span>
                <span v-if="i < item.keys.length - 1" class="plus">+</span>
              </template>
            </span>
            <span class="desc">{{ item.label }}</span>
          </div>
        </div>
        <p class="sf-hint mt8">
          Shortcuts are paused while you are typing inside a text field. On touch devices, use the tree action buttons, the palette and the top bar.
        </p>
      </div>
      <div class="sf-modal-foot">
        <button class="sf-btn primary" @click="close">Got it</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.shortcut-group {
  margin-bottom: 12px;
}
.group-title {
  font-size: 10.5px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.07em;
  color: var(--text-faint);
  margin-bottom: 5px;
}
.shortcut-row {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 4px 0;
  border-bottom: 1px dashed var(--border);
  font-size: 12.5px;
}
.shortcut-row .keys {
  flex: 0 0 150px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}
.plus {
  color: var(--text-faint);
  font-size: 10px;
}
.desc {
  flex: 1 1 auto;
  color: var(--text);
}
</style>
