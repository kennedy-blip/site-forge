<script setup>
/**
 * TopBar — project switcher, undo/redo, save state, and modal launchers.
 */
import { ref, computed, watch } from 'vue';
import { useSiteStore, ASSIST_MODES, RBAC_ROLES, THEMES } from '../composables/useSiteStore.js';
import SfIcon from './SfIcon.vue';

const store = useSiteStore();
const st = store.state;

const projectValue = computed({
  get: () => (st.site ? st.site.id : ''),
  set: (id) => {
    if (id && id !== st.site?.id) store.openSite(id);
  },
});

const showNewSite = ref(false);
const newSiteTitle = ref('');

function startNewSite() {
  newSiteTitle.value = '';
  showNewSite.value = true;
}

async function confirmNewSite() {
  const title = newSiteTitle.value.trim() || 'My First Site';
  showNewSite.value = false;
  await store.createSite(title);
}

async function duplicateCurrent() {
  if (!st.site) return;
  await store.duplicateSite(st.site.id);
}

async function deleteCurrent() {
  if (!st.site) return;
  const title = st.site.title;
  const ok = window.confirm(`Delete "${title}" and its revisions and asset copies from this device? This cannot be undone.`);
  if (!ok) return;
  await store.deleteSite(st.site.id);
}

function cycleTheme() {
  const ids = THEMES.map((t) => t.id);
  const idx = ids.indexOf(st.theme);
  store.setTheme(ids[(idx + 1) % ids.length]);
}

const themeLabel = computed(() => THEMES.find((t) => t.id === st.theme)?.label || st.theme);
const assistLabel = computed(() => ASSIST_MODES.find((m) => m.id === st.assistMode)?.label || st.assistMode);
const roleLabel = computed(() => RBAC_ROLES.find((r) => r.id === st.role)?.label || st.role);

const saveState = computed(() => {
  if (st.storage.error) return { cls: 'error', text: `Save error: ${st.storage.error.slice(0, 40)}` };
  if (st.storage.pendingWrites > 0) return { cls: 'pending', text: 'Saving…' };
  if (st.storage.lastSavedAt) return { cls: '', text: `Saved ${timeAgo(st.storage.lastSavedAt)}` };
  return { cls: '', text: 'Local vault' };
});

const nowTick = ref(Date.now());
setInterval(() => {
  nowTick.value = Date.now();
}, 20000);

function timeAgo(ts) {
  const diff = Math.max(0, Math.round((nowTick.value - ts) / 1000));
  if (diff < 5) return 'just now';
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  return `${Math.floor(diff / 3600)}h ago`;
}

const doctorErrors = computed(() => st.doctor?.summary?.error || 0);

function openShortcuts() {
  store.openModal('shortcuts');
}
</script>

<template>
  <header class="sf-topbar" role="banner">
    <div class="sf-brand" title="SITE-FORGE — offline visual website builder">
      <img src="/icons/icon-192.png" alt="" width="24" height="24" />
      <span class="full">SITE-FORGE</span>
      <small>v{{ __SITE_FORGE_APP_VERSION__ }}</small>
    </div>

    <!-- Project switcher -->
    <div class="project-switch">
      <label for="sf-project-select" class="sf-faint tiny nowrap">Site</label>
      <select id="sf-project-select" class="sf-select compact" :value="projectValue" @change="projectValue = $event.target.value" aria-label="Active site">
        <option v-for="p in st.projects" :key="p.id" :value="p.id">{{ p.demo ? '◈ ' : '' }}{{ p.title }}</option>
      </select>
      <button class="sf-btn icon small" title="New site" aria-label="New site" @click="startNewSite">
        <SfIcon name="plus" :size="14" />
      </button>
      <button class="sf-btn icon small" title="Duplicate current site" aria-label="Duplicate current site" :disabled="!st.site" @click="duplicateCurrent">
        <SfIcon name="copy" :size="14" />
      </button>
      <button class="sf-btn icon small danger" title="Delete current site" aria-label="Delete current site" :disabled="!st.site" @click="deleteCurrent">
        <SfIcon name="trash" :size="14" />
      </button>
    </div>

    <span v-if="st.site?.demo" class="sf-chip demo" title="This project is the generated demo. Edit it freely or delete it with Delete demo in Settings.">
      {{ st.site.demoLabel || 'GENERATED DEMO' }}
    </span>

    <span class="sf-save-dot" :class="saveState.cls">{{ saveState.text }}</span>

    <div class="sf-spacer"></div>

    <button class="sf-btn small" :disabled="!store.canUndo" :title="store.canUndo ? 'Undo (Ctrl+Z)' : 'Nothing to undo'" @click="store.undo()">
      <SfIcon name="undo" :size="14" /> Undo
    </button>
    <button class="sf-btn small" :disabled="!store.canRedo" :title="store.canRedo ? 'Redo (Ctrl+Shift+Z)' : 'Nothing to redo'" @click="store.redo()">
      <SfIcon name="redo" :size="14" /> Redo
    </button>

    <button class="sf-btn small ghost" title="Command palette (Ctrl+K)" @click="store.openModal(null), (st.ui.paletteOpen = true)">
      <SfIcon name="search" :size="14" /> <span class="hide-sm">Search</span>
    </button>

    <button class="sf-btn small ghost" :title="`Assist mode: ${assistLabel}`" @click="store.openModal('settings')">
      <span class="hide-sm">{{ assistLabel }}</span>
      <SfIcon class="show-sm" name="sparkles" :size="14" />
    </button>

    <button class="sf-btn small ghost" :title="`Role preset: ${roleLabel}`" @click="store.openModal('settings')">
      <span class="hide-sm">{{ roleLabel }}</span>
      <SfIcon class="show-sm" name="lock" :size="14" />
    </button>

    <button class="sf-btn icon small ghost" :title="`Theme: ${themeLabel} (click to cycle)`" :aria-label="`Theme: ${themeLabel}, click to cycle`" @click="cycleTheme">
      <SfIcon name="theme" :size="15" />
    </button>

    <button class="sf-btn icon small ghost" title="Keyboard shortcuts (?)" aria-label="Keyboard shortcuts" @click="openShortcuts">
      <SfIcon name="shortcuts" :size="15" />
    </button>
    <button class="sf-btn icon small ghost" title="Revisions & history" aria-label="Revisions and history" @click="store.setInspectorTab('revisions')">
      <SfIcon name="history" :size="15" />
    </button>
    <button class="sf-btn icon small ghost" title="Settings" aria-label="Settings" @click="store.openModal('settings')">
      <SfIcon name="settings" :size="15" />
    </button>

    <button class="sf-btn small" title="Download the Android package hub" @click="store.openModal('apk')">
      <SfIcon name="apk" :size="14" /> <span class="hide-sm">Android</span>
    </button>
    <button class="sf-btn small primary" title="Export static site (Ctrl+E)" @click="store.openModal('export')">
      <SfIcon name="export" :size="14" />
      <span class="hide-sm">Export</span>
      <span v-if="doctorErrors > 0" class="badge" :title="`${doctorErrors} doctor error(s) block export`">{{ doctorErrors }}</span>
    </button>

    <!-- New site inline dialog -->
    <div v-if="showNewSite" class="sf-modal-backdrop" role="dialog" aria-modal="true" aria-label="Create a new site" @click.self="showNewSite = false">
      <div class="sf-modal" style="width: min(420px, 100%)">
        <div class="sf-modal-head">
          <span>New site</span>
          <button class="sf-btn icon ghost small" aria-label="Close" @click="showNewSite = false"><SfIcon name="close" :size="14" /></button>
        </div>
        <div class="sf-modal-body">
          <div class="sf-field">
            <label for="sf-new-site-title">Site title</label>
            <input id="sf-new-site-title" v-model="newSiteTitle" class="sf-input" placeholder="My First Site" maxlength="80" autofocus @keyup.enter="confirmNewSite" />
            <span class="sf-hint">Creates a blank site with a Home page. Everything stays on this device.</span>
          </div>
        </div>
        <div class="sf-modal-foot">
          <button class="sf-btn" @click="showNewSite = false">Cancel</button>
          <button class="sf-btn primary" @click="confirmNewSite">Create site</button>
        </div>
      </div>
    </div>
  </header>
</template>

<style scoped>
.project-switch {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.project-switch label {
  margin-right: 2px;
}
.sf-btn .badge {
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--danger);
  color: #fff;
  font-size: 10px;
  font-weight: 800;
  line-height: 16px;
  text-align: center;
}
.show-sm {
  display: none;
}
@media (max-width: 1360px) {
  .hide-sm {
    display: none;
  }
  .show-sm {
    display: inline-block;
  }
}
@media (max-width: 900px) {
  .project-switch label {
    display: none;
  }
}
</style>
