/**
 * SITE-FORGE — SiteCompiler.
 *
 * Compiles validated project data into a real static website:
 *   - semantic HTML with every text/attribute escaped
 *   - responsive CSS generated only from validated style values + design tokens
 *   - CMS collection listing pages and detail pages (one per published entry)
 *   - relative links and local image assets that work from any static host
 *   - robots.txt, sitemap.xml (only with a valid public base URL),
 *     site-manifest.json and accessibility-report.json
 *
 * No user-supplied HTML, JavaScript or CSS is ever executed or concatenated.
 * Every emitted script is compiler-owned.
 */
import {
  STYLE_SCHEMA,
  resolveBlockStyles,
  resolveStaticRoutes,
  normalizeBlockProps,
  findTemplateForCollection,
  parseInternalPath,
  BLOCK_CATALOG,
} from './SiteSchema.js';
import {
  escapeHtml,
  renderRichTextNodes,
  richTextToPlain,
  formatDate,
  publishedEntries,
} from './CmsRenderer.js';
import { normalizeHexColor, runAccessibilityAudit, ACCESSIBILITY_DISCLAIMER } from './Accessibility.js';
import { normalizeProject, sha256Hex, utf8Encode, APP_VERSION } from './CanonicalSitePack.js';
import { isValidSlug, isSafeUrl, asciiCompare } from './SiteIntegrityMirror.js';

export const EXPORT_VERSION = 1;

/* ------------------------------------------------------------------ */
/* Compiler-owned runtime (served with every exported site)            */
/* ------------------------------------------------------------------ */

/**
 * Tiny, dependency-free enhancement script for the exported site.
 * Progressive enhancement only: navigation is fully usable without it
 * (the menu is visible by default; this script adds the collapsible toggle).
 */
export const SITE_RUNTIME_JS = `(function () {
  'use strict';
  var doc = document;
  doc.documentElement.setAttribute('data-sf-js', '1');
  function setExpanded(btn, expanded) {
    btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    var id = btn.getAttribute('aria-controls');
    var menu = id ? doc.getElementById(id) : null;
    if (menu) {
      if (expanded) menu.classList.add('sf-open'); else menu.classList.remove('sf-open');
    }
  }
  function closeAll(exceptBtn) {
    var toggles = doc.querySelectorAll('.sf-nav-toggle[aria-expanded="true"]');
    for (var i = 0; i < toggles.length; i++) {
      if (toggles[i] !== exceptBtn) setExpanded(toggles[i], false);
    }
  }
  doc.addEventListener('click', function (event) {
    var target = event.target;
    var btn = target && target.closest ? target.closest('.sf-nav-toggle') : null;
    if (btn) {
      event.preventDefault();
      var expanded = btn.getAttribute('aria-expanded') === 'true';
      closeAll(btn);
      setExpanded(btn, !expanded);
      return;
    }
    if (!(target && target.closest && target.closest('.sf-nav'))) closeAll(null);
  });
  doc.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' || event.key === 'Esc') {
      var open = doc.querySelector('.sf-nav-toggle[aria-expanded="true"]');
      if (open) {
        setExpanded(open, false);
        if (open.focus) open.focus();
      }
      closeAll(null);
    }
  });
})();
`;

/**
 * Compiler-owned preview bridge. Only included in the isolated in-app preview
 * document — never in exported sites. Posts selection and navigation intents
 * to the host application via postMessage; it never eval()s anything.
 */
export const PREVIEW_BRIDGE_JS = `(function () {
  'use strict';
  var doc = document;
  doc.documentElement.setAttribute('data-sf-js', '1');
  function post(message) {
    try { window.parent.postMessage(message, '*'); } catch (err) { /* isolated frame */ }
  }
  function setExpanded(btn, expanded) {
    btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    var id = btn.getAttribute('aria-controls');
    var menu = id ? doc.getElementById(id) : null;
    if (menu) {
      if (expanded) menu.classList.add('sf-open'); else menu.classList.remove('sf-open');
    }
  }
  doc.addEventListener('click', function (event) {
    var target = event.target;
    if (!target || !target.closest) return;
    var toggle = target.closest('.sf-nav-toggle');
    if (toggle) {
      event.preventDefault();
      setExpanded(toggle, toggle.getAttribute('aria-expanded') !== 'true');
      return;
    }
    var link = target.closest('a[href]');
    if (link) {
      event.preventDefault();
      post({
        source: 'siteforge-preview',
        type: 'navigate',
        href: link.getAttribute('href') || '',
        route: link.getAttribute('data-sf-route') || '',
        blockId: link.getAttribute('data-sf-id') || ''
      });
      return;
    }
    var node = target.closest('[data-sf-id]');
    post({ source: 'siteforge-preview', type: 'select', blockId: node ? node.getAttribute('data-sf-id') : '' });
  });
  doc.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') {
      var open = doc.querySelector('.sf-nav-toggle[aria-expanded="true"]');
      if (open) setExpanded(open, false);
    }
  });
  post({ source: 'siteforge-preview', type: 'ready' });
})();
`;

/* ------------------------------------------------------------------ */
/* CSS helpers                                                         */
/* ------------------------------------------------------------------ */

const FONT_STACK_RE = /^[A-Za-z0-9 ,"'-]{1,120}$/;

/** Sanitize a font-family token value. Returns null when unsafe. */
export function sanitizeFontFamily(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || !FONT_STACK_RE.test(trimmed)) return null;
  if (!/[A-Za-z]/.test(trimmed)) return null;
  return trimmed;
}

/** Convert a permille integer (1000 = 100%) into a CSS percentage without floats. */
export function permilleToPercent(permille) {
  const whole = Math.floor(permille / 10);
  const frac = permille % 10;
  return frac === 0 ? `${whole}%` : `${whole}.${frac}%`;
}

/** Convert a milli integer (18000 = 18) into a CSS number string without floats. */
export function milliToCss(value) {
  const whole = Math.floor(value / 1000);
  const frac = value % 1000;
  if (frac === 0) return String(whole);
  const fracStr = String(frac).padStart(3, '0').replace(/0+$/, '');
  return `${whole}.${fracStr}`;
}

function tokenColor(site, name) {
  if (!name || name === 'none') return null;
  const colors = site?.tokens?.colors || {};
  return normalizeHexColor(colors[name]);
}

/** Emit declaration lines for an explicit style patch (values must be validated). */
export function declarationsForStyle(site, values) {
  const lines = [];
  const v = values || {};
  if (v.display) lines.push(`display:${v.display}`);
  if (Number.isInteger(v.gridColumns)) lines.push(`grid-template-columns:repeat(${v.gridColumns},minmax(0,1fr))`);
  if (v.flexDirection) lines.push(`flex-direction:${v.flexDirection}`);
  if (v.alignItems) lines.push(`align-items:${v.alignItems}`);
  if (v.justifyContent) lines.push(`justify-content:${v.justifyContent}`);
  if (Number.isInteger(v.gapPx)) lines.push(`gap:${v.gapPx}px`);
  if (Number.isInteger(v.widthPercent)) lines.push(`width:${permilleToPercent(v.widthPercent)}`);
  if (Number.isInteger(v.maxWidthPx)) lines.push(`max-width:${v.maxWidthPx}px`);
  if (Number.isInteger(v.paddingPx)) lines.push(`padding:${v.paddingPx}px`);
  if (Number.isInteger(v.marginBlockPx)) lines.push(`margin-block:${v.marginBlockPx}px`);
  if (v.textAlign) lines.push(`text-align:${v.textAlign}`);
  if (Number.isInteger(v.fontSizeMilli)) lines.push(`font-size:${milliToCss(v.fontSizeMilli)}px`);
  if (Number.isInteger(v.lineHeightMilli)) lines.push(`line-height:${milliToCss(v.lineHeightMilli)}`);
  if (v.fontWeight) lines.push(`font-weight:${v.fontWeight}`);
  const bg = tokenColor(site, v.backgroundToken);
  if (bg) lines.push(`background-color:${bg}`);
  const fg = tokenColor(site, v.textToken);
  if (fg) lines.push(`color:${fg}`);
  if (Number.isInteger(v.borderRadiusPx)) lines.push(`border-radius:${v.borderRadiusPx}px`);
  if (v.borderToken === 'none') lines.push('border:none');
  else if (v.borderToken) {
    const border = tokenColor(site, v.borderToken);
    if (border) lines.push(`border:1px solid ${border}`);
  }
  return lines;
}

function sanitizeTokenColors(site) {
  const colors = site.tokens.colors || {};
  const fallbacks = {
    ink: '#17202a',
    paper: '#fffdf8',
    accent: '#447a68',
    muted: '#5c6b78',
    surface: '#f1ece0',
    line: '#d8d0bd',
  };
  return Object.keys(fallbacks).map((name) => {
    const hex = normalizeHexColor(colors[name]) || fallbacks[name];
    return `--sf-color-${name}:${hex}`;
  });
}

/**
 * Base stylesheet: design tokens, resets, accessibility affordances and static
 * component styling. Block-specific rules are appended by the compiler.
 */
export function buildBaseCss(site) {
  const mqTablet = site.breakpoints.tabletMaxPx;
  const mqMobile = site.breakpoints.mobileMaxPx;
  const spacing = site.tokens.spacingPx || {};
  const bodyFont = sanitizeFontFamily(site.tokens.fonts?.body) || 'system-ui, sans-serif';
  const headingFont = sanitizeFontFamily(site.tokens.fonts?.heading) || bodyFont;
  const maxW = Number.isInteger(site.tokens.maxContentWidthPx) ? site.tokens.maxContentWidthPx : 1120;
  const spacingLines = [];
  const spacingFallbacks = { xs: 8, sm: 16, md: 24, lg: 40, xl: 64 };
  for (const key of ['xs', 'sm', 'md', 'lg', 'xl']) {
    const val = Number.isInteger(spacing[key]) ? spacing[key] : spacingFallbacks[key];
    spacingLines.push(`--sf-space-${key}:${val}px`);
  }
  return `/* SITE-FORGE generated stylesheet — design tokens + base components. */
:root{${sanitizeTokenColors(site).join(';')};${spacingLines.join(';')};--sf-font-body:${bodyFont};--sf-font-heading:${headingFont};--sf-max-width:${maxW}px}
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;font-family:var(--sf-font-body);color:var(--sf-color-ink);background:var(--sf-color-paper);line-height:1.6;font-size:16px}
img{max-width:100%;height:auto;display:block}
h1,h2,h3,h4,h5,h6{font-family:var(--sf-font-heading);line-height:1.2;margin:0}
h1{font-size:clamp(2rem,4vw,2.75rem)}
h2{font-size:clamp(1.5rem,3vw,2rem)}
h3{font-size:1.3rem}
p{margin:0}
ul{margin:0;padding-left:1.25rem}
a{color:var(--sf-color-accent)}
:focus-visible{outline:3px solid var(--sf-color-accent);outline-offset:2px}
.sf-skip{position:absolute;left:-9999px;top:0;padding:10px 16px;background:var(--sf-color-accent);color:var(--sf-color-paper);z-index:1000;border-radius:0 0 8px 0}
.sf-skip:focus{left:0}
.sf-shell{min-height:100vh;display:block}
.sf-main{display:block}
.sf-section{display:block;width:100%}
.sf-container{width:100%;max-width:var(--sf-max-width);margin-inline:auto}
.sf-stack{display:flex;flex-direction:column;gap:16px;align-items:stretch}
.sf-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:24px;align-items:start}
.sf-heading{margin:0}
.sf-divider{border:none;border-top:1px solid var(--sf-color-line);width:100%;margin:0}
.sf-spacer{display:block;height:32px}
.sf-blockquote{margin:0;padding:16px 20px;border-left:4px solid var(--sf-color-accent);background:var(--sf-color-surface);border-radius:8px}
.sf-blockquote p{font-size:1.125rem}
.sf-blockquote footer{margin-top:8px;color:var(--sf-color-muted);font-size:0.95rem}
.sf-figure{margin:0;display:flex;flex-direction:column;gap:8px}
.sf-figure figcaption{font-size:0.9rem;color:var(--sf-color-muted)}
.sf-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;padding:12px 22px;border-radius:10px;font-weight:600;text-decoration:none;border:1px solid transparent}
.sf-btn-primary{background:var(--sf-color-accent);color:var(--sf-color-paper)}
.sf-btn-secondary{background:transparent;color:var(--sf-color-accent);border-color:var(--sf-color-accent)}
.sf-btn-disabled{background:var(--sf-color-surface);color:var(--sf-color-muted);cursor:not-allowed}
.sf-link{font-weight:600}
.sf-link-empty{color:var(--sf-color-muted)}
.sf-rt-heading{margin:0;font-family:var(--sf-font-heading)}
.sf-richtext{display:flex;flex-direction:column;gap:12px}
.sf-header{display:block}
.sf-nav{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:14px 20px;flex-wrap:wrap}
.sf-brand{font-family:var(--sf-font-heading);font-weight:700;font-size:1.125rem;text-decoration:none;color:var(--sf-color-ink)}
.sf-menu{display:flex;gap:18px;list-style:none;margin:0;padding:0;flex-wrap:wrap;align-items:center}
.sf-menu a{text-decoration:none;color:var(--sf-color-ink);font-weight:500;padding:6px 2px;border-bottom:2px solid transparent}
.sf-menu a:hover{color:var(--sf-color-accent)}
.sf-menu a[aria-current="page"]{border-bottom-color:var(--sf-color-accent);color:var(--sf-color-accent)}
.sf-nav-toggle{display:none;align-items:center;gap:8px;padding:8px 14px;border:1px solid var(--sf-color-line);border-radius:8px;background:var(--sf-color-paper);color:var(--sf-color-ink);font:inherit;font-weight:600;cursor:pointer}
.sf-footer{display:flex;flex-wrap:wrap;gap:16px;justify-content:space-between;align-items:center;padding:22px 20px;border-top:1px solid var(--sf-color-line);color:var(--sf-color-muted);font-size:0.95rem}
.sf-footer ul{display:flex;gap:16px;list-style:none;margin:0;padding:0;flex-wrap:wrap}
.sf-footer a{color:var(--sf-color-muted)}
.sf-collection{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:16px}
.sf-card{display:flex;flex-direction:column;gap:8px;padding:18px;border:1px solid var(--sf-color-line);border-radius:12px;background:var(--sf-color-surface)}
.sf-card h3{font-size:1.2rem}
.sf-card-meta{font-size:0.875rem;color:var(--sf-color-muted)}
.sf-card a{color:var(--sf-color-ink);text-decoration:none}
.sf-card a:hover{color:var(--sf-color-accent);text-decoration:underline}
.sf-card-empty{padding:18px;border:1px dashed var(--sf-color-line);border-radius:12px;color:var(--sf-color-muted)}
.sf-missing{padding:12px 16px;border:1px dashed var(--sf-color-muted);border-radius:8px;color:var(--sf-color-muted);font-size:0.9rem}
@media (max-width:${mqMobile}px){
  .sf-grid{grid-template-columns:1fr}
  .sf-nav{flex-wrap:wrap}
  .sf-nav .sf-menu{width:100%;flex-direction:column;align-items:flex-start;gap:4px}
  [data-sf-js="1"] .sf-nav .sf-menu{display:none}
  [data-sf-js="1"] .sf-nav .sf-menu.sf-open{display:flex}
  [data-sf-js="1"] .sf-nav-toggle{display:inline-flex}
  .sf-nav .sf-menu a{display:block;padding:10px 4px;width:100%}
  .sf-footer{flex-direction:column;align-items:flex-start}
}
@media (prefers-reduced-motion:reduce){
  *,*::before,*::after{animation-duration:0.001ms !important;animation-iteration-count:1 !important;transition-duration:0.001ms !important;scroll-behavior:auto !important}
}
`;
}

/* ------------------------------------------------------------------ */
/* Route index                                                         */
/* ------------------------------------------------------------------ */

/**
 * Build the full export route table.
 * - static pages (first page wins on collisions; later colliding pages are skipped)
 * - generated collection listing pages (when no static page owns /<slug>/)
 * - collection detail pages (one per published entry when a template exists)
 */
export function buildRoutePlan(site, opts = {}) {
  const includeDrafts = opts.includeDrafts === true;
  const staticRoutes = resolveStaticRoutes(site);
  const pages = site.pages || [];

  const routes = [];
  const skipped = [];
  const warnings = [];
  const byFile = new Map();

  const ordered = pages
    .filter((p) => p.kind === 'static')
    .slice()
    .sort((a, b) => {
      if (a.id === site.homePageId) return -1;
      if (b.id === site.homePageId) return 1;
      return 0;
    });

  for (const page of ordered) {
    const route = staticRoutes.get(page.id);
    if (!route) continue;
    if (route.error) {
      skipped.push({ pageId: page.id, title: page.title, reason: route.error });
      warnings.push(`Page "${page.title || page.id}" was skipped: ${route.error}`);
      continue;
    }
    if (byFile.has(route.file)) {
      const owner = byFile.get(route.file);
      skipped.push({ pageId: page.id, title: page.title, reason: `Route ${route.path} is already owned by "${owner.title}".` });
      warnings.push(`Page "${page.title || page.id}" was skipped: duplicate route ${route.path}.`);
      continue;
    }
    const entry = {
      kind: 'static',
      pageId: page.id,
      title: page.title || 'Untitled',
      segments: route.segments,
      path: route.path,
      href: route.path,
      file: route.file,
      status: page.status === 'published' ? 'published' : 'draft',
    };
    byFile.set(route.file, entry);
    routes.push(entry);
  }

  const collections = site.collections || [];
  for (const coll of collections) {
    if (typeof coll.slug !== 'string' || !isValidSlug(coll.slug)) {
      warnings.push(`Collection "${coll.name || coll.id}" has an invalid slug and produced no routes.`);
      continue;
    }
    const listingFile = `${coll.slug}/index.html`;
    const listingPath = `/${coll.slug}/`;
    if (!byFile.has(listingFile)) {
      const entry = {
        kind: 'collectionList',
        collectionId: coll.id,
        title: coll.name || coll.slug,
        segments: [coll.slug],
        path: listingPath,
        href: listingPath,
        file: listingFile,
        status: 'generated',
      };
      byFile.set(listingFile, entry);
      routes.push(entry);
    }

    const template = findTemplateForCollection(site, coll.id);
    if (!template) continue;
    const entries = publishedEntries(coll, includeDrafts);
    for (const cmsEntry of entries) {
      if (typeof cmsEntry.slug !== 'string' || !isValidSlug(cmsEntry.slug)) {
        warnings.push(`Entry "${cmsEntry.id}" in "${coll.name}" has an invalid slug and no detail page.`);
        continue;
      }
      const file = `${coll.slug}/${cmsEntry.slug}/index.html`;
      if (byFile.has(file)) {
        warnings.push(`Detail route ${file} for entry "${cmsEntry.slug}" collides with an existing route and was skipped.`);
        continue;
      }
      const entry = {
        kind: 'collectionDetail',
        templatePageId: template.id,
        collectionId: coll.id,
        entryId: cmsEntry.id,
        entrySlug: cmsEntry.slug,
        title: String(cmsEntry.values?.title || cmsEntry.slug),
        segments: [coll.slug, cmsEntry.slug],
        path: `/${coll.slug}/${cmsEntry.slug}/`,
        href: `/${coll.slug}/${cmsEntry.slug}/`,
        file,
        status: cmsEntry.published === false ? 'draft' : 'published',
      };
      byFile.set(file, entry);
      routes.push(entry);
    }
  }

  routes.sort((a, b) => asciiCompare(a.file, b.file));
  return { routes, byFile, skipped, warnings };
}

/** Resolve an internal href to a route entry from the route plan. */
export function resolveInternalHref(plan, href) {
  const segments = parseInternalPath(href);
  if (!segments) return null;
  const targetFile = segments.length === 0 ? 'index.html' : `${segments.join('/')}/index.html`;
  return plan.byFile.get(targetFile) || null;
}

/** Relative path from one exported file to another (posix separators only). */
export function relativeFileHref(fromFile, toFile) {
  const fromDepth = fromFile.split('/').length - 1;
  const prefix = '../'.repeat(fromDepth);
  return prefix + toFile;
}

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

/**
 * Resolve {{token}} placeholders against a flat scope map (CMS fields for
 * collection templates, component props inside component instances).
 * Unknown tokens resolve to an empty string.
 */
export function resolveScopeTokens(value, scope) {
  if (typeof value !== 'string' || !scope) return typeof value === 'string' ? value : '';
  return value.replace(/\{\{\s*([a-zA-Z0-9_-]+)\s*\}\}/g, (_, key) => {
    const val = scope[key];
    return val === null || val === undefined ? '' : String(val);
  });
}

function makeClassAllocator() {
  const used = new Set();
  return (key) => {
    const hash = sha256Hex(key).slice(0, 10);
    let cls = `sf-b${hash}`;
    let i = 0;
    while (used.has(cls)) {
      i += 1;
      cls = `sf-b${hash}x${i}`;
    }
    used.add(cls);
    return cls;
  };
}

function renderTree(nodes, ctx) {
  return (nodes || []).map((node) => renderBlock(node, ctx)).join('\n');
}

function renderBlock(node, ctx) {
  const { site, file, plan, assetsById, css, classFor, path, compiler } = ctx;
  const def = BLOCK_CATALOG[node.type];
  const type = def ? node.type : 'paragraph';
  const props = def ? normalizeBlockProps(type, node.props) : {};
  if (!def) compiler.warnings.push(`Unsupported block type "${node.type}" was rendered as a paragraph.`);
  const cls = classFor(`${file}#${path}#${node.id}`);
  const idAttr = compiler.preview ? ` data-sf-id="${escapeHtml(node.id)}"` : '';

  // Per-block responsive CSS: desktop values as base, explicit tablet/mobile overrides in media queries.
  const styleLines = [];
  const baseDecl = declarationsForStyle(site, resolveBlockStyles(node, 'desktop').values);
  if (baseDecl.length) styleLines.push(`.${cls}{${baseDecl.join(';')}}`);
  for (const bp of ['tablet', 'mobile']) {
    const patch = node.styles && node.styles[bp] ? node.styles[bp] : {};
    const decl = declarationsForStyle(site, patch);
    if (!decl.length) continue;
    const max = bp === 'tablet' ? site.breakpoints.tabletMaxPx : site.breakpoints.mobileMaxPx;
    styleLines.push(`@media (max-width:${max}px){.${cls}{${decl.join(';')}}}`);
  }
  if (styleLines.length) css.push(styleLines.join('\n'));

  const scope = ctx.scope || {};
  const textVal = (raw) => resolveScopeTokens(String(raw ?? ''), scope);
  const childrenCtx = { ...ctx };

  switch (type) {
    case 'section':
      return `<section class="sf-block sf-section ${cls}"${idAttr}>\n${renderTree(node.children, childrenCtx)}\n</section>`;
    case 'container':
      return `<div class="sf-block sf-container ${cls}"${idAttr}>\n${renderTree(node.children, childrenCtx)}\n</div>`;
    case 'stack':
      return `<div class="sf-block sf-stack ${cls}"${idAttr}>\n${renderTree(node.children, childrenCtx)}\n</div>`;
    case 'grid':
      return `<div class="sf-block sf-grid ${cls}"${idAttr}>\n${renderTree(node.children, childrenCtx)}\n</div>`;
    case 'heading': {
      const level = [1, 2, 3, 4, 5, 6].includes(Number(props.level)) ? Number(props.level) : 2;
      return `<h${level} class="sf-block sf-heading ${cls}"${idAttr}>${escapeHtml(textVal(props.text))}</h${level}>`;
    }
    case 'paragraph':
      return `<p class="sf-block ${cls}"${idAttr}>${escapeHtml(textVal(props.text))}</p>`;
    case 'richText': {
      const richNodes = (props.nodes || []).map((n) => ({ ...n, text: textVal(n.text) }));
      return `<div class="sf-block sf-richtext ${cls}"${idAttr}>${renderRichTextNodes(richNodes)}</div>`;
    }
    case 'image': {
      let assetId = props.assetId;
      if (ctx.entryCtx && props.assetBindingField) {
        const field = (ctx.entryCtx.collection?.fields || []).find((f) => f.id === props.assetBindingField);
        if (field && field.type === 'image') {
          const raw = (ctx.entryCtx.entry?.values || {})[field.id];
          assetId = typeof raw === 'string' ? raw : '';
        }
      }
      const asset = assetsById.get(assetId);
      const alt = textVal(props.alt);
      let inner;
      if (asset && (asset.previewUrl || asset.filename)) {
        const src = asset.previewUrl
          ? escapeHtml(asset.previewUrl)
          : relativeFileHref(file, `assets/${asset.filename}`);
        const dims = asset.width && asset.height && !asset.previewUrl
          ? ` width="${Number(asset.width)}" height="${Number(asset.height)}"`
          : '';
        inner = `<img src="${src}" alt="${escapeHtml(alt)}" loading="lazy" decoding="async"${dims}>`;
      } else {
        compiler.warnings.push(`Image block ${node.id} has no resolvable asset and renders a placeholder.`);
        inner = '<p class="sf-missing">Image unavailable — the selected asset is missing.</p>';
      }
      const caption = textVal(props.caption);
      if (caption) {
        return `<figure class="sf-block sf-figure ${cls}"${idAttr}>${inner}<figcaption>${escapeHtml(caption)}</figcaption></figure>`;
      }
      return `<div class="sf-block sf-figure ${cls}"${idAttr}>${inner}</div>`;
    }
    case 'button': {
      const label = escapeHtml(textVal(props.label) || 'Button');
      const resolved = resolveHrefAttribute(textVal(props.href), ctx, 'button', node.id);
      const variant = props.variant === 'secondary' ? 'sf-btn-secondary' : 'sf-btn-primary';
      if (!resolved) {
        return `<span class="sf-block sf-btn sf-btn-disabled ${cls}"${idAttr} aria-disabled="true">${label}</span>`;
      }
      return `<a class="sf-block sf-btn ${variant} ${cls}"${idAttr} href="${resolved.href}"${resolved.routeAttr}>${label}</a>`;
    }
    case 'link': {
      const label = escapeHtml(textVal(props.label) || 'Link');
      const resolved = resolveHrefAttribute(textVal(props.href), ctx, 'link', node.id);
      if (!resolved) return `<span class="sf-block sf-link sf-link-empty ${cls}"${idAttr}>${label}</span>`;
      return `<a class="sf-block sf-link ${cls}"${idAttr} href="${resolved.href}"${resolved.routeAttr}>${label}</a>`;
    }
    case 'quote': {
      const textOut = escapeHtml(textVal(props.text));
      const cite = textVal(props.cite);
      const citeHtml = cite ? `<footer><cite>${escapeHtml(cite)}</cite></footer>` : '';
      return `<blockquote class="sf-block sf-blockquote ${cls}"${idAttr}><p>${textOut}</p>${citeHtml}</blockquote>`;
    }
    case 'divider':
      return `<hr class="sf-block sf-divider ${cls}"${idAttr}>`;
    case 'spacer': {
      const size = Number.isInteger(props.sizePx) ? props.sizePx : 32;
      css.push(`.${cls}{height:${size}px}`);
      return `<div class="sf-block sf-spacer ${cls}"${idAttr} aria-hidden="true"></div>`;
    }
    case 'navigation':
      return renderNavigation(node, props, cls, idAttr, ctx);
    case 'footer':
      return renderFooter(node, props, cls, idAttr, ctx);
    case 'collectionList':
      return renderCollectionList(node, props, cls, idAttr, ctx);
    case 'componentInstance':
      return renderComponentInstance(node, props, cls, idAttr, ctx);
    default:
      return `<p class="sf-block ${cls}"${idAttr}>${escapeHtml(textVal(props.text))}</p>`;
  }
}

/**
 * Resolve href for a link/button to an escaped attribute pair or null.
 * @returns {{href:string, routeAttr:string} | null}
 */
function resolveHrefAttribute(rawHref, ctx, nodeKind, blockId) {
  const href = String(rawHref || '').trim();
  if (!href) return null;
  if (href === '#') {
    // Explicit placeholder destination — flagged by accessibility checks and the Doctor.
    ctx.compiler.unresolvedLinks.push({ file: ctx.file, blockId, href, nodeKind });
    return { href: '#', routeAttr: '' };
  }
  if (href.startsWith('#')) {
    return isSafeUrl(href) ? { href: escapeHtml(href), routeAttr: '' } : null;
  }
  if (href.startsWith('/') && !href.startsWith('//')) {
    const target = resolveInternalHref(ctx.plan, href);
    if (target) {
      const routeAttr = ctx.compiler.preview ? ` data-sf-route="${escapeHtml(target.path)}"` : '';
      return { href: escapeHtml(relativeFileHref(ctx.file, target.file)), routeAttr };
    }
    ctx.compiler.unresolvedLinks.push({ file: ctx.file, blockId, href, nodeKind });
    if (ctx.compiler.preview) {
      return { href: escapeHtml(href), routeAttr: ` data-sf-route="${escapeHtml(href)}"` };
    }
    // Export: keep the literal path so authors can see and fix it, but only when it is structurally safe.
    return isSafeUrl(href) ? { href: escapeHtml(href), routeAttr: '' } : null;
  }
  if (!isSafeUrl(href)) {
    ctx.compiler.warnings.push(`Block ${blockId} has an unsupported or unsafe URL scheme and its destination was dropped.`);
    return null;
  }
  return { href: escapeHtml(href), routeAttr: '' };
}

function renderNavigation(node, props, cls, idAttr, ctx) {
  const { site, file, plan, compiler } = ctx;
  const scope = ctx.scope || {};
  const brand = escapeHtml(resolveScopeTokens(props.brand || site.title, scope));
  const homeRoute = plan.byFile.get('index.html');
  const brandHref = escapeHtml(relativeFileHref(file, homeRoute ? homeRoute.file : 'index.html'));
  const brandRoute = compiler.preview ? ` data-sf-route="${escapeHtml(homeRoute ? homeRoute.path : '/')}"` : '';
  const menuId = `sf-menu-${sha256Hex(`${file}#${ctx.path}#${node.id}`).slice(0, 8)}`;
  const links = (props.links || [])
    .filter((l) => l && String(l.label || '').trim())
    .map((link) => {
      const label = escapeHtml(resolveScopeTokens(link.label, scope));
      const rawHref = resolveScopeTokens(link.href || '', scope);
      const resolved = resolveHrefAttribute(rawHref, ctx, 'nav-link', node.id);
      if (!resolved) return `<li><span class="sf-link-empty">${label}</span></li>`;
      let current = '';
      if (rawHref.startsWith('/') && !rawHref.startsWith('//')) {
        const target = resolveInternalHref(plan, rawHref);
        if (target && target.file === file) current = ' aria-current="page"';
      }
      return `<li><a href="${resolved.href}"${resolved.routeAttr}${current}>${label}</a></li>`;
    })
    .join('');
  const toggle = props.collapsible === false
    ? ''
    : `<button class="sf-nav-toggle" type="button" aria-expanded="false" aria-controls="${menuId}"><span aria-hidden="true">☰</span> Menu</button>`;
  const menu = `<ul class="sf-menu" id="${menuId}">${links}</ul>`;
  const navLabel = escapeHtml(`${props.brand || site.title} navigation`);
  return `<header class="sf-block sf-header ${cls}"${idAttr}>\n<nav class="sf-nav" aria-label="${navLabel}">\n<a class="sf-brand" href="${brandHref}"${brandRoute}>${brand}</a>\n${toggle}\n${menu}\n</nav>\n</header>`;
}

function renderFooter(node, props, cls, idAttr, ctx) {
  const { site } = ctx;
  const scope = ctx.scope || {};
  const textOut = escapeHtml(resolveScopeTokens(props.text || '', scope)) || escapeHtml(`© ${site.title}`);
  const links = (props.links || [])
    .filter((l) => l && String(l.label || '').trim())
    .map((link) => {
      const label = escapeHtml(resolveScopeTokens(link.label, scope));
      const resolved = resolveHrefAttribute(resolveScopeTokens(link.href || '', scope), ctx, 'footer-link', node.id);
      if (!resolved) return `<li><span class="sf-link-empty">${label}</span></li>`;
      return `<li><a href="${resolved.href}"${resolved.routeAttr}>${label}</a></li>`;
    })
    .join('');
  const listHtml = links ? `\n<ul>${links}</ul>` : '';
  return `<footer class="sf-block sf-footer ${cls}"${idAttr}>\n<p>${textOut}</p>${listHtml}\n</footer>`;
}

/** Display title for a CMS entry in listing blocks. */
export function entryListTitle(collection, entry) {
  const fields = collection?.fields || [];
  const textField = fields.find((f) => f.type === 'text' && typeof (entry.values || {})[f.id] === 'string' && (entry.values || {})[f.id].trim());
  if (textField) return entry.values[textField.id];
  const rtField = fields.find((f) => f.type === 'richText' && (entry.values || {})[f.id]);
  if (rtField) return richTextToPlain(entry.values[rtField.id], 80);
  return entry.slug || entry.id;
}

/** Short summary string for a CMS entry in listing blocks. */
export function entryListSummary(collection, entry) {
  const fields = collection?.fields || [];
  for (const f of fields) {
    const val = (entry.values || {})[f.id];
    if (!val) continue;
    if (f.type === 'richText') {
      const plain = richTextToPlain(val, 140);
      if (plain) return plain;
    }
  }
  const snippet = fields.find((f) => f.type === 'text' && f.id !== 'title');
  if (snippet && typeof (entry.values || {})[snippet.id] === 'string') return entry.values[snippet.id];
  return '';
}

function renderCollectionList(node, props, cls, idAttr, ctx) {
  const { site, file, plan, assetsById, compiler } = ctx;
  const scope = ctx.scope || {};
  const coll = (site.collections || []).find((c) => c.id === props.collectionId);
  const headingRaw = resolveScopeTokens(props.heading || '', scope);
  const headingHtml = headingRaw ? `<h2 class="sf-heading">${escapeHtml(headingRaw)}</h2>` : '';
  if (!coll) {
    compiler.warnings.push(`Collection list block ${node.id} references a missing collection.`);
    return `<div class="sf-block ${cls}"${idAttr}>${headingHtml}<p class="sf-card-empty">No collection is bound to this list yet.</p></div>`;
  }
  let entries = publishedEntries(coll, compiler.includeDrafts);
  if (Number.isInteger(props.limit) && props.limit > 0) entries = entries.slice(0, props.limit);
  const template = findTemplateForCollection(site, coll.id);
  const items = entries
    .filter((e) => typeof e.slug === 'string' && isValidSlug(e.slug))
    .map((entry) => {
      const title = escapeHtml(entryListTitle(coll, entry));
      const summary = escapeHtml(entryListSummary(coll, entry));
      const date = escapeHtml(formatDate(entryListDateValue(coll, entry)));
      const detailRoute = plan.byFile.get(`${coll.slug}/${entry.slug}/index.html`);
      let linkOpen = '';
      let linkClose = '';
      if (template && detailRoute) {
        const href = escapeHtml(relativeFileHref(file, detailRoute.file));
        const routeAttr = compiler.preview ? ` data-sf-route="${escapeHtml(detailRoute.path)}"` : '';
        linkOpen = `<a href="${href}"${routeAttr}>`;
        linkClose = '</a>';
      }
      let cover = '';
      const coverField = (coll.fields || []).find((f) => f.type === 'image');
      const coverId = coverField ? (entry.values || {})[coverField.id] : null;
      const asset = typeof coverId === 'string' ? assetsById.get(coverId) : null;
      if (asset && (asset.previewUrl || asset.filename)) {
        const src = asset.previewUrl ? asset.previewUrl : relativeFileHref(file, `assets/${asset.filename}`);
        cover = `<img src="${escapeHtml(src)}" alt="${escapeHtml(title)}" loading="lazy" decoding="async">`;
      }
      const metaBits = [formatDate(entryListDateValue(coll, entry)), entry.published === false ? 'Draft' : ''].filter(Boolean);
      const meta = metaBits.length ? `<p class="sf-card-meta">${escapeHtml(metaBits.join(' · '))}</p>` : '';
      const summaryHtml = summary ? `<p>${summary}</p>` : '';
      return `<li class="sf-card">${cover}<h3>${linkOpen}${title}${linkClose}</h3>${meta}${summaryHtml}</li>`;
    })
    .join('\n');
  const listHtml = items
    ? `<ul class="sf-collection">\n${items}\n</ul>`
    : '<p class="sf-card-empty">No published entries yet.</p>';
  return `<section class="sf-block ${cls}"${idAttr}>\n${headingHtml}\n${listHtml}\n</section>`;
}

function entryListDateValue(collection, entry) {
  const dateField = (collection?.fields || []).find((f) => f.type === 'date' && typeof (entry.values || {})[f.id] === 'string');
  return dateField ? entry.values[dateField.id] : '';
}

/**
 * Render a reusable component instance. Component props are bound through
 * `{{propId}}` tokens inside the component's own block tree. Overrides come
 * from the instance and are themselves resolved against the surrounding scope
 * (so a template can bind an instance prop to a CMS field).
 */
function renderComponentInstance(node, props, cls, idAttr, ctx) {
  const { site, css, classFor, path, compiler } = ctx;
  const comp = (site.components || []).find((c) => c.id === props.componentId);
  if (!comp) {
    compiler.warnings.push(`Component instance ${node.id} references a missing component.`);
    return `<div class="sf-block sf-missing ${cls}"${idAttr}>Component unavailable — the referenced component is missing.</div>`;
  }
  if (compiler.componentStack.includes(comp.id)) {
    compiler.warnings.push(`Component "${comp.name}" is part of a reference cycle and was not rendered.`);
    return `<div class="sf-block sf-missing ${cls}"${idAttr}>Component unavailable — circular reference.</div>`;
  }
  const outerScope = ctx.scope || {};
  const compScope = {};
  for (const propDef of comp.props || []) {
    const rawDefault = propDef.default === undefined || propDef.default === null ? '' : String(propDef.default);
    compScope[propDef.id] = resolveScopeTokens(rawDefault, outerScope);
  }
  for (const key of Object.keys(props.overrides || {})) {
    compScope[key] = resolveScopeTokens(String(props.overrides[key]), outerScope);
  }
  const instanceCtx = {
    site,
    file: ctx.file,
    plan: ctx.plan,
    assetsById: ctx.assetsById,
    css,
    classFor,
    entryCtx: ctx.entryCtx,
    scope: compScope,
    path: `${path}.${node.id}`,
    compiler: { ...compiler, componentStack: compiler.componentStack.concat([comp.id]) },
  };
  const inner = renderTree(comp.tree || [], instanceCtx);
  return `<div class="sf-block sf-component ${cls}"${idAttr} data-sf-component="${escapeHtml(comp.id)}">\n${inner}\n</div>`;
}

/* ------------------------------------------------------------------ */
/* Page metadata + assembly                                            */
/* ------------------------------------------------------------------ */

export function normalizeBaseUrl(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/[A-Za-z0-9._~\-/]*)?$/.test(trimmed)) return '';
  return trimmed;
}

function sanitizeMetaText(value, max = 320) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function fieldValueScopeString(field, raw) {
  switch (field.type) {
    case 'date':
      return formatDate(raw);
    case 'richText':
      return richTextToPlain(raw);
    case 'boolean':
      return raw ? 'Yes' : 'No';
    case 'number':
      return Number.isFinite(raw) ? String(raw) : '';
    default:
      return typeof raw === 'string' ? raw : String(raw);
  }
}

/**
 * Render a route's body HTML and metadata. CSS chunks are pushed into
 * `shared.cssRegistry`; the caller assembles the final document afterwards.
 */
function renderRouteBody(site, plan, route, opts, shared) {
  const css = [];
  const compiler = {
    warnings: shared.warnings,
    unresolvedLinks: shared.unresolvedLinks,
    includeDrafts: opts.includeDrafts === true,
    preview: opts.preview === true,
    componentStack: [],
  };
  const ctx = {
    site,
    file: route.file,
    plan,
    assetsById: shared.assetsById,
    css,
    classFor: shared.classFor,
    scope: {},
    entryCtx: null,
    path: route.kind,
    compiler,
  };

  const info = {
    title: '',
    description: '',
    robots: null,
    socialImageAssetId: null,
    bodyHtml: '',
    cssChunks: css,
  };

  if (route.kind === 'static') {
    const page = (site.pages || []).find((p) => p.id === route.pageId);
    info.title = (page?.seo?.title || '').trim() || `${page?.title || 'Untitled'} — ${site.title}`;
    info.description = (page?.seo?.description || '').trim();
    info.socialImageAssetId = page?.seo?.socialImageAssetId || null;
    info.robots = page?.status === 'published' ? 'index' : 'noindex';
    info.bodyHtml = renderPageBody(page?.tree || [], ctx, route);
  } else if (route.kind === 'collectionList') {
    const coll = (site.collections || []).find((c) => c.id === route.collectionId);
    info.title = `${coll?.name || 'Collection'} — ${site.title}`;
    info.description = `All published entries in ${coll?.name || 'this collection'}.`;
    info.robots = 'index';
    info.bodyHtml = renderGeneratedListingPage(site, plan, route, ctx, coll);
  } else {
    const template = (site.pages || []).find((p) => p.id === route.templatePageId);
    const coll = (site.collections || []).find((c) => c.id === route.collectionId);
    const cmsEntry = (coll?.entries || []).find((e) => e.id === route.entryId);
    ctx.entryCtx = { collection: coll, entry: cmsEntry };
    const entryScope = {};
    for (const field of coll?.fields || []) {
      const raw = (cmsEntry?.values || {})[field.id];
      if (raw === null || raw === undefined) continue;
      entryScope[field.id] = fieldValueScopeString(field, raw);
    }
    ctx.scope = entryScope;
    const headingTitle = cmsEntry ? entryListTitle(coll, cmsEntry) : route.entrySlug;
    info.title = `${headingTitle} — ${site.title}`;
    info.description = cmsEntry
      ? entryListSummary(coll, cmsEntry) || sanitizeMetaText(`Detail page for ${headingTitle}.`)
      : '';
    info.robots = cmsEntry?.published === false ? 'noindex' : 'index';
    info.socialImageAssetId = template?.seo?.socialImageAssetId || null;
    info.bodyHtml = renderPageBody(template?.tree || [], ctx, route);
  }

  for (const chunk of css) shared.cssRegistry.push(chunk);
  return info;
}

function buildHeadMeta(site, route, info, opts, shared) {
  const baseUrl = normalizeBaseUrl(site.baseUrl);
  const canonical = baseUrl ? `${baseUrl}${route.path}` : '';
  const meta = [
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(info.title)}</title>`,
  ];
  if (info.description) meta.push(`<meta name="description" content="${escapeHtml(sanitizeMetaText(info.description))}">`);
  if (info.robots === 'noindex' || opts.preview) meta.push('<meta name="robots" content="noindex">');
  if (canonical) meta.push(`<link rel="canonical" href="${escapeHtml(canonical)}">`);
  meta.push(`<meta property="og:title" content="${escapeHtml(sanitizeMetaText(info.title))}">`);
  if (info.description) meta.push(`<meta property="og:description" content="${escapeHtml(sanitizeMetaText(info.description))}">`);
  const ogType = route.kind === 'static' && route.pageId === site.homePageId ? 'website' : 'article';
  meta.push(`<meta property="og:type" content="${ogType}">`);
  if (canonical) meta.push(`<meta property="og:url" content="${escapeHtml(canonical)}">`);
  const asset = info.socialImageAssetId ? shared.assetsById.get(info.socialImageAssetId) : null;
  if (baseUrl && asset && asset.filename && !asset.previewUrl) {
    meta.push(`<meta property="og:image" content="${escapeHtml(`${baseUrl}/assets/${asset.filename}`)}">`);
    meta.push('<meta name="twitter:card" content="summary_large_image">');
  }
  return meta;
}

function assembleHtml(site, route, info, opts, shared) {
  const lang = /^[A-Za-z][A-Za-z0-9-]{0,15}$/.test(site.locale || '') ? site.locale : 'en';
  const meta = buildHeadMeta(site, route, info, opts, shared);
  if (opts.inlineAssets) {
    const inlineCss = `${shared.baseCss}\n/* Block styles */\n${shared.cssRegistry.join('\n')}\n`;
    const runtime = opts.preview ? PREVIEW_BRIDGE_JS : SITE_RUNTIME_JS;
    return `<!doctype html>
<html lang="${escapeHtml(lang)}">
<head>
${meta.join('\n')}
<style>${inlineCss.replace(/<\/style/gi, '<\\/style')}</style>
</head>
<body>
${info.bodyHtml}
<script>${runtime.replace(/<\/script/gi, '<\\/script')}</script>
</body>
</html>`;
  }
  const cssHref = escapeHtml(relativeFileHref(route.file, 'assets/site.css'));
  const runtimeSrc = escapeHtml(relativeFileHref(route.file, 'assets/site-runtime.js'));
  const runtimeTag = opts.preview
    ? `<script>${PREVIEW_BRIDGE_JS.replace(/<\/script/gi, '<\\/script')}</script>`
    : `<script src="${runtimeSrc}" defer></script>`;
  return `<!doctype html>
<html lang="${escapeHtml(lang)}">
<head>
${meta.join('\n')}
<link rel="stylesheet" href="${cssHref}">
${runtimeTag}
</head>
<body>
${info.bodyHtml}
</body>
</html>`;
}

/**
 * Assemble a page body: leading navigation blocks become the header, trailing
 * footer blocks stay after main, everything else is wrapped in <main>.
 */
function renderPageBody(tree, ctx, route) {
  void route;
  const nodes = Array.isArray(tree) ? tree : [];
  let start = 0;
  let end = nodes.length;
  const before = [];
  while (start < end && nodes[start]?.type === 'navigation') {
    before.push(renderBlock(nodes[start], ctx));
    start += 1;
  }
  const after = [];
  while (end > start && nodes[end - 1]?.type === 'footer') {
    after.unshift(renderBlock(nodes[end - 1], ctx));
    end -= 1;
  }
  const middle = nodes.slice(start, end).map((n) => renderBlock(n, ctx));
  const skip = '<a class="sf-skip" href="#main">Skip to content</a>';
  const mainInner = middle.length
    ? middle.join('\n')
    : '<p class="sf-missing">This page is empty. Add blocks in the SITE-FORGE editor.</p>';
  return `${skip}
<div class="sf-shell">
${before.join('\n')}
<main id="main" class="sf-main" tabindex="-1">
${mainInner}
</main>
${after.join('\n')}
</div>`;
}

/** Generated collection listing page (used when no static page owns /<slug>/). */
function renderGeneratedListingPage(site, plan, route, ctx, coll) {
  const heading = escapeHtml(coll?.name || 'Collection');
  let listHtml = '<p class="sf-card-empty">No published entries yet.</p>';
  if (coll) {
    const entries = publishedEntries(coll, ctx.compiler.includeDrafts);
    const template = findTemplateForCollection(site, coll.id);
    const items = entries
      .filter((e) => typeof e.slug === 'string' && isValidSlug(e.slug))
      .map((entry) => {
        const title = escapeHtml(entryListTitle(coll, entry));
        const summary = escapeHtml(entryListSummary(coll, entry));
        const date = formatDate(entryListDateValue(coll, entry));
        const detailRoute = plan.byFile.get(`${coll.slug}/${entry.slug}/index.html`);
        let inner = title;
        if (template && detailRoute) {
          const href = escapeHtml(relativeFileHref(route.file, detailRoute.file));
          const routeAttr = ctx.compiler.preview ? ` data-sf-route="${escapeHtml(detailRoute.path)}"` : '';
          inner = `<a href="${href}"${routeAttr}>${title}</a>`;
        }
        const meta = date ? `<p class="sf-card-meta">${escapeHtml(date)}</p>` : '';
        const sum = summary ? `<p>${summary}</p>` : '';
        return `<li class="sf-card"><h3>${inner}</h3>${meta}${sum}</li>`;
      })
      .join('\n');
    if (items) listHtml = `<ul class="sf-collection">\n${items}\n</ul>`;
  }
  const homeRoute = plan.byFile.get('index.html');
  const homeHref = homeRoute ? escapeHtml(relativeFileHref(route.file, homeRoute.file)) : './';
  const homeRouteAttr = ctx.compiler.preview && homeRoute ? ` data-sf-route="${escapeHtml(homeRoute.path)}"` : '';
  return `<a class="sf-skip" href="#main">Skip to content</a>
<div class="sf-shell">
<header class="sf-header">
<nav class="sf-nav" aria-label="${escapeHtml(site.title)} navigation">
<a class="sf-brand" href="${homeHref}"${homeRouteAttr}>${escapeHtml(site.title)}</a>
<ul class="sf-menu"><li><a href="${homeHref}"${homeRouteAttr}>Home</a></li><li><a href="./" aria-current="page">${heading}</a></li></ul>
</nav>
</header>
<main id="main" class="sf-main" tabindex="-1">
<section class="sf-section">
<div class="sf-container sf-stack">
<h1 class="sf-heading">${heading}</h1>
${listHtml}
</div>
</section>
</main>
<footer class="sf-footer"><p>© ${escapeHtml(site.title)}</p></footer>
</div>`;
}

/* ------------------------------------------------------------------ */
/* Full-site compilation                                               */
/* ------------------------------------------------------------------ */

/**
 * Compile a site project into file contents.
 *
 * @param {object} rawSite
 * @param {object} [opts]  { includeDrafts?: boolean }
 * @returns {{
 *   site: object,
 *   files: Map<string, Uint8Array>,
 *   routes: Array,
 *   skipped: Array,
 *   manifest: object,
 *   accessibility: object,
 *   warnings: string[],
 *   unresolvedLinks: Array,
 *   assetFiles: Array<{path:string, assetId:string, filename:string}>
 * }}
 */
export function compileSite(rawSite, opts = {}) {
  const site = normalizeProject(rawSite);
  const plan = buildRoutePlan(site, opts);
  const assetsById = new Map((site.assets || []).map((a) => [a.id, a]));
  const files = new Map();
  const warnings = plan.warnings.slice();
  const unresolvedLinks = [];
  const classFor = makeClassAllocator();
  const cssRegistry = [];
  const baseCss = buildBaseCss(site);
  const shared = { warnings, unresolvedLinks, classFor, assetsById, baseCss, cssRegistry };

  const rendered = [];
  for (const route of plan.routes) {
    const info = renderRouteBody(site, plan, route, { includeDrafts: opts.includeDrafts === true, preview: false }, shared);
    rendered.push({ route, info });
  }

  const siteCss = `${baseCss}\n/* Block styles */\n${cssRegistry.join('\n')}\n`;
  files.set('assets/site.css', utf8Encode(siteCss));
  files.set('assets/site-runtime.js', utf8Encode(SITE_RUNTIME_JS));

  for (const item of rendered) {
    const html = assembleHtml(site, item.route, item.info, { preview: false }, shared);
    files.set(item.route.file, utf8Encode(html));
  }

  // robots.txt + sitemap.xml (sitemap only with a valid public base URL).
  const baseUrl = normalizeBaseUrl(site.baseUrl);
  const robotsLines = ['User-agent: *', 'Allow: /'];
  if (baseUrl) robotsLines.push('', `Sitemap: ${baseUrl}/sitemap.xml`);
  robotsLines.push('');
  files.set('robots.txt', utf8Encode(robotsLines.join('\n')));

  if (baseUrl) {
    const urls = plan.routes
      .map((r) => `  <url><loc>${escapeHtml(baseUrl + r.path)}</loc></url>`)
      .join('\n');
    const sitemap = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
    files.set('sitemap.xml', utf8Encode(sitemap));
  }

  // Accessibility report.
  const a11y = runAccessibilityAudit(site);
  const a11yReport = {
    generator: `SITE-FORGE ${APP_VERSION}`,
    projectId: site.id,
    disclaimer: ACCESSIBILITY_DISCLAIMER,
    summary: a11y.summary,
    findings: a11y.findings.map((f) => ({
      code: f.code,
      severity: f.severity,
      message: f.message,
      pageId: f.pageId,
      blockId: f.blockId,
      collectionId: f.collectionId,
      entryId: f.entryId,
      fieldId: f.fieldId,
    })),
  };
  files.set('accessibility-report.json', utf8Encode(`${JSON.stringify(a11yReport, null, 2)}\n`));

  // Asset inventory (asset bytes are attached by StaticExport).
  const assetFiles = [];
  for (const asset of site.assets || []) {
    if (!asset || typeof asset.filename !== 'string' || !asset.filename) continue;
    assetFiles.push({ path: `assets/${asset.filename}`, assetId: asset.id, filename: asset.filename });
  }

  // Manifest with hashes over exact bytes.
  const fileInventory = [];
  const sortedPaths = Array.from(files.keys()).sort(asciiCompare);
  for (const path of sortedPaths) {
    const bytes = files.get(path);
    fileInventory.push({ path, bytes: bytes.length, sha256: sha256Hex(bytes) });
  }
  for (const af of assetFiles) {
    const asset = assetsById.get(af.assetId);
    fileInventory.push({
      path: af.path,
      bytes: Number.isFinite(asset?.bytes) ? asset.bytes : 0,
      sha256: typeof asset?.sha256 === 'string' ? asset.sha256 : '',
    });
  }
  fileInventory.sort((a, b) => asciiCompare(a.path, b.path));

  const manifest = {
    generator: `SITE-FORGE ${APP_VERSION}`,
    exportVersion: EXPORT_VERSION,
    schemaVersion: site.schemaVersion,
    projectId: site.id,
    projectTitle: site.title,
    locale: site.locale || 'en',
    baseUrl,
    sitemapGenerated: Boolean(baseUrl),
    routes: plan.routes.map((r) => ({
      path: r.path,
      file: r.file,
      kind: r.kind,
      title: r.title,
      status: r.status,
      pageId: r.pageId || r.templatePageId || null,
      collectionId: r.collectionId || null,
      entryId: r.entryId || null,
    })),
    skipped: plan.skipped,
    assets: (site.assets || []).map((a) => ({
      id: a.id,
      filename: a.filename || null,
      sha256: a.sha256 || null,
      bytes: Number.isFinite(a.bytes) ? a.bytes : 0,
      mime: a.mime || null,
    })),
    files: fileInventory,
    warnings: warnings.slice().sort(asciiCompare),
    unresolvedLinks: unresolvedLinks.slice(),
    noServerFeatures: 'Static files only. No forms, analytics, or hosted services are generated.',
  };
  files.set('site-manifest.json', utf8Encode(`${JSON.stringify(manifest, null, 2)}\n`));

  return {
    site,
    files,
    routes: plan.routes,
    skipped: plan.skipped,
    manifest,
    accessibility: a11yReport,
    warnings: warnings.slice().sort(asciiCompare),
    unresolvedLinks,
    assetFiles,
  };
}

/* ------------------------------------------------------------------ */
/* Isolated preview document                                           */
/* ------------------------------------------------------------------ */

/**
 * Compile a single page (static, generated listing, or a detail page) into a
 * self-contained HTML document for the sandboxed preview iframe.
 *
 * @param {object} rawSite
 * @param {object} target  { pageId } | { collectionId, entryId } | { collectionId }
 * @param {object} [opts]  { includeDrafts, assetUrls: Map<assetId, blobUrl> }
 * @returns {{ok:true, html:string, title:string, route:object} | {ok:false, error:string}}
 */
export function compilePreviewDocument(rawSite, target, opts = {}) {
  const site = normalizeProject(rawSite);
  const plan = buildRoutePlan(site, { includeDrafts: opts.includeDrafts === true });

  // Targets can be { pageId } (static page), { collectionId, entryId } /
  // { collectionId } (listings + details), or the combined
  // { collectionId, entryId, pageId } the store builds for a collection
  // template. Try each form in order instead of an exclusive chain so a
  // template pageId never masks its collection detail route.
  let route = null;
  if (target && target.pageId) {
    route = plan.routes.find((r) => r.kind === 'static' && r.pageId === target.pageId) || null;
  }
  if (!route && target && target.collectionId && target.entryId) {
    route =
      plan.routes.find((r) => r.kind === 'collectionDetail' && r.collectionId === target.collectionId && r.entryId === target.entryId) ||
      plan.routes.find((r) => r.kind === 'collectionDetail' && r.pageId === target.pageId && r.entryId === target.entryId) ||
      null;
  }
  if (!route && target && target.collectionId) {
    route = plan.routes.find((r) => r.kind === 'collectionList' && r.collectionId === target.collectionId) || null;
  }
  if (!route && target && target.pageId) {
    // Previewing a template page (whose route is a template, not a static route).
    route = plan.routes.find((r) => (r.kind === 'collectionDetail' || r.kind === 'collectionList') && r.templatePageId === target.pageId) || null;
  }
  if (!route) return { ok: false, error: 'This page has no previewable route. Fix its slug or parent page first.' };

  const previewAssets = new Map();
  for (const asset of site.assets || []) {
    const url = opts.assetUrls && typeof opts.assetUrls.get === 'function' ? opts.assetUrls.get(asset.id) : null;
    if (url) previewAssets.set(asset.id, { ...asset, previewUrl: url });
  }

  const shared = {
    warnings: [],
    unresolvedLinks: [],
    classFor: makeClassAllocator(),
    assetsById: previewAssets,
    baseCss: buildBaseCss(site),
    cssRegistry: [],
  };
  const info = renderRouteBody(site, plan, route, { includeDrafts: opts.includeDrafts === true, preview: true }, shared);
  const html = assembleHtml(site, route, info, { preview: true, inlineAssets: true }, shared);
  return { ok: true, html, title: info.title, route };
}

/** Exported for tests: list supported style keys (kept to validate schema exports). */
export const COMPILER_STYLE_KEYS = Object.freeze(Object.keys(STYLE_SCHEMA));
