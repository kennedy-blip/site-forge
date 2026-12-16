<script setup>
/**
 * BreakpointInspector — Breakpoint Parity Inspector.
 *
 * Compares how the current page's blocks resolve styles at the three preview
 * widths (desktop 1440, tablet 768, mobile 390) and surfaces real mismatches
 * that need a decision:
 *
 *   - OVERFLOW_RISK        fixed pixel widths / max-widths wider than a narrower
 *                          viewport with no responsive override
 *   - HIDDEN_ON_NARROW     display:none on a narrower breakpoint drops content
 *   - GRID_TOO_TIGHT       a grid keeps ≥3 columns on mobile (cramped cards)
 *   - GAP_UNSCALED         desktop gap is very large and unchanged on mobile
 *   - PADDING_UNSCALED     desktop padding ≥ 64px unchanged on mobile
 *   - TYPE_UNSCALED        desktop font size ≥ 40px unchanged on mobile
 *   - TAP_TARGET           a button/link block whose effective padding is tiny
 *   - UNBALANCED_HEIGHT    a container has vertical margin on mobile only
 *
 * Every entry shows the effective value at each width (with the breakpoint it
 * came from) and jumps to the block when selected.
 */
import { computed, ref } from 'vue';
import { useSiteStore } from '../composables/useSiteStore.js';
import { resolveBlockStyles, BLOCK_CATALOG, PREVIEW_WIDTHS, BREAKPOINTS } from '../services/SiteSchema.js';
import { compileSite } from '../services/SiteCompiler.js';
import SfIcon from './SfIcon.vue';

const store = useSiteStore();
const st = store.state;

const scopeFilter = ref('all'); // all | mismatches

const WIDTHS = [
  { bp: 'desktop', label: 'Desktop', width: PREVIEW_WIDTHS.desktop },
  { bp: 'tablet', label: 'Tablet', width: PREVIEW_WIDTHS.tablet },
  { bp: 'mobile', label: 'Mobile', width: PREVIEW_WIDTHS.mobile },
];

/** Flatten the current editing tree into [{node, ancestors}] entries. */
function walkTree(nodes, ancestors, out) {
  for (const node of nodes || []) {
    out.push({ node, ancestors });
    if (Array.isArray(node.children)) walkTree(node.children, ancestors.concat([node]), out);
  }
  return out;
}

const blocks = computed(() => {
  const tree = store.activeTree;
  if (!tree) return [];
  return walkTree(tree, [], []);
});

const site = computed(() => st.site);

/** Effective resolved styles per breakpoint for one node. */
function rowFor(node) {
  const byBp = {};
  for (const bp of BREAKPOINTS) byBp[bp] = resolveBlockStyles(node, bp);
  return byBp;
}

function styleValue(row, bp, key) {
  return row[bp].values[key];
}

function labelOf(node) {
  const cat = BLOCK_CATALOG[node.type];
  const p = node.props || {};
  let extra = '';
  if (node.type === 'heading' || node.type === 'paragraph') extra = (p.text || '').slice(0, 28);
  else if (node.type === 'button' || node.type === 'link') extra = p.label || '';
  else if (node.type === 'componentInstance') {
    const comp = st.site?.components.find((c) => c.id === p.componentId);
    extra = comp ? comp.name : '';
  }
  return extra ? `${cat?.label || node.type} · ${extra}` : cat?.label || node.type;
}

const findings = computed(() => {
  const out = [];
  for (const { node } of blocks.value) {
    const row = rowFor(node);
    const mobile = row.mobile;
    const desktop = row.desktop;
    const type = node.type;
    const isContainer = ['section', 'container', 'stack', 'grid'].includes(type);

    // 1. fixed width larger than mobile viewport with no mobile override
    const widthDesktop = desktop.values.widthPercent;
    const maxWidthDesktop = desktop.values.maxWidthPx;
    if (Number.isInteger(maxWidthDesktop) && maxWidthDesktop > 390 && mobile.values.maxWidthPx === maxWidthDesktop) {
      out.push({
        id: `${node.id}:maxWidth`,
        code: 'OVERFLOW_RISK',
        severity: 'WARNING',
        nodeId: node.id,
        message: `Max width ${maxWidthDesktop}px is unchanged on mobile (390px viewport). The block is wider than the screen.`,
        hint: 'Set a smaller Max width for the mobile breakpoint (Design → Mobile).',
        values: { desktop: maxWidthDesktop, tablet: row.tablet.values.maxWidthPx, mobile: mobile.values.maxWidthPx },
      });
    }

    // 2. display none on a narrower breakpoint
    for (const bp of ['tablet', 'mobile']) {
      if (row[bp].values.display === 'none' && desktop.values.display !== 'none') {
        const from = row[bp].inheritedFrom?.display;
        out.push({
          id: `${node.id}:hidden:${bp}`,
          code: 'HIDDEN_ON_NARROW',
          severity: 'INFO',
          nodeId: node.id,
          message: `${labelOf(node)} is hidden (display:none) on ${bp} (widths ≤ ${bp === 'tablet' ? '1023' : '767'}px).`,
          hint: from ? `Explicit ${bp} override.` : 'Inherited from a wider breakpoint override.',
          values: { desktop: desktop.values.display || 'default', tablet: row.tablet.values.display || 'default', mobile: row.mobile.values.display || 'default' },
        });
      }
    }

    // 3. grid too tight on mobile
    if (type === 'grid') {
      const colsD = desktop.values.gridColumns || 1;
      const colsM = mobile.values.gridColumns || colsD;
      if (colsM >= 3 && colsD >= 3) {
        out.push({
          id: `${node.id}:gridCols`,
          code: 'GRID_TOO_TIGHT',
          severity: 'WARNING',
          nodeId: node.id,
          message: `Grid keeps ${colsM} columns on mobile (390px ≈ ${Math.round(390 / colsM)}px per column).`,
          hint: 'Reduce grid columns to 1–2 for the mobile breakpoint.',
          values: { desktop: colsD, tablet: row.tablet.values.gridColumns || colsD, mobile: colsM },
        });
      }
    }

    // 4. gap not scaled
    if (isContainer) {
      const gapD = desktop.values.gapPx;
      const gapM = mobile.values.gapPx;
      if (Number.isInteger(gapD) && gapD >= 32 && gapM === gapD) {
        out.push({
          id: `${node.id}:gap`,
          code: 'GAP_UNSCALED',
          severity: 'INFO',
          nodeId: node.id,
          message: `Gap is ${gapD}px on both desktop and mobile.`,
          hint: 'Consider a smaller mobile gap (e.g. half) to save vertical space.',
          values: { desktop: gapD, tablet: row.tablet.values.gapPx ?? 'inherit', mobile: gapM },
        });
      }
    }

    // 5. padding not scaled
    if (isContainer) {
      const padD = desktop.values.paddingPx;
      const padM = mobile.values.paddingPx;
      if (Number.isInteger(padD) && padD >= 64 && padM === padD) {
        out.push({
          id: `${node.id}:padding`,
          code: 'PADDING_UNSCALED',
          severity: 'INFO',
          nodeId: node.id,
          message: `Padding is ${padD}px on mobile as well as desktop.`,
          hint: 'Set a smaller mobile padding (e.g. 24px) so content has room on a 390px screen.',
          values: { desktop: padD, tablet: row.tablet.values.paddingPx ?? 'inherit', mobile: padM },
        });
      }
    }

    // 6. large font size not scaled
    if (type === 'heading' || type === 'paragraph' || type === 'quote') {
      const fsD = desktop.values.fontSizeMilli;
      const fsM = mobile.values.fontSizeMilli;
      if (Number.isInteger(fsD) && fsD >= 40000 && fsM === fsD) {
        out.push({
          id: `${node.id}:fontSize`,
          code: 'TYPE_UNSCALED',
          severity: 'WARNING',
          nodeId: node.id,
          message: `Font size stays ${(fsD / 1000).toFixed(0)}px on mobile.`,
          hint: 'Set a smaller mobile font size (e.g. 28000–32000) to prevent awkward wrapping.',
          values: { desktop: (fsD / 1000).toFixed(0) + 'px', tablet: (row.tablet.values.fontSizeMilli || fsD) / 1000 + 'px', mobile: (fsM / 1000).toFixed(0) + 'px' },
        });
      }
    }

    // 7. small tap targets (button/link with explicit tiny padding or default small font)
    if (type === 'button' || type === 'link') {
      const pad = mobile.values.paddingPx ?? 8;
      if (Number.isInteger(pad) && pad < 6) {
        out.push({
          id: `${node.id}:tap`,
          code: 'TAP_TARGET',
          severity: 'WARNING',
          nodeId: node.id,
          message: `${labelOf(node)} has only ${pad}px padding on mobile — a small touch target.`,
          hint: 'Aim for at least 44×44 CSS px of tappable area (padding ≥ 10–12px).',
          values: { desktop: desktop.values.paddingPx ?? 'default', tablet: row.tablet.values.paddingPx ?? 'inherit', mobile: pad },
        });
      }
    }

    // 8. margin-block only on mobile
    if (isContainer) {
      const mbM = mobile.values.marginBlockPx;
      const hasExplicitMobile = mobile.explicit.has('marginBlockPx');
      if (hasExplicitMobile && Number.isInteger(mbM) && mbM > 48) {
        out.push({
          id: `${node.id}:marginBlock`,
          code: 'UNBALANCED_HEIGHT',
          severity: 'INFO',
          nodeId: node.id,
          message: `Vertical margin is ${mbM}px only on mobile (inherited value differs).`,
          hint: 'Large mobile-only vertical margins push content far below the fold.',
          values: { desktop: desktop.values.marginBlockPx ?? 'default', tablet: row.tablet.values.marginBlockPx ?? 'inherit', mobile: mbM },
        });
      }
    }
  }
  return out;
});

const visibleFindings = computed(() => {
  if (scopeFilter.value === 'all') return findings.value;
  return findings.value.filter((f) => f.severity === 'ERROR' || f.severity === 'WARNING');
});

const counts = computed(() => {
  const c = { ERROR: 0, WARNING: 0, INFO: 0 };
  for (const f of findings.value) c[f.severity] += 1;
  return c;
});

/** Route/compile overview for this page: does the page exist in the export plan? */
const routeStatus = computed(() => {
  if (!st.site) return null;
  try {
    const compiled = compileSite(st.site, {});
    const page = st.editingScope === 'page' ? store.activePage : null;
    if (!page) return null;
    const route = compiled.routes.find((r) => r.pageId === page.id) || null;
    return {
      included: Boolean(route),
      path: route?.path || null,
      warning: compiled.warnings.find((w) => w.includes(page.title)) || '',
    };
  } catch {
    return null;
  }
});

const selectedRow = computed(() => {
  const node = store.selectedBlock;
  if (!node) return null;
  const row = rowFor(node);
  const keys = new Set();
  for (const bp of BREAKPOINTS) for (const k of Object.keys(row[bp].values)) keys.add(k);
  const explicit = new Set();
  for (const bp of BREAKPOINTS) for (const k of Object.keys(node.styles?.[bp] || {})) explicit.add(k);
  return {
    node,
    keys: [...keys].sort(),
    explicit,
    row,
  };
});

function show(nodeId) {
  st.selectedBlockId = nodeId;
  store.setInspectorTab('design');
}

function formatVal(v) {
  if (v === undefined || v === null) return '—';
  if (typeof v === 'number' && v >= 1000 && Number.isInteger(v)) return String(v);
  return String(v);
}
</script>

<template>
  <div class="bp-panel">
    <div class="sf-panel-title">
      <span>Breakpoint Parity</span>
      <span class="sf-chip" title="Preview widths">1440 / 768 / 390</span>
    </div>

    <div class="width-legend">
      <div v-for="w in WIDTHS" :key="w.bp" class="width-pill" :class="{ active: st.previewMode === w.bp }">
        <SfIcon :name="w.bp" :size="13" />
        <span>{{ w.label }}</span>
        <span class="sf-mono tiny">{{ w.width }}px</span>
      </div>
    </div>

    <div v-if="routeStatus" class="route-status" :class="{ off: !routeStatus.included }">
      <SfIcon :name="routeStatus.included ? 'check' : 'warning'" :size="13" />
      <span v-if="routeStatus.included">This page exports as <code>{{ routeStatus.path }}</code>.</span>
      <span v-else>This page has no exportable route (fix slug/parent in the Pages panel).</span>
    </div>

    <div class="bp-summary">
      <button class="sum-chip" :class="{ active: scopeFilter === 'all' }" @click="scopeFilter = 'all'">All {{ findings.length }}</button>
      <button class="sum-chip warn" :class="{ active: scopeFilter === 'mismatches' }" @click="scopeFilter = 'mismatches'">
        <SfIcon name="warning" :size="12" /> {{ counts.WARNING }} warning{{ counts.WARNING === 1 ? '' : 's' }}
      </button>
      <span class="sf-hint">{{ counts.INFO }} info</span>
    </div>

    <div class="sf-scroll sf-grow">
      <div v-if="visibleFindings.length === 0" class="sf-empty">
        <SfIcon name="check" :size="22" />
        <p class="mt4">No breakpoint mismatches on this {{ st.editingScope === 'component' ? 'component' : 'page' }}.</p>
        <p class="sf-hint mt4">The inspector checks width, grid columns, gap, padding, font size, tap targets and hidden content across desktop, tablet and mobile.</p>
      </div>

      <div v-for="f in visibleFindings" :key="f.id" class="finding" :class="f.severity.toLowerCase()">
        <div class="finding-head">
          <span class="sev" :class="f.severity">{{ f.severity }}</span>
          <span class="finding-code">{{ f.code }}</span>
        </div>
        <div class="finding-msg">{{ f.message }}</div>
        <div class="value-strip">
          <div class="val-cell"><span class="k">Desktop</span><span class="v">{{ formatVal(f.values.desktop) }}</span></div>
          <div class="val-cell"><span class="k">Tablet</span><span class="v">{{ formatVal(f.values.tablet) }}</span></div>
          <div class="val-cell"><span class="k">Mobile</span><span class="v">{{ formatVal(f.values.mobile) }}</span></div>
        </div>
        <p v-if="f.hint" class="finding-hint">{{ f.hint }}</p>
        <div class="finding-actions">
          <button class="sf-btn small" @click="show(f.nodeId)"><SfIcon name="edit" :size="12" /> Fix in Design</button>
        </div>
      </div>

      <!-- Resolved style table for the selected block -->
      <div v-if="selectedRow" class="resolved-table">
        <div class="resolved-title">Selected block: {{ labelOf(selectedRow.node) }}</div>
        <table class="sf-table">
          <thead>
            <tr>
              <th>Property</th>
              <th v-for="w in WIDTHS" :key="w.bp">{{ w.label }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="key in selectedRow.keys" :key="key">
              <td>
                {{ key }}
                <span v-if="selectedRow.explicit.has(key)" class="sf-chip accent tiny-chip" title="Has at least one explicit breakpoint override">set</span>
              </td>
              <td v-for="w in WIDTHS" :key="w.bp" class="sf-mono">
                {{ formatVal(selectedRow.row[w.bp].values[key]) }}
                <span v-if="selectedRow.row[w.bp].explicit.has(key)" class="sf-faint" title="Explicit at this breakpoint">●</span>
              </td>
            </tr>
            <tr v-if="selectedRow.keys.length === 0">
              <td colspan="4" class="sf-hint">No style values set on this block — it uses the default appearance at every width.</td>
            </tr>
          </tbody>
        </table>
        <p class="sf-hint mt4">● marks an explicit override at that breakpoint. Other values are inherited through the cascade (desktop → tablet → mobile).</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.bp-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
}
.width-legend {
  display: flex;
  gap: 4px;
  padding: 0 10px 8px;
}
.width-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: 1 1 0;
  justify-content: center;
  padding: 4px 5px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-panel);
  font-size: 10.5px;
  font-weight: 600;
  color: var(--text-dim);
}
.width-pill.active {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent);
}
.route-status {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0 10px 8px;
  padding: 6px 8px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--ok);
  background: var(--ok-soft);
  font-size: 11.5px;
}
.route-status.off {
  border-color: var(--warn);
  background: var(--warn-soft);
}
.bp-summary {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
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
.sum-chip.active {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent);
}
.value-strip {
  display: flex;
  gap: 4px;
  margin-top: 6px;
}
.val-cell {
  flex: 1 1 0;
  display: flex;
  flex-direction: column;
  padding: 3px 6px;
  border-radius: var(--radius-sm);
  background: var(--bg-input);
  border: 1px solid var(--border);
}
.val-cell .k {
  font-size: 9.5px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--text-faint);
}
.val-cell .v {
  font-size: 12px;
  font-weight: 600;
  font-family: var(--font-mono);
}
.finding-hint {
  margin: 5px 0 0;
  font-size: 11px;
  line-height: 1.45;
  color: var(--text-dim);
}
.resolved-table {
  margin: 4px 10px 14px;
  padding: 8px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--bg-panel);
}
.resolved-title {
  font-size: 12px;
  font-weight: 700;
  margin-bottom: 5px;
}
.tiny-chip {
  padding: 0 4px;
  font-size: 9px;
}
</style>
