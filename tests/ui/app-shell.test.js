import { describe, it, expect, beforeAll } from 'vitest';
import { createApp, nextTick } from 'vue';
import App from '../../src/App.vue';
import { useSiteStore } from '../../src/composables/useSiteStore.js';

const tick = async (ms = 30) => { await nextTick(); await new Promise((r) => setTimeout(r, ms)); };

beforeAll(() => {
  // jsdom lacks matchMedia & canvas
  if (!window.matchMedia) window.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  window.HTMLCanvasElement.prototype.getContext = () => null;
});

describe('App shell mount', () => {
  it('boots, renders topbar/rail/left/stage/right, cycles panels, tabs, modals, palette', async () => {
    const errors = [];
    const root = document.createElement('div');
    document.body.appendChild(root);
    const app = createApp(App);
    app.config.errorHandler = (err, inst, info) => errors.push(`VUE_ERROR ${info}: ${err && err.stack ? err.stack.split('\n').slice(0,4).join(' | ') : err}`);
    app.config.warnHandler = (msg) => { if (/Vue warn/.test(msg)) errors.push('WARN: ' + msg.slice(0, 200)); };
    app.mount(root);

    const store = useSiteStore();
    for (let i = 0; i < 80 && !store.state.ready; i++) await tick(40);
    await tick(200);

    const html = () => root.innerHTML;
    expect(store.state.ready).toBe(true);
    expect(html()).toContain('sf-topbar');
    expect(html()).toContain('sf-rail');
    expect(html()).toContain('sf-left');
    expect(html()).toContain('sf-stage');
    expect(html()).toContain('sf-right');
    expect(html()).toContain('<iframe');
    expect(html()).toContain('SIMULATOR ACTIVE — NO NETWORK REQUESTS');

    // cycle rail panels
    for (const btn of Array.from(root.querySelectorAll('.sf-rail-btn'))) {
      btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      await tick(40);
      expect(root.querySelector('.sf-left').textContent.length).toBeGreaterThan(0);
    }

    // cycle inspector tabs
    const tabs = Array.from(root.querySelectorAll('.sf-right .sf-tab'));
    expect(tabs.length).toBe(6);
    for (const t of tabs) {
      t.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      await tick(60);
      expect(root.querySelector('.sf-right').textContent.length).toBeGreaterThan(20);
    }

    // modals
    for (const m of ['export', 'apk', 'settings', 'shortcuts']) {
      store.openModal(m);
      await tick(150);
      expect(html(), `modal ${m}`).toContain('sf-modal-backdrop');
      // switch tabs inside the modal if present
      for (const t of Array.from(root.querySelectorAll('.sf-modal .sf-tab'))) {
        t.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
        await tick(60);
      }
      store.closeModal();
      await tick(60);
    }

    // palette
    store.state.ui.paletteOpen = true;
    await tick(100);
    expect(html()).toContain('sf-cmdk');

    // select a block and render inspector
    const firstBlock = store.activePage?.tree?.[0]?.children?.[0]?.id || store.activePage?.tree?.[0]?.id || null;
    store.state.selectedBlockId = firstBlock;
    store.setInspectorTab('design');
    await tick(100);
    expect(root.querySelector('.sf-right').textContent).toContain('Content');
    // switch to design tab
    const designTab = Array.from(root.querySelectorAll('.sf-right .sf-tab')).find((b) => b.textContent.includes('Design') && b.classList.contains('active'));
    expect(designTab).toBeTruthy();
    // find the inner Content/Design sub-tab buttons
    const subTabs = Array.from(root.querySelectorAll('.block-inspector .sf-tab'));
    expect(subTabs.length).toBeGreaterThanOrEqual(2);
    subTabs[1].dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await tick(80);
    expect(root.querySelector('.sf-right').textContent).toContain('Desktop is the base');

    app.unmount();
    console.log('CAPTURED ISSUES:', errors.length);
    for (const e of errors.slice(0, 20)) console.log(e);
    expect(errors).toEqual([]);
  });
});
