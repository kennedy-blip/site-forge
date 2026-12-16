<script setup>
/**
 * AccessibilityInspector — automated accessibility guidance (never certification).
 *
 * Runs `runAccessibilityAudit(site)` from Accessibility.js:
 *   contrast (WCAG 2.x relative luminance), heading structure, alt text,
 *   link labels and destinations, focus styles, CMS field validity, page
 *   metadata, document language, and template title emptiness.
 *
 * The disclaimer is shown permanently and the same audit result is written
 * into every static export as accessibility-report.json.
 */
import { computed, ref, watch } from 'vue';
import { useSiteStore } from '../composables/useSiteStore.js';
import { ACCESSIBILITY_DISCLAIMER, describeFindingTarget } from '../services/Accessibility.js';
import SfIcon from './SfIcon.vue';

const store = useSiteStore();
const st = store.state;

const filter = ref('all');
const busy = ref(false);

const audit = computed(() => st.a11y || { findings: [], summary: { error: 0, warning: 0, info: 0 }, disclaimer: ACCESSIBILITY_DISCLAIMER });

const filtered = computed(() => {
  const list = audit.value.findings || [];
  if (filter.value === 'all') return list;
  return list.filter((f) => f.severity === filter.value.toUpperCase());
});

function run() {
  busy.value = true;
  if (st.site) st.a11y = null;
  // runAccessibilityAudit is synchronous; re-run through the store for a fresh snapshot.
  store.auditSite();
  busy.value = false;
}

// Re-run whenever the project structurally changes (cheap: O(blocks)).
watch(
  () => (st.site ? [st.site.revision, st.site.id] : null),
  () => {
    if (st.site) store.auditSite();
  }
);

const summary = computed(() => audit.value.summary || { error: 0, warning: 0, info: 0 });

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

function targetOf(f) {
  return describeFindingTarget(st.site || {}, f);
}
</script>

<template>
  <div class="a11y-panel">
    <div class="sf-panel-title">
      <span>Accessibility Inspector</span>
      <button class="sf-btn small" :disabled="busy" title="Re-run the audit" @click="run"><SfIcon name="refresh" :size="13" /> Run</button>
    </div>

    <div class="a11y-disclaimer" role="note">
      <SfIcon name="info" :size="13" />
      <span>{{ audit.disclaimer || ACCESSIBILITY_DISCLAIMER }}</span>
    </div>

    <div class="a11y-summary">
      <button class="sum-chip" :class="{ active: filter === 'all' }" @click="filter = 'all'">All {{ (audit.findings || []).length }}</button>
      <button class="sum-chip danger" :class="{ active: filter === 'error' }" @click="filter = 'error'"><SfIcon name="error" :size="12" /> {{ summary.error }}</button>
      <button class="sum-chip warn" :class="{ active: filter === 'warning' }" @click="filter = 'warning'"><SfIcon name="warning" :size="12" /> {{ summary.warning }}</button>
      <button class="sum-chip info" :class="{ active: filter === 'info' }" @click="filter = 'info'"><SfIcon name="info" :size="12" /> {{ summary.info }}</button>
    </div>

    <div class="sf-scroll sf-grow">
      <div v-if="(audit.findings || []).length === 0" class="a11y-clean">
        <SfIcon name="check" :size="26" />
        <p><strong>No automated findings.</strong></p>
        <p class="sf-hint">Automated checks cover contrast ratios, heading order, alt text, link labels/destinations, metadata and document language. Manual testing with a keyboard and a screen reader is still recommended.</p>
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
        <div v-if="isRevealable(f)" class="finding-actions">
          <button class="sf-btn small" @click="reveal(f)"><SfIcon name="external" :size="12" /> Show in editor</button>
        </div>
      </div>
    </div>

    <div class="a11y-foot sf-hint">
      Every export writes the same audit to <code>accessibility-report.json</code>. WCAG AA contrast needs 4.5:1 for normal text and 3:1 for large text (24px, or 18.66px bold).
    </div>
  </div>
</template>

<style scoped>
.a11y-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
}
.a11y-disclaimer {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin: 0 10px 8px;
  padding: 7px 9px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--info);
  background: var(--info-soft);
  font-size: 11px;
  line-height: 1.45;
  color: var(--text);
}
.a11y-summary {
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
.a11y-clean {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 22px 16px;
  text-align: center;
  color: var(--ok);
}
.a11y-clean p {
  margin: 2px 0;
  color: var(--text);
}
.finding-hint {
  margin: 5px 0 0;
  font-size: 11px;
  line-height: 1.45;
  color: var(--text-dim);
}
.a11y-foot {
  padding: 8px 12px;
  border-top: 1px solid var(--border);
  background: var(--bg-panel);
  font-size: 10.5px;
  line-height: 1.4;
}
</style>
