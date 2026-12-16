import { describe, it, expect, beforeAll } from 'vitest';
import { createApp, nextTick } from 'vue';
import App from '../../src/App.vue';
import { useSiteStore } from '../../src/composables/useSiteStore.js';

const tick = async (ms = 25) => { await nextTick(); await new Promise((r) => setTimeout(r, ms)); };

beforeAll(() => {
  if (!window.matchMedia) window.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  window.HTMLCanvasElement.prototype.getContext = () => null;
  globalThis.URL.createObjectURL = globalThis.URL.createObjectURL || (() => 'blob:smoke');
  globalThis.URL.revokeObjectURL = globalThis.URL.revokeObjectURL || (() => {});
});

describe('UI flows', () => {
  it('exercises panels, commands and exports without Vue errors', async () => {
    const errors = [];
    const root = document.createElement('div');
    document.body.appendChild(root);
    const app = createApp(App);
    app.config.errorHandler = (err, inst, info) => errors.push(`VUE_ERROR ${info}: ${err && err.stack ? err.stack.split('\n').slice(0,4).join(' | ') : err}`);
    app.config.warnHandler = (msg) => { if (/Vue warn/.test(msg)) errors.push('WARN: ' + msg.slice(0, 240)); };
    app.mount(root);
    const store = useSiteStore();
    const st = store.state;
    for (let i = 0; i < 80 && !st.ready; i++) await tick(40);
    await tick(200);

    // ---- 1. Palette: insert every insertable block into home page
    const homeId = st.site.homePageId;
    const countBefore = st.site.pages.find((p) => p.id === homeId).tree.length;
    const catalogTypes = ['heading','paragraph','button','link','image','spacer','divider','quote','richText','navigation','footer','collectionList','section','container','stack','grid'];
    for (const t of catalogTypes) {
      const res = await store.addBlock(homeId, null, t);
      if (!res.ok) errors.push(`ADD ${t}: ${res.error}`);
    }
    await tick(80);
    expect(st.site.pages.find(p => p.id === homeId).tree.length).toBe(countBefore + 16);

    // select the first new block and render inspector for each type
    for (const node of st.site.pages.find(p => p.id === homeId).tree.slice()) {
      st.selectedBlockId = node.id;
      await tick(40);
      const txt = root.querySelector('.sf-right')?.textContent || '';
      if (txt.length < 30) errors.push(`INSPECTOR EMPTY for ${node.type}`);
    }
    await tick(60);

    // ---- 2. Verify no leftover errors from the tree render
    expect(errors, 'errors after inserts').toEqual([]);

    // ---- 3. CMS: create collection, field, entry, template page
    const cRes = await store.createCollection({ name: 'Smoke Notes', slug: 'smoke-notes' });
    if (!cRes.ok) errors.push('createCollection: ' + cRes.error);
    const coll = st.site.collections.find((c) => c.slug === 'smoke-notes');
    store.setPanel('cms');
    await tick(80);
    expect(root.querySelector('.sf-left').textContent).toContain('Smoke Notes');
    const fRes = await store.addCollectionField(coll.id, { label: 'Summary', type: 'text' });
    if (!fRes.ok) errors.push('addCollectionField: ' + fRes.error);
    const eRes = await store.createCmsEntry(coll.id, { slug: 'first-note', values: { title: 'First note', summary: 'Hello' } });
    if (!eRes.ok) errors.push('createCmsEntry: ' + eRes.error);
    await tick(60);

    const tpl = await store.addPage({ title: 'Smoke Detail', kind: 'collectionTemplate', collectionId: coll.id });
    if (!tpl.ok) errors.push('addPage template: ' + tpl.error);
    await tick(60);

    // ---- 4. Components: create, insert, cycle guard
    const cRes2 = await store.createEmptyComponent('Smoke Card');
    if (!cRes2.ok) errors.push('createEmptyComponent: ' + cRes2.error);
    const comp = st.site.components.find((c) => c.name === 'Smoke Card');
    store.setPanel('components');
    await tick(80);
    expect(root.querySelector('.sf-left').textContent).toContain('Smoke Card');
    const ins = await store.insertComponent(comp.id, homeId, {}, {});
    if (!ins.ok) errors.push('insertComponent: ' + ins.error);
    await tick(50);
    store.setEditingScope('component', comp.id);
    await tick(60);
    store.setPanel('blocks');
    await tick(60);
    store.setEditingScope('page');
    await tick(40);

    // ---- 5. Inspector tabs: breakpoints + routes
    for (const tab of ['doctor','a11y','breakpoints','routes','revisions']) {
      store.setInspectorTab(tab);
      await tick(80);
      expect(root.querySelector('.sf-right').textContent.length).toBeGreaterThan(30);
    }

    // ---- 6. Revisions: save + compare + restore
    store.setInspectorTab('revisions');
    await tick(60);
    const rev = await store.saveRevision('Smoke snapshot');
    if (!rev.ok) errors.push('saveRevision: ' + rev.error);
    await tick(80);
    expect(root.querySelector('.sf-right').textContent).toContain('Smoke snapshot');
    const snap = await store.loadRevisionSnapshot(rev.revision.revisionId);
    const diff = store.computeRevisionDiff(snap.snapshot);
    expect(diff.assets).toBeTruthy();
    const rest = await store.restoreRevision(rev.revision.revisionId);
    if (!rest.ok) errors.push('restoreRevision: ' + rest.error);
    await tick(80);

    // ---- 7. Doctor repairs
    store.runDoctor();
    const findings = st.doctor.findings.filter((f) => f.repair);
    if (findings.length > 0) {
      const rep = await store.applyRepair(findings[0]);
      if (!rep.ok) errors.push('applyRepair: ' + rep.error);
    }
    await tick(60);

    // ---- 8. Export modal flow
    store.openModal('export');
    await tick(120);
    const exportRun = await store.exportStaticSite({ includeDrafts: false, ignoreErrors: true });
    if (!exportRun.ok) errors.push('exportStaticSite: ' + exportRun.error);
    await tick(150);
    expect(root.innerHTML).toContain('SHA-256');
    // switch to APK tab
    const apkTab = Array.from(root.querySelectorAll('.export-modal .sf-tab')).find((b) => b.textContent.includes('Android'));
    apkTab.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await tick(400);
    const apkTxt = root.querySelector('.export-modal').textContent;
    if (!/Bootstrap Package|APK/i.test(apkTxt)) errors.push('APK tab content missing');
    store.closeModal();
    await tick(60);

    // ---- 9. Settings modal tabs + tokens apply
    store.openModal('settings');
    await tick(100);
    for (const t of Array.from(root.querySelectorAll('.settings-modal .sf-tab'))) {
      t.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      await tick(70);
    }
    store.closeModal();
    await tick(50);

    // ---- 10. Search + palette results
    st.ui.paletteOpen = true;
    await tick(80);
    const input = root.querySelector('.sf-cmdk input');
    input.value = 'smoke';
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    await tick(100);
    const items = root.querySelectorAll('.sf-cmdk-item');
    if (items.length === 0) errors.push('palette returned 0 results for "smoke"');
    st.ui.paletteOpen = false;
    await tick(40);

    app.unmount();
    console.log('FLOW ISSUES:', errors.length);
    for (const e of errors.slice(0, 30)) console.log(' -', e);
    expect(errors).toEqual([]);
  });
});
