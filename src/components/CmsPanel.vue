<script setup>
/**
 * CmsPanel — local static CMS: collections, fields, entries.
 *
 * - Collections have a slug, ordered fields (text, richText, number, boolean,
 *   date, url, image) and entries.
 * - Entry values are validated with the same `validateFieldValue` the export
 *   uses; invalid values never get saved.
 * - Published entries appear in collection listings and get detail pages when a
 *   collection template exists. Drafts are excluded from the public export
 *   unless "include drafts" is chosen at export.
 */
import { computed, reactive, ref, watch } from 'vue';
import { useSiteStore } from '../composables/useSiteStore.js';
import { validateFieldValue, formatDate, FIELD_TYPE_LABELS, publishedEntries } from '../services/CmsRenderer.js';
import SfIcon from './SfIcon.vue';

const store = useSiteStore();
const st = store.state;

/** Example binding token for the first field, built without literal braces in the template. */
function tokenExample(collection) {
  const id = collection?.fields?.[0]?.id || 'title';
  return '{' + '{' + id + '}}';
}

const showNewCollection = ref(false);
const newCollection = reactive({ name: '', slug: '' });
const showNewEntry = ref(false);
const newEntry = reactive({ slug: '' });
const showAddField = ref(false);
const newField = reactive({ label: '', type: 'text', required: false });
const entryError = ref('');
const fieldError = ref('');
const entryEdits = reactive({});
const entryEditId = ref(null);
const confirmRemoveField = ref(null);
const confirmError = ref('');

const collection = computed(() => {
  const list = st.site?.collections || [];
  return list.find((c) => c.id === st.selectedCollectionId) || list[0] || null;
});

const entries = computed(() => {
  if (!collection.value) return [];
  return collection.value.entries || [];
});

const published = computed(() => (collection.value ? publishedEntries(collection.value) : []));

const templatePage = computed(() => {
  if (!collection.value) return null;
  return (st.site?.pages || []).find((p) => p.kind === 'collectionTemplate' && p.collectionId === collection.value.id) || null;
});

watch(
  () => st.selectedCollectionId,
  () => {
    entryEditId.value = null;
    entryError.value = '';
    fieldError.value = '';
    confirmRemoveField.value = null;
  }
);

function selectCollection(id) {
  st.selectedCollectionId = id;
  st.selectedEntryId = null;
}

function openNewCollection() {
  newCollection.name = '';
  newCollection.slug = '';
  showNewCollection.value = true;
}

async function createCollection() {
  const res = await store.createCollection({ name: newCollection.name, slug: newCollection.slug || undefined });
  if (!res.ok) {
    store.toast(res.error, 'error');
    return;
  }
  showNewCollection.value = false;
  store.toast(`Created collection “${res.collection.name}”.`, 'success');
}

const renameDraft = reactive({ name: '', slug: '' });
const editingCollection = ref(false);

function editCollection() {
  if (!collection.value) return;
  renameDraft.name = collection.value.name;
  renameDraft.slug = collection.value.slug;
  editingCollection.value = true;
}

async function saveCollection() {
  if (!collection.value) return;
  const res = await store.updateCollection(collection.value.id, { name: renameDraft.name, slug: renameDraft.slug });
  if (!res.ok) {
    store.toast(res.error, 'error');
    return;
  }
  editingCollection.value = false;
  store.toast('Collection updated.', 'success');
}

const deleteCollectionError = ref('');
async function deleteCollection() {
  deleteCollectionError.value = '';
  if (!collection.value) return;
  const res = await store.deleteCollection(collection.value.id);
  if (!res.ok) {
    if (res.needsConfirm) {
      deleteCollectionError.value = res.error;
    } else {
      store.toast(res.error, 'error');
    }
    return;
  }
  store.toast(`Deleted collection “${collection.value?.name || ''}”.`, 'success');
}

/* ------------------------------- fields ------------------------------- */

function openAddField() {
  newField.label = '';
  newField.type = 'text';
  newField.required = false;
  fieldError.value = '';
  showAddField.value = true;
}

async function addField() {
  fieldError.value = '';
  if (!collection.value) return;
  const res = await store.addCollectionField(collection.value.id, { ...newField });
  if (!res.ok) {
    fieldError.value = res.error;
    return;
  }
  showAddField.value = false;
  store.toast(`Added field “${res.field.label}”.`, 'success');
}

async function removeField(field) {
  confirmError.value = '';
  if (!collection.value) return;
  const res = await store.removeCollectionField(collection.value.id, field.id);
  if (!res.ok) {
    if (res.needsConfirm) {
      confirmRemoveField.value = { field, message: res.error, bindings: res.bindings };
      return;
    }
    store.toast(res.error, 'error');
    return;
  }
  store.toast(`Removed field “${field.label}”.`, 'success');
}

async function confirmRemoveFieldNow() {
  if (!collection.value || !confirmRemoveField.value) return;
  const field = confirmRemoveField.value.field;
  const res = await store.removeCollectionField(collection.value.id, field.id, { confirmBound: true });
  if (!res.ok) {
    confirmError.value = res.error;
    return;
  }
  confirmRemoveField.value = null;
  store.toast(`Removed field “${field.label}” and its values in ${res.entryValuesRemoved} entr${res.entryValuesRemoved === 1 ? 'y' : 'ies'}.`, 'success');
}

async function toggleRequired(field) {
  if (!collection.value) return;
  await store.updateCollectionField(collection.value.id, field.id, { required: !field.required });
}

const FIELD_TYPES = ['text', 'richText', 'number', 'boolean', 'date', 'url', 'image'];

/* ------------------------------- entries ------------------------------ */

function openEntryEdit(entry) {
  entryError.value = '';
  if (entryEditId.value === entry.id) {
    entryEditId.value = null;
    return;
  }
  entryEditId.value = entry.id;
  entryEdits[entry.id] = { ...(entry.values || {}) };
  st.selectedEntryId = entry.id;
}

function toggleBool(entry, fieldId) {
  const bucket = entryEdits[entry.id];
  bucket[fieldId] = !bucket[fieldId];
}

async function saveEntry(entry) {
  entryError.value = '';
  if (!collection.value) return;
  const values = { ...entryEdits[entry.id] };
  // Numbers come back from inputs as strings: convert for numeric fields.
  for (const field of collection.value.fields) {
    if (field.type === 'number' && typeof values[field.id] === 'string') {
      if (values[field.id].trim() === '') delete values[field.id];
      else values[field.id] = Number(values[field.id]);
    }
    if (field.type === 'boolean' && typeof values[field.id] !== 'boolean') {
      values[field.id] = values[field.id] === true || values[field.id] === 'true';
    }
    if (field.type === 'text' || field.type === 'richText' || field.type === 'date' || field.type === 'url') {
      if (typeof values[field.id] !== 'string') values[field.id] = values[field.id] == null ? '' : String(values[field.id]);
    }
  }
  const res = await store.updateCmsEntry(collection.value.id, entry.id, { values });
  if (!res.ok) {
    entryError.value = res.error;
    return;
  }
  store.toast(`Saved entry “${entry.slug}”.`, 'success', 2400);
}

async function togglePublished(entry) {
  if (!collection.value) return;
  const res = await store.updateCmsEntry(collection.value.id, entry.id, { published: entry.published === false });
  if (!res.ok) store.toast(res.error, 'error');
}

function openNewEntry() {
  newEntry.slug = '';
  showNewEntry.value = true;
}

async function createEntry() {
  if (!collection.value) return;
  const res = await store.createCmsEntry(collection.value.id, { slug: newEntry.slug || undefined, published: false });
  if (!res.ok) {
    store.toast(res.error, 'error');
    return;
  }
  showNewEntry.value = false;
  entryEditId.value = res.entry.id;
  entryEdits[res.entry.id] = {};
  store.toast(`Created draft entry “${res.entry.slug}”. Fill in its fields, then publish.`, 'success', 4200);
}

async function duplicateEntry(entry) {
  if (!collection.value) return;
  const res = await store.duplicateCmsEntry(collection.value.id, entry.id);
  if (!res.ok) store.toast(res.error, 'error');
}

async function deleteEntry(entry) {
  if (!collection.value) return;
  const res = await store.deleteCmsEntry(collection.value.id, entry.id);
  if (!res.ok) store.toast(res.error, 'error');
  if (entryEditId.value === entry.id) entryEditId.value = null;
}

function entryLabel(entry) {
  const fields = collection.value?.fields || [];
  for (const f of fields) {
    const v = entry.values?.[f.id];
    if (typeof v === 'string' && v.trim()) return v.slice(0, 46);
  }
  return entry.slug;
}

function fieldErrorFor(field, value) {
  if (!collection.value) return '';
  if (value === undefined || value === null || value === '') return '';
  const res = validateFieldValue(field, value);
  return res.ok ? '' : res.error;
}

const assetChoices = computed(() => st.site?.assets || []);

function sortedFields(coll) {
  return coll.fields || [];
}

function previewDate(field, value) {
  return field.type === 'date' && value ? formatDate(value, st.site?.locale || 'en') : '';
}

const stats = computed(() => {
  if (!collection.value) return { total: 0, published: 0 };
  return { total: entries.value.length, published: published.value.length };
});
</script>

<template>
  <div class="cms-panel">
    <div class="sf-panel-title">
      <span>CMS Collections</span>
      <button class="sf-btn small primary" title="Create a collection" @click="openNewCollection"><SfIcon name="plus" :size="13" /> Collection</button>
    </div>

    <!-- collection list -->
    <div class="collection-strip sf-scroll-x">
      <button
        v-for="c in st.site?.collections || []"
        :key="c.id"
        class="collection-pill"
        :class="{ active: collection?.id === c.id }"
        :title="`${c.name} — /${c.slug}/`"
        @click="selectCollection(c.id)"
      >
        <SfIcon name="cms" :size="13" />
        <span class="sf-truncate">{{ c.name }}</span>
        <span class="count">{{ (c.entries || []).length }}</span>
      </button>
      <div v-if="(st.site?.collections || []).length === 0" class="sf-empty sf-grow">
        No collections yet. Collections are local lists of entries (articles, products, notes) with typed fields.
      </div>
    </div>

    <div v-if="collection" class="sf-scroll sf-grow">
      <!-- collection header -->
      <div class="cms-block">
        <template v-if="!editingCollection">
          <div class="row">
            <div class="sf-grow">
              <div class="coll-name">{{ collection.name }}</div>
              <div class="sf-mono sf-faint tiny">/{{ collection.slug }}/ · {{ stats.total }} entr{{ stats.total === 1 ? 'y' : 'ies' }} · {{ stats.published }} published</div>
            </div>
            <button class="sf-btn icon ghost small" title="Rename collection / edit slug" aria-label="Edit collection" @click="editCollection"><SfIcon name="edit" :size="13" /></button>
            <button class="sf-btn icon ghost small danger" title="Delete collection" aria-label="Delete collection" @click="deleteCollection"><SfIcon name="trash" :size="13" /></button>
          </div>
          <p v-if="deleteCollectionError" class="sf-error mt4">{{ deleteCollectionError }}</p>
          <div class="template-note" :class="{ ok: Boolean(templatePage) }">
            <SfIcon :name="templatePage ? 'check' : 'info'" :size="13" />
            <span v-if="templatePage">Detail template: <strong>{{ templatePage.title }}</strong> — published entries get their own pages.</span>
            <span v-else>No detail template yet. Entries can still be listed; add a template page to give each entry its own page.</span>
          </div>
        </template>
        <template v-else>
          <div class="sf-field">
            <label for="coll-name">Name</label>
            <input id="coll-name" v-model="renameDraft.name" class="sf-input" maxlength="80" />
          </div>
          <div class="sf-field">
            <label for="coll-slug">Slug</label>
            <input id="coll-slug" v-model="renameDraft.slug" class="sf-input mono" maxlength="48" />
            <span class="sf-hint">Lowercase letters, digits and single hyphens. Changes the generated listing path.</span>
          </div>
          <div class="row gap">
            <button class="sf-btn primary small" @click="saveCollection">Save</button>
            <button class="sf-btn small" @click="editingCollection = false">Cancel</button>
          </div>
        </template>
      </div>

      <!-- fields -->
      <div class="cms-block">
        <div class="cms-subhead">
          <span>Fields</span>
          <button class="sf-btn small" @click="openAddField"><SfIcon name="plus" :size="12" /> Field</button>
        </div>
        <div v-for="(field, idx) in sortedFields(collection)" :key="field.id" class="field-row">
          <div class="sf-grow">
            <div class="field-label">
              {{ field.label }}
              <span class="sf-chip tiny-chip">{{ FIELD_TYPE_LABELS[field.type] || field.type }}</span>
              <span v-if="field.required" class="sf-chip danger tiny-chip">REQUIRED</span>
            </div>
            <div class="sf-mono sf-faint tiny">{{ field.id }}</div>
          </div>
          <button class="sf-btn icon ghost small" title="Move up" aria-label="Move field up" :disabled="idx === 0" @click="store.moveCollectionField(collection.id, field.id, 'up')"><SfIcon name="arrowUp" :size="12" /></button>
          <button class="sf-btn icon ghost small" title="Move down" aria-label="Move field down" :disabled="idx === collection.fields.length - 1" @click="store.moveCollectionField(collection.id, field.id, 'down')"><SfIcon name="arrowDown" :size="12" /></button>
          <button class="sf-btn icon ghost small" :title="field.required ? 'Required: click to make optional' : 'Optional: click to make required'" :aria-label="field.required ? 'Make optional' : 'Make required'" @click="toggleRequired(field)">
            <SfIcon :name="field.required ? 'lock' : 'unlock'" :size="12" />
          </button>
          <button class="sf-btn icon ghost small danger" title="Remove field" aria-label="Remove field" @click="removeField(field)"><SfIcon name="trash" :size="12" /></button>
        </div>
        <div v-if="(collection.fields || []).length === 0" class="sf-hint">No fields yet. Add at least a title field.</div>
        <div v-if="confirmRemoveField" class="sf-banner error mt8">
          <SfIcon name="warning" :size="14" />
          <div class="sf-grow">
            <div>{{ confirmRemoveField.message }}</div>
            <div class="row mt8">
              <button class="sf-btn danger small" @click="confirmRemoveFieldNow">Remove field and its values</button>
              <button class="sf-btn small" @click="confirmRemoveField = null">Cancel</button>
            </div>
            <p v-if="confirmError" class="sf-error mt4">{{ confirmError }}</p>
          </div>
        </div>
      </div>

      <!-- entries -->
      <div class="cms-block">
        <div class="cms-subhead">
          <span>Entries</span>
          <button class="sf-btn small primary" :disabled="collection.fields.length === 0" :title="collection.fields.length === 0 ? 'Add a field first' : 'Create a draft entry'" @click="openNewEntry">
            <SfIcon name="plus" :size="12" /> Entry
          </button>
        </div>

        <div v-if="entries.length === 0" class="sf-empty">
          No entries yet. Create a draft, fill in its fields, then publish it.
        </div>

        <div v-for="entry in entries" :key="entry.id" class="entry-item" :class="{ editing: entryEditId === entry.id }">
          <div class="entry-row">
            <button class="expand-btn" :aria-expanded="entryEditId === entry.id" :aria-label="`Edit entry ${entry.slug}`" @click="openEntryEdit(entry)">
              <SfIcon :name="entryEditId === entry.id ? 'chevronDown' : 'chevronRight'" :size="12" />
            </button>
            <div class="sf-grow" role="button" tabindex="0" @click="openEntryEdit(entry)" @keydown.enter="openEntryEdit(entry)">
              <div class="entry-label sf-truncate">{{ entryLabel(entry) }}</div>
              <div class="sf-mono sf-faint tiny">/{{ collection.slug }}/{{ entry.slug }}/</div>
            </div>
            <button
              class="sf-chip tiny-chip"
              :class="entry.published === false ? '' : 'ok'"
              :title="entry.published === false ? 'Draft — click to publish' : 'Published — click to unpublish'"
              @click="togglePublished(entry)"
            >
              {{ entry.published === false ? 'Draft' : 'Published' }}
            </button>
            <button class="sf-btn icon ghost small" title="Duplicate entry" aria-label="Duplicate entry" @click="duplicateEntry(entry)"><SfIcon name="copy" :size="12" /></button>
            <button class="sf-btn icon ghost small danger" title="Delete entry" aria-label="Delete entry" @click="deleteEntry(entry)"><SfIcon name="trash" :size="12" /></button>
          </div>

          <div v-if="entryEditId === entry.id" class="entry-editor">
            <div class="sf-field">
              <label :for="`es-${entry.id}`">Slug</label>
              <input
                :id="`es-${entry.id}`"
                class="sf-input mono"
                :value="entry.slug"
                maxlength="60"
                @change="store.updateCmsEntry(collection.id, entry.id, { slug: $event.target.value })"
              />
              <span class="sf-hint">Used in the detail URL. Lowercase letters, digits and single hyphens.</span>
            </div>

            <div v-for="field in collection.fields" :key="field.id" class="sf-field">
              <label :for="`ef-${entry.id}-${field.id}`">
                {{ field.label }}
                <span v-if="field.required" class="danger-text">*</span>
              </label>

              <template v-if="field.type === 'richText'">
                <textarea
                  :id="`ef-${entry.id}-${field.id}`"
                  class="sf-textarea"
                  :class="{ invalid: Boolean(fieldErrorFor(field, entryEdits[entry.id]?.[field.id])) }"
                  :value="entryEdits[entry.id]?.[field.id] || ''"
                  rows="5"
                  placeholder="Write paragraphs separated by a blank line."
                  @input="entryEdits[entry.id][field.id] = $event.target.value"
                ></textarea>
                <span class="sf-hint">Blank lines create paragraphs. Rendered as plain text — never raw HTML.</span>
              </template>

              <template v-else-if="field.type === 'boolean'">
                <label class="check-row">
                  <input type="checkbox" :checked="entryEdits[entry.id]?.[field.id] === true" @change="toggleBool(entry, field.id)" />
                  <span>{{ entryEdits[entry.id]?.[field.id] ? 'Yes' : 'No' }}</span>
                </label>
              </template>

              <template v-else-if="field.type === 'date'">
                <input
                  :id="`ef-${entry.id}-${field.id}`"
                  class="sf-input"
                  type="date"
                  :class="{ invalid: Boolean(fieldErrorFor(field, entryEdits[entry.id]?.[field.id])) }"
                  :value="entryEdits[entry.id]?.[field.id] || ''"
                  @input="entryEdits[entry.id][field.id] = $event.target.value"
                />
                <span v-if="fieldErrorFor(field, entryEdits[entry.id]?.[field.id])" class="sf-error">{{ fieldErrorFor(field, entryEdits[entry.id]?.[field.id]) }}</span>
                <span v-else-if="entryEdits[entry.id]?.[field.id]" class="sf-hint">Displayed as {{ previewDate(field, entryEdits[entry.id]?.[field.id]) }}</span>
              </template>

              <template v-else-if="field.type === 'number'">
                <input
                  :id="`ef-${entry.id}-${field.id}`"
                  class="sf-input"
                  type="number"
                  :value="entryEdits[entry.id]?.[field.id] ?? ''"
                  @input="entryEdits[entry.id][field.id] = $event.target.value"
                />
                <span v-if="fieldErrorFor(field, entryEdits[entry.id]?.[field.id])" class="sf-error">{{ fieldErrorFor(field, entryEdits[entry.id]?.[field.id]) }}</span>
              </template>

              <template v-else-if="field.type === 'image'">
                <select
                  :id="`ef-${entry.id}-${field.id}`"
                  class="sf-select"
                  :value="entryEdits[entry.id]?.[field.id] || ''"
                  @change="entryEdits[entry.id][field.id] = $event.target.value"
                >
                  <option value="">No image</option>
                  <option v-for="a in assetChoices" :key="a.id" :value="a.id">{{ a.filename }}</option>
                </select>
                <span v-if="entryEdits[entry.id]?.[field.id] && !assetChoices.some((a) => a.id === entryEdits[entry.id][field.id])" class="sf-hint danger-text">This asset is missing from the library.</span>
              </template>

              <template v-else>
                <input
                  :id="`ef-${entry.id}-${field.id}`"
                  class="sf-input"
                  :class="{ invalid: Boolean(fieldErrorFor(field, entryEdits[entry.id]?.[field.id])) }"
                  :type="field.type === 'url' ? 'url' : 'text'"
                  :value="entryEdits[entry.id]?.[field.id] || ''"
                  :placeholder="field.type === 'url' ? 'https://example.com/…' : `Enter ${field.label.toLowerCase()}`"
                  @input="entryEdits[entry.id][field.id] = $event.target.value"
                />
                <span v-if="fieldErrorFor(field, entryEdits[entry.id]?.[field.id])" class="sf-error">{{ fieldErrorFor(field, entryEdits[entry.id]?.[field.id]) }}</span>
              </template>
            </div>

            <div v-if="entryError" class="sf-error mb8" role="alert">{{ entryError }}</div>
            <div class="row gap">
              <button class="sf-btn primary small" @click="saveEntry(entry)"><SfIcon name="check" :size="13" /> Save entry</button>
              <button class="sf-btn small" @click="entryEditId = null">Close</button>
            </div>
            <p class="sf-hint mt4">Use <code>{{ tokenExample(collection) }}</code> in a collection template to display this entry's fields.</p>
          </div>
        </div>
      </div>
    </div>

    <!-- New collection modal -->
    <div v-if="showNewCollection" class="sf-modal-backdrop" role="dialog" aria-modal="true" aria-label="New collection" @click.self="showNewCollection = false">
      <div class="sf-modal" style="width: min(420px, 100%)">
        <div class="sf-modal-head">
          <span>New collection</span>
          <button class="sf-btn icon ghost small" aria-label="Close" @click="showNewCollection = false"><SfIcon name="close" :size="14" /></button>
        </div>
        <div class="sf-modal-body">
          <div class="sf-field">
            <label for="nc-name">Name</label>
            <input id="nc-name" v-model="newCollection.name" class="sf-input" placeholder="Articles" maxlength="80" autofocus />
          </div>
          <div class="sf-field">
            <label for="nc-slug">Slug (optional — generated from the name)</label>
            <input id="nc-slug" v-model="newCollection.slug" class="sf-input mono" placeholder="articles" maxlength="48" />
            <span class="sf-hint">The collection gets a title field automatically. Add more fields after creating it.</span>
          </div>
        </div>
        <div class="sf-modal-foot">
          <button class="sf-btn" @click="showNewCollection = false">Cancel</button>
          <button class="sf-btn primary" @click="createCollection">Create collection</button>
        </div>
      </div>
    </div>

    <!-- Add field modal -->
    <div v-if="showAddField" class="sf-modal-backdrop" role="dialog" aria-modal="true" aria-label="Add field" @click.self="showAddField = false">
      <div class="sf-modal" style="width: min(420px, 100%)">
        <div class="sf-modal-head">
          <span>Add field</span>
          <button class="sf-btn icon ghost small" aria-label="Close" @click="showAddField = false"><SfIcon name="close" :size="14" /></button>
        </div>
        <div class="sf-modal-body">
          <div class="sf-field">
            <label for="nf-label">Label</label>
            <input id="nf-label" v-model="newField.label" class="sf-input" placeholder="Cover image" maxlength="60" autofocus />
          </div>
          <div class="sf-field">
            <label for="nf-type">Type</label>
            <select id="nf-type" v-model="newField.type" class="sf-select">
              <option v-for="t in FIELD_TYPES" :key="t" :value="t">{{ FIELD_TYPE_LABELS[t] || t }}</option>
            </select>
          </div>
          <label class="check-row">
            <input v-model="newField.required" type="checkbox" />
            <span>Required — entries must have a valid value before export</span>
          </label>
          <p v-if="fieldError" class="sf-error mt8" role="alert">{{ fieldError }}</p>
        </div>
        <div class="sf-modal-foot">
          <button class="sf-btn" @click="showAddField = false">Cancel</button>
          <button class="sf-btn primary" @click="addField">Add field</button>
        </div>
      </div>
    </div>

    <!-- New entry modal -->
    <div v-if="showNewEntry" class="sf-modal-backdrop" role="dialog" aria-modal="true" aria-label="New entry" @click.self="showNewEntry = false">
      <div class="sf-modal" style="width: min(420px, 100%)">
        <div class="sf-modal-head">
          <span>New entry</span>
          <button class="sf-btn icon ghost small" aria-label="Close" @click="showNewEntry = false"><SfIcon name="close" :size="14" /></button>
        </div>
        <div class="sf-modal-body">
          <div class="sf-field">
            <label for="ne-slug">Slug (optional)</label>
            <input id="ne-slug" v-model="newEntry.slug" class="sf-input mono" placeholder="first-note" maxlength="60" autofocus @keyup.enter="createEntry" />
            <span class="sf-hint">Left empty, a slug is generated from the first text value once you fill it in. New entries start as drafts.</span>
          </div>
        </div>
        <div class="sf-modal-foot">
          <button class="sf-btn" @click="showNewEntry = false">Cancel</button>
          <button class="sf-btn primary" @click="createEntry">Create draft</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cms-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
}
.collection-strip {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 0 8px 8px;
  overflow-x: auto;
  scrollbar-width: none;
  flex: 0 0 auto;
}
.collection-strip::-webkit-scrollbar {
  display: none;
}
.collection-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 170px;
  padding: 4px 9px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--border);
  background: var(--bg-panel);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-dim);
  white-space: nowrap;
}
.collection-pill:hover {
  border-color: var(--accent);
  color: var(--text);
}
.collection-pill.active {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent);
}
.collection-pill .count {
  font-size: 10px;
  padding: 0 4px;
  border-radius: 6px;
  background: var(--bg-input);
}
.cms-block {
  padding: 8px 10px 10px;
  border-top: 1px solid var(--border);
}
.cms-subhead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-dim);
}
.coll-name {
  font-size: 14px;
  font-weight: 700;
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
.template-note {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin-top: 7px;
  padding: 6px 8px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-panel);
  font-size: 11.5px;
  line-height: 1.4;
  color: var(--text-dim);
}
.template-note.ok {
  border-color: var(--ok);
  color: var(--ok);
  background: var(--ok-soft);
}
.field-row {
  display: flex;
  align-items: center;
  gap: 3px;
  padding: 4px 0;
  border-bottom: 1px dashed var(--border);
}
.field-label {
  font-size: 12.5px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}
.tiny-chip {
  padding: 0 5px;
  font-size: 9.5px;
  letter-spacing: 0.04em;
}
.entry-item {
  border-bottom: 1px solid var(--border);
}
.entry-row {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 5px 0;
}
.expand-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 4px;
  color: var(--text-faint);
}
.expand-btn:hover {
  background: var(--bg-hover);
  color: var(--text);
}
.entry-label {
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}
.entry-editor {
  padding: 6px 8px 12px;
  margin: 0 0 8px;
  border-radius: var(--radius-md);
  background: var(--bg-panel);
  border: 1px solid var(--border);
}
.check-row {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  cursor: pointer;
}
.sf-error {
  font-size: 11px;
}
</style>
