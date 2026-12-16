<script setup>
/**
 * AssetsPanel — local image library.
 *
 * - Import raster images (PNG, JPEG, WebP) with real content sniffing, hashing,
 *   and thumbnail derivation (`prepareAsset` in AssetService).
 * - Never uploads anything: bytes stay in the local five-store vault.
 * - Shows real dimensions, byte size, SHA-256, attribution/source metadata.
 * - Delete warns when the asset is still used (and refuses until the
 *   references are removed).
 */
import { computed, reactive, ref, watch } from 'vue';
import { useSiteStore } from '../composables/useSiteStore.js';
import { ACCEPTED_IMAGE_TYPES, describeAcceptedFormats, formatBytes, LARGE_ASSET_WARN_BYTES } from '../services/AssetService.js';
import { bytesToBase64 } from '../services/CanonicalSitePack.js';
import SfIcon from './SfIcon.vue';

const store = useSiteStore();
const st = store.state;

const fileInput = ref(null);
const importing = ref(false);
const importError = ref('');
const importNote = ref('');
const dragOver = ref(false);
const metaEditId = ref(null);
const metaDraft = reactive({ attribution: '', source: '' });
const deleteError = ref({});
const previews = reactive({}); // assetId -> data URL
const previewsLoading = ref(false);

const assets = computed(() => st.site?.assets || []);

const totalBytes = computed(() => assets.value.reduce((sum, a) => sum + (a.bytes || 0), 0));

async function loadPreviews() {
  if (!store.vault || !st.site) return;
  previewsLoading.value = true;
  for (const asset of assets.value) {
    if (previews[asset.id]) continue;
    try {
      const rec = await store.vault.getAsset(asset.id);
      if (rec && (rec.derivedBlob || rec.blob) && typeof URL !== 'undefined' && URL.createObjectURL) {
        previews[asset.id] = URL.createObjectURL(rec.derivedBlob || rec.blob);
      } else if (rec && rec.data) {
        previews[asset.id] = `data:${rec.mime || 'image/png'};base64,${rec.data}`;
      }
    } catch { /* skip */ }
  }
  previewsLoading.value = false;
}

watch(
  () => (st.site?.assets || []).map((a) => a.id).join('|'),
  () => {
    loadPreviews();
  },
  { immediate: true }
);

function pickFiles() {
  if (fileInput.value) fileInput.value.click();
}

async function handleFiles(fileList) {
  importError.value = '';
  importNote.value = '';
  const files = Array.from(fileList || []);
  if (files.length === 0) return;
  importing.value = true;
  let okCount = 0;
  const errors = [];
  for (const file of files) {
    try {
      const res = await store.importAsset(file, {});
      if (res.ok) {
        okCount += 1;
        if (res.deduplicated) errors.push(`${file.name}: identical image already in the library (${res.asset.filename})`);
      } else {
        errors.push(`${file.name}: ${res.error}`);
      }
    } catch (err) {
      errors.push(`${file.name}: ${err && err.message ? err.message : 'import failed'}`);
    }
  }
  importing.value = false;
  if (fileInput.value) fileInput.value.value = '';
  if (errors.length > 0) importError.value = errors.join(' · ');
  if (okCount > 0) importNote.value = `Imported ${okCount} image${okCount === 1 ? '' : 's'}.`;
  await loadPreviews();
}

function onFileChange(event) {
  handleFiles(event.target.files);
}

function onDrop(event) {
  dragOver.value = false;
  handleFiles(event.dataTransfer?.files);
}

function startMeta(asset) {
  metaEditId.value = asset.id;
  metaDraft.attribution = asset.attribution || '';
  metaDraft.source = asset.source || '';
}

async function saveMeta(asset) {
  const res = await store.updateAssetMeta(asset.id, { attribution: metaDraft.attribution, source: metaDraft.source });
  if (res.ok) metaEditId.value = null;
}

const deleteConfirm = ref(null);

async function askDelete(asset) {
  deleteError.value = { ...deleteError.value, [asset.id]: '' };
  const res = await store.deleteAsset(asset.id);
  if (!res.ok) {
    if (res.usages && res.usages.length > 0) {
      deleteError.value = { ...deleteError.value, [asset.id]: res.error };
      deleteConfirm.value = { asset, usages: res.usages };
      return;
    }
    deleteError.value = { ...deleteError.value, [asset.id]: res.error };
    return;
  }
  delete deleteError.value[asset.id];
  delete previews[asset.id];
  store.toast(`Deleted ${asset.filename}.`, 'success');
}

function usageCount(assetId) {
  return store.assetUsages(assetId).length;
}

function acceptedLabel() {
  return describeAcceptedFormats();
}

const largeWarning = computed(() => assets.value.filter((a) => (a.bytes || 0) > LARGE_ASSET_WARN_BYTES));
</script>

<template>
  <div class="assets-panel">
    <div class="sf-panel-title">
      <span>Assets</span>
      <button class="sf-btn small primary" :disabled="importing" title="Import local images" @click="pickFiles">
        <SfIcon name="upload" :size="13" /> {{ importing ? 'Importing…' : 'Import' }}
      </button>
    </div>

    <input
      ref="fileInput"
      type="file"
      class="hidden-input"
      :accept="ACCEPTED_IMAGE_TYPES.join(',')"
      multiple
      aria-label="Import image files"
      @change="onFileChange"
    />

    <div
      class="drop-zone"
      :class="{ over: dragOver, busy: importing }"
      @dragover.prevent="dragOver = true"
      @dragleave.prevent="dragOver = false"
      @drop.prevent="onDrop"
      @click="pickFiles"
      role="button"
      tabindex="0"
      @keydown.enter="pickFiles"
    >
      <SfIcon name="image" :size="16" />
      <span v-if="importing">Preparing images…</span>
      <span v-else>Drop PNG, JPEG or WebP images here, or click to choose files</span>
      <span class="sf-hint">{{ acceptedLabel() }} · max 8 MB per image · stored only on this device</span>
    </div>

    <div v-if="importError" class="sf-banner error" role="alert">
      <SfIcon name="warning" :size="14" />
      <span>{{ importError }}</span>
    </div>
    <div v-if="importNote" class="sf-banner info"><SfIcon name="check" :size="14" /><span>{{ importNote }}</span></div>
    <div v-if="largeWarning.length > 0" class="sf-banner">
      <SfIcon name="warning" :size="14" />
      <span>{{ largeWarning.length }} image{{ largeWarning.length === 1 ? '' : 's' }} exceed {{ formatBytes(LARGE_ASSET_WARN_BYTES) }} — exports will be larger to download.</span>
    </div>

    <div class="assets-meta sf-faint tiny">{{ assets.length }} image{{ assets.length === 1 ? '' : 's' }} · {{ formatBytes(totalBytes) }} stored in the local vault</div>

    <div class="sf-scroll sf-grow">
      <div v-if="assets.length === 0" class="sf-empty">
        No images yet. Import a PNG, JPEG or WebP — or use one of the generated demo assets as a template for your own.
      </div>

      <div v-for="asset in assets" :key="asset.id" class="asset-card">
        <div class="asset-thumb">
          <img v-if="previews[asset.id]" :src="previews[asset.id]" :alt="`Preview of ${asset.filename}`" loading="lazy" />
          <SfIcon v-else name="image" :size="24" />
        </div>
        <div class="asset-info">
          <div class="asset-name sf-truncate" :title="asset.filename">{{ asset.filename }}</div>
          <div class="sf-hint">
            {{ asset.width || '?' }}×{{ asset.height || '?' }} · {{ formatBytes(asset.bytes) }} · {{ usageCount(asset.id) }} use{{ usageCount(asset.id) === 1 ? '' : 's' }}
          </div>
          <div class="sf-mono sf-faint tiny" :title="`SHA-256 ${asset.sha256}`">sha256 {{ (asset.sha256 || '').slice(0, 16) }}…</div>
          <div v-if="asset.attribution || asset.source" class="sf-hint">Source: {{ asset.attribution || asset.source }}</div>

          <template v-if="metaEditId === asset.id">
            <div class="sf-field mt8">
              <label :for="`aa-${asset.id}`">Attribution</label>
              <input :id="`aa-${asset.id}`" v-model="metaDraft.attribution" class="sf-input" maxlength="240" placeholder="Artist or licence note" />
            </div>
            <div class="sf-field">
              <label :for="`as-${asset.id}`">Source</label>
              <input :id="`as-${asset.id}`" v-model="metaDraft.source" class="sf-input" maxlength="240" placeholder="Where it came from (optional)" />
            </div>
            <div class="row gap">
              <button class="sf-btn primary small" @click="saveMeta(asset)">Save</button>
              <button class="sf-btn small" @click="metaEditId = null">Cancel</button>
            </div>
          </template>
          <div v-else class="row gap mt4">
            <button class="sf-btn small" @click="startMeta(asset)"><SfIcon name="edit" :size="12" /> Metadata</button>
            <button class="sf-btn small danger" @click="askDelete(asset)"><SfIcon name="trash" :size="12" /> Delete</button>
          </div>
          <p v-if="deleteError[asset.id]" class="sf-error mt4">{{ deleteError[asset.id] }}</p>
        </div>
      </div>
    </div>

    <div v-if="deleteConfirm" class="sf-modal-backdrop" role="dialog" aria-modal="true" aria-label="Image still in use" @click.self="deleteConfirm = null">
      <div class="sf-modal" style="width: min(460px, 100%)">
        <div class="sf-modal-head">
          <span>“{{ deleteConfirm.asset.filename }}” is still in use</span>
          <button class="sf-btn icon ghost small" aria-label="Close" @click="deleteConfirm = null"><SfIcon name="close" :size="14" /></button>
        </div>
        <div class="sf-modal-body">
          <p>Replace or remove these references first so nothing in your site points at a missing image:</p>
          <ul class="usage-list">
            <li v-for="u in deleteConfirm.usages" :key="`${u.kind}-${u.id}-${u.fieldId || ''}`">
              <span class="sf-chip tiny-chip">{{ u.kind }}</span> <span class="sf-truncate">{{ u.label }}</span>
            </li>
          </ul>
        </div>
        <div class="sf-modal-foot">
          <button class="sf-btn" @click="deleteConfirm = null">Close</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.assets-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
}
.hidden-input {
  display: none;
}
.drop-zone {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  margin: 0 10px 8px;
  padding: 12px 10px;
  border-radius: var(--radius-md);
  border: 1px dashed var(--border-strong);
  background: var(--bg-panel);
  color: var(--text-dim);
  font-size: 12px;
  text-align: center;
  cursor: pointer;
  transition: border-color 120ms ease, background 120ms ease;
}
.drop-zone:hover,
.drop-zone.over {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--text);
}
.drop-zone.busy {
  opacity: 0.7;
  pointer-events: none;
}
.assets-meta {
  padding: 0 12px 8px;
}
.asset-card {
  display: flex;
  gap: 9px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--border);
}
.asset-thumb {
  flex: 0 0 72px;
  width: 72px;
  height: 54px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-input);
  overflow: hidden;
  color: var(--text-faint);
}
.asset-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.asset-info {
  flex: 1 1 auto;
  min-width: 0;
}
.asset-name {
  font-size: 12.5px;
  font-weight: 600;
}
.row.gap {
  gap: 5px;
  flex-wrap: wrap;
}
.tiny-chip {
  padding: 0 5px;
  font-size: 9.5px;
}
.usage-list {
  list-style: none;
  margin: 8px 0 0;
  padding: 0;
  font-size: 12px;
}
.usage-list li {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 0;
  border-bottom: 1px dashed var(--border);
}
.sf-error {
  font-size: 11px;
}
</style>
