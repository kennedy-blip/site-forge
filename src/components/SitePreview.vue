<script setup>
/**
 * SitePreview — isolated live preview workbench.
 *
 * - Renders the compiler's preview document into an iframe sandboxed with
 *   ONLY `allow-scripts`: the frame runs in an opaque origin, so preview
 *   content can never touch the editor's origin, storage, or DOM. The bridge
 *   talks to the editor exclusively through postMessage.
 * - Device widths: Desktop 1440, Tablet 768, Mobile 390 (+ draggable custom width).
 * - APK frame: a phone bezel around the 390px mobile viewport.
 * - Clicks in the preview navigate between real routes (via the preview
 *   bridge postMessage protocol) and select blocks (data-sf-id) in the editor.
 * - Preview simulation banners are explicit:
 *     "SIMULATOR ACTIVE — NO NETWORK REQUESTS" (preview compiled locally)
 *     "SIMULATOR ACTIVE — CANVAS FALLBACK"   (WebGL2 unavailable)
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useSiteStore } from '../composables/useSiteStore.js';
import { PREVIEW_MODES } from '../composables/useSiteStore.js';
import SfIcon from './SfIcon.vue';

const store = useSiteStore();
const st = store.state;

const props = defineProps({
  underlayMode: { type: String, default: 'starting' },
});

const iframeRef = ref(null);
const frameReady = ref(false);
const customWidth = ref(null);
const resizing = ref(false);
const frameKey = ref(0);

const mode = computed(() => PREVIEW_MODES.find((m) => m.id === st.previewMode) || PREVIEW_MODES[2]);

const frameWidth = computed(() => {
  if (customWidth.value) return customWidth.value;
  return mode.value.width;
});

const frameHeight = computed(() => {
  // Fit the available stage height with a sensible aspect ratio.
  if (st.apkFrame) return 760;
  if (st.previewMode === 'mobile') return 780;
  return null; // fluid
});

const routeLabel = computed(() => {
  if (!st.site) return '/';
  const t = st.previewTarget;
  if (!t) return '/';
  if (t.pageId) {
    const page = st.site.pages.find((p) => p.id === t.pageId);
    if (!page) return '/';
    if (page.kind === 'collectionTemplate' && t.entryId) {
      const coll = st.site.collections.find((c) => c.id === page.collectionId);
      const entry = coll?.entries?.find((e) => e.id === t.entryId);
      return `/${coll?.slug || 'collection'}/${entry?.slug || 'entry'}/`;
    }
    if (page.id === st.site.homePageId) return '/';
    return `/${page.slug || 'page'}/`;
  }
  if (t.collectionId) {
    const coll = st.site.collections.find((c) => c.id === t.collectionId);
    if (t.entryId) {
      const entry = coll?.entries?.find((e) => e.id === t.entryId);
      return `/${coll?.slug || 'collection'}/${entry?.slug || 'entry'}/`;
    }
    return `/${coll?.slug || 'collection'}/`;
  }
  return '/';
});

const simBanner = computed(() => {
  // The preview compiles locally: nothing is ever requested over the network.
  return 'SIMULATOR ACTIVE — NO NETWORK REQUESTS';
});

const canvasFallback = computed(() => props.underlayMode === 'canvas-fallback' || props.underlayMode === 'disabled');

const srcdoc = computed(() => st.previewHtml || '');

function setMode(id) {
  store.setPreviewMode(id);
}

function toggleApk(value) {
  store.toggleApkFrame(value);
}

function reload() {
  frameReady.value = false;
  store.refreshPreview();
  frameKey.value += 1;
}

let messageHandler = null;

onMounted(() => {
  messageHandler = async (event) => {
    const frame = iframeRef.value;
    if (!frame || event.source !== frame.contentWindow) return; // only messages from our preview frame
    const data = event.data;
    if (!data || data.source !== 'siteforge-preview') return;
    if (data.type === 'ready') {
      frameReady.value = true;
      return;
    }
    if (data.type === 'select' && data.blockId) {
      const page = store.activePage;
      if (page && store.activeTree) {
        st.editingScope = 'page';
        st.selectedBlockId = data.blockId;
      }
      return;
    }
    if (data.type === 'navigate') {
      const href = data.href || '';
      const target = store.resolvePreviewHref(href);
      if (target) {
        await store.previewPage(null, target);
        frameReady.value = false;
      } else if (/^https?:/i.test(href)) {
        store.toast('External links are not opened from the preview frame.', 'muted', 2600);
      }
    }
  };
  window.addEventListener('message', messageHandler);
});

onBeforeUnmount(() => {
  if (messageHandler) window.removeEventListener('message', messageHandler);
});

watch(
  () => st.previewHtml,
  () => {
    frameReady.value = false;
  }
);

/* --------------------------- drag-to-resize width ------------------------- */

function startResize(event) {
  resizing.value = true;
  event.preventDefault();
  const startX = event.clientX;
  const startWidth = frameWidth.value;
  const onMove = (e) => {
    const next = Math.round(Math.min(1440, Math.max(320, startWidth + (e.clientX - startX) * 2)));
    customWidth.value = next;
  };
  const onUp = () => {
    resizing.value = false;
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
}

function resetWidth() {
  customWidth.value = null;
}

const previewTitle = computed(() => {
  const page = store.activePage;
  return page ? `Preview of ${page.title}` : 'Site preview';
});

const hasPreview = computed(() => Boolean(st.previewHtml));

const activeBreakpointHint = computed(() => {
  const w = frameWidth.value;
  const bp = st.site?.breakpoints || { mobileMaxPx: 767, tabletMaxPx: 1023 };
  if (w <= bp.mobileMaxPx) return `Mobile layout (≤ ${bp.mobileMaxPx}px)`;
  if (w <= bp.tabletMaxPx) return `Tablet layout (≤ ${bp.tabletMaxPx}px)`;
  return 'Desktop layout';
});

const deviceStyle = computed(() => {
  const base = { width: `${frameWidth.value}px` };
  if (frameHeight.value && (st.apkFrame || st.previewMode === 'mobile')) {
    return { ...base, height: `${Math.min(frameHeight.value, 760)}px` };
  }
  if (st.previewMode === 'tablet') return { ...base, height: '820px' };
  return { ...base, height: 'calc(100vh - 168px)' };
});
</script>

<template>
  <section class="preview-work" aria-label="Live preview">
    <div class="sf-stage-bar">
      <div class="sf-seg" role="group" aria-label="Preview width">
        <button :class="{ active: st.previewMode === 'desktop' && !st.apkFrame }" title="Desktop width — 1440px" @click="toggleApk(false), setMode('desktop')">
          <SfIcon name="desktop" :size="14" /> Desktop
        </button>
        <button :class="{ active: st.previewMode === 'tablet' && !st.apkFrame }" title="Tablet width — 768px" @click="toggleApk(false), setMode('tablet')">
          <SfIcon name="tablet" :size="14" /> Tablet
        </button>
        <button :class="{ active: st.previewMode === 'mobile' && !st.apkFrame }" title="Mobile width — 390px" @click="toggleApk(false), setMode('mobile')">
          <SfIcon name="mobile" :size="14" /> Mobile
        </button>
        <button :class="{ active: st.apkFrame }" title="Preview inside an Android phone frame at 390px" @click="toggleApk(true)">
          <SfIcon name="device" :size="14" /> APK frame
        </button>
      </div>

      <span class="sf-chip" :title="`Viewport width: ${frameWidth}px`">{{ frameWidth }}px · {{ activeBreakpointHint }}</span>

      <span v-if="customWidth" class="sf-chip accent" title="Custom width — drag the right edge of the device frame">
        Custom · <button class="link-btn" @click="resetWidth">reset</button>
      </span>

      <span class="sf-spacer sf-grow"></span>

      <span class="sf-chip info" :title="`Previewing ${routeLabel}`">
        <SfIcon name="globe" :size="12" /> {{ routeLabel }}
      </span>

      <button class="sf-btn icon small" title="Reload preview" aria-label="Reload preview" @click="reload">
        <SfIcon name="refresh" :size="14" />
      </button>
    </div>

    <div class="sf-preview-note">
      <SfIcon name="shield" :size="13" />
      <span>Isolated iframe (opaque sandbox origin, <code>allow-scripts</code> only) — the preview document cannot reach the editor's storage or DOM. Clicks select blocks here; links navigate real routes.</span>
    </div>

    <div class="sim-banners">
      <div class="sf-sim-banner" role="status">{{ simBanner }}</div>
      <div v-if="canvasFallback" class="sf-sim-banner fallback" role="status">SIMULATOR ACTIVE — CANVAS FALLBACK</div>
    </div>

    <div class="sf-stage-scroll" :class="{ resizing }">
      <div class="sf-device" :class="{ apk: st.apkFrame }" :style="deviceStyle">
        <div class="sf-device-chrome">
          <span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>
          <span class="url">{{ routeLabel }}</span>
          <span v-if="frameReady" class="ready-dot" title="Preview bridge ready"></span>
          <span v-else class="loading-dot" title="Loading preview"></span>
        </div>
        <div class="sf-device-screen" :style="{ height: st.apkFrame ? 'calc(100% - 24px)' : '100%' }">
          <iframe
            v-if="hasPreview"
            :key="frameKey"
            ref="iframeRef"
            :title="previewTitle"
            :srcdoc="srcdoc"
            sandbox="allow-scripts"
            referrerpolicy="no-referrer"
            loading="eager"
            tabindex="0"
          ></iframe>
          <div v-else class="no-preview">
            <SfIcon name="eye" :size="26" />
            <p>{{ st.previewError || 'Nothing to preview yet — select a page.' }}</p>
          </div>
        </div>
        <!-- drag handle to resize -->
        <div
          v-if="!st.apkFrame"
          class="resize-handle"
          role="separator"
          aria-orientation="vertical"
          aria-label="Drag to resize the preview width"
          title="Drag to resize the preview width"
          @pointerdown="startResize"
        ></div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.preview-work {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
}
.spacer {
  flex: 1 1 auto;
}
.sim-banners {
  display: flex;
  flex-direction: column;
  flex: 0 0 auto;
}
.sf-sim-banner.fallback {
  background: repeating-linear-gradient(-45deg, #7dd3fc 0 12px, #38bdf8 12px 24px);
  color: #06263a;
}
.sf-device {
  position: relative;
  min-width: 320px;
  transition: width 180ms var(--ease-out);
}
.sf-device.apk {
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.6), inset 0 0 0 1px #1a2338;
}
.sf-device.apk .sf-device-screen {
  border-radius: 24px;
  overflow: hidden;
}
.dots {
  display: inline-flex;
  gap: 4px;
}
.dots i {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--border-strong);
}
.ready-dot,
.loading-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--ok);
  flex: 0 0 8px;
}
.loading-dot {
  background: var(--warn);
  animation: pulse 1s ease-in-out infinite;
}
@keyframes pulse {
  50% {
    opacity: 0.35;
  }
}
.no-preview {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  height: 100%;
  padding: 24px;
  color: #5c6b78;
  background: #fffdf8;
  text-align: center;
  font-family: var(--font-ui);
  font-size: 13px;
}
.resize-handle {
  position: absolute;
  top: 0;
  right: -4px;
  width: 10px;
  height: 100%;
  cursor: ew-resize;
  background: transparent;
}
.resize-handle::after {
  content: '';
  position: absolute;
  top: 50%;
  right: 3px;
  width: 3px;
  height: 42px;
  border-radius: 3px;
  background: var(--border-strong);
  transform: translateY(-50%);
  opacity: 0.6;
}
.resize-handle:hover::after {
  background: var(--accent);
  opacity: 1;
}
.sf-stage-scroll.resizing {
  user-select: none;
  cursor: ew-resize;
}
.link-btn {
  color: var(--accent);
  text-decoration: underline;
  font-weight: 600;
}
</style>
