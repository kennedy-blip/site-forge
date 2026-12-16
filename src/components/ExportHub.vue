<script setup>
/**
 * ExportHub — export, portable packs, and the Android APK Download Hub.
 *
 * Tabs:
 *   Static site   — real deterministic ZIP (fflate) of the compiled site with
 *                   SHA-256 + byte length, gated by the Site Integrity Doctor.
 *   Project files — .sfpack.zip archive, canonical JSON, sitemap.
 *   Site pack     — portable `SITE-FORGE://v1:` pack: export, copy, download, import.
 *   Android APK   — the honest download hub: a verified APK only when a signed
 *                   artifact manifest exists and its SHA-256 checks out; otherwise
 *                   a real Bootstrap Package .zip (never called an APK) plus a QR
 *                   code to the GitHub Actions build instructions.
 */
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useSiteStore } from '../composables/useSiteStore.js';
import {
  loadArtifactManifest,
  downloadVerifiedApk,
  buildBootstrapPackage,
  fetchWorkflowText,
  renderQrSvg,
  qrTargetFor,
  BOOTSTRAP_NOTES,
  BOOTSTRAP_BUILD_COMMANDS,
  APK_PACKAGE_ID,
  APK_VERSION_NAME,
  APK_VERSION_CODE,
  WORKFLOW_URL,
  RELEASES_URL,
} from '../services/ApkArtifactService.js';
import { zipToBase64 } from '../services/StaticExport.js';
import { formatBytes } from '../services/AssetService.js';
import { deliverExport, downloadText, copyText, probeShareBridge } from '../services/Platform.js';
import SfIcon from './SfIcon.vue';

const props = defineProps({
  initialTab: { type: String, default: 'static' },
});

const store = useSiteStore();
const st = store.state;

const tab = ref(props.initialTab);
watch(
  () => props.initialTab,
  (t) => {
    if (t) tab.value = t;
  }
);

function close() {
  store.closeModal();
}

/* ------------------------------ static export ----------------------------- */

const includeDrafts = ref(false);
const ignoreErrors = ref(false);
const exportError = ref('');
const lastExport = computed(() => (st.lastExport && st.lastExport.kind === 'static-site' ? st.lastExport : null));
const doctorErrors = computed(() => st.doctor?.summary?.error || 0);

const exporting = computed(() => st.exportStatus === 'running');

async function runExport() {
  exportError.value = '';
  const res = await store.exportStaticSite({ includeDrafts: includeDrafts.value, ignoreErrors: ignoreErrors.value });
  if (!res.ok) {
    exportError.value = res.error || 'Export failed.';
    if (res.blocked) store.setInspectorTab('doctor');
    return;
  }
  // Keep the zip bytes in a local ref for download without storing them in reactive state long-term.
  lastZip.value = { zip: res.zip, filename: res.filename };
  store.toast(`Exported ${res.filename} (${formatBytes(res.byteLength)}).`, 'success');
}

const lastZip = ref(null);

async function downloadStatic() {
  if (!lastZip.value) return;
  const outcome = await deliverExport({ filename: lastZip.value.filename, bytes: lastZip.value.zip, mimeType: 'application/zip', title: 'SITE-FORGE static site' });
  store.toast(outcome.detail, outcome.ok ? 'success' : 'warning', 5200);
}

async function shareStaticAndroid() {
  if (!lastZip.value) return;
  const outcome = await deliverExport({
    filename: lastZip.value.filename,
    bytes: lastZip.value.zip,
    mimeType: 'application/zip',
    title: 'SITE-FORGE static site',
    base64: zipToBase64(lastZip.value.zip),
  });
  store.toast(outcome.detail, outcome.ok ? 'success' : outcome.method === 'cancelled' ? 'muted' : 'warning', 5600);
}

async function copySha(sha) {
  const res = await copyText(sha);
  store.toast(res.ok ? 'SHA-256 copied to the clipboard.' : 'Copy was blocked by the browser.', res.ok ? 'success' : 'muted', 2200);
}

/* ------------------------------ project files ----------------------------- */

const archiveBusy = ref(false);
const archiveError = ref('');
const lastArchive = ref(null);

async function exportArchive() {
  archiveError.value = '';
  archiveBusy.value = true;
  try {
    const res = await store.exportProjectArchive();
    if (!res.ok) {
      archiveError.value = res.error || 'Archive export failed.';
      return;
    }
    lastArchive.value = { zip: res.zip, filename: res.filename, byteLength: res.byteLength, sha256: res.sha256, fileCount: res.fileCount };
    store.toast(`Built ${res.filename} (${formatBytes(res.byteLength)}).`, 'success');
  } finally {
    archiveBusy.value = false;
  }
}

async function downloadArchive() {
  if (!lastArchive.value) return;
  const outcome = await deliverExport({ filename: lastArchive.value.filename, bytes: lastArchive.value.zip, mimeType: 'application/zip', title: 'SITE-FORGE project archive' });
  store.toast(outcome.detail, outcome.ok ? 'success' : 'warning', 5000);
}

function downloadCanonical() {
  const res = store.exportCanonicalJson();
  if (!res.ok) {
    store.toast(res.error || 'Canonical export failed.', 'error');
    return;
  }
  downloadText(res.filename, res.json, 'application/json');
  store.toast(`Downloaded ${res.filename} (${formatBytes(res.byteLength)}).`, 'success');
}

function downloadSitemap() {
  const res = store.exportSitemap();
  if (!res.ok) {
    store.toast(res.error || 'Sitemap needs a valid base URL (Settings → Workspace → Base URL).', 'warning', 5200);
    return;
  }
  downloadText('sitemap.xml', res.xml, 'application/xml');
  store.toast(`Downloaded sitemap.xml with ${res.urlCount} URL${res.urlCount === 1 ? '' : 's'}.`, 'success');
}

const canonicalPreview = computed(() => {
  if (!st.site) return null;
  try {
    const res = store.exportCanonicalJson();
    return res.ok ? { filename: res.filename, byteLength: res.byteLength, sha256: res.sha256 } : null;
  } catch {
    return null;
  }
});

const sitemapAvailable = computed(() => Boolean(st.site?.baseUrl));

/* -------------------------------- site pack ------------------------------- */

const packBusy = ref(false);
const packText = ref('');
const packNote = ref('');
const packError = ref('');
const importText = ref('');
const importError = ref('');
const importBusy = ref(false);

async function buildPack() {
  packError.value = '';
  packNote.value = '';
  packBusy.value = true;
  try {
    const res = await store.exportSitePackString();
    if (!res.ok) {
      packError.value = res.error || 'Pack export failed.';
      return;
    }
    packText.value = res.pack;
    packNote.value = `Pack ready: ${res.assetCount} asset${res.assetCount === 1 ? '' : 's'} embedded, ${res.pack.length.toLocaleString()} characters.`;
  } finally {
    packBusy.value = false;
  }
}

async function copyPack() {
  if (!packText.value) return;
  const res = await copyText(packText.value);
  store.toast(res.ok ? 'Site pack copied. Paste it into any SITE-FORGE install to import.' : 'Copy was blocked — use Download instead.', res.ok ? 'success' : 'warning');
}

function downloadPack() {
  if (!packText.value) return;
  downloadText(`${(st.site?.title || 'site').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.siteforge-pack.txt`, packText.value, 'text/plain');
}

const importFile = ref(null);
function pickPackFile() {
  importFile.value?.click();
}
async function onPackFile(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  importText.value = await file.text();
  event.target.value = '';
}

async function runImport() {
  importError.value = '';
  const text = importText.value.trim();
  if (!text) {
    importError.value = 'Paste a SITE-FORGE://v1: pack or choose a pack file first.';
    return;
  }
  importBusy.value = true;
  try {
    const res = await store.importSitePack(text);
    if (!res.ok) {
      importError.value = res.error;
      return;
    }
    importText.value = '';
    packText.value = '';
  } finally {
    importBusy.value = false;
  }
}

/* ------------------------------ Android APK hub --------------------------- */

const apkState = reactive({
  loading: true,
  manifest: null, // validated manifest when available
  manifestError: '',
  bootstrap: null, // bootstrap package build result
  qrSvg: '',
  qrInfo: null,
  downloading: false,
  downloadResult: null,
  bridge: null,
  error: '',
});

const apkDownload = ref(null); // verified download bytes held outside reactive state

async function initApkHub() {
  apkState.loading = true;
  apkState.error = '';
  apkState.manifest = null;
  apkState.manifestError = '';
  try {
    const manifestRes = await loadArtifactManifest({});
    if (manifestRes.available) {
      apkState.manifest = manifestRes.manifest;
    } else {
      apkState.manifestError = manifestRes.error || 'No APK artifact manifest is published.';
    }
  } catch (err) {
    apkState.manifestError = err && err.message ? err.message : 'Manifest probe failed.';
  }

  // The Bootstrap Package is built locally, always available.
  try {
    const workflowText = await fetchWorkflowText().catch(() => '');
    apkState.bootstrap = buildBootstrapPackage({ workflowText });
  } catch (err) {
    apkState.bootstrap = null;
    apkState.error = `Bootstrap package could not be built: ${err && err.message ? err.message : 'unknown error'}`;
  }

  // QR target: verified artifact URL when present, otherwise build instructions.
  try {
    const qrInfo = qrTargetFor({ verified: Boolean(apkState.manifest), manifest: apkState.manifest, appUrl: typeof location !== 'undefined' ? location.origin : '' });
    apkState.qrInfo = qrInfo;
    apkState.qrSvg = await renderQrSvg(qrInfo.url, { width: 200 });
  } catch {
    apkState.qrSvg = '';
  }

  try {
    apkState.bridge = await probeShareBridge();
  } catch {
    apkState.bridge = null;
  }
  apkState.loading = false;
}

async function downloadApk() {
  if (!apkState.manifest || apkState.downloading) return;
  apkState.downloading = true;
  apkState.error = '';
  apkState.downloadResult = null;
  try {
    const result = await downloadVerifiedApk(apkState.manifest);
    apkState.downloadResult = result;
    if (result.verified) {
      apkDownload.value = { bytes: result.bytes, filename: apkState.manifest.filename, sha256: result.sha256 };
      const outcome = await deliverExport({ filename: apkState.manifest.filename, bytes: result.bytes, mimeType: 'application/vnd.android.package-archive', title: 'SITE-FORGE APK' });
      store.toast(`Verified ${apkState.manifest.filename} (SHA-256 matches). ${outcome.detail}`, outcome.ok ? 'success' : 'warning', 6000);
    } else {
      apkState.error = result.error;
    }
  } finally {
    apkState.downloading = false;
  }
}

async function downloadBootstrap() {
  if (!apkState.bootstrap) return;
  const outcome = await deliverExport({
    filename: apkState.bootstrap.filename,
    bytes: apkState.bootstrap.zip,
    mimeType: 'application/zip',
    title: 'SITE-FORGE Bootstrap Package (not an APK)',
  });
  store.toast(outcome.detail, outcome.ok ? 'success' : 'warning', 5200);
}

async function copyBootstrapSha() {
  if (!apkState.bootstrap) return;
  const res = await copyText(apkState.bootstrap.sha256);
  store.toast(res.ok ? 'Bootstrap Package SHA-256 copied.' : 'Copy was blocked by the browser.', res.ok ? 'success' : 'muted', 2200);
}

onMounted(() => {
  if (tab.value === 'apk') initApkHub();
});

watch(tab, (t) => {
  if (t === 'apk' && !apkState.bootstrap && !apkState.loading) initApkHub();
});

const apkSignedLabel = computed(() => (apkState.manifest ? (apkState.manifest.signed ? 'Signed build' : 'UNSIGNED build') : ''));

const TABS = [
  { id: 'static', label: 'Static site' },
  { id: 'files', label: 'Project files' },
  { id: 'pack', label: 'Site pack' },
  { id: 'apk', label: 'Android APK' },
];
</script>

<template>
  <div class="sf-modal-backdrop" role="dialog" aria-modal="true" aria-label="Export and Android hub" @click.self="close">
    <div class="sf-modal wide export-modal">
      <div class="sf-modal-head">
        <span><SfIcon name="export" :size="16" /> Export &amp; Android hub</span>
        <button class="sf-btn icon ghost small" aria-label="Close" @click="close"><SfIcon name="close" :size="15" /></button>
      </div>

      <div class="sf-tabs modal-tabs">
        <button v-for="t in TABS" :key="t.id" class="sf-tab" :class="{ active: tab === t.id }" @click="tab = t.id">{{ t.label }}</button>
      </div>

      <div class="sf-modal-body">
        <!-- ============================ STATIC SITE ============================ -->
        <template v-if="tab === 'static'">
          <div class="export-grid">
            <div class="export-main">
              <h3 class="section-title">Static website package</h3>
              <p class="sf-hint">
                A deterministic ZIP containing <code>index.html</code> for every route, <code>assets/site.css</code>,
                <code>assets/site-runtime.js</code>, referenced images, <code>robots.txt</code>,
                <code>accessibility-report.json</code> and <code>site-manifest.json</code>.
                Byte-for-byte identical when the project has not changed. Draft pages export with
                <code>noindex</code>; unpublished CMS entries are omitted unless included above.
              </p>

              <div class="option-block">
                <label class="check-row">
                  <input v-model="includeDrafts" type="checkbox" />
                  <span>Include unpublished CMS entries <span class="sf-hint">— draft entries stay out of the route plan by default (draft pages still export, marked noindex)</span></span>
                </label>
                <label class="check-row">
                  <input v-model="ignoreErrors" type="checkbox" />
                  <span>Export even if the Doctor reports errors <span class="sf-hint">— broken things are skipped and listed in the warnings</span></span>
                </label>
              </div>

              <div v-if="doctorErrors > 0" class="sf-banner" :class="ignoreErrors ? 'info' : 'error'">
                <SfIcon name="warning" :size="15" />
                <div class="sf-grow">
                  The Site Integrity Doctor reports <strong>{{ doctorErrors }} error{{ doctorErrors === 1 ? '' : 's' }}</strong>.
                  <template v-if="!ignoreErrors"> Export is blocked until they are repaired (or you tick the option above).</template>
                  <template v-else> They are skipped; review the warnings after export.</template>
                  <div class="mt4">
                    <button class="sf-btn small" @click="store.setInspectorTab('doctor'), close()">Open the Doctor</button>
                  </div>
                </div>
              </div>
              <div v-else class="sf-banner info">
                <SfIcon name="shield" :size="15" />
                <span>The Site Integrity Doctor reports no errors. {{ st.doctor?.summary?.warning || 0 }} warning{{ (st.doctor?.summary?.warning || 0) === 1 ? '' : 's' }} will be included in the export report.</span>
              </div>

              <div class="row gap mt8">
                <button class="sf-btn primary" :disabled="exporting || !st.site" @click="runExport">
                  <SfIcon name="package" :size="14" /> {{ exporting ? 'Building ZIP…' : lastExport ? 'Rebuild static ZIP' : 'Build static ZIP' }}
                </button>
                <button v-if="lastZip" class="sf-btn" @click="downloadStatic"><SfIcon name="download" :size="14" /> Download ZIP</button>
                <button v-if="lastZip && apkState.bridge?.native" class="sf-btn" @click="shareStaticAndroid"><SfIcon name="apk" :size="14" /> Share via Android</button>
              </div>

              <div v-if="exporting" class="progress-wrap mt8">
                <div class="sf-progress"><span :style="{ width: st.exportProgress.percent + '%' }"></span></div>
                <div class="sf-hint mt4">{{ st.exportProgress.step }} — {{ st.exportProgress.percent }}%</div>
              </div>

              <p v-if="exportError" class="sf-error mt8" role="alert">{{ exportError }}</p>

              <!-- result -->
              <div v-if="lastExport && !exporting" class="result-card mt8">
                <div class="result-head">
                  <SfIcon name="check" :size="15" />
                  <strong class="sf-truncate">{{ lastExport.filename }}</strong>
                  <span class="sf-chip ok">{{ formatBytes(lastExport.byteLength) }}</span>
                </div>
                <table class="sf-table">
                  <tbody>
                    <tr>
                      <th>SHA-256</th>
                      <td class="mono">{{ lastExport.sha256 }} <button class="sf-btn ghost small" title="Copy SHA-256" @click="copySha(lastExport.sha256)"><SfIcon name="copy" :size="11" /></button></td>
                    </tr>
                    <tr>
                      <th>Files</th>
                      <td>{{ lastExport.fileCount }} files · {{ lastExport.routes.length }} routes</td>
                    </tr>
                    <tr>
                      <th>Options</th>
                      <td>{{ lastExport.includeDrafts ? 'Drafts included' : 'Drafts excluded' }}</td>
                    </tr>
                    <tr>
                      <th>Accessibility</th>
                      <td>{{ lastExport.accessibility?.summary?.error || 0 }} errors · {{ lastExport.accessibility?.summary?.warning || 0 }} warnings · {{ lastExport.accessibility?.summary?.info || 0 }} info (guidance, not certification)</td>
                    </tr>
                  </tbody>
                </table>
                <details class="file-details">
                  <summary>Files in this export ({{ lastExport.files.length }})</summary>
                  <ul class="file-list">
                    <li v-for="f in lastExport.files" :key="f.path" class="sf-mono">{{ f.path }} <span class="sf-faint">({{ formatBytes(f.bytes) }})</span></li>
                  </ul>
                </details>
                <details v-if="(lastExport.warnings || []).length > 0" class="file-details">
                  <summary class="warn-text">Warnings ({{ lastExport.warnings.length }})</summary>
                  <ul class="file-list">
                    <li v-for="(w, i) in lastExport.warnings" :key="i">{{ w }}</li>
                  </ul>
                </details>
                <details v-if="(lastExport.skipped || []).length > 0" class="file-details">
                  <summary class="warn-text">Skipped routes ({{ lastExport.skipped.length }})</summary>
                  <ul class="file-list">
                    <li v-for="(s, i) in lastExport.skipped" :key="i">{{ s.title || s.pageId }} — {{ s.reason }}</li>
                  </ul>
                </details>
                <p class="sf-hint mt4">An autosave revision was written before this export. Host the ZIP on any static host — no server runtime required.</p>
              </div>
            </div>

            <aside class="export-side">
              <div class="side-card">
                <div class="side-title">What the ZIP contains</div>
                <ul class="side-list">
                  <li><code>index.html</code> — home</li>
                  <li><code>&lt;path&gt;/index.html</code> — every other route</li>
                  <li><code>assets/site.css</code> — compiled responsive CSS</li>
                  <li><code>assets/site-runtime.js</code> — mobile nav only (no trackers)</li>
                  <li><code>assets/*</code> — referenced images</li>
                  <li><code>robots.txt</code>, <code>site-manifest.json</code></li>
                  <li><code>accessibility-report.json</code></li>
                  <li><code>sitemap.xml</code> only with a base URL</li>
                </ul>
              </div>
              <div class="side-card">
                <div class="side-title">Honest limits</div>
                <ul class="side-list">
                  <li>This is a static site — no forms backend, no server code, no analytics.</li>
                  <li>Search-engine ranking is not guaranteed by any export option.</li>
                  <li>Images are exported exactly as imported.</li>
                </ul>
              </div>
            </aside>
          </div>
        </template>

        <!-- ============================ PROJECT FILES =========================== -->
        <template v-else-if="tab === 'files'">
          <h3 class="section-title">Project files</h3>
          <p class="sf-hint">Take your work with you: a full project archive, the canonical JSON of the site model, or the sitemap.</p>

          <div class="file-card">
            <div class="sf-grow">
              <div class="file-title"><SfIcon name="package" :size="15" /> Project archive (.sfpack.zip)</div>
              <p class="sf-hint">Contains <code>project.json</code>, the portable <code>site-forge.pack.txt</code>, and every asset under <code>assets/</code>. Re-import it by extracting and importing the pack, or keep it as a backup.</p>
              <div v-if="lastArchive" class="mt8">
                <div class="sf-mono tiny">sha256 {{ lastArchive.sha256 }}</div>
                <div class="sf-hint">{{ lastArchive.fileCount }} files · {{ formatBytes(lastArchive.byteLength) }}</div>
              </div>
              <p v-if="archiveError" class="sf-error mt4">{{ archiveError }}</p>
            </div>
            <div class="file-actions">
              <button class="sf-btn" :disabled="archiveBusy" @click="exportArchive"><SfIcon name="wand" :size="13" /> {{ archiveBusy ? 'Building…' : 'Build archive' }}</button>
              <button v-if="lastArchive" class="sf-btn primary" @click="downloadArchive"><SfIcon name="download" :size="13" /> Download</button>
            </div>
          </div>

          <div class="file-card">
            <div class="sf-grow">
              <div class="file-title"><SfIcon name="file" :size="15" /> Canonical JSON</div>
              <p class="sf-hint">The deterministic, key-sorted JSON of the whole site model (pages, components, collections, assets metadata, tokens). Same canonical form used for the pack checksum.</p>
              <div v-if="canonicalPreview" class="sf-hint mt4">{{ canonicalPreview.filename }} · {{ formatBytes(canonicalPreview.byteLength) }} · sha256 <span class="sf-mono">{{ canonicalPreview.sha256.slice(0, 24) }}…</span></div>
            </div>
            <div class="file-actions">
              <button class="sf-btn" @click="downloadCanonical"><SfIcon name="download" :size="13" /> Download JSON</button>
            </div>
          </div>

          <div class="file-card">
            <div class="sf-grow">
              <div class="file-title"><SfIcon name="globe" :size="15" /> Sitemap</div>
              <p class="sf-hint">Generated from the route plan using the site's base URL. {{ sitemapAvailable ? `Base URL: ${st.site?.baseUrl}` : 'Add a base URL in Settings → Workspace to enable the sitemap.' }}</p>
            </div>
            <div class="file-actions">
              <button class="sf-btn" :disabled="!sitemapAvailable" :title="sitemapAvailable ? 'Download sitemap.xml' : 'Set a base URL first'" @click="downloadSitemap"><SfIcon name="download" :size="13" /> Download XML</button>
            </div>
          </div>
        </template>

        <!-- ============================== SITE PACK ============================= -->
        <template v-else-if="tab === 'pack'">
          <h3 class="section-title">Portable site pack</h3>
          <p class="sf-hint">
            A single self-verifying text string that starts with <code>SITE-FORGE://v1:</code>. It embeds the canonical project JSON,
            every asset's bytes (base64), and a checksum of the whole payload. Import it on any device running SITE-FORGE —
            nothing is uploaded anywhere.
          </p>

          <div class="row gap mb8">
            <button class="sf-btn primary" :disabled="packBusy" @click="buildPack"><SfIcon name="package" :size="14" /> {{ packBusy ? 'Building pack…' : 'Build pack from this site' }}</button>
            <button v-if="packText" class="sf-btn" @click="copyPack"><SfIcon name="copy" :size="14" /> Copy pack</button>
            <button v-if="packText" class="sf-btn" @click="downloadPack"><SfIcon name="download" :size="14" /> Download .txt</button>
          </div>
          <p v-if="packNote" class="sf-hint mb8">{{ packNote }}</p>
          <p v-if="packError" class="sf-error mb8" role="alert">{{ packError }}</p>
          <textarea v-if="packText" class="sf-textarea mono" readonly rows="4" :value="packText.slice(0, 600) + (packText.length > 600 ? '…' : '')" aria-label="Generated site pack preview"></textarea>

          <div class="divider-line"></div>

          <h3 class="section-title">Import a pack</h3>
          <div class="sf-field">
            <label for="pack-import">Paste a SITE-FORGE://v1: pack</label>
            <textarea id="pack-import" v-model="importText" class="sf-textarea mono" rows="4" placeholder="SITE-FORGE://v1:eyJ…" spellcheck="false"></textarea>
            <span class="sf-hint">The checksum and every asset hash are verified before anything is saved. An existing site with the same ID is never overwritten — the import gets a fresh ID instead.</span>
          </div>
          <div class="row gap">
            <button class="sf-btn primary" :disabled="importBusy || !importText.trim()" @click="runImport"><SfIcon name="upload" :size="14" /> {{ importBusy ? 'Verifying…' : 'Verify and import' }}</button>
            <button class="sf-btn" @click="pickPackFile"><SfIcon name="file" :size="14" /> Choose pack file…</button>
            <input ref="importFile" type="file" class="hidden-input" accept=".txt,text/plain" aria-label="Choose a pack file" @change="onPackFile" />
          </div>
          <p v-if="importError" class="sf-error mt8" role="alert">{{ importError }}</p>
        </template>

        <!-- ============================= ANDROID APK ============================ -->
        <template v-else-if="tab === 'apk'">
          <h3 class="section-title">Android package — APK Download Hub</h3>
          <div class="apk-meta">
            <span class="sf-chip">Package <strong>{{ APK_PACKAGE_ID }}</strong></span>
            <span class="sf-chip">Version <strong>{{ APK_VERSION_NAME }}</strong> (code {{ APK_VERSION_CODE }})</span>
            <span class="sf-chip" :class="apkState.bridge?.native ? 'ok' : ''">{{ apkState.bridge?.native ? 'Native Android shell' : 'Browser environment' }}</span>
          </div>

          <div v-if="apkState.loading" class="sf-empty">Probing for a published APK artifact and building the Bootstrap Package…</div>

          <template v-else>
            <!-- verified artifact -->
            <div v-if="apkState.manifest" class="apk-card verified">
              <div class="apk-card-head">
                <SfIcon name="shield" :size="16" />
                <strong>{{ apkState.manifest.filename }}</strong>
                <span class="sf-chip" :class="apkState.manifest.signed ? 'ok' : 'warn'">{{ apkSignedLabel }}</span>
              </div>
              <table class="sf-table">
                <tbody>
                  <tr><th>Version</th><td>{{ apkState.manifest.version }} · code {{ APK_VERSION_CODE }}</td></tr>
                  <tr><th>Size</th><td>{{ formatBytes(apkState.manifest.bytes) }} ({{ apkState.manifest.bytes }} bytes)</td></tr>
                  <tr><th>SHA-256</th><td class="mono">{{ apkState.manifest.sha256 }}</td></tr>
                  <tr><th>Signing</th><td>{{ apkState.manifest.signingNote }}</td></tr>
                </tbody>
              </table>
              <p class="sf-hint mt4">The bytes are verified against this SHA-256 after download — the file is only offered if the hash matches exactly.</p>
              <div class="row gap mt8">
                <button class="sf-btn primary" :disabled="apkState.downloading" @click="downloadApk">
                  <SfIcon name="download" :size="14" /> {{ apkState.downloading ? 'Downloading & verifying…' : 'Download & verify APK' }}
                </button>
              </div>
              <p v-if="apkState.error" class="sf-error mt8" role="alert">{{ apkState.error }}</p>
              <div v-if="apkState.downloadResult && !apkState.downloadResult.verified" class="sf-banner error mt8">
                <SfIcon name="error" :size="14" />
                <div>
                  <strong>Artifact rejected.</strong> {{ apkState.downloadResult.error }}
                </div>
              </div>
            </div>

            <!-- bootstrap package -->
            <div v-else class="apk-card bootstrap">
              <div class="apk-card-head">
                <SfIcon name="package" :size="16" />
                <strong>Bootstrap Package (ZIP)</strong>
                <span class="sf-chip warn">NOT AN APK</span>
              </div>
              <p class="apk-explain">
                No published APK artifact was found on this deployment{{ apkState.manifestError ? ` (${apkState.manifestError})` : '' }}.
                SITE-FORGE never pretends otherwise. Instead you get a real <strong>Bootstrap Package</strong>: a valid ZIP with the
                package metadata, the exact build commands and the GitHub Actions workflow that produces the real APK — built by you or by CI.
              </p>
              <div v-if="apkState.bootstrap" class="bootstrap-detail">
                <div class="row gap">
                  <span class="sf-chip">{{ apkState.bootstrap.filename }}</span>
                  <span class="sf-chip">{{ formatBytes(apkState.bootstrap.bytes) }}</span>
                  <button class="sf-btn ghost small" title="Copy SHA-256" @click="copyBootstrapSha"><SfIcon name="copy" :size="12" /> sha256 {{ apkState.bootstrap.sha256.slice(0, 16) }}…</button>
                </div>
                <div class="sf-hint mt4">Files: {{ apkState.bootstrap.files.join(', ') }}</div>
                <div class="row gap mt8">
                  <button class="sf-btn primary" @click="downloadBootstrap"><SfIcon name="download" :size="14" /> Download Bootstrap Package (.zip)</button>
                  <a class="sf-btn" :href="WORKFLOW_URL" target="_blank" rel="noopener noreferrer"><SfIcon name="external" :size="13" /> View CI workflow</a>
                  <a class="sf-btn" :href="RELEASES_URL" target="_blank" rel="noopener noreferrer"><SfIcon name="external" :size="13" /> Releases page</a>
                </div>
                <details class="file-details mt8">
                  <summary>What is inside the Bootstrap Package</summary>
                  <ul class="file-list">
                    <li><code>manifest.json</code> — package id, version, artifact path, signing note</li>
                    <li><code>BUILD-COMMANDS.txt</code> — exact commands to build the APK locally</li>
                    <li><code>ci-workflow.yml</code> — the workflow that guards zero-TypeScript + parity and bundles the APK</li>
                    <li><code>README.txt</code> — the notes shown here</li>
                  </ul>
                  <p class="sf-hint mt4">{{ BOOTSTRAP_NOTES }}</p>
                  <pre class="cmd-block">{{ BOOTSTRAP_BUILD_COMMANDS.join('\n') }}</pre>
                </details>
              </div>
              <p v-if="apkState.error" class="sf-error mt8" role="alert">{{ apkState.error }}</p>
            </div>

            <!-- QR + bridge -->
            <div class="apk-lower">
              <div class="qr-card">
                <div class="side-title">QR code</div>
                <div v-if="apkState.qrSvg" class="qr-box" v-html="apkState.qrSvg"></div>
                <p class="sf-hint mt4">{{ apkState.qrInfo?.label }}</p>
                <p class="sf-mono tiny sf-faint sf-truncate" :title="apkState.qrInfo?.url">{{ apkState.qrInfo?.url }}</p>
              </div>
              <div class="bridge-card">
                <div class="side-title">Export delivery on this device</div>
                <p class="sf-hint">{{ apkState.bridge?.detail }}</p>
                <ul class="side-list mt8">
                  <li>Browser: exports download as ordinary files.</li>
                  <li>Android app: <code>SiteSharePlugin.shareExport</code> writes the file to the app cache and opens the system share sheet (max 64 MiB).</li>
                  <li>The APK is <strong>unsigned</strong> unless a real signing step produced the artifact and its manifest says so.</li>
                </ul>
              </div>
            </div>
          </template>
        </template>
      </div>

      <div class="sf-modal-foot">
        <span class="sf-hint foot-note">Everything runs locally in your browser — exports never upload your project.</span>
        <button class="sf-btn" @click="close">Close</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.export-modal {
  height: min(88vh, 820px);
}
.modal-tabs {
  padding: 6px 12px 0;
  flex: 0 0 auto;
}
.export-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 232px;
  gap: 16px;
}
@media (max-width: 760px) {
  .export-grid {
    grid-template-columns: 1fr;
  }
}
.section-title {
  margin: 0 0 6px;
  font-size: 14px;
  font-weight: 700;
}
.option-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 10px 0;
  padding: 9px 10px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--bg-panel);
}
.check-row {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  font-size: 12.5px;
  line-height: 1.4;
  cursor: pointer;
}
.check-row input {
  margin-top: 3px;
}
.row.gap {
  gap: 7px;
  flex-wrap: wrap;
}
.progress-wrap {
  padding: 6px 0;
}
.result-card {
  padding: 10px;
  border-radius: var(--radius-md);
  border: 1px solid var(--ok);
  background: var(--ok-soft);
}
.result-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
}

.result-head strong {
  flex: 1 1 auto;
}
.file-details {
  margin-top: 8px;
  font-size: 12px;
}
.file-details summary {
  cursor: pointer;
  font-weight: 600;
}
.file-list {
  margin: 6px 0 0;
  padding-left: 18px;
  max-height: 160px;
  overflow-y: auto;
  font-size: 11.5px;
  line-height: 1.55;
}
.export-side {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.side-card {
  padding: 9px 10px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--bg-panel);
}
.side-title {
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-dim);
  margin-bottom: 5px;
}
.side-list {
  margin: 0;
  padding-left: 16px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--text-dim);
}
.file-card {
  display: flex;
  gap: 12px;
  align-items: center;
  flex-wrap: wrap;
  margin-bottom: 9px;
  padding: 10px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--bg-panel);
}
.file-card .sf-grow {
  flex: 1 1 280px;
}
.file-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 700;
  margin-bottom: 3px;
}
.file-actions {
  display: flex;
  flex-direction: column;
  gap: 5px;
  flex: 0 0 auto;
}
.divider-line {
  height: 1px;
  background: var(--border);
  margin: 16px 0;
}
.hidden-input {
  display: none;
}
.apk-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
}
.apk-card {
  padding: 11px 12px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--bg-panel);
  margin-bottom: 12px;
}
.apk-card.verified {
  border-color: var(--ok);
}
.apk-card.bootstrap {
  border-color: var(--warn);
}
.apk-card-head {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  margin-bottom: 6px;
}
.apk-explain {
  font-size: 12.5px;
  line-height: 1.55;
  margin: 0 0 8px;
}
.bootstrap-detail {
  padding: 8px;
  border-radius: var(--radius-sm);
  background: var(--bg-input);
  border: 1px solid var(--border);
}
.cmd-block {
  margin: 8px 0 0;
  padding: 8px;
  border-radius: var(--radius-sm);
  background: var(--bg-elev);
  border: 1px solid var(--border);
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.55;
  overflow-x: auto;
  white-space: pre;
}
.apk-lower {
  display: grid;
  grid-template-columns: 220px minmax(0, 1fr);
  gap: 12px;
}
@media (max-width: 720px) {
  .apk-lower {
    grid-template-columns: 1fr;
  }
}
.qr-card,
.bridge-card {
  padding: 10px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--bg-panel);
}
.qr-box {
  width: 180px;
  height: 180px;
  margin: 0 auto;
  padding: 6px;
  border-radius: 8px;
  background: #ffffff;
}
.qr-box :deep(svg) {
  width: 100%;
  height: 100%;
  display: block;
}
.foot-note {
  flex: 1 1 auto;
  text-align: left;
}
</style>
