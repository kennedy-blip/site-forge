/**
 * SITE-FORGE — CmsRenderer.
 *
 * Renders validated CMS values into safe, escaped HTML fragments and resolves
 * `{{fieldId}}` bindings inside collection template pages. Rich text is
 * structured data ({ type, text }) and is always escaped — raw HTML never
 * passes through.
 */
import { isSafeUrl, CMS_FIELD_TYPES } from './SiteIntegrityMirror.js';

export const FIELD_TYPE_LABELS = Object.freeze({
  text: 'Text',
  richText: 'Rich text',
  number: 'Number',
  boolean: 'Boolean',
  date: 'Date',
  url: 'URL',
  image: 'Image',
});

export const RICH_NODE_TYPES = Object.freeze(['paragraph', 'heading', 'list-item']);

/** HTML-escape text and attribute values. Escapes &, <, >, ", '. */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Escape a URL for attribute context after allowlist validation. */
export function safeHref(value, fallback = null) {
  if (!isSafeUrl(value)) return fallback;
  return escapeHtml(value);
}

/* ------------------------------------------------------------------ */
/* Value validation                                                    */
/* ------------------------------------------------------------------ */

/**
 * Validate one CMS field value against its field definition.
 * Mirrors the parity rules so the editor and the auditor agree.
 * @returns {{ok:boolean, error:string}}
 */
export function validateFieldValue(field, rawValue) {
  const type = field?.type;
  if (!CMS_FIELD_TYPES.includes(type)) return { ok: false, error: `Unsupported field type "${type}".` };
  const missing = rawValue === null || rawValue === undefined || rawValue === '';
  if (missing) {
    if (field.required === true) return { ok: false, error: `${field.label || field.id} is required.` };
    return { ok: true, error: '' };
  }
  switch (type) {
    case 'text':
      return typeof rawValue === 'string' ? { ok: true, error: '' } : { ok: false, error: 'Must be text.' };
    case 'richText': {
      if (typeof rawValue === 'string') return { ok: true, error: '' };
      if (!Array.isArray(rawValue)) return { ok: false, error: 'Must be structured rich text.' };
      for (const node of rawValue) {
        if (!node || typeof node !== 'object' || typeof node.text !== 'string') {
          return { ok: false, error: 'Rich text nodes need string text.' };
        }
        if (node.type !== undefined && !RICH_NODE_TYPES.includes(node.type)) {
          return { ok: false, error: `Unsupported rich text node type "${node.type}".` };
        }
      }
      return { ok: true, error: '' };
    }
    case 'number':
      return typeof rawValue === 'number' && Number.isFinite(rawValue)
        ? { ok: true, error: '' }
        : { ok: false, error: 'Must be a number.' };
    case 'boolean':
      return typeof rawValue === 'boolean' ? { ok: true, error: '' } : { ok: false, error: 'Must be true or false.' };
    case 'date': {
      if (typeof rawValue !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(rawValue)) {
        return { ok: false, error: 'Use YYYY-MM-DD.' };
      }
      const [y, m, d] = rawValue.split('-').map(Number);
      const probe = new Date(Date.UTC(y, m - 1, d));
      if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) {
        return { ok: false, error: 'That calendar date does not exist.' };
      }
      return { ok: true, error: '' };
    }
    case 'url':
      return isSafeUrl(rawValue)
        ? { ok: true, error: '' }
        : { ok: false, error: 'Use /internal-path, #anchor, https://, http://, mailto: or tel:.' };
    case 'image':
      return typeof rawValue === 'string' ? { ok: true, error: '' } : { ok: false, error: 'Must reference an asset ID.' };
    default:
      return { ok: false, error: 'Unknown field type.' };
  }
}

/** Validate an entry against its collection's field definitions. */
export function validateEntry(collection, entry) {
  const errors = [];
  const values = entry?.values || {};
  const fieldIds = new Set((collection?.fields || []).map((f) => f.id));
  for (const key of Object.keys(values)) {
    if (!fieldIds.has(key)) errors.push({ fieldId: key, message: `Field "${key}" is not defined in the collection.` });
  }
  for (const field of collection?.fields || []) {
    const res = validateFieldValue(field, values[field.id]);
    if (!res.ok) errors.push({ fieldId: field.id, message: res.error });
  }
  return errors;
}

/* ------------------------------------------------------------------ */
/* Display helpers                                                     */
/* ------------------------------------------------------------------ */

export function formatDate(isoDate) {
  if (typeof isoDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate || '';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const [y, m, d] = isoDate.split('-').map(Number);
  if (m < 1 || m > 12) return isoDate;
  return `${months[m - 1]} ${d}, ${y}`;
}

/** Flatten a richText value (string or node array) into plain text. */
export function richTextToPlain(value, maxLength = 0) {
  let text = '';
  if (typeof value === 'string') {
    text = value;
  } else if (Array.isArray(value)) {
    text = value
      .map((n) => (n && typeof n.text === 'string' ? n.text : ''))
      .filter(Boolean)
      .join('\n');
  }
  const clean = text.replace(/\s+\n/g, '\n').trim();
  if (maxLength > 0 && clean.length > maxLength) return `${clean.slice(0, maxLength - 1)}…`;
  return clean;
}

/** Format any field value as plain text (for binding substitution). */
export function fieldValueToPlain(field, value) {
  if (value === null || value === undefined) return '';
  switch (field?.type) {
    case 'date':
      return formatDate(value);
    case 'richText':
      return richTextToPlain(value);
    case 'boolean':
      return value ? 'Yes' : 'No';
    case 'number':
      return Number.isFinite(value) ? String(value) : '';
    default:
      return typeof value === 'string' ? value : String(value);
  }
}

/* ------------------------------------------------------------------ */
/* Rich text rendering                                                 */
/* ------------------------------------------------------------------ */

/**
 * Render structured rich text into escaped HTML.
 * Node types: paragraph → <p>, heading → <p class="sf-rt-heading"><strong>, list-item → <ul><li>.
 */
export function renderRichTextNodes(nodes) {
  if (typeof nodes === 'string') return `<p>${escapeHtml(nodes)}</p>`;
  if (!Array.isArray(nodes) || nodes.length === 0) return '';
  const out = [];
  let listOpen = false;
  for (const node of nodes) {
    const type = node && RICH_NODE_TYPES.includes(node.type) ? node.type : 'paragraph';
    const text = escapeHtml(node && typeof node.text === 'string' ? node.text : '');
    if (type === 'list-item') {
      if (!listOpen) {
        out.push('<ul>');
        listOpen = true;
      }
      out.push(`<li>${text}</li>`);
    } else {
      if (listOpen) {
        out.push('</ul>');
        listOpen = false;
      }
      if (type === 'heading') out.push(`<p class="sf-rt-heading"><strong>${text}</strong></p>`);
      else out.push(`<p>${text}</p>`);
    }
  }
  if (listOpen) out.push('</ul>');
  return out.join('');
}

/* ------------------------------------------------------------------ */
/* Bindings: {{fieldId}} in template props                             */
/* ------------------------------------------------------------------ */

const BINDING_RE = /\{\{\s*([a-zA-Z0-9_-]+)\s*\}\}/g;

/** List field IDs referenced by a string prop value. */
export function extractBindingTokens(value) {
  if (typeof value !== 'string') return [];
  const out = [];
  let m;
  BINDING_RE.lastIndex = 0;
  while ((m = BINDING_RE.exec(value)) !== null) {
    if (!out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

/**
 * Resolve {{fieldId}} tokens in a string prop against CMS entry context.
 * Unknown tokens resolve to an empty string.
 */
export function resolveBindings(value, ctx) {
  if (typeof value !== 'string' || !ctx || !ctx.entry) return value;
  const fields = new Map((ctx.collection?.fields || []).map((f) => [f.id, f]));
  return value.replace(BINDING_RE, (_, fieldId) => {
    const field = fields.get(fieldId);
    if (!field) return '';
    const raw = (ctx.entry.values || {})[fieldId];
    return fieldValueToPlain(field, raw);
  });
}

/**
 * Resolve an image source for a template image block.
 * `assetBindingField` names a CMS field of type image; when set on a template
 * page it wins over the literal assetId prop.
 */
export function resolveImageAssetId(node, ctx) {
  const props = node.props || {};
  if (ctx && ctx.entry && props.assetBindingField) {
    const field = (ctx.collection?.fields || []).find((f) => f.id === props.assetBindingField);
    if (field && field.type === 'image') {
      const val = (ctx.entry.values || {})[field.id];
      return typeof val === 'string' ? val : '';
    }
  }
  return typeof props.assetId === 'string' ? props.assetId : '';
}

/**
 * Describe template bindings for the CMS editor:
 * returns [{ blockId, prop, tokens: [fieldId] }] for a template page.
 */
export function describeTemplateBindings(templatePage) {
  const bindings = [];
  const STRING_PROPS = ['text', 'label', 'brand', 'caption', 'alt', 'cite', 'heading', 'href'];
  const walk = (nodes) => {
    for (const node of nodes || []) {
      const props = node.props || {};
      for (const key of STRING_PROPS) {
        const tokens = extractBindingTokens(props[key]);
        if (tokens.length > 0) bindings.push({ blockId: node.id, blockLabel: node.type, prop: key, tokens });
      }
      if (props.assetBindingField) {
        bindings.push({ blockId: node.id, blockLabel: node.type, prop: 'image', tokens: [props.assetBindingField] });
      }
      if (Array.isArray(props.links)) {
        props.links.forEach((l, i) => {
          for (const key of ['label', 'href']) {
            const tokens = extractBindingTokens(l?.[key]);
            if (tokens.length > 0) bindings.push({ blockId: node.id, blockLabel: node.type, prop: `links[${i}].${key}`, tokens });
          }
        });
      }
      if (Array.isArray(props.nodes)) {
        props.nodes.forEach((n, i) => {
          const tokens = extractBindingTokens(n?.text);
          if (tokens.length > 0) bindings.push({ blockId: node.id, blockLabel: node.type, prop: `nodes[${i}].text`, tokens });
        });
      }
      if (Array.isArray(node.children)) walk(node.children);
    }
  };
  walk(templatePage?.tree || []);
  return bindings;
}

/** Entries of a collection eligible for output, in declared order. */
export function publishedEntries(collection, includeDrafts = false) {
  const entries = Array.isArray(collection?.entries) ? collection.entries : [];
  return includeDrafts ? entries.slice() : entries.filter((e) => e.published !== false);
}
