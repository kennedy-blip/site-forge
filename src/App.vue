<script setup>
/**
 * SITE-FORGE — application shell.
 *
 * Layout: top bar · left icon rail · left panel (Blocks/Pages/CMS/Components/
 * Assets) · center live preview stage · right inspector (Design/Doctor/
 * Accessibility/Breakpoints/Routes/Revisions) · toasts · modals · palette.
 *
 * Also owns:
 *   - boot (store.init, hardware gatekeeper measurement, theme application)
 *   - global keyboard shortcuts
 *   - the WebGL theme underlay (with its truthful mode reporting)
 *   - the boot / error screens
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useSiteStore } from './composables/useSiteStore.js';
import { collectHardwareProfile, deriveGatekeeperPolicy } from './services/Platform.js';
import ThemeUnderlay from './components/ThemeUnderlay.vue';
import TopBar from './components/TopBar.vue';
import BlockTree from './components/BlockTree.vue';
import BlockPalette from './components/BlockPalette.vue';
import PagesPanel from './components/PagesPanel.vue';
import CmsPanel from './components/CmsPanel.vue';
import ComponentsPanel from './components/ComponentsPanel.vue';
import AssetsPanel from './components/AssetsPanel.vue';
import SitePreview from './components/SitePreview.vue';
import BlockInspector from './components/BlockInspector.vue';
import SiteDoctorPanel from './components/SiteDoctorPanel.vue';
import AccessibilityInspector from './components/AccessibilityInspector.vue';
import BreakpointInspector from './components/BreakpointInspector.vue';
import RouteCompilerPanel from './components/RouteCompilerPanel.vue';
import RevisionsPanel from './components/RevisionsPanel.vue';
import ExportHub from './components/ExportHub.vue';
import SettingsModal from './components/SettingsModal.vue';
import ShortcutsModal from './components/ShortcutsModal.vue';
import CommandPalette from './components/CommandPalette.vue';
import SfIcon from './components/SfIcon.vue';

const store = useSiteStore();
const st = store.state;

/* --------------------------------- boot ---------------------------------- */

const booting = ref(true);
const gatekeeper = ref(null);
const underlayMode = ref('starting');
const underlayDetail = ref('');
let bootStarted = false;

onMounted(async () => {
  if (bootStarted) return;
  bootStarted = true;
  // Hardware gatekeeper is advisory: it only decides whether decorative motion runs.
  try {
    const profile = await collectHardwareProfile();
    gatekeeper.value = deriveGatekeeperPolicy(profile);
  } catch {
    gatekeeper.value = { webglUnderlay: true, webglReason: 'Hardware profile unavailable; the underlay decides for itself.' };
  }
  try {
    await store.init();
  } catch (err) {
    console.error('[SITE-FORGE] init failed:', err);
  }
  booting.value = false;
  window.addEventListener('keydown', onGlobalKeydown);
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onGlobalKeydown);
});

/* -------------------------------- theme ---------------------------------- */

watch(
  () => st.theme,
  (theme) => {
    document.documentElement.setAttribute('data-theme', theme);
  },
  { immediate: true }
);

const underlayEnabled = computed(() => {
  if (gatekeeper.value && gatekeeper.value.webglUnderlay === false) return false;
  return true;
});

function onUnderlayMode(payload) {
  underlayMode.value = payload?.mode || 'starting';
  underlayDetail.value = payload?.detail || '';
}

/* --------------------------------- panels -------------------------------- */

const RAIL = [
  { id: 'blocks', label: 'Blocks', icon: 'blocks' },
  { id: 'pages', label: 'Pages', icon: 'pages' },
  { id: 'cms', label: 'CMS', icon: 'cms' },
  { id: 'components', label: 'Comp', icon: 'components' },
  { id: 'assets', label: 'Assets', icon: 'assets' },
];

const wideScreen = ref(typeof window !== 'undefined' ? window.innerWidth > 980 : true);
const narrowScreen = computed(() => !wideScreen.value);

function railActive(id) {
  return st.ui.panel === id && (wideScreen.value || st.ui.leftOpen);
}

function railClick(id) {
  // On narrow screens the left panel is a drawer: selecting opens it;
  // tapping the active rail button again closes the drawer.
  if (narrowScreen.value && st.ui.panel === id && st.ui.leftOpen) {
    st.ui.leftOpen = false;
    return;
  }
  store.setPanel(id);
}

let resizeHandler = null;

onMounted(() => {
  const apply = () => {
    wideScreen.value = window.innerWidth > 980;
    if (wideScreen.value) {
      st.ui.leftOpen = false; // reset drawer state when returning to wide layout
    }
  };
  resizeHandler = () => apply();
  window.addEventListener('resize', resizeHandler);
  apply();
});
onBeforeUnmount(() => {
  if (resizeHandler) window.removeEventListener('resize', resizeHandler);
});

function openRightDrawer() {
  st.ui.rightOpen = true;
}

/* ---------------------------- inspector tabs ----------------------------- */

const INSPECTOR_TABS = [
  { id: 'design', label: 'Design', icon: 'edit', title: 'Block content and responsive styles' },
  { id: 'doctor', label: 'Doctor', icon: 'doctor', title: 'Site Integrity Doctor' },
  { id: 'a11y', label: 'A11y', icon: 'a11y', title: 'Accessibility Inspector' },
  { id: 'breakpoints', label: 'Widths', icon: 'breakpoints', title: 'Breakpoint parity inspector' },
  { id: 'routes', label: 'Routes', icon: 'routes', title: 'CMS route compiler' },
  { id: 'revisions', label: 'Revisions', icon: 'history', title: 'Saved revisions and autosaves' },
];

const doctorErrors = computed(() => st.doctor?.summary?.error || 0);
const doctorWarnings = computed(() => st.doctor?.summary?.warning || 0);

function tabBadge(id) {
  if (id === 'doctor') return doctorErrors > 0 ? doctorErrors : doctorWarnings > 0 ? doctorWarnings : 0;
  if (id === 'revisions') return (st.revisions || []).length;
  return 0;
}

function tabBadgeClass(id) {
  if (id === 'doctor') return doctorErrors > 0 ? 'badge' : 'badge warn';
  return 'badge soft';
}

/* -------------------------------- toasts --------------------------------- */

const toastIcon = (kind) => ({ success: 'check', error: 'error', warning: 'warning', info: 'info' }[kind] || 'dot');

/* ------------------------------ shortcuts -------------------------------- */

function isTypingTarget(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

function blockOps() {
  return st.editingScope === 'component' ? { componentId: st.selectedComponentId } : { pageId: st.selectedPageId };
}

function onGlobalKeydown(e) {
  const mod = e.ctrlKey || e.metaKey;
  const typing = isTypingTarget(e.target);

  // Command palette: Ctrl/Cmd+K (works even while typing outside of palette)
  if (mod && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    st.ui.paletteOpen = !st.ui.paletteOpen;
    return;
  }

  if (e.key === 'Escape') {
    if (st.ui.paletteOpen) return; // palette handles its own close
    if (st.ui.modal) {
      store.closeModal();
      return;
    }
    if (typing) return;
    if (st.selectedBlockId) {
      st.selectedBlockId = null;
      return;
    }
    if (st.ui.leftOpen && narrowScreen.value) st.ui.leftOpen = false;
    if (st.ui.rightOpen && narrowScreen.value) st.ui.rightOpen = false;
    return;
  }

  if (st.ui.paletteOpen) return; // palette owns keys

  // Save: Ctrl+S
  if (mod && e.key.toLowerCase() === 's') {
    e.preventDefault();
    store.flushSave();
    return;
  }

  // Export: Ctrl+E
  if (mod && e.key.toLowerCase() === 'e') {
    e.preventDefault();
    store.openModal('export');
    return;
  }

  if (typing) return;

  // Undo / redo
  if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) {
    e.preventDefault();
    store.undo();
    return;
  }
  if (mod && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) {
    e.preventDefault();
    store.redo();
    return;
  }

  // Help
  if (e.key === '?') {
    e.preventDefault();
    store.openModal('shortcuts');
    return;
  }

  // Block operations
  if (st.selectedBlockId && !st.ui.modal) {
    if (mod && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      store.duplicateBlock(st.selectedBlockId, blockOps());
      return;
    }
    if (e.key === 'Delete') {
      e.preventDefault();
      store.deleteBlock(st.selectedBlockId, blockOps());
      return;
    }
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      store.nudgeBlock(st.selectedBlockId, e.key === 'ArrowUp' ? 'up' : 'down', blockOps());
      return;
    }
  }

  // Preview widths: Alt+1 / Alt+2 / Alt+3
  if (e.altKey && (e.key === '1' || e.key === '2' || e.key === '3')) {
    e.preventDefault();
    const target = e.key === '1' ? 'desktop' : e.key === '2' ? 'tablet' : 'mobile';
    store.toggleApkFrame(false);
    store.setPreviewMode(target);
  }
}

/* ------------------------------ misc derived ------------------------------ */

const bootError = computed(() => st.bootError);
const storageError = computed(() => st.storage.error);
const demoBanner = computed(() => Boolean(st.site?.demo));

function retryBoot() {
  location.reload();
}

const leftPanelComponent = computed(() => {
  switch (st.ui.panel) {
    case 'pages':
      return PagesPanel;
    case 'cms':
      return CmsPanel;
    case 'components':
      return ComponentsPanel;
    case 'assets':
      return AssetsPanel;
    case 'blocks':
    default:
      return null; // handled inline (tree + palette)
  }
});

const inspectorComponent = computed(() => {
  switch (st.ui.inspectorTab) {
    case 'doctor':
      return SiteDoctorPanel;
    case 'a11y':
      return AccessibilityInspector;
    case 'breakpoints':
      return BreakpointInspector;
    case 'routes':
      return RouteCompilerPanel;
    case 'revisions':
      return RevisionsPanel;
    case 'design':
    default:
      return BlockInspector;
  }
});

const mobileDrawerOpen = computed(() => narrowScreen.value && (st.ui.leftOpen || st.ui.rightOpen));

function closeDrawers() {
  st.ui.leftOpen = false;
  st.ui.rightOpen = false;
}
</script>

<template>
  <div class="sf-app">
    <!-- Decorative WebGL2 underlay (static frame with reduced motion; CSS fallback otherwise) -->
    <ThemeUnderlay
      class="sf-underlay"
      :theme="st.theme"
      :enabled="underlayEnabled"
      :max-fps="gatekeeper?.maxAnimatedFps || 60"
      @mode="onUnderlayMode"
    />

    <!-- ============================== BOOT ============================== -->
    <div v-if="booting" class="sf-boot" role="status" aria-live="polite">
      <img src="/icons/icon-192.png" alt="" width="64" height="64" style="border-radius: 16px" />
      <div class="logo">SITE-FORGE</div>
      <p class="sub">Opening your local vault — projects, revisions and assets stay on this device.</p>
      <div class="sf-progress" style="width: min(320px, 80%)"><span style="width: 40%"></span></div>
    </div>

    <!-- ============================== BOOT ERROR ============================== -->
    <div v-else-if="bootError || !st.site" class="sf-boot" role="alert">
      <SfIcon name="warning" :size="34" />
      <div class="logo">Vault unavailable</div>
      <p class="sub">{{ bootError || 'No project could be opened. The local vault may be blocked (private mode or missing storage permission).' }}</p>
      <button class="sf-btn primary" @click="retryBoot"><SfIcon name="refresh" :size="14" /> Reload SITE-FORGE</button>
      <p class="sf-hint">Your projects are stored locally in this browser's IndexedDB. Clearing site data removes them — export a project pack regularly if the data matters.</p>
    </div>

    <!-- ============================== WORKSPACE ============================== -->
    <template v-else>
      <TopBar />

      <div class="sf-body">
        <!-- Icon rail -->
        <nav class="sf-rail" aria-label="Workspace panels">
          <button
            v-for="r in RAIL"
            :key="r.id"
            class="sf-rail-btn"
            :class="{ active: railActive(r.id) }"
            :title="`${r.label} panel`"
            :aria-label="`${r.label} panel`"
            :aria-pressed="railActive(r.id) ? 'true' : 'false'"
            @click="railClick(r.id)"
          >
            <SfIcon :name="r.icon" :size="19" />
            <span>{{ r.label }}</span>
            <span v-if="r.id === 'pages' && (st.site?.pages || []).length > 0" class="badge soft">{{ st.site.pages.length }}</span>
            <span v-if="r.id === 'cms' && (st.site?.collections || []).length > 0" class="badge soft">{{ st.site.collections.length }}</span>
          </button>
        </nav>

        <!-- Left panel -->
        <aside class="sf-left" :class="{ open: st.ui.leftOpen }" aria-label="Editing panel">
          <template v-if="st.ui.panel === 'blocks'">
            <div class="blocks-panel">
              <div class="blocks-top sf-grow">
                <BlockTree />
              </div>
              <div class="blocks-bottom sf-grow">
                <BlockPalette />
              </div>
            </div>
          </template>
          <component :is="leftPanelComponent" v-else-if="leftPanelComponent" />
        </aside>

        <!-- Center stage -->
        <main class="sf-stage" aria-label="Preview stage">
          <SitePreview :underlay-mode="underlayMode" />
        </main>

        <!-- Right inspector -->
        <aside class="sf-right" :class="{ open: st.ui.rightOpen }" aria-label="Inspector">
          <div class="sf-tabs" role="tablist" aria-label="Inspector sections">
            <button
              v-for="t in INSPECTOR_TABS"
              :key="t.id"
              class="sf-tab"
              :class="{ active: st.ui.inspectorTab === t.id }"
              role="tab"
              :aria-selected="st.ui.inspectorTab === t.id ? 'true' : 'false'"
              :title="t.title"
              @click="store.setInspectorTab(t.id)"
            >
              <SfIcon :name="t.icon" :size="13" />
              <span>{{ t.label }}</span>
              <span v-if="tabBadge(t.id) > 0" :class="tabBadgeClass(t.id)">{{ tabBadge(t.id) }}</span>
            </button>
          </div>
          <component :is="inspectorComponent" class="inspector-body" />
        </aside>

        <!-- Mobile drawer scrim -->
        <div v-if="mobileDrawerOpen" class="drawer-scrim" aria-hidden="true" @click="closeDrawers"></div>
      </div>

      <!-- Narrow-screen inspector toggle -->
      <button v-if="narrowScreen" class="sf-right-toggle floating" title="Open inspector" aria-label="Open inspector" @click="openRightDrawer">
        <SfIcon name="edit" :size="16" /> Inspector
      </button>

      <!-- Storage error banner -->
      <div v-if="storageError" class="global-banner error" role="alert">
        <SfIcon name="error" :size="14" />
        <span>Save error: {{ storageError }}. Your latest changes may not be persisted — free up space or export a project pack.</span>
        <button class="sf-btn small" @click="st.storage.error = ''">Dismiss</button>
      </div>
    </template>

    <!-- ============================== TOASTS ============================== -->
    <div class="sf-toasts" aria-live="polite" aria-atomic="false">
      <div v-for="t in st.toasts" :key="t.id" class="sf-toast" :class="t.kind" role="status">
        <SfIcon :name="toastIcon(t.kind)" :size="15" />
        <span class="sf-grow">{{ t.message }}</span>
        <button class="close" aria-label="Dismiss notification" @click="store.dismissToast(t.id)">×</button>
      </div>
    </div>

    <!-- ============================== MODALS ============================== -->
    <ExportHub v-if="st.ui.modal === 'export'" initial-tab="static" />
    <ExportHub v-else-if="st.ui.modal === 'apk'" initial-tab="apk" />
    <SettingsModal v-else-if="st.ui.modal === 'settings'" />
    <ShortcutsModal v-else-if="st.ui.modal === 'shortcuts'" />

    <CommandPalette v-if="st.ui.paletteOpen" />
  </div>
</template>

<style scoped>
.sf-underlay {
  /* ThemeUnderlay root is already position:fixed inset:0 z-index:0 */
}
.blocks-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}
.blocks-top {
  flex: 1 1 55%;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  border-bottom: 1px solid var(--border);
}
.blocks-bottom {
  flex: 0 1 45%;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.inspector-body {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.sf-tab {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.sf-tab .badge {
  min-width: 15px;
  height: 15px;
  padding: 0 4px;
  border-radius: var(--radius-pill);
  background: var(--danger);
  color: #fff;
  font-size: 9px;
  font-weight: 800;
  line-height: 15px;
  text-align: center;
}
.sf-tab .badge.warn {
  background: var(--warn);
  color: #231a00;
}
.sf-tab .badge.soft {
  background: var(--bg-active);
  color: var(--text-dim);
}
.detail-label {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.drawer-scrim {
  position: absolute;
  inset: 0;
  z-index: 55;
  background: rgba(2, 5, 10, 0.45);
}
.floating {
  position: fixed;
  right: 14px;
  bottom: 14px;
  z-index: 70;
  display: inline-flex !important;
  align-items: center;
  gap: 6px;
  padding: 9px 14px !important;
  border-radius: var(--radius-pill) !important;
  border: 1px solid var(--accent) !important;
  background: var(--accent) !important;
  color: var(--accent-ink) !important;
  font-weight: 700;
  font-size: 12.5px;
  box-shadow: var(--shadow);
}
.global-banner {
  position: fixed;
  left: 50%;
  bottom: 14px;
  transform: translateX(-50%);
  z-index: var(--z-toast);
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: min(640px, calc(100vw - 28px));
  padding: 9px 12px;
  border-radius: var(--radius-md);
  border: 1px solid var(--danger);
  background: var(--danger-soft);
  color: var(--text);
  font-size: 12.5px;
  box-shadow: var(--shadow);
}
</style>
