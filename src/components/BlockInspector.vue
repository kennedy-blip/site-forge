<script setup>
/**
 * BlockInspector — properties + responsive styles for the selected block.
 *
 * Two tabs:
 *   Content — block-specific props (text, links, image asset/alt, component
 *             overrides, CMS bindings in collection templates).
 *   Design  — responsive style overrides per breakpoint (desktop / tablet /
 *             mobile), driven by STYLE_SCHEMA so inputs match the validator
 *             exactly. Values inherit from wider breakpoints (cascade) and can
 *             be reset individually.
 */
import { computed, reactive, ref, watch } from 'vue';
import { useSiteStore } from '../composables/useSiteStore.js';
import {
  BLOCK_CATALOG,
  STYLE_SCHEMA,
  BREAKPOINTS,
  resolveBlockStyles,
  isContainerType,
} from '../services/SiteSchema.js';
import SfIcon from './SfIcon.vue';

const store = useSiteStore();
const st = store.state;

const tab = ref('content'); // content | design
const styleBreakpoint = ref('desktop');
const localError = ref('');

/* Sync style editor breakpoint with preview width changes. */
watch(
  () => st.previewMode,
  (m) => {
    if (['desktop', 'tablet', 'mobile'].includes(m)) styleBreakpoint.value = m;
  }
);

const block = computed(() => store.selectedBlock);
const info = computed(() => store.selectedBlockInfo);
const def = computed(() => (block.value ? BLOCK_CATALOG[block.value.type] : null));
const isComponentScope = computed(() => st.editingScope === 'component');
const blockOps = computed(() => (isComponentScope.value ? { componentId: st.selectedComponentId } : { pageId: st.selectedPageId }));

/** Context for collection templates: the collection whose entry the preview shows. */
const templateContext = computed(() => {
  if (st.editingScope !== 'page') return null;
  const page = store.activePage;
  if (!page || page.kind !== 'collectionTemplate') return null;
  const coll = st.site?.collections.find((c) => c.id === page.collectionId);
  if (!coll) return null;
  const target = st.previewTarget || {};
  const entry = (coll.entries || []).find((e) => e.id === target.entryId) || (coll.entries || [])[0] || null;
  return { collection: coll, entry };
});

/* ------------------------------ content edits ----------------------------- */

function patchProp(key, value) {
  if (!block.value) return;
  localError.value = '';
  store.updateBlock(block.value.id, { props: { [key]: value } }, { ...blockOps.value, noHistory: true });
}

/** Append a {{fieldId}} token to the block's primary text prop (collection templates). */
function appendToken(fieldId) {
  if (!block.value) return;
  const token = `{{${fieldId}}}`;
  const b = block.value;
  if (b.type === 'heading' || b.type === 'paragraph' || b.type === 'quote') {
    const current = String(b.props.text || '');
    patchProp('text', current ? `${current} ${token}` : token);
  } else if (b.type === 'button' || b.type === 'link') {
    const current = String(b.props.label || '');
    patchProp('label', current ? `${current} ${token}` : token);
  } else if (b.type === 'navigation') {
    const current = String(b.props.brand || '');
    patchProp('brand', current ? `${current} ${token}` : token);
  } else if (b.type === 'footer') {
    const current = String(b.props.text || '');
    patchProp('text', current ? `${current} ${token}` : token);
  } else if (b.type === 'richText') {
    const nodes = richNodes().map((n) => ({ ...n }));
    nodes.push({ type: 'paragraph', text: token });
    patchProp('nodes', nodes);
  }
}

function patchPropWithHistory(key, value) {
  if (!block.value) return;
  localError.value = '';
  const res = store.updateBlock(block.value.id, { props: { [key]: value } }, { ...blockOps.value, label: `Edit ${STYLE_SCHEMA[key]?.label || key}` });
  if (res && res.then) res.then((r) => r && !r.ok && (localError.value = r.error));
}

/** Link list editing (navigation / footer). */
function updateLink(key, index, field, value) {
  const links = (block.value.props.links || []).map((l) => ({ ...l }));
  if (!links[index]) return;
  links[index][field] = value;
  patchProp(key, links);
}

function addLink() {
  const links = (block.value.props.links || []).map((l) => ({ ...l }));
  links.push({ label: 'New link', href: '/' });
  patchProp('links', links);
}

function removeLink(index) {
  const links = (block.value.props.links || []).filter((_, i) => i !== index).map((l) => ({ ...l }));
  patchProp('links', links);
}

function moveLink(index, dir) {
  const links = (block.value.props.links || []).map((l) => ({ ...l }));
  const target = index + dir;
  if (target < 0 || target >= links.length) return;
  [links[index], links[target]] = [links[target], links[index]];
  patchProp('links', links);
}

/** Rich text nodes editing. */
function richNodes() {
  return Array.isArray(block.value?.props?.nodes) ? block.value.props.nodes : [];
}

function updateRichNode(index, value) {
  const nodes = richNodes().map((n) => ({ ...n }));
  if (!nodes[index]) return;
  nodes[index].text = value;
  patchProp('nodes', nodes);
}

function setRichType(index, type) {
  const nodes = richNodes().map((n) => ({ ...n }));
  if (!nodes[index]) return;
  nodes[index].type = type;
  patchProp('nodes', nodes);
}

function addRichNode(type = 'paragraph') {
  const nodes = richNodes().map((n) => ({ ...n }));
  nodes.push({ type, text: '' });
  patchProp('nodes', nodes);
}

function removeRichNode(index) {
  const nodes = richNodes().filter((_, i) => i !== index).map((n) => ({ ...n }));
  patchProp('nodes', nodes);
}

/* --------------------------- component overrides --------------------------- */

const overrideTarget = computed(() => {
  if (!block.value || block.value.type !== 'componentInstance') return null;
  return (st.site?.components || []).find((c) => c.id === block.value.props.componentId) || null;
});

function setOverride(propId, value) {
  if (!block.value) return;
  const comp = overrideTarget.value;
  if (!comp) return;
  const key = (block.value.props.overrides || {})[propId] ?? '';
  const res = store.setInstanceOverride(block.value.id, propId, value, blockOps.value);
  void key;
  if (res && res.then) res.then((r) => r && !r.ok && (localError.value = r.error));
}

/* --------------------------------- design ---------------------------------- */

const resolved = computed(() => (block.value ? resolveBlockStyles(block.value, styleBreakpoint.value) : { values: {}, explicit: new Set(), inheritedFrom: {} }));

const styleGroups = computed(() => {
  const groups = new Map();
  for (const [key, schema] of Object.entries(STYLE_SCHEMA)) {
    if (!groups.has(schema.group)) groups.set(schema.group, []);
    groups.get(schema.group).push({ key, ...schema });
  }
  return [...groups.entries()].map(([group, items]) => ({ group, items }));
});

function explicitValue(key) {
  const styles = block.value?.styles?.[styleBreakpoint.value] || {};
  return styles[key];
}

function effectiveValue(key) {
  return resolved.value.values[key];
}

function inheritedFrom(key) {
  return resolved.value.inheritedFrom?.[key] || null;
}

function displayValue(item) {
  const explicit = explicitValue(item.key);
  if (explicit !== undefined && explicit !== null) return displayRaw(item, explicit);
  const eff = effectiveValue(item.key);
  if (eff === undefined || eff === null) return '';
  return displayRaw(item, eff);
}

function displayRaw(item, value) {
  if (value === undefined || value === null) return '';
  if (item.kind === 'enum' && item.numeric) return String(value);
  return String(value);
}

function onStyleInput(item, rawEvent, isCheckbox) {
  localError.value = '';
  let raw;
  if (isCheckbox) raw = rawEvent.target.checked ? item.checkedValue : null;
  else raw = rawEvent.target.value;
  let value;
  if (raw === '' || raw === null) value = null;
  else if (item.kind === 'integer') value = raw === '' ? null : Number(raw);
  else if (item.kind === 'enum' && item.numeric) value = Number(raw);
  else value = raw;
  if (item.kind === 'integer' && Number.isNaN(value)) value = null;
  const res = store.setBlockStyle(block.value.id, styleBreakpoint.value, item.key, value, blockOps.value);
  if (res && res.then) res.then((r) => r && !r.ok && (localError.value = r.error));
}

function resetStyle(key) {
  localError.value = '';
  const res = store.setBlockStyle(block.value.id, styleBreakpoint.value, key, null, blockOps.value);
  if (res && res.then) res.then((r) => r && !r.ok && (localError.value = r.error));
}

const explicitKeys = computed(() => Object.keys(block.value?.styles?.[styleBreakpoint.value] || {}));

const breakpointLabel = (bp) => ({ desktop: 'Desktop', tablet: 'Tablet', mobile: 'Mobile' }[bp] || bp);
const breakpointInheritHint = computed(() => {
  if (styleBreakpoint.value === 'desktop') return 'Desktop is the base. Tablet inherits desktop; mobile inherits both.';
  if (styleBreakpoint.value === 'tablet') return 'Values not set here fall back to desktop.';
  return 'Values not set here fall back to tablet, then desktop.';
});

/* ------------------------------- actions ----------------------------------- */

async function duplicate() {
  await store.duplicateBlock(block.value.id, blockOps.value);
}

async function remove() {
  await store.deleteBlock(block.value.id, blockOps.value);
}

function openComponentInsert() {
  store.setPanel('components');
}

const templateFields = computed(() => templateContext.value?.collection?.fields || []);
const imageFields = computed(() => templateFields.value.filter((f) => f.type === 'image'));

const siteAssets = computed(() => st.site?.assets || []);

/** Rendered as "{{fieldId}}" without writing literal braces in the template. */
function tokenText(fieldId) {
  return '{' + '{' + fieldId + '}}';
}

/** Block types whose primary text prop can carry {{fieldId}} tokens. */
function fHasTextualProps(type) {
  return ['heading', 'paragraph', 'button', 'link', 'quote', 'richText', 'navigation', 'footer'].includes(type);
}
</script>

<template>
  <div class="block-inspector">
    <template v-if="!block">
      <div class="sf-empty">
        <SfIcon name="eye" :size="22" />
        <p class="mt4">Select a block in the tree or click one in the preview to edit its content and responsive styles.</p>
      </div>
    </template>

    <template v-else>
      <div class="insp-head">
        <span class="insp-icon"><SfIcon :name="block.type" :size="16" /></span>
        <div class="sf-grow">
          <div class="insp-title">{{ def?.label || block.type }}</div>
          <div class="sf-mono sf-faint tiny">{{ block.id }}</div>
        </div>
        <button class="sf-btn icon ghost small" title="Duplicate block (Ctrl+D)" aria-label="Duplicate block" @click="duplicate"><SfIcon name="copy" :size="13" /></button>
        <button class="sf-btn icon ghost small danger" title="Delete block (Del)" aria-label="Delete block" @click="remove"><SfIcon name="trash" :size="13" /></button>
      </div>

      <div class="sf-tabs">
        <button class="sf-tab" :class="{ active: tab === 'content' }" @click="tab = 'content'">Content</button>
        <button class="sf-tab" :class="{ active: tab === 'design' }" @click="tab = 'design'">Design</button>
      </div>

      <div class="sf-scroll sf-grow insp-body">
        <p v-if="localError" class="sf-error mb8" role="alert">{{ localError }}</p>

        <!-- ============================ CONTENT ============================ -->
        <template v-if="tab === 'content'">
          <!-- headings & paragraphs -->
          <template v-if="block.type === 'heading'">
            <div class="sf-field">
              <label :for="`bh-text-${block.id}`">Heading text</label>
              <textarea :id="`bh-text-${block.id}`" class="sf-textarea" :value="block.props.text" maxlength="240" rows="2" @change="patchPropWithHistory('text', $event.target.value)"></textarea>
            </div>
            <div class="sf-field">
              <label :for="`bh-level-${block.id}`">Heading level</label>
              <select :id="`bh-level-${block.id}`" class="sf-select" :value="block.props.level" @change="patchPropWithHistory('level', Number($event.target.value))">
                <option v-for="l in [1, 2, 3, 4, 5, 6]" :key="l" :value="l">H{{ l }}</option>
              </select>
              <span class="sf-hint">Each page should have exactly one H1.</span>
            </div>
          </template>

          <template v-else-if="block.type === 'paragraph' || block.type === 'quote'">
            <div class="sf-field">
              <label :for="`bp-text-${block.id}`">{{ block.type === 'quote' ? 'Quotation' : 'Paragraph text' }}</label>
              <textarea :id="`bp-text-${block.id}`" class="sf-textarea" :value="block.props.text" rows="4" :maxlength="block.type === 'quote' ? 600 : 2400" @change="patchPropWithHistory('text', $event.target.value)"></textarea>
            </div>
            <div v-if="block.type === 'quote'" class="sf-field">
              <label :for="`bq-cite-${block.id}`">Attribution</label>
              <input :id="`bq-cite-${block.id}`" class="sf-input" :value="block.props.cite" maxlength="120" placeholder="Who said it" @change="patchPropWithHistory('cite', $event.target.value)" />
            </div>
          </template>

          <template v-else-if="block.type === 'richText'">
            <div v-for="(node, i) in richNodes()" :key="i" class="sf-field rich-node">
              <div class="row">
                <select class="sf-select" style="width: auto" :value="node.type" :aria-label="`Rich text node ${i + 1} type`" @change="setRichType(i, $event.target.value)">
                  <option value="paragraph">Paragraph</option>
                  <option value="heading">Sub-heading</option>
                  <option value="list-item">List item</option>
                </select>
                <span class="sf-grow"></span>
                <button class="sf-btn icon ghost small" title="Remove this node" aria-label="Remove rich text node" @click="removeRichNode(i)"><SfIcon name="close" :size="12" /></button>
              </div>
              <textarea class="sf-textarea" :value="node.text" rows="2" maxlength="4000" :aria-label="`Rich text node ${i + 1} text`" @change="updateRichNode(i, $event.target.value)"></textarea>
            </div>
            <div class="row gap">
              <button class="sf-btn small" @click="addRichNode('paragraph')">+ Paragraph</button>
              <button class="sf-btn small" @click="addRichNode('heading')">+ Sub-heading</button>
              <button class="sf-btn small" @click="addRichNode('list-item')">+ List item</button>
            </div>
          </template>

          <template v-else-if="block.type === 'image'">
            <div class="sf-field">
              <label :for="`bi-asset-${block.id}`">Image asset</label>
              <select :id="`bi-asset-${block.id}`" class="sf-select" :value="block.props.assetId || ''" @change="patchPropWithHistory('assetId', $event.target.value)">
                <option value="">None (renders a placeholder)</option>
                <option v-for="a in siteAssets" :key="a.id" :value="a.id">{{ a.filename }} ({{ a.width || '?' }}×{{ a.height || '?' }})</option>
              </select>
              <span v-if="block.props.assetId && !siteAssets.some((a) => a.id === block.props.assetId)" class="sf-hint danger-text">This asset is missing from the library — pick a new one.</span>
            </div>
            <div v-if="imageFields.length > 0" class="sf-field">
              <label :for="`bi-bind-${block.id}`">Bind to entry image field</label>
              <select :id="`bi-bind-${block.id}`" class="sf-select" :value="block.props.assetBindingField || ''" @change="patchPropWithHistory('assetBindingField', $event.target.value)">
                <option value="">Static image (same for every entry)</option>
                <option v-for="f in imageFields" :key="f.id" :value="f.id">{{ f.label }} ({{ f.id }})</option>
              </select>
              <span class="sf-hint">On a collection template, a bound image resolves from each entry's image field.</span>
            </div>
            <div class="sf-field">
              <label :for="`bi-alt-${block.id}`">Alternative text</label>
              <input :id="`bi-alt-${block.id}`" class="sf-input" :value="block.props.alt" maxlength="300" placeholder="Describe the image for screen readers" @change="patchPropWithHistory('alt', $event.target.value)" />
              <span class="sf-hint">Required for informative images — the Accessibility Inspector flags empty alt text.</span>
            </div>
            <div class="sf-field">
              <label :for="`bi-cap-${block.id}`">Caption (optional)</label>
              <input :id="`bi-cap-${block.id}`" class="sf-input" :value="block.props.caption" maxlength="240" @change="patchPropWithHistory('caption', $event.target.value)" />
            </div>
            <div class="sf-field">
              <label :for="`bi-href-${block.id}`">Link destination (optional)</label>
              <input :id="`bi-href-${block.id}`" class="sf-input" :value="block.props.href" maxlength="500" placeholder="/about/ or https://…" @change="patchPropWithHistory('href', $event.target.value)" />
            </div>
          </template>

          <template v-else-if="block.type === 'button'">
            <div class="sf-field">
              <label :for="`bb-label-${block.id}`">Label</label>
              <input :id="`bb-label-${block.id}`" class="sf-input" :value="block.props.label" maxlength="80" @change="patchPropWithHistory('label', $event.target.value)" />
            </div>
            <div class="sf-field">
              <label :for="`bb-href-${block.id}`">Destination</label>
              <input :id="`bb-href-${block.id}`" class="sf-input" :value="block.props.href" maxlength="500" placeholder="/about/ · https://… · mailto:… · tel:…" @change="patchPropWithHistory('href', $event.target.value)" />
              <span class="sf-hint">Allowed: internal paths, #anchors, https, http, mailto, tel. Anything else is dropped on export with a warning.</span>
            </div>
            <div class="sf-field">
              <label :for="`bb-var-${block.id}`">Style</label>
              <select :id="`bb-var-${block.id}`" class="sf-select" :value="block.props.variant" @change="patchPropWithHistory('variant', $event.target.value)">
                <option value="primary">Primary</option>
                <option value="secondary">Secondary</option>
              </select>
            </div>
          </template>

          <template v-else-if="block.type === 'link'">
            <div class="sf-field">
              <label :for="`bl-label-${block.id}`">Label</label>
              <input :id="`bl-label-${block.id}`" class="sf-input" :value="block.props.label" maxlength="120" @change="patchPropWithHistory('label', $event.target.value)" />
            </div>
            <div class="sf-field">
              <label :for="`bl-href-${block.id}`">Destination</label>
              <input :id="`bl-href-${block.id}`" class="sf-input" :value="block.props.href" maxlength="500" placeholder="/about/ · https://… · mailto:…" @change="patchPropWithHistory('href', $event.target.value)" />
            </div>
          </template>

          <template v-else-if="block.type === 'spacer'">
            <div class="sf-field">
              <label :for="`bs-size-${block.id}`">Height (px)</label>
              <input :id="`bs-size-${block.id}`" class="sf-input" type="number" min="8" max="160" :value="block.props.sizePx" @change="patchPropWithHistory('sizePx', Number($event.target.value))" />
            </div>
          </template>

          <template v-else-if="block.type === 'navigation'">
            <div class="sf-field">
              <label :for="`bn-brand-${block.id}`">Brand text</label>
              <input :id="`bn-brand-${block.id}`" class="sf-input" :value="block.props.brand" maxlength="80" @change="patchPropWithHistory('brand', $event.target.value)" />
            </div>
            <label class="check-row mb8">
              <input type="checkbox" :checked="block.props.collapsible !== false" @change="patchPropWithHistory('collapsible', $event.target.checked)" />
              <span>Collapsible mobile menu</span>
            </label>
            <div class="links-head">
              <span class="sf-label">Links</span>
              <button class="sf-btn small" @click="addLink"><SfIcon name="plus" :size="12" /> Link</button>
            </div>
            <div v-for="(link, i) in block.props.links || []" :key="i" class="link-row">
              <input class="sf-input small-input" :value="link.label" placeholder="Label" maxlength="60" :aria-label="`Link ${i + 1} label`" @change="updateLink('links', i, 'label', $event.target.value)" />
              <input class="sf-input small-input" :value="link.href" placeholder="/path/" maxlength="500" :aria-label="`Link ${i + 1} destination`" @change="updateLink('links', i, 'href', $event.target.value)" />
              <button class="sf-btn icon ghost small" title="Move link up" aria-label="Move link up" @click="moveLink(i, -1)"><SfIcon name="arrowUp" :size="11" /></button>
              <button class="sf-btn icon ghost small" title="Move link down" aria-label="Move link down" @click="moveLink(i, 1)"><SfIcon name="arrowDown" :size="11" /></button>
              <button class="sf-btn icon ghost small danger" title="Remove link" aria-label="Remove link" @click="removeLink(i)"><SfIcon name="close" :size="11" /></button>
            </div>
          </template>

          <template v-else-if="block.type === 'footer'">
            <div class="sf-field">
              <label :for="`bf-text-${block.id}`">Footer text</label>
              <input :id="`bf-text-${block.id}`" class="sf-input" :value="block.props.text" maxlength="240" @change="patchPropWithHistory('text', $event.target.value)" />
            </div>
            <div class="links-head">
              <span class="sf-label">Links</span>
              <button class="sf-btn small" @click="addLink"><SfIcon name="plus" :size="12" /> Link</button>
            </div>
            <div v-for="(link, i) in block.props.links || []" :key="i" class="link-row">
              <input class="sf-input small-input" :value="link.label" placeholder="Label" maxlength="60" :aria-label="`Footer link ${i + 1} label`" @change="updateLink('links', i, 'label', $event.target.value)" />
              <input class="sf-input small-input" :value="link.href" placeholder="mailto:… or /path/" maxlength="500" :aria-label="`Footer link ${i + 1} destination`" @change="updateLink('links', i, 'href', $event.target.value)" />
              <button class="sf-btn icon ghost small" title="Move link up" aria-label="Move link up" @click="moveLink(i, -1)"><SfIcon name="arrowUp" :size="11" /></button>
              <button class="sf-btn icon ghost small" title="Move link down" aria-label="Move link down" @click="moveLink(i, 1)"><SfIcon name="arrowDown" :size="11" /></button>
              <button class="sf-btn icon ghost small danger" title="Remove link" aria-label="Remove link" @click="removeLink(i)"><SfIcon name="close" :size="11" /></button>
            </div>
          </template>

          <template v-else-if="block.type === 'collectionList'">
            <div class="sf-field">
              <label :for="`bc-coll-${block.id}`">Collection</label>
              <select :id="`bc-coll-${block.id}`" class="sf-select" :value="block.props.collectionId || ''" @change="patchPropWithHistory('collectionId', $event.target.value)">
                <option value="">Choose a collection…</option>
                <option v-for="c in st.site?.collections || []" :key="c.id" :value="c.id">{{ c.name }} ({{ (c.entries || []).length }} entries)</option>
              </select>
              <span v-if="block.props.collectionId && !(st.site?.collections || []).some((c) => c.id === block.props.collectionId)" class="sf-hint danger-text">That collection no longer exists.</span>
            </div>
            <div class="sf-field">
              <label :for="`bc-heading-${block.id}`">List heading (optional)</label>
              <input :id="`bc-heading-${block.id}`" class="sf-input" :value="block.props.heading" maxlength="120" @change="patchPropWithHistory('heading', $event.target.value)" />
            </div>
            <div class="sf-field">
              <label :for="`bc-limit-${block.id}`">Maximum entries (0 = all)</label>
              <input :id="`bc-limit-${block.id}`" class="sf-input" type="number" min="0" max="100" :value="block.props.limit" @change="patchPropWithHistory('limit', Number($event.target.value))" />
            </div>
            <p class="sf-hint">Published entries render with their title, date and summary. Entries link to detail pages when a collection template exists.</p>
          </template>

          <template v-else-if="block.type === 'componentInstance'">
            <div v-if="!overrideTarget" class="sf-banner error">
              <SfIcon name="warning" :size="14" />
              <div>
                This instance references a component that no longer exists. Remove the block or choose another component:
                <div class="mt8">
                  <button class="sf-btn small" @click="openComponentInsert">Open Components panel</button>
                </div>
              </div>
            </div>
            <template v-else>
              <div class="instance-head">
                <SfIcon name="components" :size="15" />
                <strong>{{ overrideTarget.name }}</strong>
                <button class="sf-btn small" title="Edit the component's content tree" @click="store.setEditingScope('component', overrideTarget.id), store.setPanel('blocks')">Edit component</button>
              </div>
              <div v-if="(overrideTarget.props || []).length === 0" class="sf-hint">This component has no props. Add props in the Components panel and use <code v-pre>{{propId}}</code> in its text values.</div>
              <div v-for="prop in overrideTarget.props || []" :key="prop.id" class="sf-field">
                <label :for="`bo-${block.id}-${prop.id}`">{{ prop.id }} <span class="sf-faint tiny">({{ prop.type }})</span></label>
                <input
                  :id="`bo-${block.id}-${prop.id}`"
                  class="sf-input"
                  :value="(block.props.overrides || {})[prop.id] ?? ''"
                  :placeholder="`Default: ${prop.default || '(empty)'}`"
                  maxlength="1000"
                  @change="setOverride(prop.id, $event.target.value)"
                />
              </div>
            </template>
          </template>

          <template v-else>
            <!-- containers and divider have no content props -->
            <p v-if="isContainerType(block.type) || block.type === 'divider'" class="sf-hint">
              {{ isContainerType(block.type) ? 'Container blocks hold child blocks. Use the Blocks panel or drag blocks into this container in the tree. Style background, padding, gap and grid columns under Design.' : 'A divider has no content options — style its colour under Design.' }}
            </p>
          </template>

          <!-- template binding helper -->
          <div v-if="templateContext && block.type !== 'image' && fHasTextualProps(block.type)" class="binding-help">
            <div class="sf-label">Insert entry field</div>
            <div class="row gap mt4">
              <button v-for="f in templateFields" :key="f.id" class="sf-chip accent" :title="`Insert opening-brace tokens for ${f.id}`" @click="appendToken(f.id)">{{ tokenText(f.id) }}</button>
            </div>
            <p class="sf-hint mt4">Tokens resolve per entry when the template renders each detail page.</p>
          </div>
        </template>

        <!-- ============================= DESIGN ============================= -->
        <template v-else>
          <div class="bp-tabs" role="group" aria-label="Style breakpoint">
            <button v-for="bp in BREAKPOINTS" :key="bp" class="bp-btn" :class="{ active: styleBreakpoint === bp }" :title="breakpointLabel(bp)" @click="styleBreakpoint = bp">
              <SfIcon :name="bp" :size="13" /> {{ breakpointLabel(bp) }}
            </button>
          </div>
          <p class="sf-hint mb8">{{ breakpointInheritHint }}</p>

          <div v-for="g in styleGroups" :key="g.group" class="style-group">
            <div class="style-group-title">{{ g.group }}</div>
            <div v-for="item in g.items" :key="item.key" class="style-row" :class="{ explicit: explicitKeys.includes(item.key), inherited: !explicitKeys.includes(item.key) && effectiveValue(item.key) !== undefined }">
              <label :for="`st-${block.id}-${item.key}`" class="style-label">
                {{ item.label }}
                <span v-if="inheritedFrom(item.key)" class="sf-faint tiny" :title="`Inherited from ${inheritedFrom(item.key)}`">↖ {{ inheritedFrom(item.key) }}</span>
              </label>
              <div class="style-control">
                <!-- enum -->
                <template v-if="item.kind === 'enum'">
                  <select
                    :id="`st-${block.id}-${item.key}`"
                    class="sf-select"
                    :value="explicitKeys.includes(item.key) ? explicitValue(item.key) : ''"
                    @change="onStyleInput(item, $event)"
                  >
                    <option value="">— {{ effectiveValue(item.key) !== undefined ? `inherit (${displayRaw(item, effectiveValue(item.key))})` : 'not set' }}</option>
                    <option v-for="v in item.values" :key="String(v)" :value="v">{{ String(v) }}</option>
                  </select>
                </template>
                <!-- token -->
                <template v-else-if="item.kind === 'token'">
                  <select
                    :id="`st-${block.id}-${item.key}`"
                    class="sf-select"
                    :value="explicitKeys.includes(item.key) ? explicitValue(item.key) : ''"
                    @change="onStyleInput(item, $event)"
                  >
                    <option value="">— {{ effectiveValue(item.key) !== undefined ? `inherit (${displayRaw(item, effectiveValue(item.key))})` : 'not set' }}</option>
                    <option value="none">none (transparent)</option>
                    <option v-for="c in ['ink', 'paper', 'accent', 'muted', 'surface', 'line']" :key="c" :value="c">{{ c }}</option>
                  </select>
                </template>
                <!-- integer -->
                <template v-else>
                  <input
                    :id="`st-${block.id}-${item.key}`"
                    class="sf-input"
                    type="number"
                    :min="item.min"
                    :max="item.max"
                    :step="1"
                    :placeholder="effectiveValue(item.key) !== undefined ? `inherit (${displayRaw(item, effectiveValue(item.key))})` : '—'"
                    :value="explicitKeys.includes(item.key) ? explicitValue(item.key) : ''"
                    @change="onStyleInput(item, $event)"
                  />
                </template>
              </div>
              <button
                v-if="explicitKeys.includes(item.key)"
                class="sf-btn icon ghost small"
                :title="`Reset ${item.label} on ${breakpointLabel(styleBreakpoint)}`"
                :aria-label="`Reset ${item.label}`"
                @click="resetStyle(item.key)"
              >
                <SfIcon name="close" :size="11" />
              </button>
              <span v-else class="reset-spacer"></span>
            </div>
          </div>

          <p class="sf-hint">Values are validated against the style schema before saving. Invalid numbers outside the shown range are rejected with a message.</p>
        </template>
      </div>
    </template>
  </div>
</template>

<style scoped>
.block-inspector {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
}
.insp-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--border);
}
.insp-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: var(--radius-sm);
  background: var(--accent-soft);
  color: var(--accent);
  flex: 0 0 30px;
}
.insp-title {
  font-size: 13px;
  font-weight: 700;
}
.insp-body {
  padding: 10px 12px 24px;
}
.row {
  display: flex;
  align-items: center;
  gap: 5px;
}
.row.gap {
  gap: 6px;
  flex-wrap: wrap;
}
.links-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 8px 0 5px;
}
.link-row {
  display: flex;
  align-items: center;
  gap: 3px;
  margin-bottom: 4px;
}
.small-input {
  min-height: 26px;
  padding: 2px 6px;
  font-size: 11.5px;
  min-width: 0;
  flex: 1 1 60px;
}
.rich-node {
  padding: 6px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-panel);
}
.check-row {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  cursor: pointer;
}
.instance-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding: 7px 8px;
  margin-bottom: 8px;
  border-radius: var(--radius-sm);
  background: var(--bg-panel);
  border: 1px solid var(--border);
  font-size: 12.5px;
}
.binding-help {
  margin-top: 12px;
  padding: 8px;
  border-radius: var(--radius-sm);
  border: 1px dashed var(--border-strong);
  background: var(--bg-panel);
}
.bp-tabs {
  display: flex;
  gap: 3px;
  margin-bottom: 6px;
}
.bp-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: 1 1 0;
  justify-content: center;
  padding: 4px 6px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-input);
  font-size: 11px;
  font-weight: 700;
  color: var(--text-dim);
}
.bp-btn:hover {
  border-color: var(--accent);
  color: var(--text);
}
.bp-btn.active {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--accent-ink);
}
.style-group {
  margin-bottom: 10px;
}
.style-group-title {
  font-size: 10.5px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-faint);
  margin: 6px 0 4px;
}
.style-row {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-bottom: 4px;
}
.style-label {
  flex: 0 0 124px;
  font-size: 11.5px;
  color: var(--text-dim);
  line-height: 1.25;
}
.style-row.explicit .style-label {
  color: var(--text);
  font-weight: 600;
}
.style-control {
  flex: 1 1 auto;
  min-width: 0;
}
.style-control .sf-select,
.style-control .sf-input {
  min-height: 26px;
  padding: 2px 6px;
  font-size: 11.5px;
}
.reset-spacer {
  width: 26px;
  flex: 0 0 26px;
}
</style>
