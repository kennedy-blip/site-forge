<script setup>
/**
 * SiteDoctorPanel — the Site Integrity Doctor (right-hand inspector tab).
 *
 * Findings come from `SiteDoctor.runSiteDoctor(site)`:
 *   - the 16 cross-language parity rules
 *   - compile-level checks (routes, links, responsive values, assets, CMS)
 *   - accessibility guidance (mirrored from Accessibility.js)
 *
 * Each finding states where it points and, where a safe reversible fix
 * exists, offers a one-click repair (applied as an undoable command).
 * Findings never block editing; export re-runs the doctor and blocks on errors.
 */
import { computed, ref } from 'vue';
import { useSiteStore } from '../composables/useSiteStore.js';
import { describeDoctorTarget } from '../services/SiteDoctor.js';
import SfIcon from './SfIcon.vue';

const store = useSiteStore();
const st = store.state;

const filter = ref('all'); // all | error | warning | info
const busyId = ref('');

const doctor = computed(() => st.doctor || { findings: [], summary: { error: 0, warning: 0, info: 0 } });

const filtered = computed(() => {
  const list = doctor.value.findings || [];
  if (filter.value === 'all') return list;
  const sev = filter.value.toUpperCase();
  return list.filter((f) => f.severity === sev);
});

function refresh() {
  store.runDoctor();
}

async function repair(f) {
  busyId.value = f.id;
  const res = await store.applyRepair(f);
  busyId.value = '';
  if (!res.ok) store.toast(res.error || 'Repair failed.', 'error');
}

function targetOf(f) {
  return describeDoctorTarget(st.site || {}, f);
}

function reveal(f) {
  store.reveal({
    pageId: f.pageId,
    blockId: f.blockId,
    componentId: f.componentId,
    collectionId: f.collectionId,
    entryId: f.entryId,
  });
}

function isRevealable(f) {
  return Boolean(f.pageId || f.blockId || f.componentId || f.collectionId || f.entryId);
}

const summary = computed(() => doctor.value.summary || { error: 0, warning: 0, info: 0 });
</script>

<template>
  <div class="doctor-panel">
    <div class="sf-panel-title">
      <span>Site Integrity Doctor</span>
      <button class="sf-btn small" title="Re-run all checks" @click="refresh"><SfIcon name="refresh" :size="13" /> Run</button>
    </div>

    <div class="doctor-summary">
      <button class="sum-chip" :class="{ active: filter === 'all' }" @click="filter = 'all'">All {{ (doctor.findings || []).length }}</button>
      <button class="sum-chip danger" :class="{ active: filter === 'error' }" @click="filter = 'error'"><SfIcon name="error" :size="12" /> {{ summary.error }} error{{ summary.error === 1 ? '' : 's' }}</button>
      <button class="sum-chip warn" :class="{ active: filter === 'warning' }" @click="filter = 'warning'"><SfIcon name="warning" :size="12" /> {{ summary.warning }} warning{{ summary.warning === 1 ? '' : 's' }}</button>
      <button class="sum-chip info" :class="{ active: filter === 'info' }" @click="filter = 'info'"><SfIcon name="info" :size="12" /> {{ summary.info }} info</button>
    </div>

    <div class="sf-scroll sf-grow">
      <div v-if="(doctor.findings || []).length === 0" class="doctor-clean">
        <SfIcon name="check" :size="26" />
        <p><strong>No findings.</strong></p>
        <p class="sf-hint">The 16 cross-language integrity rules, route compilation, link checks, responsive values, asset references and CMS validation all pass on this site.</p>
      </div>

      <div v-else-if="filtered.length === 0" class="sf-empty">No {{ filter }} findings.</div>

      <div v-for="f in filtered" :key="f.id" class="finding" :class="f.severity.toLowerCase()">
        <div class="finding-head">
          <span class="sev" :class="f.severity">{{ f.severity }}</span>
          <span class="finding-code">{{ f.code }}</span>
        </div>
        <div class="finding-msg">{{ f.message }}</div>
        <div v-if="targetOf(f)" class="finding-target">{{ targetOf(f) }}</div>
        <p v-if="f.hint" class="finding-hint">{{ f.hint }}</p>
        <div v-if="isRevealable(f) || f.repair" class="finding-actions">
          <button v-if="f.repair" class="sf-btn primary small" :disabled="busyId === f.id" :title="f.repair.description || 'Apply this repair'" @click="repair(f)">
            <SfIcon name="wand" :size="12" /> {{ busyId === f.id ? 'Applying…' : f.repair.label || 'Repair' }}
          </button>
          <button v-if="isRevealable(f)" class="sf-btn small" @click="reveal(f)"><SfIcon name="external" :size="12" /> Show</button>
        </div>
      </div>
    </div>

    <div class="doctor-foot sf-hint">
      Parity rules match the Rust and Go implementations against <code>backend/golden_vectors.json</code>. Repairs are ordinary undoable edits.
    </div>
  </div>
</template>

<style scoped>
.doctor-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
}
.doctor-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 0 10px 8px;
}
.sum-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--border);
  background: var(--bg-panel);
  font-size: 11px;
  font-weight: 600;
  color: var(--text-dim);
}
.sum-chip:hover {
  border-color: var(--accent);
}
.sum-chip.active {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent);
}
.sum-chip.danger:not(.active) {
  color: var(--danger);
}
.sum-chip.warn:not(.active) {
  color: var(--warn);
}
.sum-chip.info:not(.active) {
  color: var(--info);
}
.doctor-clean {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 22px 16px;
  text-align: center;
  color: var(--ok);
}
.doctor-clean p {
  margin: 2px 0;
  color: var(--text);
}
.finding-hint {
  margin: 5px 0 0;
  font-size: 11px;
  line-height: 1.45;
  color: var(--text-dim);
}
.doctor-foot {
  padding: 8px 12px;
  border-top: 1px solid var(--border);
  background: var(--bg-panel);
  font-size: 10.5px;
  line-height: 1.4;
}
</style>
