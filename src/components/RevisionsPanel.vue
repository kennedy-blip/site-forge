<script setup>
/**
 * RevisionsPanel — named and autosaved snapshots stored in the `revisions`
 * object store of the eight… five-store vault.
 *
 * - Save a named revision of the current project at any time.
 * - Autosaves are written before exports (`Autosave before export …`).
 * - Preview a snapshot (metadata + structural diff vs. the current project)
 *   before restoring; restoring is itself an undoable command.
 * - Delete revisions to reclaim local storage.
 */
import { computed, reactive, ref, watch } from 'vue';
import { useSiteStore } from '../composables/useSiteStore.js';
import { formatBytes } from '../services/AssetService.js';
import SfIcon from './SfIcon.vue';

const store = useSiteStore();
const st = store.state;

const newName = ref('');
const busy = ref('');
const diff = ref(null); // { revisionId, pages, components, collections, assets }
const previewed = ref(null);
const error = ref('');

const revisions = computed(() => st.revisions || []);

const named = computed(() => revisions.value.filter((r) => r.kind !== 'autosave'));
const autosaved = computed(() => revisions.value.filter((r) => r.kind === 'autosave'));

function fmtTime(ts) {
  if (!ts) return '—';
  try {
    return new Date(ts).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch {
    return String(ts);
  }
}

async function saveNamed() {
  error.value = '';
  const name = newName.value.trim();
  if (!name) {
    error.value = 'Give the revision a name first.';
    return;
  }
  busy.value = 'save';
  const res = await store.saveRevision(name);
  busy.value = '';
  if (!res.ok) {
    error.value = res.error;
    return;
  }
  newName.value = '';
  store.toast(`Saved revision “${res.revision.name}”.`, 'success');
}

async function previewRevision(rev) {
  error.value = '';
  busy.value = rev.revisionId;
  try {
    const snap = await store.loadRevisionSnapshot(rev.revisionId);
    if (!snap) {
      error.value = 'That revision could not be read from the vault.';
      return;
    }
    previewed.value = rev;
    diff.value = { revisionId: rev.revisionId, ...store.computeRevisionDiff(snap.snapshot) };
  } finally {
    busy.value = '';
  }
}

function clearPreview() {
  previewed.value = null;
  diff.value = null;
}

async function restore(rev) {
  error.value = '';
  busy.value = rev.revisionId;
  const res = await store.restoreRevision(rev.revisionId);
  busy.value = '';
  if (!res.ok) {
    error.value = res.error;
    return;
  }
  clearPreview();
  store.toast(`Restored “${rev.name}”. Undo is available if this was not what you wanted.`, 'success', 4600);
}

async function remove(rev) {
  busy.value = rev.revisionId;
  await store.deleteRevision(rev.revisionId);
  busy.value = '';
  if (previewed.value?.revisionId === rev.revisionId) clearPreview();
  store.toast(`Deleted revision “${rev.name}”.`, 'success', 2400);
}

watch(
  () => st.site?.id,
  () => {
    clearPreview();
    newName.value = '';
    error.value = '';
  }
);

function diffRowCount(section) {
  if (!section) return 0;
  return section.added.length + section.removed.length + section.changed.length;
}

function totalDiff() {
  if (!diff.value) return 0;
  return (
    diffRowCount(diff.value.pages) + diffRowCount(diff.value.components) + diffRowCount(diff.value.collections) + diffRowCount(diff.value.assets)
  );
}

const SECTIONS = [
  { key: 'pages', label: 'Pages' },
  { key: 'components', label: 'Components' },
  { key: 'collections', label: 'Collections' },
  { key: 'assets', label: 'Assets' },
];
</script>

<template>
  <div class="rev-panel">
    <div class="sf-panel-title">
      <span>Revisions</span>
      <span class="sf-chip" :title="`${revisions.length} snapshots stored locally`">{{ revisions.length }}</span>
    </div>

    <div class="rev-create">
      <input
        v-model="newName"
        class="sf-input"
        placeholder="Name this revision (e.g. before redesign)"
        maxlength="80"
        aria-label="Revision name"
        @keyup.enter="saveNamed"
      />
      <button class="sf-btn primary small" :disabled="busy === 'save'" @click="saveNamed"><SfIcon name="save" :size="13" /> Save</button>
    </div>
    <p v-if="error" class="sf-error rev-error" role="alert">{{ error }}</p>
    <p class="sf-hint rev-hint">Revisions are full local snapshots with a SHA-256 checksum. Autosaves are written before each export.</p>

    <div class="sf-scroll sf-grow">
      <div v-if="revisions.length === 0" class="sf-empty">
        No revisions yet. Save one before big changes — restoring is always undoable.
      </div>

      <template v-if="named.length > 0">
        <div class="rev-group">Named</div>
        <div v-for="rev in named" :key="rev.revisionId" class="rev-card" :class="{ open: previewed?.revisionId === rev.revisionId }">
          <div class="rev-head">
            <SfIcon name="history" :size="14" />
            <div class="sf-grow">
              <div class="rev-name sf-truncate">{{ rev.name }}</div>
              <div class="sf-hint">{{ fmtTime(rev.createdAt) }} · {{ formatBytes(rev.bytes || 0) }} · <span class="sf-mono">{{ (rev.sha256 || '').slice(0, 10) }}</span></div>
            </div>
            <button class="sf-btn small" @click="previewRevision(rev)"><SfIcon name="eye" :size="12" /> {{ previewed?.revisionId === rev.revisionId ? 'Refresh' : 'Compare' }}</button>
            <button class="sf-btn icon ghost small danger" title="Delete revision" aria-label="Delete revision" :disabled="busy === rev.revisionId" @click="remove(rev)"><SfIcon name="trash" :size="13" /></button>
          </div>

          <div v-if="rev.summary" class="rev-summary">
            {{ rev.summary.pages }} pages · {{ rev.summary.blocks }} blocks · {{ rev.summary.components }} components · {{ rev.summary.entries }} entries · {{ rev.summary.assets }} assets
          </div>

          <div v-if="previewed?.revisionId === rev.revisionId && diff" class="rev-diff">
            <div v-if="totalDiff() === 0" class="sf-hint">Identical to the current project — nothing changed since this snapshot.</div>
            <template v-else>
              <div v-for="sec in SECTIONS" :key="sec.key">
                <template v-if="diffRowCount(diff[sec.key]) > 0">
                  <div class="diff-title">{{ sec.label }}</div>
                  <div v-for="item in diff[sec.key].added" :key="`a-${item.id}`" class="diff-row added">+ {{ item.label }}</div>
                  <div v-for="item in diff[sec.key].removed" :key="`r-${item.id}`" class="diff-row removed">− {{ item.label }}</div>
                  <div v-for="item in diff[sec.key].changed" :key="`c-${item.id}`" class="diff-row changed">
                    ~ {{ item.label }} <span class="sf-faint">({{ item.changes.slice(0, 4).join(', ') }}{{ item.changes.length > 4 ? '…' : '' }})</span>
                  </div>
                </template>
              </div>
              <p class="sf-hint mt4">“+” exists now but not in the snapshot; “−” existed in the snapshot only; “~” changed.</p>
            </template>
            <div class="row gap mt8">
              <button class="sf-btn primary small" :disabled="busy === rev.revisionId" @click="restore(rev)"><SfIcon name="refresh" :size="12" /> Restore this revision</button>
              <button class="sf-btn small" @click="clearPreview">Close</button>
            </div>
          </div>
        </div>
      </template>

      <template v-if="autosaved.length > 0">
        <div class="rev-group">Autosaves</div>
        <div v-for="rev in autosaved" :key="rev.revisionId" class="rev-card" :class="{ open: previewed?.revisionId === rev.revisionId }">
          <div class="rev-head">
            <SfIcon name="clock" :size="14" />
            <div class="sf-grow">
              <div class="rev-name sf-truncate">{{ rev.name }}</div>
              <div class="sf-hint">{{ fmtTime(rev.createdAt) }} · {{ formatBytes(rev.bytes || 0) }}</div>
            </div>
            <button class="sf-btn small" @click="previewRevision(rev)"><SfIcon name="eye" :size="12" /> {{ previewed?.revisionId === rev.revisionId ? 'Refresh' : 'Compare' }}</button>
            <button class="sf-btn icon ghost small danger" title="Delete autosave" aria-label="Delete autosave" :disabled="busy === rev.revisionId" @click="remove(rev)"><SfIcon name="trash" :size="13" /></button>
          </div>
          <div v-if="previewed?.revisionId === rev.revisionId && diff" class="rev-diff">
            <div v-if="totalDiff() === 0" class="sf-hint">Identical to the current project.</div>
            <template v-else>
              <div v-for="sec in SECTIONS" :key="sec.key">
                <template v-if="diffRowCount(diff[sec.key]) > 0">
                  <div class="diff-title">{{ sec.label }}</div>
                  <div v-for="item in diff[sec.key].added" :key="`a-${item.id}`" class="diff-row added">+ {{ item.label }}</div>
                  <div v-for="item in diff[sec.key].removed" :key="`r-${item.id}`" class="diff-row removed">− {{ item.label }}</div>
                  <div v-for="item in diff[sec.key].changed" :key="`c-${item.id}`" class="diff-row changed">~ {{ item.label }}</div>
                </template>
              </div>
            </template>
            <div class="row gap mt8">
              <button class="sf-btn primary small" :disabled="busy === rev.revisionId" @click="restore(rev)"><SfIcon name="refresh" :size="12" /> Restore this autosave</button>
              <button class="sf-btn small" @click="clearPreview">Close</button>
            </div>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.rev-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
}
.rev-create {
  display: flex;
  gap: 5px;
  padding: 0 10px 6px;
}
.rev-error {
  padding: 0 12px 6px;
}
.rev-hint {
  padding: 0 12px 8px;
}
.rev-group {
  padding: 6px 12px 4px;
  font-size: 10.5px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-faint);
}
.rev-card {
  margin: 0 10px 7px;
  padding: 7px 9px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--bg-panel);
}
.rev-card.open {
  border-color: var(--accent);
}
.rev-head {
  display: flex;
  align-items: center;
  gap: 6px;
}
.rev-name {
  font-size: 12.5px;
  font-weight: 600;
}
.rev-summary {
  margin-top: 4px;
  font-size: 10.5px;
  color: var(--text-faint);
}
.rev-diff {
  margin-top: 7px;
  padding-top: 7px;
  border-top: 1px dashed var(--border);
}
.diff-title {
  font-size: 10.5px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--text-dim);
  margin: 4px 0 2px;
}
.diff-row {
  font-size: 11.5px;
  line-height: 1.45;
  padding: 1px 0 1px 6px;
  border-left: 2px solid transparent;
}
.diff-row.added {
  color: var(--ok);
  border-left-color: var(--ok);
}
.diff-row.removed {
  color: var(--danger);
  border-left-color: var(--danger);
}
.diff-row.changed {
  color: var(--accent-2);
  border-left-color: var(--accent-2);
}
.row.gap {
  gap: 6px;
  flex-wrap: wrap;
}
</style>
