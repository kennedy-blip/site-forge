<script setup>
/**
 * SettingsModal — workspace, appearance, design tokens, storage, sync, and
 * the admin diagnostics (stack audit + JS/Rust/Go parity report).
 *
 * This modal deliberately shows measured data only:
 *   - storage usage comes from the vault's storage estimate
 *   - the stack audit is computed at build time from the real source tree
 *   - the parity report is the committed report checked against the golden
 *     vector hash
 *   - the sync queue has no network calls unless an endpoint was configured
 */
import { computed, reactive, ref, watch } from 'vue';
import { useSiteStore, ASSIST_MODES, RBAC_ROLES, THEMES } from '../composables/useSiteStore.js';
import { SYNC_ENDPOINT_DISCLOSURE } from '../services/SyncQueue.js';
import { formatBytes } from '../services/AssetService.js';
import SfIcon from './SfIcon.vue';

const store = useSiteStore();
const st = store.state;

const tab = ref('appearance');
const localError = ref('');
const localNote = ref('');

const TABS = [
  { id: 'appearance', label: 'Appearance' },
  { id: 'workspace', label: 'Workspace' },
  { id: 'tokens', label: 'Design tokens' },
  { id: 'storage', label: 'Storage & sync' },
  { id: 'diagnostics', label: 'Diagnostics' },
];

function close() {
  store.closeModal();
}

/* ------------------------------- appearance ------------------------------- */

const SWATCHES = {
  obsidian: ['#080b12', '#111827', '#5eead4'],
  daylight: ['#eef3f9', '#ffffff', '#0f6b8a'],
  darkroom: ['#120a07', '#22130c', '#ff8a4c'],
  ecoglass: ['#06110e', '#0e201a', '#6ee7b7'],
};

function pickTheme(id) {
  store.setTheme(id);
}
function pickAssist(id) {
  store.setAssistMode(id);
}
function pickRole(id) {
  store.setRole(id);
}

const roleFeatures = computed(() => {
  const role = RBAC_ROLES.find((r) => r.id === st.role);
  return role ? role.features : [];
});

/* -------------------------------- workspace ------------------------------- */

const ws = reactive({ baseUrl: '', locale: '', mobileMaxPx: 767, tabletMaxPx: 1023 });
const wsError = ref('');
const wsSaved = ref(false);

watch(
  () => [st.site?.id, st.site?.baseUrl, st.site?.locale, st.site?.breakpoints?.mobileMaxPx, st.site?.breakpoints?.tabletMaxPx],
  () => {
    if (!st.site) return;
    ws.baseUrl = st.site.baseUrl || '';
    ws.locale = st.site.locale || 'en';
    ws.mobileMaxPx = st.site.breakpoints?.mobileMaxPx ?? 767;
    ws.tabletMaxPx = st.site.breakpoints?.tabletMaxPx ?? 1023;
    wsError.value = '';
    wsSaved.value = false;
  },
  { immediate: true }
);

async function saveWorkspace() {
  wsError.value = '';
  wsSaved.value = false;
  const res = await store.updateSiteSettings({
    baseUrl: ws.baseUrl,
    locale: ws.locale,
    breakpoints: { mobileMaxPx: Number(ws.mobileMaxPx), tabletMaxPx: Number(ws.tabletMaxPx) },
  });
  if (!res || !res.ok) {
    wsError.value = (res && res.error) || 'Settings were rejected.';
    return;
  }
  wsSaved.value = true;
  store.toast('Workspace settings saved.', 'success', 2400);
}

/* --------------------------------- tokens --------------------------------- */

const TOKEN_COLOR_KEYS = [
  { key: 'ink', label: 'Ink (text)' },
  { key: 'paper', label: 'Paper (page background)' },
  { key: 'accent', label: 'Accent' },
  { key: 'muted', label: 'Muted text' },
  { key: 'surface', label: 'Surface' },
  { key: 'line', label: 'Line / border' },
];
const SPACING_KEYS = ['xs', 'sm', 'md', 'lg', 'xl'];

const tokenDraft = reactive({ colors: {}, fonts: {}, spacing: {}, maxContentWidthPx: 1120 });
const tokenError = ref('');

watch(
  () => st.site?.id,
  () => syncTokenDraft(),
  { immediate: true }
);
watch(
  () => st.site?.tokens,
  () => syncTokenDraft(),
  { deep: true }
);

function syncTokenDraft() {
  const t = st.site?.tokens;
  if (!t) return;
  tokenDraft.colors = { ...(t.colors || {}) };
  tokenDraft.fonts = { ...(t.fonts || {}) };
  tokenDraft.spacing = { ...(t.spacingPx || {}) };
  tokenDraft.maxContentWidthPx = t.maxContentWidthPx ?? 1120;
}

async function applyTokens() {
  tokenError.value = '';
  const spacingPx = {};
  for (const k of SPACING_KEYS) {
    const v = Number(tokenDraft.spacing[k]);
    if (Number.isInteger(v)) spacingPx[k] = v;
  }
  const res = await store.updateTokens({
    colors: { ...tokenDraft.colors },
    fonts: { ...tokenDraft.fonts },
    spacingPx,
    maxContentWidthPx: Number(tokenDraft.maxContentWidthPx),
  });
  if (!res || !res.ok) {
    tokenError.value = (res && res.error) || 'Tokens were rejected.';
    return;
  }
  store.toast('Design tokens updated.', 'success', 2400);
}

function resetTokensToDemoDefaults() {
  // No hidden defaults: re-read the current site tokens (the draft is just an editable copy).
  syncTokenDraft();
  tokenError.value = '';
}

/* ------------------------------ storage & sync ---------------------------- */

const storagePercent = computed(() => {
  const { usage, quota } = st.storage;
  if (!usage || !quota) return null;
  return Math.min(100, Math.round((usage / quota) * 1000) / 10);
});

const syncDraft = reactive({ endpoint: '', consent: false });
const syncBusy = ref(false);
const syncError = ref('');

async function saveSync() {
  syncError.value = '';
  syncBusy.value = true;
  try {
    const res = await store.configureSyncEndpoint(syncDraft.endpoint, syncDraft.consent);
    if (!res || !res.ok) {
      syncError.value = (res && res.error) || 'Sync endpoint was rejected.';
      return;
    }
    store.toast(res.disabled ? 'Sync endpoint removed — no network calls will be made.' : 'Sync endpoint configured (consent recorded).', 'success', 3200);
  } finally {
    syncBusy.value = false;
  }
}

const syncSummary = computed(() => st.syncSummary || null);

async function runSimulation() {
  syncBusy.value = true;
  try {
    const res = await store.simulateSync();
    store.toast(res?.ok ? `Local sync simulation ran: ${res.applied ?? 0} item(s) replayed with no network calls.` : res?.error || 'Simulation failed.', res?.ok ? 'success' : 'warning', 3600);
  } finally {
    syncBusy.value = false;
  }
}

async function deleteDemo() {
  const res = await store.deleteDemo();
  if (!res.ok) store.toast(res.error || 'No demo to delete.', 'muted', 2400);
}

async function refreshStorage() {
  await store.refreshStorage();
  store.toast('Storage estimate refreshed.', 'muted', 1600);
}

const isDemo = computed(() => Boolean(st.site?.demo));

/* ------------------------------- diagnostics ------------------------------ */

const audit = typeof __SITE_FORGE_STACK_AUDIT__ !== 'undefined' ? __SITE_FORGE_STACK_AUDIT__ : null;
const parity = typeof __SITE_FORGE_PARITY_REPORT__ !== 'undefined' ? __SITE_FORGE_PARITY_REPORT__ : null;
const appVersion = typeof __SITE_FORGE_APP_VERSION__ !== 'undefined' ? __SITE_FORGE_APP_VERSION__ : 'dev';

const auditRows = computed(() => {
  if (!audit) return [];
  return Object.entries(audit.measured || {})
    .map(([name, m]) => ({ name, lines: m.lines, files: m.files, percent: m.percent, planned: audit.planned?.[name] ?? null }))
    .sort((a, b) => b.lines - a.lines);
});

const parityOk = computed(() => Boolean(parity && parity.goldenSha256Matches));

/* ---------------------------------- misc ---------------------------------- */

const swSw = computed(() => {
  const sw = typeof window !== 'undefined' ? window.__SITE_FORGE_SW__ : null;
  return sw || { supported: false, updateAvailable: false, offlineReady: false, applyUpdate: null };
});

function applyUpdate() {
  if (swSw.value.applyUpdate) swSw.value.applyUpdate(true);
}

const vaultBackendLabel = computed(() => {
  const b = st.vaultBackend;
  if (b === 'indexeddb') return 'IndexedDB (five-store vault)';
  if (b === 'memory') return 'In-memory fallback';
  return b || 'unknown';
});
</script>

<template>
  <div class="sf-modal-backdrop" role="dialog" aria-modal="true" aria-label="Settings" @click.self="close">
    <div class="sf-modal wide settings-modal">
      <div class="sf-modal-head">
        <span><SfIcon name="settings" :size="16" /> Settings</span>
        <button class="sf-btn icon ghost small" aria-label="Close" @click="close"><SfIcon name="close" :size="15" /></button>
      </div>

      <div class="sf-tabs modal-tabs">
        <button v-for="t in TABS" :key="t.id" class="sf-tab" :class="{ active: tab === t.id }" @click="tab = t.id">{{ t.label }}</button>
      </div>

      <div class="sf-modal-body">
        <!-- ============================ APPEARANCE ============================ -->
        <template v-if="tab === 'appearance'">
          <h3 class="section-title">Theme</h3>
          <div class="theme-list">
            <button v-for="t in THEMES" :key="t.id" class="theme-row" :class="{ active: st.theme === t.id }" @click="pickTheme(t.id)">
              <span class="theme-swatch">
                <span v-for="c in SWATCHES[t.id]" :key="c" :style="{ background: c }"></span>
              </span>
              <span class="sf-grow">
                <span class="theme-name">{{ t.label }}</span>
                <span class="sf-hint">{{ t.description }}</span>
              </span>
              <SfIcon v-if="st.theme === t.id" name="check" :size="15" />
            </button>
          </div>
          <p class="sf-hint">Theme is stored with the project. The decorative WebGL underlay pauses when the tab is hidden and stays still with reduced motion — or falls back to CSS when WebGL2 is unavailable.</p>

          <h3 class="section-title mt8">Assist mode</h3>
          <div class="choice-row">
            <button v-for="m in ASSIST_MODES" :key="m.id" class="choice-card" :class="{ active: st.assistMode === m.id }" @click="pickAssist(m.id)">
              <strong>{{ m.label }}</strong>
              <span class="sf-hint">{{ m.description }}</span>
            </button>
          </div>

          <h3 class="section-title mt8">Role preset</h3>
          <div class="choice-row">
            <button v-for="r in RBAC_ROLES" :key="r.id" class="choice-card" :class="{ active: st.role === r.id }" @click="pickRole(r.id)">
              <strong>{{ r.label }}</strong>
              <span class="sf-hint">{{ r.description }}</span>
            </button>
          </div>
          <p class="sf-hint">Role presets control which advanced panels are offered ({{ roleFeatures.length }} features enabled for {{ st.role }}). They are a local workspace control, not a security boundary.</p>
        </template>

        <!-- ============================ WORKSPACE ============================ -->
        <template v-if="tab === 'workspace'">
          <template v-if="st.site">
            <div class="sf-field">
              <label for="ws-title">Site title</label>
              <input id="ws-title" class="sf-input" :value="st.site.title" maxlength="80" @change="store.renameSite(st.site.id, $event.target.value)" />
              <span class="sf-hint">Shown in the project switcher, the default document title suffix, and export file names.</span>
            </div>
            <div class="sf-field">
              <label for="ws-base">Public base URL</label>
              <input id="ws-base" v-model="ws.baseUrl" class="sf-input" placeholder="https://example.com" spellcheck="false" />
              <span class="sf-hint">Required for a sitemap. Must be http(s) with no spaces. Leave empty to skip sitemap generation.</span>
            </div>
            <div class="sf-field">
              <label for="ws-locale">Document language (BCP 47)</label>
              <input id="ws-locale" v-model="ws.locale" class="sf-input" placeholder="en" spellcheck="false" />
              <span class="sf-hint">Written as <code>&lt;html lang&gt;</code> on every exported page. The accessibility audit flags a missing language.</span>
            </div>
            <div class="bp-grid">
              <div class="sf-field">
                <label for="ws-bp-m">Mobile max width (px)</label>
                <input id="ws-bp-m" v-model.number="ws.mobileMaxPx" class="sf-input" type="number" min="0" max="3999" />
              </div>
              <div class="sf-field">
                <label for="ws-bp-t">Tablet max width (px)</label>
                <input id="ws-bp-t" v-model.number="ws.tabletMaxPx" class="sf-input" type="number" min="1" max="4000" />
              </div>
            </div>
            <p class="sf-hint">Breakpoints must satisfy 0 ≤ mobile max &lt; tablet max. Wider than tablet max is desktop (1440px preview).</p>
            <p v-if="wsError" class="sf-error" role="alert">{{ wsError }}</p>
            <div class="row gap mt8">
              <button class="sf-btn primary" @click="saveWorkspace"><SfIcon name="save" :size="14" /> Save workspace settings</button>
              <span v-if="wsSaved" class="sf-chip ok"><SfIcon name="check" :size="12" /> Saved</span>
              <button v-if="isDemo" class="sf-btn danger" title="Remove the generated demo project and its demo assets" @click="deleteDemo"><SfIcon name="trash" :size="14" /> Delete demo project</button>
            </div>
          </template>
          <div v-else class="sf-empty">No active site.</div>
        </template>

        <!-- ========================== DESIGN TOKENS ========================== -->
        <template v-if="tab === 'tokens'">
          <template v-if="st.site">
            <h3 class="section-title">Colour tokens</h3>
            <div class="token-grid">
              <label v-for="c in TOKEN_COLOR_KEYS" :key="c.key" class="token-cell">
                <span class="sf-label">{{ c.label }}</span>
                <span class="token-input-row">
                  <input type="color" class="color-well" :value="/^#[0-9a-fA-F]{6}$/.test(tokenDraft.colors[c.key] || '') ? tokenDraft.colors[c.key] : '#447a68'" :aria-label="`${c.label} colour picker`" @input="tokenDraft.colors[c.key] = $event.target.value" />
                  <input class="sf-input mono" :value="tokenDraft.colors[c.key] || ''" maxlength="9" :aria-label="`${c.label} hex value`" @input="tokenDraft.colors[c.key] = $event.target.value" />
                </span>
              </label>
            </div>

            <h3 class="section-title mt8">Fonts</h3>
            <div class="token-grid">
              <label class="token-cell">
                <span class="sf-label">Body font stack</span>
                <input v-model="tokenDraft.fonts.body" class="sf-input" spellcheck="false" />
              </label>
              <label class="token-cell">
                <span class="sf-label">Heading font stack</span>
                <input v-model="tokenDraft.fonts.heading" class="sf-input" spellcheck="false" />
              </label>
            </div>
            <p class="sf-hint">Only system/installed font families — no web-font downloads. Letters, digits, spaces, commas, quotes and hyphens only.</p>

            <h3 class="section-title mt8">Spacing scale (px)</h3>
            <div class="spacing-grid">
              <label v-for="k in SPACING_KEYS" :key="k" class="token-cell">
                <span class="sf-label sf-mono">{{ k }}</span>
                <input v-model.number="tokenDraft.spacing[k]" class="sf-input" type="number" min="0" max="160" :aria-label="`${k} spacing`" />
              </label>
            </div>

            <div class="sf-field mt8">
              <label for="tk-maxw">Max content width (px)</label>
              <input id="tk-maxw" v-model.number="tokenDraft.maxContentWidthPx" class="sf-input" type="number" min="480" max="1600" />
              <span class="sf-hint">Whole number between 480 and 1600.</span>
            </div>
            <p v-if="tokenError" class="sf-error" role="alert">{{ tokenError }}</p>
            <div class="row gap mt8">
              <button class="sf-btn primary" @click="applyTokens"><SfIcon name="save" :size="14" /> Apply tokens</button>
              <button class="sf-btn" @click="resetTokensToDemoDefaults">Revert unsaved changes</button>
            </div>
            <p class="sf-hint mt8">Contrast is re-checked by the Accessibility Inspector after every change; the Doctor reports any token that fails WCAG AA.</p>
          </template>
          <div v-else class="sf-empty">No active site.</div>
        </template>

        <!-- ========================= STORAGE & SYNC ========================= -->
        <template v-if="tab === 'storage'">
          <h3 class="section-title">Local storage</h3>
          <div class="stat-grid inner">
            <div class="stat">
              <div class="k">Vault backend</div>
              <div class="v small-v">{{ vaultBackendLabel }}</div>
              <div class="s">{{ (st.storeNames || []).length }} object stores</div>
            </div>
            <div class="stat">
              <div class="k">Estimated usage</div>
              <div class="v">{{ st.storage.usage != null ? formatBytes(st.storage.usage) : '—' }}</div>
              <div class="s">{{ st.storage.quota != null ? `of ${formatBytes(st.storage.quota)}` : 'quota unknown' }}</div>
            </div>
            <div class="stat">
              <div class="k">Saves</div>
              <div class="v">{{ st.saveCount }}</div>
              <div class="s">{{ st.storage.pendingWrites }} pending</div>
            </div>
          </div>
          <div v-if="storagePercent != null" class="mt8">
            <div class="sf-progress"><span :style="{ width: storagePercent + '%' }"></span></div>
            <div class="sf-hint mt4">{{ storagePercent }}% of the reported quota used. Revisions are stored in the vault and count toward this.</div>
          </div>
          <ul v-if="(st.vaultNotes || []).length > 0" class="note-list mt8">
            <li v-for="(n, i) in st.vaultNotes" :key="i">{{ n }}</li>
          </ul>
          <div class="row gap mt8">
            <button class="sf-btn small" @click="refreshStorage"><SfIcon name="refresh" :size="13" /> Refresh estimate</button>
            <span class="sf-hint">Everything is stored on this device (IndexedDB). Nothing leaves the browser unless you export it.</span>
          </div>

          <h3 class="section-title mt8">Sync queue (opt-in)</h3>
          <p class="sf-hint">{{ st.syncDisclosure || SYNC_ENDPOINT_DISCLOSURE }}</p>
          <div v-if="syncSummary" class="stat-grid inner mt8">
            <div class="stat">
              <div class="k">Queued</div>
              <div class="v">{{ syncSummary.pending ?? 0 }}</div>
              <div class="s">operations</div>
            </div>
            <div class="stat">
              <div class="k">Endpoint</div>
              <div class="v small-v">{{ syncSummary.endpoint || 'not configured' }}</div>
              <div class="s">{{ syncSummary.endpoint ? 'network allowed on explicit sync' : 'no network calls are made' }}</div>
            </div>
          </div>
          <div class="sf-field mt8">
            <label for="sync-ep">Sync endpoint URL (empty = disabled)</label>
            <input id="sync-ep" v-model="syncDraft.endpoint" class="sf-input mono" placeholder="https://sync.example.com/queue" spellcheck="false" />
          </div>
          <label class="check-row mb8">
            <input v-model="syncDraft.consent" type="checkbox" />
            <span>I understand that enabling an endpoint sends queued operation metadata to that URL when I sync.</span>
          </label>
          <p v-if="syncError" class="sf-error">{{ syncError }}</p>
          <div class="row gap">
            <button class="sf-btn primary" :disabled="syncBusy" @click="saveSync">{{ syncDraft.endpoint.trim() ? 'Save sync endpoint' : 'Disable sync' }}</button>
            <button class="sf-btn" :disabled="syncBusy" title="Replay the queue locally against an in-memory fixture — no network calls" @click="runSimulation"><SfIcon name="cpu" :size="13" /> Run local simulation</button>
          </div>
        </template>

        <!-- =========================== DIAGNOSTICS =========================== -->
        <template v-if="tab === 'diagnostics'">
          <h3 class="section-title">App health</h3>
          <table class="sf-table mb8">
            <tbody>
              <tr><th>Version</th><td class="mono">{{ appVersion }}</td></tr>
              <tr><th>Service worker</th><td>{{ swSw.supported ? (swSw.offlineReady ? 'Offline ready' : 'Registered') : 'Not supported in this browser' }} <span v-if="swSw.updateAvailable" class="sf-chip warn">Update available</span></td></tr>
              <tr><th>Vault</th><td>{{ vaultBackendLabel }}</td></tr>
              <tr><th>Doctor</th><td>{{ st.doctor?.summary?.error || 0 }} errors · {{ st.doctor?.summary?.warning || 0 }} warnings · {{ st.doctor?.summary?.info || 0 }} info</td></tr>
            </tbody>
          </table>
          <div v-if="swSw.updateAvailable" class="row gap mb8">
            <button class="sf-btn small primary" @click="applyUpdate"><SfIcon name="refresh" :size="13" /> Apply update &amp; reload</button>
          </div>

          <h3 class="section-title mt8">Stack audit (measured at build time)</h3>
          <template v-if="audit">
            <table class="sf-table">
              <thead>
                <tr><th>Language</th><th>Lines</th><th>Files</th><th>Share</th><th>Planned</th></tr>
              </thead>
              <tbody>
                <tr v-for="r in auditRows" :key="r.name">
                  <td>{{ r.name }}</td>
                  <td class="mono">{{ r.lines.toLocaleString() }}</td>
                  <td>{{ r.files }}</td>
                  <td>{{ r.percent }}%</td>
                  <td class="sf-faint">{{ r.planned != null ? r.planned + '%' : '—' }}</td>
                </tr>
              </tbody>
            </table>
            <div class="mt4">
              <span class="sf-chip" :class="audit.tsAudit?.status === 'PASS' ? 'ok' : 'danger'">
                <SfIcon :name="audit.tsAudit?.status === 'PASS' ? 'check' : 'error'" :size="12" />
                Zero-TypeScript guard: {{ audit.tsAudit?.status }} ({{ audit.tsAudit?.tsFiles }} .ts files, {{ audit.tsAudit?.tsconfigFiles }} tsconfigs, {{ audit.tsAudit?.langTsHits }} TypeScript script tags)
              </span>
              <span class="sf-hint"> · {{ audit.totalLines.toLocaleString() }} measured lines across {{ audit.tsAudit?.scannedFiles }} files</span>
            </div>
            <p class="sf-hint mt4">Percentages are a factual snapshot of the source tree — they will drift as the code changes.</p>
          </template>
          <p v-else class="sf-hint">The stack audit is only available in a built bundle.</p>

          <h3 class="section-title mt8">JS · Rust · Go parity</h3>
          <template v-if="parity">
            <div class="sf-banner" :class="parityOk ? 'info' : 'error'">
              <SfIcon :name="parityOk ? 'check' : 'warning'" :size="15" />
              <div>
                <strong>{{ parityOk ? 'Parity report matches the golden vectors' : 'Parity report is stale — golden vector hash changed' }}</strong>
                <div class="sf-hint mt4">
                  {{ parity.cases?.breakpoints ?? '—' }} breakpoint · {{ parity.cases?.slugs ?? '—' }} slug · {{ parity.cases?.urls ?? '—' }} URL · {{ parity.cases?.sites ?? '—' }} site projections ·
                  {{ parity.findings ?? '—' }} findings · CLI bytes rust {{ parity.cliBytes?.rust ?? '—' }} / go {{ parity.cliBytes?.go ?? '—' }}.
                </div>
                <div class="sf-mono tiny mt4">golden sha256: {{ (parity.goldenSha256 || '').slice(0, 24) }}…</div>
              </div>
            </div>
          </template>
          <p v-else class="sf-hint">
            No committed parity report yet. Run <code>node scripts/compare-parity.mjs --report</code> to write <code>backend/parity-report.json</code>, then rebuild.
          </p>
        </template>
      </div>

      <div class="sf-modal-foot">
        <span class="sf-hint foot-note">SITE-FORGE v{{ appVersion }} · local-first, offline-capable</span>
        <button class="sf-btn" @click="close">Close</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.settings-modal {
  height: min(88vh, 820px);
}
.modal-tabs {
  padding: 6px 12px 0;
  flex: 0 0 auto;
}
.section-title {
  margin: 0 0 8px;
  font-size: 13.5px;
  font-weight: 700;
}
.theme-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 8px;
}
.theme-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 10px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--bg-panel);
  text-align: left;
}
.theme-row:hover {
  border-color: var(--accent);
}
.theme-row.active {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.theme-row .sf-grow {
  display: flex;
  flex-direction: column;
}
.theme-name {
  font-size: 12.5px;
  font-weight: 700;
}
.choice-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 6px;
  margin-bottom: 8px;
}
.choice-card {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 8px 10px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--bg-panel);
  text-align: left;
  font-size: 12.5px;
}
.choice-card:hover {
  border-color: var(--accent);
}
.choice-card.active {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.bp-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.row.gap {
  gap: 7px;
  flex-wrap: wrap;
  align-items: center;
}
.check-row {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  font-size: 12px;
  line-height: 1.45;
  cursor: pointer;
}
.check-row input {
  margin-top: 2px;
}
.token-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
  gap: 8px;
  margin-bottom: 8px;
}
.token-cell {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.token-input-row {
  display: flex;
  gap: 5px;
  align-items: center;
}
.color-well {
  width: 34px;
  height: 30px;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: none;
  flex: 0 0 34px;
}
.spacing-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(88px, 1fr));
  gap: 8px;
}
.stat-grid.inner {
  padding: 0 0 6px;
}
.stat .v.small-v {
  font-size: 12px;
  font-weight: 600;
  word-break: break-word;
}
.note-list {
  margin: 0;
  padding-left: 18px;
  font-size: 11.5px;
  color: var(--text-dim);
  line-height: 1.5;
}
.foot-note {
  flex: 1 1 auto;
  text-align: left;
}
</style>
