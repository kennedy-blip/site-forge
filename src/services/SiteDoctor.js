/**
 * SITE-FORGE — SiteDoctor.
 *
 * The Site Integrity Doctor runs on demand and before export. It combines:
 *   - the parity auditor (SiteIntegrityMirror.auditSiteProjection)
 *   - compile-level checks (routes, links, responsive values, assets, CMS)
 *   - accessibility warnings (as guidance)
 *
 * Every finding references real content (page / block / component / collection
 * / entry / field / asset) and optionally carries an explicit, reversible
 * repair descriptor. Repairs are applied by the store as ordinary undoable
 * commands. The doctor NEVER changes user content on its own.
 */
import { auditSiteProjection, buildSiteProjection, isSafeUrl, isValidSlug } from './SiteIntegrityMirror.js';
import {
  BLOCK_CATALOG,
  BREAKPOINTS,
  collectInvalidStyleValues,
  resolveStaticRoutes,
  parseInternalPath,
} from './SiteSchema.js';
import { compileSite } from './SiteCompiler.js';
import { runAccessibilityAudit } from './Accessibility.js';
import { LARGE_ASSET_WARN_BYTES } from './AssetService.js';
import { asciiCompare } from './SiteIntegrityMirror.js';

export const DOCTOR_SEVERITY_ORDER = Object.freeze({ ERROR: 0, WARNING: 1, INFO: 2 });

function finding(id, severity, code, message, target = {}, repair = null, hint = '') {
  return {
    id,
    severity,
    code,
    message,
    pageId: target.pageId || null,
    blockId: target.blockId || null,
    componentId: target.componentId || null,
    collectionId: target.collectionId || null,
    entryId: target.entryId || null,
    fieldId: target.fieldId || null,
    assetId: target.assetId || null,
    href: target.href || null,
    repair,
    hint,
  };
}

/** Translate parity rule findings into doctor findings with navigation targets. */
function fromParity(site, parityFindings) {
  const out = [];
  const pageIds = new Set((site.pages || []).map((p) => p.id));
  const componentIds = new Set((site.components || []).map((c) => c.id));
  const collectionIds = new Set((site.collections || []).map((c) => c.id));
  const entryIds = new Set();
  for (const c of site.collections || []) for (const e of c.entries || []) entryIds.add(e.id);

  const findBlockOwningRef = (page, componentId) => {
    let hit = null;
    const walk = (nodes) => {
      for (const node of nodes || []) {
        if (node.type === 'componentInstance' && node.props?.componentId === componentId) hit = node.id;
        if (Array.isArray(node.children)) walk(node.children);
      }
    };
    walk(page?.tree);
    return hit;
  };
  const findListOwningCollection = (page, collectionId) => {
    let hit = null;
    const walk = (nodes) => {
      for (const node of nodes || []) {
        if (node.type === 'collectionList' && node.props?.collectionId === collectionId) hit = node.id;
        if (Array.isArray(node.children)) walk(node.children);
      }
    };
    walk(page?.tree);
    return hit;
  };

  parityFindings.forEach((f, index) => {
    const id = `parity_${index}_${f.rule_id}`;
    const rule = f.rule_id;
    if (rule === 'MISSING_HOME_PAGE') {
      const firstStatic = (site.pages || []).find((p) => p.kind === 'static' && pageIds.has(p.id));
      out.push(finding(id, 'ERROR', rule, f.message, {}, firstStatic ? {
        type: 'setHomePage',
        label: `Set "${firstStatic.title}" as the home page`,
        description: `Points homePageId at the existing page ${firstStatic.id}. Reversible with Undo.`,
        params: { pageId: firstStatic.id },
      } : null));
      return;
    }
    if (rule === 'INVALID_PAGE_SLUG') {
      out.push(finding(id, 'ERROR', rule, f.message, { pageId: f.subject_id }, null, 'Open the page settings and set a lowercase ASCII slug (letters, digits, single hyphens). The home page slug must be empty.'));
      return;
    }
    if (rule === 'DANGLING_PAGE_PARENT') {
      const page = (site.pages || []).find((p) => p.id === f.subject_id);
      const homeOk = page && page.id !== site.homePageId;
      out.push(finding(id, 'ERROR', rule, f.message, { pageId: f.subject_id }, homeOk ? {
        type: 'setPageParent',
        label: 'Attach to home page',
        description: `Sets "${page.title || page.id}" parent to the home page. Reversible with Undo.`,
        params: { pageId: page.id, parentPageId: site.homePageId },
      } : null));
      return;
    }
    if (rule === 'DUPLICATE_SIBLING_SLUG') {
      out.push(finding(id, 'ERROR', rule, `${f.message} "${f.subject_id}" duplicates "${f.related_id}".`, { pageId: f.subject_id }, null, 'Rename one of the slugs, or move the page under a different parent.'));
      return;
    }
    if (rule === 'PAGE_PARENT_CYCLE') {
      const page = (site.pages || []).find((p) => p.id === f.subject_id);
      out.push(finding(id, 'ERROR', rule, f.message, { pageId: f.subject_id }, page && page.id !== site.homePageId ? {
        type: 'setPageParent',
        label: 'Break cycle: attach to home page',
        description: `Sets "${page.title || page.id}" parent to the home page, breaking the cycle. Reversible with Undo.`,
        params: { pageId: page.id, parentPageId: site.homePageId },
      } : null));
      return;
    }
    if (rule === 'DANGLING_COMPONENT_REF') {
      // Page-level refs come from componentInstance blocks; component-level refs from nested instances.
      const page = (site.pages || []).find((p) => p.id === f.subject_id);
      if (page) {
        const blockId = findBlockOwningRef(page, f.related_id);
        out.push(finding(id, 'ERROR', rule, f.message, { pageId: page.id, blockId }, blockId ? {
          type: 'removeBlock',
          label: 'Remove dangling component instance',
          description: `Deletes block ${blockId} from "${page.title}". Reversible with Undo.`,
          params: { pageId: page.id, blockId },
        } : null));
        return;
      }
      const comp = (site.components || []).find((c) => c.id === f.subject_id);
      const owner = comp ? (site.components || []).find((c) => {
        const hit = findBlockOwningRefInTree(c.tree, f.related_id);
        return hit;
      }) : null;
      if (comp && owner) {
        const blockId = findBlockOwningRefInTree(comp.tree, f.related_id);
        out.push(finding(id, 'ERROR', rule, f.message, { componentId: comp.id, blockId }, {
          type: 'removeComponentBlock',
          label: 'Remove dangling instance from component',
          description: `Deletes block ${blockId} from component "${comp.name}". Reversible with Undo.`,
          params: { componentId: comp.id, blockId },
        }));
      } else {
        out.push(finding(id, 'ERROR', rule, f.message, { componentId: componentIds.has(f.subject_id) ? f.subject_id : null }));
      }
      return;
    }
    if (rule === 'COMPONENT_CYCLE') {
      out.push(finding(id, 'ERROR', rule, `${f.message} ${f.subject_id} → ${f.related_id}`, { componentId: f.subject_id }, null, 'Open the component and remove the nested instance that closes the loop.'));
      return;
    }
    if (rule === 'DANGLING_COLLECTION_REF') {
      const page = (site.pages || []).find((p) => p.id === f.subject_id);
      const blockId = page ? findListOwningCollection(page, f.related_id) : null;
      out.push(finding(id, 'ERROR', rule, f.message, { pageId: f.subject_id, blockId }, blockId ? {
        type: 'clearCollectionBinding',
        label: 'Unbind missing collection',
        description: `Clears the collection binding on block ${blockId}. Reversible with Undo.`,
        params: { pageId: f.subject_id, blockId },
      } : null));
      return;
    }
    if (rule === 'INVALID_COLLECTION_SLUG') {
      out.push(finding(id, 'ERROR', rule, f.message, { collectionId: f.subject_id }, null, 'Set the collection slug to lowercase letters, digits and single hyphens.'));
      return;
    }
    if (rule === 'DUPLICATE_COLLECTION_SLUG') {
      out.push(finding(id, 'ERROR', rule, `${f.message} "${f.subject_id}" duplicates "${f.related_id}".`, { collectionId: f.subject_id }));
      return;
    }
    if (rule === 'INVALID_ENTRY_SLUG') {
      out.push(finding(id, 'ERROR', rule, f.message, { entryId: f.subject_id, collectionId: f.related_id }, null, 'Set the entry slug to lowercase ASCII with single hyphens.'));
      return;
    }
    if (rule === 'DUPLICATE_ENTRY_SLUG') {
      const coll = (site.collections || []).find((c) => (c.entries || []).some((e) => e.id === f.subject_id));
      out.push(finding(id, 'ERROR', rule, `${f.message} "${f.subject_id}" duplicates "${f.related_id}".`, { entryId: f.subject_id, collectionId: coll?.id || null }));
      return;
    }
    if (rule === 'UNKNOWN_CMS_FIELD') {
      out.push(finding(id, 'ERROR', rule, `${f.message} ("${f.related_id}")`, { entryId: f.subject_id, fieldId: f.related_id }));
      return;
    }
    if (rule === 'MISSING_REQUIRED_CMS_FIELD') {
      out.push(finding(id, 'ERROR', rule, f.message, { entryId: f.subject_id, fieldId: f.related_id }, null, 'Open the entry and fill in the required field.'));
      return;
    }
    if (rule === 'INVALID_ENTRY_SLUG' || rule === 'DUPLICATE_ENTRY_SLUG') {
      // handled here so the message can carry the collection context
    }
    if (rule === 'INVALID_CMS_FIELD_TYPE') {
      out.push(finding(id, 'ERROR', rule, `${f.message} (${f.related_id})`, { entryId: f.subject_id, fieldId: f.related_id, collectionId: collectionIds.has(f.subject_id) ? f.subject_id : null }));
      return;
    }
    if (rule === 'MISSING_IMAGE_ASSET') {
      out.push(finding(id, 'ERROR', rule, f.message, { entryId: f.subject_id, assetId: f.related_id }, null, 'Choose a new image for this field or remove the reference.'));
      return;
    }
    out.push(finding(id, 'ERROR', rule, f.message, { pageId: pageIds.has(f.subject_id) ? f.subject_id : null, entryId: entryIds.has(f.subject_id) ? f.subject_id : null }));
  });
  return out;
}

function findBlockOwningRefInTree(tree, componentId) {
  let hit = null;
  const walk = (nodes) => {
    for (const node of nodes || []) {
      if (node.type === 'componentInstance' && node.props?.componentId === componentId) hit = node.id;
      if (Array.isArray(node.children)) walk(node.children);
    }
  };
  walk(tree);
  return hit;
}

/**
 * Run the full doctor against a site project.
 * @returns {{findings: Array, summary: {error:number, warning:number}, errors: Array, warnings: Array}}
 */
export function runSiteDoctor(site) {
  const findings = [];
  let counter = 0;
  const push = (severity, code, message, target, repair = null, hint = '') => {
    counter += 1;
    findings.push(finding(`doctor_${counter}_${code}`, severity, code, message, target, repair, hint));
  };

  // ------------------------------------------------ parity rules (errors)
  let parity = [];
  try {
    parity = auditSiteProjection(buildSiteProjection(site));
  } catch (err) {
    push('ERROR', 'AUDIT_FAILED', `Project audit could not run: ${err.message}`, {});
  }
  findings.push(...fromParity(site, parity));

  const pages = site.pages || [];
  const components = site.components || [];
  const collections = site.collections || [];
  const assets = site.assets || [];
  const assetIds = new Set(assets.map((a) => a.id));
  const pageById = new Map(pages.map((p) => [p.id, p]));
  const compById = new Map(components.map((c) => [c.id, c]));
  const collById = new Map(collections.map((c) => [c.id, c]));

  // ------------------------------------------------ route compilation issues
  const routes = resolveStaticRoutes(site);
  const seenRouteFiles = new Map();
  for (const page of pages) {
    if (page.kind !== 'static') continue;
    const route = routes.get(page.id);
    if (!route) continue;
    if (route.error && !(parity.some((p) => p.rule_id === 'INVALID_PAGE_SLUG' && p.subject_id === page.id) || parity.some((p) => p.rule_id === 'DANGLING_PAGE_PARENT' && p.subject_id === page.id) || parity.some((p) => p.rule_id === 'PAGE_PARENT_CYCLE' && p.subject_id === page.id))) {
      push('ERROR', 'INVALID_ROUTE', `Page "${page.title || page.id}" cannot be compiled to a route: ${route.error}`, { pageId: page.id });
    }
    if (route.file && route.file !== 'index.html') {
      if (seenRouteFiles.has(route.file)) {
        // duplicate sibling slugs already produce DUPLICATE_SIBLING_SLUG; only report when not already reported
        const dup = seenRouteFiles.get(route.file);
        if (!parity.some((p) => p.rule_id === 'DUPLICATE_SIBLING_SLUG' && p.subject_id === page.id)) {
          push('ERROR', 'DUPLICATE_ROUTE', `Page "${page.title || page.id}" writes the same export file (${route.file}) as "${pageById.get(dup)?.title || dup}".`, { pageId: page.id });
        }
      } else {
        seenRouteFiles.set(route.file, page.id);
      }
    }
  }

  // ------------------------------------------------ link / URL scheme checks
  const checkHref = (rawHref, where) => {
    const href = String(rawHref || '').trim();
    if (!href) {
      push('WARNING', 'LINK_DESTINATION_MISSING', `A link in ${where.label} has no destination. It renders as inactive text.`, where.target, null, 'Set a destination such as /about/, https://…, or mailto:…');
      return;
    }
    if (href === '#') {
      push('WARNING', 'LINK_PLACEHOLDER', `A link in ${where.label} uses the placeholder destination "#".`, where.target, null, 'Replace "#" with a real destination.');
      return;
    }
    if (href.startsWith('#')) return;
    if (href.startsWith('/') && !href.startsWith('//')) {
      const segments = parseInternalPath(href);
      if (!segments) {
        push('ERROR', 'INVALID_LINK', `Internal link "${href}" in ${where.label} is not a valid path.`, where.target, where.repairClear ? { ...where.repairClear, label: 'Clear invalid link', description: 'Clears the destination so the link renders as inactive text. Reversible with Undo.' } : null);
        return;
      }
      const targetFile = segments.length === 0 ? 'index.html' : `${segments.join('/')}/index.html`;
      // A route exists if a static page owns it, or a collection/entry generates it.
      let found = false;
      for (const r of routes.values()) {
        if (r.file === targetFile && !r.error) { found = true; break; }
      }
      if (!found) {
        for (const coll of collections) {
          if (typeof coll.slug === 'string' && isValidSlug(coll.slug)) {
            if (targetFile === `${coll.slug}/index.html`) { found = true; break; }
            for (const entry of coll.entries || []) {
              if (entry.published !== false && typeof entry.slug === 'string' && isValidSlug(entry.slug) && targetFile === `${coll.slug}/${entry.slug}/index.html`) { found = true; break; }
              if (entry.published === false && targetFile === `${coll.slug}/${entry.slug}/index.html`) {
                push('WARNING', 'UNPUBLISHED_ENTRY_LINKED', `A link in ${where.label} points to unpublished entry "${entry.slug}" (${targetFile}); it will not exist in the export.`, where.target);
                found = true;
                break;
              }
            }
          }
          if (found) break;
        }
      }
      if (!found) {
        push('WARNING', 'BROKEN_INTERNAL_LINK', `Internal link "${href}" in ${where.label} does not match any page, collection or entry route.`, where.target, null, 'Pick an existing route or create the destination page.');
      }
      return;
    }
    if (!isSafeUrl(href)) {
      push('ERROR', 'UNSUPPORTED_URL_SCHEME', `Link "${String(href).slice(0, 60)}" in ${where.label} uses an unsupported or unsafe URL scheme and is dropped on export.`, where.target, where.repairClear ? { ...where.repairClear, label: 'Clear unsafe URL', description: 'Clears the destination. Reversible with Undo.' } : null, 'Allowed: /internal-path, #anchor, https://, http://, mailto:, tel:.');
    }
  };

  const scanTreeLinks = (nodes, pageId) => {
    for (const node of nodes || []) {
      const label = `${BLOCK_CATALOG[node.type]?.label || node.type} block ${node.id}`;
      const props = node.props || {};
      if (node.type === 'button' || node.type === 'link') {
        checkHref(props.href, {
          label,
          target: { pageId, blockId: node.id },
          repairClear: { type: 'clearBlockProp', params: { pageId, blockId: node.id, key: 'href' } },
        });
      }
      if (node.type === 'image' && props.href) {
        checkHref(props.href, { label, target: { pageId, blockId: node.id } });
      }
      if (node.type === 'navigation' || node.type === 'footer') {
        (props.links || []).forEach((link, i) => {
          checkHref(link?.href, { label: `${label} link "${link?.label || i + 1}"`, target: { pageId, blockId: node.id } });
        });
      }
      if (node.type === 'collectionList' && props.collectionId && !collById.has(props.collectionId)) {
        // already reported by parity DANGLING_COLLECTION_REF
      }
      if (Array.isArray(node.children)) scanTreeLinks(node.children, pageId);
    }
  };
  for (const page of pages) scanTreeLinks(page.tree, page.id);
  for (const comp of components) {
    const walk = (nodes) => {
      for (const node of nodes || []) {
        const label = `component "${comp.name}" (${node.id})`;
        const props = node.props || {};
        if (node.type === 'button' || node.type === 'link') {
          // {{token}} hrefs are bound at render time; skip scheme check for pure templates
          if (!/\{\{/.test(String(props.href || ''))) {
            checkHref(props.href, { label, target: { componentId: comp.id, blockId: node.id }, repairClear: { type: 'clearComponentBlockProp', params: { componentId: comp.id, blockId: node.id, key: 'href' } } });
          }
        }
        if (Array.isArray(node.children)) walk(node.children);
      }
    };
    walk(comp.tree);
  }

  // ------------------------------------------------ asset reference checks
  const scanTreeAssets = (nodes, pageId) => {
    for (const node of nodes || []) {
      if (node.type === 'image') {
        const assetId = node.props?.assetId;
        if (assetId && !assetIds.has(assetId)) {
          push('ERROR', 'ASSET_MISSING', `Image block ${node.id} references a missing asset.`, { pageId, blockId: node.id }, { type: 'clearBlockProp', label: 'Clear missing asset', description: 'Clears the asset reference on this image block. Reversible with Undo.', params: { pageId, blockId: node.id, key: 'assetId' } });
        }
      }
      if (Array.isArray(node.children)) scanTreeAssets(node.children, pageId);
    }
  };
  for (const page of pages) scanTreeAssets(page.tree, page.id);
  for (const page of pages) {
    const seoImg = page.seo?.socialImageAssetId;
    if (seoImg && !assetIds.has(seoImg)) {
      push('WARNING', 'SOCIAL_IMAGE_MISSING', `Page "${page.title}" references a missing social image asset.`, { pageId: page.id });
    }
  }
  for (const coll of collections) {
    for (const field of coll.fields || []) {
      if (field.type !== 'image') continue;
      for (const entry of coll.entries || []) {
        const val = entry.values?.[field.id];
        if (typeof val === 'string' && val && !assetIds.has(val)) {
          push('ERROR', 'ASSET_MISSING', `Entry "${entry.slug || entry.id}" field "${field.label || field.id}" references a missing asset.`, { collectionId: coll.id, entryId: entry.id, fieldId: field.id, assetId: val });
        }
      }
    }
  }
  for (const asset of assets) {
    if (Number.isFinite(asset.bytes) && asset.bytes > LARGE_ASSET_WARN_BYTES) {
      push('WARNING', 'LARGE_ASSET', `Asset "${asset.filename}" is ${(asset.bytes / 1024 / 1024).toFixed(1)} MB, which can slow the exported site download.`, { assetId: asset.id }, null, 'Resize or recompress the image before importing it again.');
    }
  }

  // ------------------------------------------------ invalid responsive values
  for (const page of pages) {
    for (const problem of collectInvalidStyleValues(page.tree, `page:${page.id}`)) {
      push('ERROR', 'INVALID_RESPONSIVE_VALUE', `Block ${problem.blockId} (${problem.breakpoint}) has an invalid "${problem.key}" value that cannot be compiled safely: ${problem.message}`, { pageId: page.id, blockId: problem.blockId }, {
        type: 'resetStyleValue',
        label: 'Reset to inherited value',
        description: `Removes the invalid "${problem.key}" override on ${problem.breakpoint}. Reversible with Undo.`,
        params: { target: 'page', pageId: page.id, blockId: problem.blockId, breakpoint: problem.breakpoint, key: problem.key },
      });
    }
  }
  for (const comp of components) {
    for (const problem of collectInvalidStyleValues(comp.tree, `component:${comp.id}`)) {
      push('ERROR', 'INVALID_RESPONSIVE_VALUE', `Component "${comp.name}" block ${problem.blockId} (${problem.breakpoint}) has an invalid "${problem.key}" value: ${problem.message}`, { componentId: comp.id, blockId: problem.blockId }, {
        type: 'resetStyleValue',
        label: 'Reset to inherited value',
        description: `Removes the invalid "${problem.key}" override on ${problem.breakpoint}. Reversible with Undo.`,
        params: { target: 'component', componentId: comp.id, blockId: problem.blockId, breakpoint: problem.breakpoint, key: problem.key },
      });
    }
  }

  // ------------------------------------------------ compile-level warnings
  let compiled = null;
  try {
    compiled = compileSite(site, {});
  } catch (err) {
    push('ERROR', 'COMPILE_FAILED', `The compiler could not build this site: ${err.message}`, {});
  }
  if (compiled) {
    for (const warn of compiled.warnings) {
      if (warn.startsWith('Image block')) {
        push('WARNING', 'IMAGE_UNRESOLVED', warn, {});
      } else if (warn.startsWith('Component instance') || warn.startsWith('Component "')) {
        // already covered by parity findings
      } else if (warn.startsWith('Collection list block')) {
        // covered by DANGLING_COLLECTION_REF
      } else if (warn.startsWith('Unsupported block type')) {
        push('ERROR', 'UNSUPPORTED_BLOCK', warn, {});
      } else if (warn.startsWith('Missing asset bytes')) {
        push('WARNING', 'ASSET_BYTES_MISSING', warn, {});
      }
    }
  }

  // ------------------------------------------------ accessibility guidance
  const PARITY_DUP_A11Y_CODES = new Set(['CMS_FIELD_INVALID', 'IMG_ASSET_MISSING', 'CMS_NO_TEMPLATE']);
  const a11y = runAccessibilityAudit(site);
  for (const f of a11y.findings) {
    if (f.code === 'FOCUS_STYLES_EMITTED') continue;
    if (PARITY_DUP_A11Y_CODES.has(f.code)) continue; // parity rules (CMS_FIELD_INVALID/ASSET_MISSING/DANGLING_COLLECTION_REF) already report these
    const severity = f.severity === 'ERROR' ? 'ERROR' : f.severity === 'WARNING' ? 'WARNING' : 'INFO';
    push(severity, `A11Y_${f.code}`, f.message, {
      pageId: f.pageId, blockId: f.blockId, collectionId: f.collectionId, entryId: f.entryId, fieldId: f.fieldId,
    }, null, f.hint || 'Accessibility checks are guidance, not certification.');
  }

  // ------------------------------------------------ navigation coverage
  const navTargets = new Set();
  const scanNav = (nodes) => {
    for (const node of nodes || []) {
      if (node.type === 'navigation') {
        for (const link of node.props?.links || []) {
          if (typeof link?.href === 'string') navTargets.add(link.href.replace(/\/+$/, '') || '/');
        }
      }
      if (Array.isArray(node.children)) scanNav(node.children);
    }
  };
  for (const page of pages) scanNav(page.tree);
  for (const comp of components) scanNav(comp.tree);
  if (navTargets.size > 0) {
    for (const page of pages) {
      if (page.kind !== 'static' || page.id === site.homePageId) continue;
      const route = routes.get(page.id);
      if (!route || route.error) continue;
      const normalized = route.path.replace(/\/+$/, '') || '/';
      if (!navTargets.has(normalized)) {
        push('WARNING', 'PAGE_NOT_IN_NAV', `Page "${page.title || page.id}" (${route.path}) is not linked from any navigation block.`, { pageId: page.id }, null, 'Add a link in a navigation block so visitors can reach this page.');
      }
    }
  }

  // ------------------------------------------------ CMS entries without detail route
  for (const coll of collections) {
    const template = pages.find((p) => p.kind === 'collectionTemplate' && p.collectionId === coll.id);
    const published = (coll.entries || []).filter((e) => e.published !== false);
    if (!template && published.length > 0) {
      push('WARNING', 'CMS_ENTRY_NO_ROUTE', `Collection "${coll.name}" has ${published.length} published ${published.length === 1 ? 'entry' : 'entries'} but no detail template, so no detail pages are generated.`, { collectionId: coll.id }, {
        type: 'createTemplate',
        label: 'Create detail template',
        description: `Creates a new collection template page bound to "${coll.name}" with a title heading and bound fields. Reversible with Undo.`,
        params: { collectionId: coll.id },
      });
    }
    if (template && template.status !== 'published') {
      push('INFO', 'CMS_TEMPLATE_DRAFT', `Detail template "${template.title}" for "${coll.name}" is marked draft; its generated detail pages are emitted as noindex.`, { pageId: template.id });
    }
    // Unpublished entries referenced by static pages (i.e. static page lists a collection that has drafts)
    for (const page of pages) {
      if (page.kind !== 'static') continue;
      let hasList = false;
      const walk = (nodes) => {
        for (const node of nodes || []) {
          if (node.type === 'collectionList' && node.props?.collectionId === coll.id) hasList = true;
          if (Array.isArray(node.children)) walk(node.children);
        }
      };
      walk(page.tree);
      if (hasList && (coll.entries || []).some((e) => e.published === false)) {
        const drafts = (coll.entries || []).filter((e) => e.published === false).length;
        push('WARNING', 'UNPUBLISHED_ENTRY_SKIPPED', `Page "${page.title}" lists "${coll.name}", which has ${drafts} unpublished ${drafts === 1 ? 'entry' : 'entries'}; those stay out of the export unless drafts are included.`, { pageId: page.id, collectionId: coll.id });
      }
    }
  }

  // ------------------------------------------------ component deletion safety info
  for (const comp of components) {
    const usages = [];
    for (const page of pages) {
      const walk = (nodes) => {
        for (const node of nodes || []) {
          if (node.type === 'componentInstance' && node.props?.componentId === comp.id) usages.push({ kind: 'page', id: page.id, label: page.title });
          if (Array.isArray(node.children)) walk(node.children);
        }
      };
      walk(page.tree);
    }
    for (const other of components) {
      if (other.id === comp.id) continue;
      const walk = (nodes) => {
        for (const node of nodes || []) {
          if (node.type === 'componentInstance' && node.props?.componentId === comp.id) usages.push({ kind: 'component', id: other.id, label: other.name });
          if (Array.isArray(node.children)) walk(node.children);
        }
      };
      walk(other.tree);
    }
    if (usages.length === 0) continue;
  }

  // Sort: severity, code, page, block, message. Dedup identical code+message+target.
  const seen = new Set();
  const unique = [];
  for (const f of findings) {
    const key = `${f.code}|${f.pageId}|${f.blockId}|${f.componentId}|${f.collectionId}|${f.entryId}|${f.fieldId}|${f.assetId}|${f.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(f);
  }
  unique.sort((a, b) => {
    return (
      DOCTOR_SEVERITY_ORDER[a.severity] - DOCTOR_SEVERITY_ORDER[b.severity] ||
      asciiCompare(a.code, b.code) ||
      asciiCompare(a.pageId || '', b.pageId || '') ||
      asciiCompare(a.componentId || '', b.componentId || '') ||
      asciiCompare(a.blockId || '', b.blockId || '') ||
      asciiCompare(a.message, b.message)
    );
  });

  const summary = { error: 0, warning: 0, info: 0 };
  for (const f of unique) {
    if (f.severity === 'ERROR') summary.error += 1;
    else if (f.severity === 'WARNING') summary.warning += 1;
    else summary.info += 1;
  }
  return {
    findings: unique,
    summary,
    errors: unique.filter((f) => f.severity === 'ERROR'),
    warnings: unique.filter((f) => f.severity === 'WARNING'),
  };
}

/** Human description of where a doctor finding points (for the UI). */
export function describeDoctorTarget(site, f) {
  const bits = [];
  const page = f.pageId ? (site.pages || []).find((p) => p.id === f.pageId) : null;
  const comp = f.componentId ? (site.components || []).find((c) => c.id === f.componentId) : null;
  const coll = f.collectionId ? (site.collections || []).find((c) => c.id === f.collectionId) : null;
  if (page) bits.push(`Page: ${page.title || page.id}`);
  if (comp) bits.push(`Component: ${comp.name || comp.id}`);
  if (coll) bits.push(`Collection: ${coll.name || coll.id}`);
  if (f.blockId) bits.push(`Block ${f.blockId}`);
  if (f.entryId) bits.push(`Entry ${f.entryId}`);
  if (f.fieldId) bits.push(`Field ${f.fieldId}`);
  if (f.assetId) bits.push(`Asset ${f.assetId}`);
  return bits.join(' · ') || 'Site';
}

/** Whether every finding that claims a repair has a real, applicable repair type. */
export const SUPPORTED_REPAIR_TYPES = Object.freeze([
  'setHomePage',
  'setPageParent',
  'removeBlock',
  'removeComponentBlock',
  'clearCollectionBinding',
  'clearBlockProp',
  'clearComponentBlockProp',
  'resetStyleValue',
  'createTemplate',
]);

export { BREAKPOINTS };
