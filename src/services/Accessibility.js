/**
 * SITE-FORGE — Accessibility.
 *
 * Automated accessibility checks run against the site model and the page
 * structure the compiler will emit. Findings are guidance — never a
 * certification. The same function powers:
 *   - AccessibilityInspector.vue (in-app)
 *   - SiteIntegrityDoctor.vue (as warning/error findings)
 *   - accessibility-report.json inside every static export
 */
import { resolveBlockStyles, BREAKPOINT_CASCADE } from './SiteSchema.js';
import {
  escapeHtml,
  validateEntry,
  RICH_NODE_TYPES,
  formatDate,
} from './CmsRenderer.js';
import { asciiCompare } from './SiteIntegrityMirror.js';

export const ACCESSIBILITY_DISCLAIMER =
  'Automated accessibility checks are guidance, not a certification or substitute for manual testing.';

export const SEVERITY_ORDER = Object.freeze({ ERROR: 0, WARNING: 1, INFO: 2 });

/* ------------------------------------------------------------------ */
/* Color + contrast (WCAG 2.x relative luminance)                      */
/* ------------------------------------------------------------------ */

export function normalizeHexColor(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  let m = /^#([0-9a-f]{3})$/.exec(v);
  if (m) {
    const [r, g, b] = m[1].split('');
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  m = /^#([0-9a-f]{6})$/.exec(v);
  if (m) return v;
  return null;
}

export function hexToRgb(hex) {
  const norm = normalizeHexColor(hex);
  if (!norm) return null;
  return {
    r: parseInt(norm.slice(1, 3), 16),
    g: parseInt(norm.slice(3, 5), 16),
    b: parseInt(norm.slice(5, 7), 16),
  };
}

function channelLuminance(c255) {
  const s = c255 / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return null;
  return 0.2126 * channelLuminance(rgb.r) + 0.7152 * channelLuminance(rgb.g) + 0.0722 * channelLuminance(rgb.b);
}

/** WCAG contrast ratio, rounded to two decimals. Returns null for invalid colors. */
export function contrastRatio(foregroundHex, backgroundHex) {
  const l1 = relativeLuminance(foregroundHex);
  const l2 = relativeLuminance(backgroundHex);
  if (l1 === null || l2 === null) return null;
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  const ratio = (lighter + 0.05) / (darker + 0.05);
  return Math.round(ratio * 100) / 100;
}

/** Resolve a color token name to a validated hex color. */
export function resolveTokenColor(site, tokenName, fallback) {
  const colors = site?.tokens?.colors || {};
  if (tokenName && tokenName !== 'none' && typeof colors[tokenName] === 'string') {
    const hex = normalizeHexColor(colors[tokenName]);
    if (hex) return hex;
  }
  if (typeof fallback === 'string') {
    const hex = normalizeHexColor(fallback);
    if (hex) return hex;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Style context resolution                                            */
/* ------------------------------------------------------------------ */

/** Find the nearest ancestor with a background token while walking a tree. */
function resolveInheritedBackground(site, ancestors, breakpoint) {
  for (let i = ancestors.length - 1; i >= 0; i -= 1) {
    const { values } = resolveBlockStyles(ancestors[i], breakpoint);
    if (values.backgroundToken && values.backgroundToken !== 'none') {
      return values.backgroundToken;
    }
  }
  return 'paper';
}

function resolveInheritedTextToken(ancestors, breakpoint) {
  for (let i = ancestors.length - 1; i >= 0; i -= 1) {
    const { values } = resolveBlockStyles(ancestors[i], breakpoint);
    if (values.textToken && values.textToken !== 'none') return values.textToken;
  }
  return 'ink';
}

/** Compute the effective foreground/background for contrast on a text-bearing block. */
export function computeBlockContrast(site, node, ancestors, breakpoint = 'desktop') {
  const { values } = resolveBlockStyles(node, breakpoint);
  const bgToken = values.backgroundToken && values.backgroundToken !== 'none'
    ? values.backgroundToken
    : resolveInheritedBackground(site, ancestors, breakpoint);
  let fgToken = values.textToken && values.textToken !== 'none' ? values.textToken : null;
  let bgOverride = null;
  if (node.type === 'button' && node.props?.variant !== 'secondary') {
    fgToken = 'paper';
    bgOverride = 'accent';
  }
  if (node.type === 'button' && node.props?.variant === 'secondary') {
    fgToken = fgToken || 'accent';
    bgOverride = bgToken;
  }
  if (!fgToken) {
    if (node.type === 'navigation' || node.type === 'footer' || node.type === 'quote') {
      fgToken = values.textToken && values.textToken !== 'none' ? values.textToken : (node.type === 'quote' ? 'accent' : resolveInheritedTextToken(ancestors, breakpoint));
    } else {
      fgToken = resolveInheritedTextToken(ancestors, breakpoint);
    }
  }
  const bg = resolveTokenColor(site, bgOverride || bgToken, site?.tokens?.colors?.paper || '#ffffff');
  const fg = resolveTokenColor(site, fgToken, site?.tokens?.colors?.ink || '#000000');
  if (!bg || !fg) return null;
  const ratio = contrastRatio(fg, bg);
  const fontSizeMilli = values.fontSizeMilli || 0;
  const fontWeight = values.fontWeight || 400;
  const isLargeText = fontSizeMilli >= 24000 || (fontWeight >= 700 && fontSizeMilli >= 18500) || ['heading', 'button'].includes(node.type);
  const threshold = isLargeText ? 3 : 4.5;
  return { fg, bg, ratio, threshold, isLargeText, fgToken, bgToken: bgOverride || bgToken };
}

/* ------------------------------------------------------------------ */
/* Entry context for template pages                                    */
/* ------------------------------------------------------------------ */

function resolveTemplateBindingText(site, node, entry, collection) {
  const props = node.props || {};
  if (!entry) return typeof props.text === 'string' ? props.text : '';
  const fields = new Map((collection?.fields || []).map((f) => [f.id, f]));
  const resolveStr = (value) => {
    if (typeof value !== 'string') return '';
    return value.replace(/\{\{\s*([a-zA-Z0-9_-]+)\s*\}\}/g, (_, id) => {
      const field = fields.get(id);
      if (!field) return '';
      const raw = (entry.values || {})[id];
      if (raw === null || raw === undefined) return '';
      if (field.type === 'richText') {
        return Array.isArray(raw) ? raw.map((n) => n?.text || '').join(' ') : String(raw);
      }
      if (field.type === 'date') return formatDate(raw);
      return String(raw);
    }).trim();
  };
  if (typeof props.text === 'string') return resolveStr(props.text);
  if (typeof props.heading === 'string') return resolveStr(props.heading);
  return '';
}

/* ------------------------------------------------------------------ */
/* Main audit                                                          */
/* ------------------------------------------------------------------ */

/**
 * Run every automated accessibility check across the site.
 * @returns {{findings: Array, summary: {error:number, warning:number, info:number}, disclaimer: string}}
 */
export function runAccessibilityAudit(site) {
  const findings = [];
  let counter = 0;
  const add = (severity, code, message, target = {}) => {
    counter += 1;
    findings.push({
      id: `a11y_${counter}`,
      code,
      severity,
      message,
      pageId: target.pageId || null,
      blockId: target.blockId || null,
      collectionId: target.collectionId || null,
      entryId: target.entryId || null,
      fieldId: target.fieldId || null,
      hint: target.hint || '',
    });
  };

  const pages = Array.isArray(site?.pages) ? site.pages : [];
  const components = Array.isArray(site?.components) ? site.components : [];
  const collections = Array.isArray(site?.collections) ? site.collections : [];
  const assets = Array.isArray(site?.assets) ? site.assets : [];
  const assetIds = new Set(assets.map((a) => a.id));
  const collById = new Map(collections.map((c) => [c.id, c]));

  // ---------------------------------------------------- document language
  if (typeof site?.locale !== 'string' || site.locale.trim().length === 0) {
    add('ERROR', 'DOC_LANG_MISSING', 'The site has no document language set. Exported pages cannot declare a valid lang attribute.');
  }

  // ---------------------------------------------------- metadata checks
  const titleSeen = new Map();
  for (const page of pages) {
    if (page.kind === 'collectionTemplate') continue; // titles/descriptions come from each entry
    const seoTitle = (page.seo?.title || '').trim();
    const effectiveTitle = seoTitle || `${page.title || 'Untitled'} — ${site?.title || 'Site'}`;
    if (!seoTitle) {
      add('WARNING', 'PAGE_TITLE_MISSING', `Page "${page.title || page.id}" has no explicit SEO title; the exported title falls back to "${effectiveTitle}".`, { pageId: page.id });
    }
    const key = effectiveTitle.toLowerCase();
    if (!titleSeen.has(key)) titleSeen.set(key, []);
    titleSeen.get(key).push(page);
    if (!(page.seo?.description || '').trim()) {
      add('WARNING', 'PAGE_DESCRIPTION_MISSING', `Page "${page.title || page.id}" has no meta description.`, { pageId: page.id });
    }
  }
  for (const group of titleSeen.values()) {
    if (group.length > 1) {
      for (const page of group) {
        add('WARNING', 'PAGE_TITLE_DUPLICATE', `Pages share the same document title "${page.seo?.title || page.title}": ${group.map((p) => p.title || p.id).join(', ')}.`, { pageId: page.id });
      }
    }
  }

  // ---------------------------------------------------- per-page scans
  for (const page of pages) {
    const isTemplate = page.kind === 'collectionTemplate';
    const collection = isTemplate ? collById.get(page.collectionId) : null;
    const templateEntries = isTemplate && collection
      ? (collection.entries || []).filter((e) => e.published !== false)
      : [];

    // Headings: gather per-page (for templates, check each entry variant separately)
    const scanHeadings = (tree, entry) => {
      const headings = [];
      const walk = (nodes) => {
        for (const node of nodes || []) {
          if (node.type === 'heading') {
            const textVal = resolveTemplateBindingText(site, node, entry, collection);
            headings.push({ level: Number(node.props?.level) || 2, blockId: node.id, text: textVal });
          }
          if (Array.isArray(node.children)) walk(node.children);
        }
      };
      walk(tree);
      return headings;
    };
    const evaluateHeadings = (headings, ctxLabel) => {
      const h1 = headings.filter((h) => h.level === 1);
      if (h1.length === 0) {
        add('WARNING', 'H1_MISSING', `${ctxLabel} has no top-level heading (h1).`, { pageId: page.id });
      } else if (h1.length > 1) {
        for (const extra of h1.slice(1)) {
          add('ERROR', 'H1_MULTIPLE', `${ctxLabel} has ${h1.length} top-level headings; keyboard and screen-reader users get a scattered outline.`, { pageId: page.id, blockId: extra.blockId });
        }
      }
      let prevLevel = null;
      for (const h of headings) {
        if (prevLevel !== null && h.level > prevLevel + 1) {
          add('WARNING', 'HEADING_SKIP', `${ctxLabel} skips from heading level ${prevLevel} to ${h.level}.`, { pageId: page.id, blockId: h.blockId });
        }
        prevLevel = h.level;
      }
    };
    if (!isTemplate) {
      evaluateHeadings(scanHeadings(page.tree, null), `Page "${page.title || page.id}"`);
    } else if (templateEntries.length > 0) {
      for (const entry of templateEntries) {
        evaluateHeadings(scanHeadings(page.tree, entry), `Detail page for "${entry.values?.title || entry.slug}"`);
      }
    } else {
      evaluateHeadings(scanHeadings(page.tree, null), `Template "${page.title || page.id}"`);
    }

    // Blocks: alt text, link labels/destinations, contrast, empty detail titles
    const walkBlocks = (nodes, ancestors, entry) => {
      for (const node of nodes || []) {
        const props = node.props || {};
        const ctxSuffix = entry ? ` (entry "${entry.slug}")` : '';
        if (node.type === 'image') {
          const bound = entry && props.assetBindingField;
          const assetId = bound
            ? (collection?.fields || []).find((f) => f.id === props.assetBindingField)?.type === 'image'
              ? (entry.values || {})[props.assetBindingField]
              : ''
            : props.assetId;
          if (typeof assetId === 'string' && assetId && !assetIds.has(assetId)) {
            add('ERROR', 'IMG_ASSET_MISSING', `Image block ${node.id}${ctxSuffix} references an asset that does not exist.`, { pageId: page.id, blockId: node.id });
          } else if (assetId) {
            const alt = typeof props.alt === 'string' ? props.alt.trim() : '';
            if (!alt) {
              add('ERROR', 'IMG_ALT_MISSING', `Image block ${node.id}${ctxSuffix} has no alternative text.`, { pageId: page.id, blockId: node.id, hint: 'Select the image block and describe it in the Alt text field.' });
            }
          } else {
            add('WARNING', 'IMG_SOURCE_MISSING', `Image block ${node.id}${ctxSuffix} has no image asset selected.`, { pageId: page.id, blockId: node.id });
          }
        }
        if (node.type === 'button' || node.type === 'link') {
          const label = typeof props.label === 'string' ? props.label.trim() : '';
          if (!label) add('ERROR', 'LINK_LABEL_EMPTY', `${node.type === 'button' ? 'Button' : 'Link'} block ${node.id}${ctxSuffix} has an empty label.`, { pageId: page.id, blockId: node.id });
          const href = typeof props.href === 'string' ? props.href.trim() : '';
          if (!href) add('ERROR', 'LINK_DEST_MISSING', `Block ${node.id}${ctxSuffix} has no destination URL.`, { pageId: page.id, blockId: node.id, hint: 'Set a destination such as /about, https://…, or mailto:…' });
          else if (href === '#') add('WARNING', 'LINK_DEST_PLACEHOLDER', `Block ${node.id}${ctxSuffix} still points at the placeholder destination "#".`, { pageId: page.id, blockId: node.id });
        }
        if (node.type === 'navigation' || node.type === 'footer') {
          for (const [i, link] of (props.links || []).entries()) {
            if (!String(link?.label || '').trim()) {
              add('ERROR', 'LINK_LABEL_EMPTY', `${node.type === 'navigation' ? 'Navigation' : 'Footer'} link #${i + 1} in block ${node.id} has an empty label.`, { pageId: page.id, blockId: node.id });
            }
            if (!String(link?.href || '').trim()) {
              add('ERROR', 'LINK_DEST_MISSING', `${node.type === 'navigation' ? 'Navigation' : 'Footer'} link "${link?.label || i + 1}" in block ${node.id} has no destination URL.`, { pageId: page.id, blockId: node.id });
            }
          }
        }

        // Template title check: a heading bound to fields that resolve empty for an entry
        if (isTemplate && entry && node.type === 'heading') {
          const rawText = typeof props.text === 'string' ? props.text : '';
          if (rawText.includes('{{')) {
            const resolved = resolveTemplateBindingText(site, node, entry, collection);
            if (!resolved) {
              add('ERROR', 'DETAIL_TITLE_EMPTY', `Detail heading ${node.id} resolves to an empty title for entry "${entry.slug}".`, { pageId: page.id, blockId: node.id, entryId: entry.id });
            }
          }
        }

        // Contrast on text-bearing blocks (desktop cascade is the authoring baseline)
        const TEXTY = new Set(['heading', 'paragraph', 'richText', 'quote', 'button', 'link', 'navigation', 'footer', 'collectionList']);
        if (TEXTY.has(node.type)) {
          const contrast = computeBlockContrast(site, node, ancestors, 'desktop');
          if (contrast && contrast.ratio !== null && contrast.ratio < contrast.threshold) {
            add('ERROR', 'CONTRAST_LOW', `Block ${node.id} (${node.type})${ctxSuffix} contrast is ${contrast.ratio}:1 (${contrast.fg} on ${contrast.bg}); WCAG AA needs ${contrast.threshold}:1 for this text size.`, { pageId: page.id, blockId: node.id, hint: 'Adjust the text token, background token, or font size in Styles.' });
          }
        }

        if (Array.isArray(node.children)) walkBlocks(node.children, ancestors.concat([node]), entry);
      }
    };
    if (!isTemplate) {
      walkBlocks(page.tree, [], null);
    } else if (templateEntries.length > 0) {
      for (const entry of templateEntries) walkBlocks(page.tree, [], entry);
    }
  }

  // ---------------------------------------------------- components
  for (const comp of components) {
    const walk = (nodes) => {
      for (const node of nodes || []) {
        if (node.type === 'image' && typeof node.props?.alt === 'string' && !node.props.alt.trim()) {
          add('WARNING', 'COMPONENT_IMG_ALT', `Component "${comp.name}" contains an image block without alt text.`, { blockId: node.id, hint: `Edit component ${comp.name}.` });
        }
        if (Array.isArray(node.children)) walk(node.children);
      }
    };
    walk(comp.tree);
  }

  // ---------------------------------------------------- CMS entries
  for (const coll of collections) {
    for (const entry of coll.entries || []) {
      const errors = validateEntry(coll, entry);
      for (const err of errors) {
        if (err.fieldId) {
          add('ERROR', 'CMS_FIELD_INVALID', `Entry "${entry.slug || entry.id}" in ${coll.name}: ${err.message}`, { collectionId: coll.id, entryId: entry.id, fieldId: err.fieldId });
        }
      }
    }
    // Collection template coverage note
    const template = pages.find((p) => p.kind === 'collectionTemplate' && p.collectionId === coll.id);
    if (!template) {
      add('INFO', 'CMS_NO_TEMPLATE', `Collection "${coll.name}" has no detail template; entries are listed but have no detail pages.`, { collectionId: coll.id });
    }
  }

  // ---------------------------------------------------- generated focus styles
  add('INFO', 'FOCUS_STYLES_EMITTED', 'Generated components include visible :focus-visible outlines on links, buttons, and navigation controls.', {});

  findings.sort((a, b) => {
    return (
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      asciiCompare(a.code, b.code) ||
      asciiCompare(a.pageId || '', b.pageId || '') ||
      asciiCompare(a.blockId || '', b.blockId || '') ||
      asciiCompare(a.message, b.message)
    );
  });

  const summary = { error: 0, warning: 0, info: 0 };
  for (const f of findings) {
    if (f.severity === 'ERROR') summary.error += 1;
    else if (f.severity === 'WARNING') summary.warning += 1;
    else summary.info += 1;
  }

  return {
    findings,
    summary,
    disclaimer: ACCESSIBILITY_DISCLAIMER,
    generatedAt: null,
  };
}

/** Small helper for the Inspector: format a finding target as a readable location. */
export function describeFindingTarget(site, finding) {
  const page = (site?.pages || []).find((p) => p.id === finding.pageId);
  const bits = [];
  if (page) bits.push(page.title || page.id);
  if (finding.blockId) bits.push(`block ${finding.blockId}`);
  if (finding.collectionId) bits.push(`collection ${finding.collectionId}`);
  if (finding.entryId) bits.push(`entry ${finding.entryId}`);
  if (finding.fieldId) bits.push(`field ${finding.fieldId}`);
  return bits.join(' › ') || 'Site';
}

// Re-exported so the preview helpers can share the same escape function.
export { escapeHtml };
export const PAGE_HEADING_LEVELS = Object.freeze([1, 2, 3, 4, 5, 6]);
export const RICH_TEXT_NODE_TYPES = RICH_NODE_TYPES;
export const BREAKPOINT_ORDER = BREAKPOINT_CASCADE;
