/**
 * SITE-FORGE — SiteSchema.
 *
 * The single source of truth for the structured content model:
 *   - supported block types and their allowlisted props
 *   - responsive style schema with hard validation bounds
 *   - block tree utilities (find / insert / move / remove / duplicate)
 *   - route resolution and the audit projection builder
 *
 * Nothing here executes user content. Every value that reaches the compiler
 * has passed through the validators in this module.
 */
import { newId, cloneJson } from './CanonicalSitePack.js';
import { isValidSlug, isSafeUrl, asciiCompare } from './SiteIntegrityMirror.js';

export const BREAKPOINTS = Object.freeze(['desktop', 'tablet', 'mobile']);
export const BREAKPOINT_CASCADE = Object.freeze({
  desktop: ['desktop'],
  tablet: ['desktop', 'tablet'],
  mobile: ['desktop', 'tablet', 'mobile'],
});

export const PREVIEW_WIDTHS = Object.freeze({
  desktop: 1440,
  tablet: 768,
  mobile: 390,
});

/** Container blocks can hold children; leaf blocks cannot. */
export const CONTAINER_TYPES = Object.freeze(['section', 'container', 'stack', 'grid']);

export const MAX_BLOCK_DEPTH = 8;
export const MAX_BLOCKS_PER_TREE = 400;

/* ------------------------------------------------------------------ */
/* Responsive style schema                                             */
/* ------------------------------------------------------------------ */

const COLOR_TOKEN_VALUES = Object.freeze(['none', 'ink', 'paper', 'accent', 'muted', 'surface', 'line']);
const DISPLAY_VALUES = Object.freeze(['block', 'flex', 'grid', 'inline-block', 'none']);
const FLEX_DIRECTIONS = Object.freeze(['row', 'column']);
const ALIGN_VALUES = Object.freeze(['stretch', 'flex-start', 'center', 'flex-end']);
const JUSTIFY_VALUES = Object.freeze(['flex-start', 'center', 'flex-end', 'space-between']);
const TEXT_ALIGN_VALUES = Object.freeze(['left', 'center', 'right']);
const FONT_WEIGHTS = Object.freeze([400, 500, 600, 700]);

/**
 * Style property definitions. `kind` drives validation:
 *   enum    — string in `values`
 *   integer — whole number within [min, max]
 *   token   — design-token color name (or "none")
 */
export const STYLE_SCHEMA = Object.freeze({
  display: { kind: 'enum', values: DISPLAY_VALUES, label: 'Display', group: 'Layout' },
  flexDirection: { kind: 'enum', values: FLEX_DIRECTIONS, label: 'Flex direction', group: 'Layout' },
  alignItems: { kind: 'enum', values: ALIGN_VALUES, label: 'Align items', group: 'Layout' },
  justifyContent: { kind: 'enum', values: JUSTIFY_VALUES, label: 'Justify content', group: 'Layout' },
  gridColumns: { kind: 'integer', min: 1, max: 4, label: 'Grid columns', group: 'Layout' },
  gapPx: { kind: 'integer', min: 0, max: 96, label: 'Gap (px)', group: 'Layout' },
  widthPercent: { kind: 'integer', min: 10, max: 1000, label: 'Width (‰ of 100%)', group: 'Layout', unit: 'permille' },
  maxWidthPx: { kind: 'integer', min: 240, max: 1600, label: 'Max width (px)', group: 'Layout' },
  paddingPx: { kind: 'integer', min: 0, max: 128, label: 'Padding (px)', group: 'Spacing' },
  marginBlockPx: { kind: 'integer', min: 0, max: 96, label: 'Vertical margin (px)', group: 'Spacing' },
  textAlign: { kind: 'enum', values: TEXT_ALIGN_VALUES, label: 'Text align', group: 'Typography' },
  fontSizeMilli: { kind: 'integer', min: 10000, max: 72000, label: 'Font size (px × 1000)', group: 'Typography' },
  lineHeightMilli: { kind: 'integer', min: 1000, max: 2400, label: 'Line height (× 1000)', group: 'Typography' },
  fontWeight: { kind: 'enum', values: FONT_WEIGHTS, label: 'Font weight', group: 'Typography', numeric: true },
  backgroundToken: { kind: 'token', label: 'Background token', group: 'Color' },
  textToken: { kind: 'token', label: 'Text token', group: 'Color' },
  borderRadiusPx: { kind: 'integer', min: 0, max: 48, label: 'Corner radius (px)', group: 'Appearance' },
  borderToken: { kind: 'token', label: 'Border token', group: 'Appearance' },
});

export const STYLE_KEYS = Object.freeze(Object.keys(STYLE_SCHEMA));

/**
 * Validate one style property value.
 * @returns {{ok:true, value:any} | {ok:false, error:string}}
 */
export function validateStyleValue(key, value) {
  const def = STYLE_SCHEMA[key];
  if (!def) return { ok: false, error: `Unknown style property "${key}".` };
  if (value === null || value === undefined) return { ok: true, value: undefined };
  if (def.kind === 'enum') {
    if (def.numeric) {
      if (typeof value !== 'number' || !def.values.includes(value)) {
        return { ok: false, error: `${def.label} must be one of ${def.values.join(', ')}.` };
      }
      return { ok: true, value };
    }
    if (typeof value !== 'string' || !def.values.includes(value)) {
      return { ok: false, error: `${def.label} must be one of ${def.values.join(', ')}.` };
    }
    return { ok: true, value };
  }
  if (def.kind === 'token') {
    if (typeof value !== 'string' || !COLOR_TOKEN_VALUES.includes(value)) {
      return { ok: false, error: `${def.label} must be one of ${COLOR_TOKEN_VALUES.join(', ')}.` };
    }
    return { ok: true, value };
  }
  // integer
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    return { ok: false, error: `${def.label} must be a whole number.` };
  }
  if (value < def.min || value > def.max) {
    return { ok: false, error: `${def.label} must be between ${def.min} and ${def.max}.` };
  }
  return { ok: true, value };
}

/**
 * Validate a style patch object for a breakpoint.
 * @returns {{ok:boolean, patch:object, errors:string[]}}
 */
export function validateStylePatch(patch) {
  const clean = {};
  const errors = [];
  if (patch === null || patch === undefined) return { ok: true, patch: clean, errors };
  if (typeof patch !== 'object' || Array.isArray(patch)) {
    return { ok: false, patch: clean, errors: ['Style patch must be an object.'] };
  }
  for (const key of Object.keys(patch)) {
    const result = validateStyleValue(key, patch[key]);
    if (!result.ok) {
      errors.push(result.error);
    } else if (result.value !== undefined) {
      clean[key] = result.value;
    }
  }
  return { ok: errors.length === 0, patch: clean, errors };
}

/** List every invalid style value stored anywhere in a tree (used by the Doctor). */
export function collectInvalidStyleValues(nodes, ownerLabel = '') {
  const problems = [];
  const walk = (list) => {
    for (const node of Array.isArray(list) ? list : []) {
      if (!node || typeof node !== 'object') continue;
      const styles = node.styles;
      if (styles && typeof styles === 'object') {
        for (const bp of Object.keys(styles)) {
          if (!BREAKPOINTS.includes(bp)) {
            problems.push({ blockId: node.id, breakpoint: bp, key: bp, message: `Unknown breakpoint "${bp}" on block ${node.id}.`, owner: ownerLabel });
            continue;
          }
          const patch = styles[bp];
          if (!patch || typeof patch !== 'object') continue;
          for (const key of Object.keys(patch)) {
            const res = validateStyleValue(key, patch[key]);
            if (!res.ok) {
              problems.push({ blockId: node.id, breakpoint: bp, key, message: res.error, owner: ownerLabel });
            }
          }
        }
      }
      if (Array.isArray(node.children)) walk(node.children);
    }
  };
  walk(nodes);
  return problems;
}

/**
 * Resolve effective (cascaded) style values for a block at a breakpoint.
 * Returns the merged values plus which keys are explicit at the target
 * breakpoint and which are inherited from wider breakpoints.
 */
export function resolveBlockStyles(node, breakpoint = 'desktop') {
  const styles = node && node.styles && typeof node.styles === 'object' ? node.styles : {};
  const order = BREAKPOINT_CASCADE[breakpoint] || BREAKPOINT_CASCADE.desktop;
  const values = {};
  const explicit = new Set();
  const inheritedFrom = {};
  for (const bp of order) {
    const patch = styles[bp];
    if (!patch || typeof patch !== 'object') continue;
    for (const key of Object.keys(patch)) {
      const res = validateStyleValue(key, patch[key]);
      if (!res.ok || res.value === undefined) continue;
      values[key] = res.value;
      if (bp === breakpoint) {
        explicit.add(key);
        delete inheritedFrom[key];
      } else {
        if (explicit.has(key)) explicit.delete(key);
        inheritedFrom[key] = bp;
      }
    }
  }
  // Font weight 400 is valid but might be reported as missing via falsy checks — keep explicit nullish safety.
  return { values, explicit, inheritedFrom };
}

/* ------------------------------------------------------------------ */
/* Block catalog                                                       */
/* ------------------------------------------------------------------ */

function text(v, max) {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

function listOfLinks(value, max = 12) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, max).map((item) => ({
    label: text(item && item.label, 80),
    href: text(item && item.href, 500),
  }));
}

function richNodes(value, max = 60) {
  const allowed = ['paragraph', 'heading', 'list-item'];
  if (!Array.isArray(value)) return [];
  return value.slice(0, max).map((item) => ({
    type: allowed.includes(item && item.type) ? item.type : 'paragraph',
    text: text(item && item.text, 4000),
  }));
}

/**
 * Block catalog. Each entry defines:
 *   label, group, container, icon (inline SVG path data), defaults (props factory),
 *   and `normalize(props)` which allowlist-cleans props on write.
 */
export const BLOCK_CATALOG = Object.freeze({
  section: {
    label: 'Section',
    group: 'Layout',
    container: true,
    description: 'Full-width page band. Use styles to set background, padding, and spacing.',
    icon: 'M3 5h18v6H3zM3 13h18v6H3z',
    defaults: () => ({}),
    normalize: () => ({}),
  },
  container: {
    label: 'Container',
    group: 'Layout',
    container: true,
    description: 'Centered content wrapper constrained to the site max width.',
    icon: 'M4 4h16v16H4zM8 8h8v8H8z',
    defaults: () => ({}),
    normalize: () => ({}),
  },
  stack: {
    label: 'Stack',
    group: 'Layout',
    container: true,
    description: 'Vertical flow of child blocks with consistent spacing.',
    icon: 'M5 4h14v3H5zM5 10.5h14v3H5zM5 17h14v3H5z',
    defaults: () => ({}),
    normalize: () => ({}),
  },
  grid: {
    label: 'Grid',
    group: 'Layout',
    container: true,
    description: 'Responsive column grid. Set columns per breakpoint in Styles.',
    icon: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
    defaults: () => ({}),
    normalize: () => ({}),
  },
  heading: {
    label: 'Heading',
    group: 'Text',
    container: false,
    description: 'Semantic heading (h1–h6). One h1 per page is recommended.',
    icon: 'M5 5v14M13 5v14M5 12h8M16 19h4M18 5v14',
    defaults: (level = 2) => ({ text: 'New heading', level }),
    normalize: (props) => ({
      text: text(props && props.text, 240) || 'Heading',
      level: [1, 2, 3, 4, 5, 6].includes(Number(props && props.level)) ? Number(props.level) : 2,
    }),
  },
  paragraph: {
    label: 'Paragraph',
    group: 'Text',
    container: false,
    description: 'Short block of body text.',
    icon: 'M4 6h16M4 10.5h16M4 15h12M4 19.5h8',
    defaults: () => ({ text: 'Write a short paragraph.' }),
    normalize: (props) => ({ text: text(props && props.text, 2400) }),
  },
  richText: {
    label: 'Rich text',
    group: 'Text',
    container: false,
    description: 'Structured paragraphs, sub-headings, and list items. Rendered from text — never raw HTML.',
    icon: 'M5 5h14v3H5zM5 11h14M5 14h14M5 17h9',
    defaults: () => ({ nodes: [{ type: 'paragraph', text: 'Structured rich text supports paragraphs, sub-headings and list items.' }] }),
    normalize: (props) => ({ nodes: richNodes(props && props.nodes) }),
  },
  image: {
    label: 'Image',
    group: 'Media',
    container: false,
    description: 'Local image asset with alternative text and optional caption.',
    icon: 'M4 5h16v14H4zM8.5 10.5a1.5 1.5 0 100-3 1.5 1.5 0 000 3zM5 17l5-5 3 3 2.5-2.5L19 16',
    defaults: () => ({ assetId: '', alt: '', caption: '', href: '' }),
    normalize: (props) => {
      const out = {
        assetId: text(props && props.assetId, 120),
        alt: text(props && props.alt, 300),
        caption: text(props && props.caption, 240),
        href: text(props && props.href, 500),
      };
      // Collection template binding: resolve the image from an entry's image field.
      // Only rendered inside collection templates; ignored elsewhere by the compiler.
      const binding = props && typeof props.assetBindingField === 'string' ? props.assetBindingField.trim() : '';
      if (binding && /^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(binding)) out.assetBindingField = binding;
      return out;
    },
  },
  button: {
    label: 'Button link',
    group: 'Actions',
    container: false,
    description: 'Primary or secondary call-to-action rendered as a link.',
    icon: 'M4 8h16v8H4zM8 12h8',
    defaults: () => ({ label: 'Get started', href: '#', variant: 'primary' }),
    normalize: (props) => ({
      label: text(props && props.label, 80) || 'Button',
      href: text(props && props.href, 500),
      variant: props && props.variant === 'secondary' ? 'secondary' : 'primary',
    }),
  },
  link: {
    label: 'Text link',
    group: 'Actions',
    container: false,
    description: 'Inline link with a visible label.',
    icon: 'M9 15l6-6M8 12l-2 2a3 3 0 104 4l2-2M16 12l2-2a3 3 0 10-4-4l-2 2',
    defaults: () => ({ label: 'Read more', href: '#' }),
    normalize: (props) => ({
      label: text(props && props.label, 120) || 'Link',
      href: text(props && props.href, 500),
    }),
  },
  quote: {
    label: 'Quote',
    group: 'Text',
    container: false,
    description: 'Block quotation with attribution.',
    icon: 'M6 17c-2 0-3-1.5-3-3.5C3 10 5 7 8 6l1 2c-1.5.8-2.3 1.8-2.5 3H8v6H6zm9 0c-2 0-3-1.5-3-3.5 0-3.5 2-6.5 5-7.5l1 2c-1.5.8-2.3 1.8-2.5 3H17v6h-2z',
    defaults: () => ({ text: 'A memorable line worth quoting.', cite: '' }),
    normalize: (props) => ({
      text: text(props && props.text, 600),
      cite: text(props && props.cite, 120),
    }),
  },
  divider: {
    label: 'Divider',
    group: 'Layout',
    container: false,
    description: 'Horizontal rule separating content.',
    icon: 'M3 12h18',
    defaults: () => ({}),
    normalize: () => ({}),
  },
  spacer: {
    label: 'Spacer',
    group: 'Layout',
    container: false,
    description: 'Fixed vertical space between blocks.',
    icon: 'M12 4v16M8 8l4-4 4 4M8 16l4 4 4-4',
    defaults: () => ({ sizePx: 32 }),
    normalize: (props) => {
      const raw = Number(props && props.sizePx);
      const size = Number.isInteger(raw) ? Math.min(160, Math.max(8, raw)) : 32;
      return { sizePx: size };
    },
  },
  navigation: {
    label: 'Navigation',
    group: 'Site',
    container: false,
    description: 'Accessible site header with brand, links and a collapsible mobile menu.',
    icon: 'M4 6h16M4 12h10M4 18h7M17 12l3 3-3 3',
    defaults: () => ({
      brand: 'Site name',
      links: [
        { label: 'Home', href: '/' },
        { label: 'About', href: '/about' },
      ],
      collapsible: true,
    }),
    normalize: (props) => ({
      brand: text(props && props.brand, 80) || 'Site',
      links: listOfLinks(props && props.links),
      collapsible: props && props.collapsible === false ? false : true,
    }),
  },
  footer: {
    label: 'Footer',
    group: 'Site',
    container: false,
    description: 'Site footer with copyright text and secondary links.',
    icon: 'M4 5h16v4H4zM4 13h6M4 17h6M13 13h7M13 17h7',
    defaults: () => ({
      text: '© Site name',
      links: [{ label: 'Contact', href: 'mailto:hello@example.com' }],
    }),
    normalize: (props) => ({
      text: text(props && props.text, 240),
      links: listOfLinks(props && props.links),
    }),
  },
  collectionList: {
    label: 'Collection list',
    group: 'CMS',
    container: false,
    description: 'Lists published CMS entries from a local collection. Links to detail pages when a template exists.',
    icon: 'M4 5h16v3H4zM4 10.5h16v3H4zM4 16h16v3H4z',
    defaults: () => ({ collectionId: '', heading: '', limit: 0 }),
    normalize: (props) => {
      const rawLimit = Number(props && props.limit);
      return {
        collectionId: text(props && props.collectionId, 120),
        heading: text(props && props.heading, 120),
        limit: Number.isInteger(rawLimit) ? Math.min(100, Math.max(0, rawLimit)) : 0,
      };
    },
  },
  componentInstance: {
    label: 'Component',
    group: 'CMS',
    container: false,
    description: 'Instance of a reusable component. Overrides the component props locally.',
    icon: 'M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3zM12 12l8-4.5M12 12v9M12 12L4 7.5',
    defaults: () => ({ componentId: '', overrides: {} }),
    normalize: (props) => {
      const overrides = {};
      if (props && props.overrides && typeof props.overrides === 'object' && !Array.isArray(props.overrides)) {
        for (const key of Object.keys(props.overrides).slice(0, 24)) {
          const val = props.overrides[key];
          if (typeof val === 'string') overrides[key] = val.slice(0, 1000);
        }
      }
      return {
        componentId: text(props && props.componentId, 120),
        overrides,
      };
    },
  },
});

export const BLOCK_TYPES = Object.freeze(Object.keys(BLOCK_CATALOG));

export function isContainerType(type) {
  return CONTAINER_TYPES.includes(type);
}

export function normalizeBlockProps(type, props) {
  const def = BLOCK_CATALOG[type];
  if (!def) return {};
  return def.normalize(props || {});
}

/** Create a fresh block node. */
export function createBlock(type, props = {}, opts = {}) {
  const def = BLOCK_CATALOG[type];
  if (!def) throw new Error(`Unsupported block type "${type}".`);
  const defaults = { ...def.defaults(), ...props };
  const node = {
    id: opts.id || newId('blk'),
    type,
    props: def.normalize(defaults),
    styles: { desktop: {}, tablet: {}, mobile: {} },
  };
  if (def.container) node.children = [];
  if (def.container && opts.styles) node.styles = mergeStyles(node.styles, opts.styles);
  return node;
}

function mergeStyles(base, incoming) {
  const out = { desktop: {}, tablet: {}, mobile: {} };
  for (const bp of BREAKPOINTS) {
    out[bp] = { ...(base && base[bp] ? base[bp] : {}), ...(incoming && incoming[bp] ? incoming[bp] : {}) };
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Tree utilities                                                      */
/* ------------------------------------------------------------------ */

/** Deep-clone a node assigning fresh IDs to it and all descendants. */
export function cloneBlockTree(node) {
  const copy = cloneJson(node);
  const refresh = (n) => {
    n.id = newId('blk');
    if (Array.isArray(n.children)) n.children.forEach(refresh);
  };
  refresh(copy);
  return copy;
}

/**
 * Locate a node in a tree.
 * @returns {{node:object, parent:object|null, siblings:array, index:number, depth:number, ancestors:array}|null}
 */
export function findBlock(tree, blockId) {
  const walk = (list, parent, depth, ancestors) => {
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
      if (node.id === blockId) {
        return { node, parent, siblings: list, index: i, depth, ancestors };
      }
      if (Array.isArray(node.children)) {
        const found = walk(node.children, node, depth + 1, ancestors.concat([node]));
        if (found) return found;
      }
    }
    return null;
  };
  return walk(Array.isArray(tree) ? tree : [], null, 0, []);
}

export function findBlockById(tree, blockId) {
  const hit = findBlock(tree, blockId);
  return hit ? hit.node : null;
}

export function countBlocks(tree) {
  let count = 0;
  const walk = (list) => {
    for (const node of Array.isArray(list) ? list : []) {
      count += 1;
      if (Array.isArray(node.children)) walk(node.children);
    }
  };
  walk(tree);
  return count;
}

export function maxTreeDepth(tree) {
  let max = 0;
  const walk = (list, depth) => {
    for (const node of Array.isArray(list) ? list : []) {
      if (depth > max) max = depth;
      if (Array.isArray(node.children)) walk(node.children, depth + 1);
    }
  };
  walk(tree, 1);
  return max;
}

export function isDescendantOf(node, ancestorId) {
  if (!node || !Array.isArray(node.children)) return false;
  for (const child of node.children) {
    if (child.id === ancestorId) return true;
    if (isDescendantOf(child, ancestorId)) return true;
  }
  return false;
}

/**
 * Insert a node into a tree at parentId (null = root) and index.
 * Returns {ok, error, parentId, index}.
 */
export function insertIntoTree(tree, parentId, node, index = null) {
  if (countBlocks(tree) + countNode(node) > MAX_BLOCKS_PER_TREE) {
    return { ok: false, error: `This page has reached the ${MAX_BLOCKS_PER_TREE} block limit.` };
  }
  let targetList = tree;
  let depth = 0;
  if (parentId !== null && parentId !== undefined) {
    const hit = findBlock(tree, parentId);
    if (!hit) return { ok: false, error: 'Drop target no longer exists.' };
    if (!isContainerType(hit.node.type)) {
      return { ok: false, error: `${BLOCK_CATALOG[hit.node.type]?.label || 'This block'} cannot contain child blocks.` };
    }
    targetList = hit.node.children;
    depth = hit.depth + 1;
  }
  if (depth + nodeDepth(node) > MAX_BLOCK_DEPTH) {
    return { ok: false, error: `Nesting is limited to ${MAX_BLOCK_DEPTH} levels.` };
  }
  const at = index === null || index === undefined || index < 0 || index > targetList.length
    ? targetList.length
    : index;
  targetList.splice(at, 0, node);
  return { ok: true, parentId: parentId ?? null, index: at };
}

function countNode(node) {
  let c = 1;
  if (Array.isArray(node.children)) for (const child of node.children) c += countNode(child);
  return c;
}

function nodeDepth(node) {
  let d = 1;
  if (Array.isArray(node.children)) {
    for (const child of node.children) d = Math.max(d, 1 + nodeDepth(child));
  }
  return d;
}

/**
 * Move an existing node to a destination.
 * Returns {ok, error}. Never allows moving a block inside itself.
 */
export function moveInTree(tree, blockId, destination) {
  const dest = destination && typeof destination === 'object' ? destination : {};
  const parentId = dest.parentId ?? null;
  const index = Number.isInteger(dest.index) ? dest.index : null;
  const hit = findBlock(tree, blockId);
  if (!hit) return { ok: false, error: 'Block no longer exists.' };
  if (parentId !== null) {
    if (parentId === blockId) return { ok: false, error: 'A block cannot be moved inside itself.' };
    if (isDescendantOf(hit.node, parentId)) {
      return { ok: false, error: 'A block cannot be moved inside one of its own descendants.' };
    }
    const target = findBlock(tree, parentId);
    if (!target) return { ok: false, error: 'Destination no longer exists.' };
    if (!isContainerType(target.node.type)) {
      return { ok: false, error: 'Destination cannot contain child blocks.' };
    }
    const resultingDepth = target.depth + 1 + nodeDepth(hit.node);
    if (resultingDepth > MAX_BLOCK_DEPTH) {
      return { ok: false, error: `Nesting is limited to ${MAX_BLOCK_DEPTH} levels.` };
    }
  }
  // Remove from old position.
  const removedNode = hit.siblings.splice(hit.index, 1)[0];
  // Adjust insertion index when moving within the same list.
  let insertAt = index;
  if (insertAt !== null) {
    if (hit.siblings === tree && parentId === null && hit.index < insertAt) insertAt -= 1;
    else if (hit.parent && hit.parent.id === parentId && hit.index < insertAt) insertAt -= 1;
  }
  return insertIntoTree(tree, parentId, removedNode, insertAt);
}

/** Remove a node from a tree. Returns the removed node or null. */
export function removeFromTree(tree, blockId) {
  const hit = findBlock(tree, blockId);
  if (!hit) return null;
  return hit.siblings.splice(hit.index, 1)[0];
}

/** Replace a node's props (normalized). */
export function updateNodeProps(tree, blockId, patch) {
  const hit = findBlock(tree, blockId);
  if (!hit) return { ok: false, error: 'Block no longer exists.' };
  const merged = { ...hit.node.props, ...(patch || {}) };
  hit.node.props = normalizeBlockProps(hit.node.type, merged);
  return { ok: true, node: hit.node };
}

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

/**
 * Parse an internal path like "/about/" or "" into normalized segments.
 * Returns null when the path is not a safe internal path.
 */
export function parseInternalPath(href) {
  if (typeof href !== 'string') return null;
  if (!href.startsWith('/') || href.startsWith('//')) return null;
  let path = href;
  const qIndex = path.indexOf('?');
  const hIndex = path.indexOf('#');
  let cut = -1;
  if (qIndex >= 0) cut = qIndex;
  if (hIndex >= 0 && (cut === -1 || hIndex < cut)) cut = hIndex;
  if (cut >= 0) path = path.slice(0, cut);
  const segments = path.split('/').filter((s) => s.length > 0);
  for (const seg of segments) {
    if (!isValidSlug(seg)) return null;
  }
  return segments;
}

/**
 * Compute the static route for every static page.
 * @returns {Map<string, {pageId:string, segments:string[], path:string, href:string, file:string, error:string|null}>}
 */
export function resolveStaticRoutes(site) {
  const pages = Array.isArray(site.pages) ? site.pages.filter((p) => p.kind === 'static') : [];
  const byId = new Map(pages.map((p) => [p.id, p]));
  const routes = new Map();

  for (const page of pages) {
    const segments = [];
    const seen = new Set([page.id]);
    let error = null;
    if (page.id === site.homePageId) {
      // Home is always the root.
    } else {
      if (typeof page.slug !== 'string' || !isValidSlug(page.slug)) {
        error = 'Page slug is not a valid lowercase ASCII path segment.';
      }
      segments.unshift(typeof page.slug === 'string' ? page.slug : '');
      let cursor = page.parentPageId;
      while (cursor !== null && cursor !== undefined && cursor !== site.homePageId) {
        if (seen.has(cursor)) {
          error = error || 'Page parent chain contains a cycle.';
          break;
        }
        seen.add(cursor);
        const parent = byId.get(cursor);
        if (!parent) {
          error = error || 'Page parent does not exist.';
          break;
        }
        if (typeof parent.slug !== 'string' || !isValidSlug(parent.slug)) {
          error = error || 'An ancestor page has an invalid slug.';
        }
        segments.unshift(parent.slug);
        cursor = parent.parentPageId;
      }
      if (cursor !== site.homePageId && !error) {
        error = 'Page is not connected to the home page.';
      }
    }
    const cleanSegments = segments.every((s) => typeof s === 'string' && isValidSlug(s)) ? segments : [];
    const path = cleanSegments.length === 0 ? '/' : `/${cleanSegments.join('/')}/`;
    const file = cleanSegments.length === 0 ? 'index.html' : `${cleanSegments.join('/')}/index.html`;
    routes.set(page.id, {
      pageId: page.id,
      segments: cleanSegments,
      path,
      file,
      error,
    });
  }
  return routes;
}

/**
 * Compute detail routes for collection template pages (published entries).
 */
export function resolveCollectionRoutes(site, opts = {}) {
  const includeDrafts = opts.includeDrafts === true;
  const routes = [];
  const pages = Array.isArray(site.pages) ? site.pages : [];
  const collections = Array.isArray(site.collections) ? site.collections : [];
  const collById = new Map(collections.map((c) => [c.id, c]));
  const templates = pages.filter((p) => p.kind === 'collectionTemplate');

  for (const template of templates) {
    const coll = collById.get(template.collectionId);
    if (!coll) continue;
    if (typeof coll.slug !== 'string' || !isValidSlug(coll.slug)) continue;
    const seen = new Set();
    for (const entry of coll.entries || []) {
      if (!includeDrafts && entry.published === false) continue;
      if (typeof entry.slug !== 'string' || !isValidSlug(entry.slug)) continue;
      if (seen.has(entry.slug)) continue;
      seen.add(entry.slug);
      routes.push({
        templatePageId: template.id,
        collectionId: coll.id,
        entryId: entry.id,
        entrySlug: entry.slug,
        segments: [coll.slug, entry.slug],
        path: `/${coll.slug}/${entry.slug}/`,
        file: `${coll.slug}/${entry.slug}/index.html`,
        error: null,
      });
    }
  }
  return routes;
}

/** Find the template page for a collection (first declared), or null. */
export function findTemplateForCollection(site, collectionId) {
  return (site.pages || []).find((p) => p.kind === 'collectionTemplate' && p.collectionId === collectionId) || null;
}

/** Resolve the visitor-facing URL for a CMS entry. */
export function entryRoutePath(site, collection, entry) {
  return `/${collection.slug}/${entry.slug}/`;
}

/* ------------------------------------------------------------------ */
/* Search                                                              */
/* ------------------------------------------------------------------ */

/**
 * Search across site content: pages, blocks, components, collections,
 * entries and assets. Returns categorized matches with navigation targets.
 */
export function searchSite(site, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  const results = [];
  const push = (kind, id, label, context, extra = {}) => {
    results.push({ kind, id, label, context, ...extra });
  };
  const textOfBlock = (node) => {
    const p = node.props || {};
    const bits = [p.text, p.label, p.brand, p.alt, p.caption, p.cite, p.heading, p.href];
    if (Array.isArray(p.nodes)) for (const n of p.nodes) bits.push(n.text);
    if (Array.isArray(p.links)) for (const l of p.links) bits.push(l.label, l.href);
    return bits.filter(Boolean).join(' ');
  };

  for (const page of site.pages || []) {
    if ((page.title || '').toLowerCase().includes(q)) {
      push('page', page.id, page.title, page.kind === 'collectionTemplate' ? 'Collection template' : `Page · /${page.slug || ''}`, { pageId: page.id });
    }
    if ((page.seo?.description || '').toLowerCase().includes(q) || (page.seo?.title || '').toLowerCase().includes(q)) {
      push('page-seo', page.id, page.title, 'Page metadata', { pageId: page.id });
    }
    const walk = (nodes) => {
      for (const node of nodes || []) {
        const t = textOfBlock(node);
        if (t.toLowerCase().includes(q)) {
          const label = (node.props?.text || node.props?.label || node.props?.brand || BLOCK_CATALOG[node.type]?.label || node.type).slice(0, 80);
          push('block', node.id, label, `${BLOCK_CATALOG[node.type]?.label || node.type} in ${page.title}`, { pageId: page.id, blockId: node.id });
        }
        if (Array.isArray(node.children)) walk(node.children);
      }
    };
    walk(page.tree);
  }
  for (const comp of site.components || []) {
    if ((comp.name || '').toLowerCase().includes(q) || JSON.stringify(comp.props || []).toLowerCase().includes(q)) {
      push('component', comp.id, comp.name, 'Reusable component', { componentId: comp.id });
    }
    const walk = (nodes) => {
      for (const node of nodes || []) {
        if (textOfBlock(node).toLowerCase().includes(q)) {
          push('component', comp.id, `${comp.name} · ${BLOCK_CATALOG[node.type]?.label || node.type}`, textOfBlock(node).slice(0, 80), { componentId: comp.id });
        }
        if (Array.isArray(node.children)) walk(node.children);
      }
    };
    walk(comp.tree);
  }
  for (const coll of site.collections || []) {
    if ((coll.name || '').toLowerCase().includes(q) || (coll.slug || '').toLowerCase().includes(q)) {
      push('collection', coll.id, coll.name, `Collection · /${coll.slug}/`, { collectionId: coll.id });
    }
    for (const field of coll.fields || []) {
      if ((field.label || '').toLowerCase().includes(q) || (field.id || '').toLowerCase().includes(q)) {
        push('field', field.id, `${field.label} (${field.type})`, `Field in ${coll.name}`, { collectionId: coll.id });
      }
    }
    for (const entry of coll.entries || []) {
      const hay = `${entry.slug} ${JSON.stringify(entry.values || {})}`.toLowerCase();
      if (hay.includes(q)) {
        const label = entry.values?.title || entry.values?.name || entry.slug || entry.id;
        push('entry', entry.id, String(label), `Entry in ${coll.name}${entry.published === false ? ' · draft' : ''}`, { collectionId: coll.id, entryId: entry.id });
      }
    }
  }
  for (const asset of site.assets || []) {
    if ((asset.filename || '').toLowerCase().includes(q) || (asset.alt || '').toLowerCase().includes(q) || (asset.attribution || '').toLowerCase().includes(q)) {
      push('asset', asset.id, asset.filename, `Asset · ${asset.mime}`, { assetId: asset.id });
    }
  }
  return results.slice(0, 60).sort((a, b) => asciiCompare(a.kind, b.kind) || asciiCompare(a.label, b.label));
}
