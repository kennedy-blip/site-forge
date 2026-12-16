/**
 * SITE-FORGE — Site Integrity Mirror (pure ES2024 JavaScript reference implementation).
 *
 * This module is the browser implementation of the cross-language project
 * auditor. `backend/rust/src/lib.rs` and `backend/go/audit.go` implement the
 * exact same deterministic rules, and `scripts/compare-parity.mjs` fails CI
 * on any divergence against `backend/golden_vectors.json`.
 *
 * Parity constraints honoured here:
 *   - ASCII / code-unit ordering only (never localeCompare).
 *   - No timestamps, random values, platform path functions or floating-point
 *     arithmetic in any finding.
 *   - Findings sorted by (rule_id, subject_id, related_id, message).
 */

export const PARITY_RULES = Object.freeze([
  'MISSING_HOME_PAGE',
  'INVALID_PAGE_SLUG',
  'DANGLING_PAGE_PARENT',
  'DUPLICATE_SIBLING_SLUG',
  'PAGE_PARENT_CYCLE',
  'DANGLING_COMPONENT_REF',
  'COMPONENT_CYCLE',
  'DANGLING_COLLECTION_REF',
  'INVALID_COLLECTION_SLUG',
  'DUPLICATE_COLLECTION_SLUG',
  'INVALID_ENTRY_SLUG',
  'DUPLICATE_ENTRY_SLUG',
  'UNKNOWN_CMS_FIELD',
  'MISSING_REQUIRED_CMS_FIELD',
  'INVALID_CMS_FIELD_TYPE',
  'MISSING_IMAGE_ASSET',
]);

export const CMS_FIELD_TYPES = Object.freeze([
  'text',
  'richText',
  'number',
  'boolean',
  'date',
  'url',
  'image',
]);

export const SAFE_URL_SCHEMES = Object.freeze(['https', 'http', 'mailto', 'tel']);

const RICHTEXT_NODE_TYPES = new Set(['paragraph', 'heading', 'list-item']);

const MESSAGES = Object.freeze({
  MISSING_HOME_PAGE: 'Site home page is missing.',
  INVALID_PAGE_SLUG: 'Page slug is not a valid lowercase ASCII path segment.',
  DANGLING_PAGE_PARENT_NULL: 'Non-home static page has no parent page.',
  DANGLING_PAGE_PARENT_MISSING: 'Page parent does not exist.',
  DUPLICATE_SIBLING_SLUG: 'Sibling pages share the same slug.',
  PAGE_PARENT_CYCLE: 'Page parent chain contains a cycle.',
  DANGLING_COMPONENT_REF_PAGE: 'Page references a component that does not exist.',
  DANGLING_COMPONENT_REF_COMPONENT: 'Component references a component that does not exist.',
  COMPONENT_CYCLE: 'Component dependency cycle detected.',
  DANGLING_COLLECTION_REF: 'Page references a collection that does not exist.',
  INVALID_COLLECTION_SLUG: 'Collection slug is not a valid lowercase ASCII path segment.',
  DUPLICATE_COLLECTION_SLUG: 'Collections share the same slug.',
  INVALID_ENTRY_SLUG: 'Entry slug is not a valid lowercase ASCII path segment.',
  DUPLICATE_ENTRY_SLUG: 'Entries in the same collection share the same slug.',
  UNKNOWN_CMS_FIELD: 'Entry sets a field that is not defined in the collection.',
  MISSING_REQUIRED_CMS_FIELD: 'Required collection field is missing.',
  INVALID_FIELD_DEF_TYPE: 'Collection field uses an unsupported type.',
  INVALID_FIELD_VALUE_TYPE: 'Entry value does not match the field type.',
  MISSING_IMAGE_ASSET: 'Image field references an asset that does not exist.',
});

/** Code-unit (ASCII) comparison — never locale sensitive. */
export function asciiCompare(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function asString(value) {
  return typeof value === 'string' ? value : '';
}

function hasOwn(obj, key) {
  return isPlainObject(obj) && Object.prototype.hasOwnProperty.call(obj, key);
}

/**
 * Breakpoint resolution shared by every implementation.
 *
 * - widthPx must be a non-negative integer, otherwise INVALID_WIDTH.
 * - bounds require integers with 0 <= mobileMaxPx < tabletMaxPx, otherwise INVALID_BOUNDS.
 * - widthPx <= mobileMaxPx -> "mobile"
 * - mobileMaxPx < widthPx <= tabletMaxPx -> "tablet"
 * - widthPx > tabletMaxPx -> "desktop"
 *
 * @returns {{ok: true, breakpoint: 'mobile'|'tablet'|'desktop'} | {ok: false, error: 'INVALID_WIDTH'|'INVALID_BOUNDS'}}
 */
export function resolveBreakpoint(widthPx, mobileMaxPx, tabletMaxPx) {
  if (
    typeof widthPx !== 'number' ||
    !Number.isFinite(widthPx) ||
    !Number.isInteger(widthPx) ||
    widthPx < 0
  ) {
    return { ok: false, error: 'INVALID_WIDTH' };
  }
  if (
    typeof mobileMaxPx !== 'number' ||
    !Number.isFinite(mobileMaxPx) ||
    !Number.isInteger(mobileMaxPx) ||
    typeof tabletMaxPx !== 'number' ||
    !Number.isFinite(tabletMaxPx) ||
    !Number.isInteger(tabletMaxPx) ||
    mobileMaxPx < 0 ||
    tabletMaxPx < 0 ||
    mobileMaxPx >= tabletMaxPx
  ) {
    return { ok: false, error: 'INVALID_BOUNDS' };
  }
  if (widthPx <= mobileMaxPx) return { ok: true, breakpoint: 'mobile' };
  if (widthPx <= tabletMaxPx) return { ok: true, breakpoint: 'tablet' };
  return { ok: true, breakpoint: 'desktop' };
}

/**
 * Slug validity: lowercase ASCII letters, digits and single internal hyphens.
 * The empty string is NOT a valid slug (the home page is accepted separately by
 * the audit, which requires the home slug to be empty).
 */
export function isValidSlug(slug) {
  if (typeof slug !== 'string' || slug.length === 0) return false;
  let prevHyphen = true; // a leading hyphen is invalid
  for (let i = 0; i < slug.length; i += 1) {
    const code = slug.charCodeAt(i);
    if (code >= 97 && code <= 122) {
      prevHyphen = false; // a-z
    } else if (code >= 48 && code <= 57) {
      prevHyphen = false; // 0-9
    } else if (code === 45) {
      if (prevHyphen) return false; // leading or doubled hyphen
      prevHyphen = true;
    } else {
      return false;
    }
  }
  return !prevHyphen; // trailing hyphen invalid
}

/** ISO calendar date (YYYY-MM-DD) with real day bounds, integer math only. */
export function isValidIsoDate(value) {
  if (typeof value !== 'string' || value.length !== 10) return false;
  for (let i = 0; i < 10; i += 1) {
    const code = value.charCodeAt(i);
    if (i === 4 || i === 7) {
      if (code !== 45) return false; // '-'
    } else if (code < 48 || code > 57) {
      return false;
    }
  }
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (month < 1 || month > 12) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return day >= 1 && day <= days;
}

/**
 * URL safety allowlist.
 *   - internal absolute paths: "/..." (never "//" or backslashes)
 *   - fragments: "#..."
 *   - allowlisted schemes: https:, http:, mailto:, tel: (case-insensitive)
 *   - everything else (javascript:, data:, vbscript:, file:, //host) is rejected
 */
export function isSafeUrl(value) {
  if (typeof value !== 'string' || value.length === 0) return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false; // control chars
  }
  if (value.trim() !== value) return false; // no leading/trailing whitespace
  if (/\s/.test(value)) return false;
  // Defense in depth: reject markup/quote characters so a URL can never break
  // out of an attribute context even before escaping is applied.
  if (/["'<>`\\]/.test(value)) return false;
  if (value.startsWith('#')) return value.length > 1;
  if (value.startsWith('//')) return false;
  if (value.startsWith('/')) return true;
  const match = /^([A-Za-z][A-Za-z0-9+.-]*):(.*)$/.exec(value);
  if (!match) return false;
  const scheme = match[1].toLowerCase();
  if (!SAFE_URL_SCHEMES.includes(scheme)) return false;
  return match[2].length > 0;
}

function isRichTextValue(value) {
  if (typeof value === 'string') return true;
  if (!Array.isArray(value)) return false;
  for (const item of value) {
    if (!isPlainObject(item)) return false;
    if (typeof item.text !== 'string') return false;
    if (hasOwn(item, 'type') && item.type !== undefined) {
      if (typeof item.type !== 'string' || !RICHTEXT_NODE_TYPES.has(item.type)) return false;
    }
  }
  return true;
}

function makeFinding(ruleId, subjectId, relatedId, message, severity = 'ERROR') {
  return {
    rule_id: ruleId,
    subject_id: subjectId,
    related_id: relatedId,
    severity,
    message,
  };
}

function sortFindings(findings) {
  findings.sort((a, b) => {
    return (
      asciiCompare(a.rule_id, b.rule_id) ||
      asciiCompare(a.subject_id, b.subject_id) ||
      asciiCompare(a.related_id, b.related_id) ||
      asciiCompare(a.message, b.message)
    );
  });
  return findings;
}

/** Deterministic DFS over single-parent page links, reporting back edges. */
function detectPageParentCycles(pages, pageById, findings) {
  const ids = pages.map((p) => asString(p.id)).filter((id) => id.length > 0);
  const uniqueIds = Array.from(new Set(ids)).sort(asciiCompare);
  const state = new Map(); // 0/undefined unvisited, 1 in-stack, 2 done
  const visit = (id) => {
    state.set(id, 1);
    const page = pageById.get(id);
    let parent = null;
    if (page && page.parentPageId !== null && page.parentPageId !== undefined) {
      const parentId = String(page.parentPageId);
      if (pageById.has(parentId)) parent = parentId;
    }
    if (parent !== null) {
      const st = state.get(parent) || 0;
      if (st === 0) {
        visit(parent);
      } else if (st === 1) {
        findings.push(
          makeFinding('PAGE_PARENT_CYCLE', id, parent, MESSAGES.PAGE_PARENT_CYCLE)
        );
      }
    }
    state.set(id, 2);
  };
  for (const id of uniqueIds) {
    if ((state.get(id) || 0) === 0) visit(id);
  }
}

/** Deterministic DFS over component dependency graphs, reporting back edges. */
function detectComponentCycles(components, componentIds, findings) {
  const neighbors = new Map();
  for (const comp of components) {
    const id = asString(comp.id);
    const refs = asArray(comp.componentRefs)
      .filter((r) => typeof r === 'string' && componentIds.has(r))
      .filter((r, idx, arr) => arr.indexOf(r) === idx)
      .sort(asciiCompare);
    neighbors.set(id, refs);
  }
  const ids = Array.from(componentIds).sort(asciiCompare);
  const state = new Map();
  const visit = (id) => {
    state.set(id, 1);
    const next = neighbors.get(id) || [];
    for (const neighbor of next) {
      const st = state.get(neighbor) || 0;
      if (st === 0) {
        visit(neighbor);
      } else if (st === 1) {
        findings.push(
          makeFinding('COMPONENT_CYCLE', id, neighbor, MESSAGES.COMPONENT_CYCLE)
        );
      }
    }
    state.set(id, 2);
  };
  for (const id of ids) {
    if ((state.get(id) || 0) === 0) visit(id);
  }
}

/**
 * Audit a normalized site projection.
 *
 * @param {object} projection
 * @returns {{rule_id: string, subject_id: string, related_id: string, severity: string, message: string}[]}
 */
export function auditSiteProjection(projection) {
  const proj = isPlainObject(projection) ? projection : {};
  const findings = [];

  const homePageId = asString(proj.homePageId);
  const assetIds = new Set(
    asArray(proj.assetIds).filter((id) => typeof id === 'string')
  );

  const pages = asArray(proj.pages).filter(isPlainObject);
  const components = asArray(proj.components).filter(isPlainObject);
  const collections = asArray(proj.collections).filter(isPlainObject);

  const pageById = new Map();
  for (const page of pages) {
    const id = asString(page.id);
    if (id.length > 0) pageById.set(id, page);
  }
  const componentIds = new Set();
  for (const comp of components) {
    const id = asString(comp.id);
    if (id.length > 0) componentIds.add(id);
  }
  const collectionIds = new Set();
  for (const coll of collections) {
    const id = asString(coll.id);
    if (id.length > 0) collectionIds.add(id);
  }

  // ---------------------------------------------------------------- pages
  if (homePageId.length === 0 || !pageById.has(homePageId)) {
    findings.push(
      makeFinding('MISSING_HOME_PAGE', homePageId, '', MESSAGES.MISSING_HOME_PAGE)
    );
  }

  for (const page of pages) {
    const id = asString(page.id);
    const kind = typeof page.kind === 'string' ? page.kind : 'static';
    if (kind !== 'static') continue; // collection templates have no slug/parent

    const slug = typeof page.slug === 'string' ? page.slug : '';
    const parent = page.parentPageId === undefined ? null : page.parentPageId;

    if (id === homePageId) {
      if (slug !== '') {
        findings.push(
          makeFinding('INVALID_PAGE_SLUG', id, '', MESSAGES.INVALID_PAGE_SLUG)
        );
      }
      if (parent !== null) {
        const parentId = typeof parent === 'string' ? parent : String(parent);
        if (!pageById.has(parentId)) {
          findings.push(
            makeFinding(
              'DANGLING_PAGE_PARENT',
              id,
              parentId,
              MESSAGES.DANGLING_PAGE_PARENT_MISSING
            )
          );
        }
      }
    } else {
      if (!isValidSlug(slug)) {
        findings.push(
          makeFinding('INVALID_PAGE_SLUG', id, '', MESSAGES.INVALID_PAGE_SLUG)
        );
      }
      if (parent === null) {
        findings.push(
          makeFinding(
            'DANGLING_PAGE_PARENT',
            id,
            '',
            MESSAGES.DANGLING_PAGE_PARENT_NULL
          )
        );
      } else {
        const parentId = typeof parent === 'string' ? parent : String(parent);
        if (!pageById.has(parentId)) {
          findings.push(
            makeFinding(
              'DANGLING_PAGE_PARENT',
              id,
              parentId,
              MESSAGES.DANGLING_PAGE_PARENT_MISSING
            )
          );
        }
      }
    }
  }

  // ------------------------------------------- duplicate sibling page slugs
  {
    const groups = new Map(); // key -> ids
    for (const page of pages) {
      const id = asString(page.id);
      const kind = typeof page.kind === 'string' ? page.kind : 'static';
      if (kind !== 'static' || id === homePageId) continue;
      const slug = typeof page.slug === 'string' ? page.slug : '';
      if (slug.length === 0) continue;
      const parent = page.parentPageId;
      const parentKey = typeof parent === 'string' && parent.length > 0 ? parent : '';
      const key = parentKey + '\u0000' + slug;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(id);
    }
    for (const ids of groups.values()) {
      if (ids.length < 2) continue;
      const sorted = ids.slice().sort(asciiCompare);
      const first = sorted[0];
      for (let i = 1; i < sorted.length; i += 1) {
        findings.push(
          makeFinding('DUPLICATE_SIBLING_SLUG', sorted[i], first, MESSAGES.DUPLICATE_SIBLING_SLUG)
        );
      }
    }
  }

  // ------------------------------------------------------ page parent cycle
  detectPageParentCycles(pages, pageById, findings);

  // -------------------------------------------------- component references
  for (const page of pages) {
    const id = asString(page.id);
    for (const ref of asArray(page.componentRefs)) {
      if (typeof ref !== 'string') continue;
      if (!componentIds.has(ref)) {
        findings.push(
          makeFinding('DANGLING_COMPONENT_REF', id, ref, MESSAGES.DANGLING_COMPONENT_REF_PAGE)
        );
      }
    }
  }
  for (const comp of components) {
    const id = asString(comp.id);
    for (const ref of asArray(comp.componentRefs)) {
      if (typeof ref !== 'string') continue;
      if (!componentIds.has(ref)) {
        findings.push(
          makeFinding(
            'DANGLING_COMPONENT_REF',
            id,
            ref,
            MESSAGES.DANGLING_COMPONENT_REF_COMPONENT
          )
        );
      }
    }
  }

  // ------------------------------------------------------ component cycles
  detectComponentCycles(components, componentIds, findings);

  // -------------------------------------------------- collection references
  for (const page of pages) {
    const id = asString(page.id);
    for (const ref of asArray(page.collectionRefs)) {
      if (typeof ref !== 'string') continue;
      if (!collectionIds.has(ref)) {
        findings.push(
          makeFinding('DANGLING_COLLECTION_REF', id, ref, MESSAGES.DANGLING_COLLECTION_REF)
        );
      }
    }
  }

  // ------------------------------------------------------------- collections
  for (const coll of collections) {
    const collId = asString(coll.id);
    const collSlug = typeof coll.slug === 'string' ? coll.slug : '';
    if (!isValidSlug(collSlug)) {
      findings.push(
        makeFinding('INVALID_COLLECTION_SLUG', collId, '', MESSAGES.INVALID_COLLECTION_SLUG)
      );
    }

    const fields = asArray(coll.fields).filter(isPlainObject);
    const fieldById = new Map();
    for (const field of fields) {
      const fid = asString(field.id);
      if (fid.length > 0 && !fieldById.has(fid)) fieldById.set(fid, field);
    }

    for (const field of fields) {
      const fid = asString(field.id);
      const ftype = typeof field.type === 'string' ? field.type : '';
      if (!CMS_FIELD_TYPES.includes(ftype)) {
        findings.push(
          makeFinding('INVALID_CMS_FIELD_TYPE', collId, fid, MESSAGES.INVALID_FIELD_DEF_TYPE)
        );
      }
    }

    const entries = asArray(coll.entries).filter(isPlainObject);

    // entry slug validity
    for (const entry of entries) {
      const entryId = asString(entry.id);
      const entrySlug = typeof entry.slug === 'string' ? entry.slug : '';
      if (!isValidSlug(entrySlug)) {
        findings.push(
          makeFinding('INVALID_ENTRY_SLUG', entryId, collId, MESSAGES.INVALID_ENTRY_SLUG)
        );
      }
    }

    // duplicate entry slugs within this collection (scope: non-empty slugs)
    {
      const groups = new Map();
      for (const entry of entries) {
        const entryId = asString(entry.id);
        const entrySlug = typeof entry.slug === 'string' ? entry.slug : '';
        if (entrySlug.length === 0) continue;
        if (!groups.has(entrySlug)) groups.set(entrySlug, []);
        groups.get(entrySlug).push(entryId);
      }
      for (const ids of groups.values()) {
        if (ids.length < 2) continue;
        const sorted = ids.slice().sort(asciiCompare);
        const first = sorted[0];
        for (let i = 1; i < sorted.length; i += 1) {
          findings.push(
            makeFinding('DUPLICATE_ENTRY_SLUG', sorted[i], first, MESSAGES.DUPLICATE_ENTRY_SLUG)
          );
        }
      }
    }

    // entry values
    for (const entry of entries) {
      const entryId = asString(entry.id);
      const values = isPlainObject(entry.values) ? entry.values : {};

      const keys = Object.keys(values).sort(asciiCompare);
      for (const key of keys) {
        if (!fieldById.has(key)) {
          findings.push(
            makeFinding('UNKNOWN_CMS_FIELD', entryId, key, MESSAGES.UNKNOWN_CMS_FIELD)
          );
        }
      }

      for (const field of fields) {
        const fid = asString(field.id);
        const ftype = typeof field.type === 'string' ? field.type : '';
        if (!CMS_FIELD_TYPES.includes(ftype)) continue; // unsupported schema type reported above
        const required = field.required === true;
        const present = hasOwn(values, fid) && values[fid] !== null && values[fid] !== undefined;
        if (!present) {
          if (required) {
            findings.push(
              makeFinding(
                'MISSING_REQUIRED_CMS_FIELD',
                entryId,
                fid,
                MESSAGES.MISSING_REQUIRED_CMS_FIELD
              )
            );
          }
          continue;
        }
        const value = values[fid];
        if (value === '') {
          // Empty string is an unset value.
          if (required) {
            findings.push(
              makeFinding(
                'MISSING_REQUIRED_CMS_FIELD',
                entryId,
                fid,
                MESSAGES.MISSING_REQUIRED_CMS_FIELD
              )
            );
          }
          continue;
        }

        let ok = true;
        if (ftype === 'text') {
          ok = typeof value === 'string';
        } else if (ftype === 'richText') {
          ok = isRichTextValue(value);
        } else if (ftype === 'number') {
          ok = typeof value === 'number' && Number.isFinite(value);
        } else if (ftype === 'boolean') {
          ok = typeof value === 'boolean';
        } else if (ftype === 'date') {
          ok = isValidIsoDate(value);
        } else if (ftype === 'url') {
          ok = isSafeUrl(value);
        } else if (ftype === 'image') {
          if (typeof value !== 'string') {
            ok = false;
          } else if (!assetIds.has(value)) {
            findings.push(
              makeFinding('MISSING_IMAGE_ASSET', entryId, value, MESSAGES.MISSING_IMAGE_ASSET)
            );
          }
        }
        if (!ok) {
          findings.push(
            makeFinding(
              'INVALID_CMS_FIELD_TYPE',
              entryId,
              fid,
              MESSAGES.INVALID_FIELD_VALUE_TYPE
            )
          );
        }
      }
    }
  }

  // ------------------------------------------- duplicate collection slugs
  {
    const groups = new Map();
    for (const coll of collections) {
      const collId = asString(coll.id);
      const collSlug = typeof coll.slug === 'string' ? coll.slug : '';
      if (collSlug.length === 0) continue;
      if (!groups.has(collSlug)) groups.set(collSlug, []);
      groups.get(collSlug).push(collId);
    }
    for (const ids of groups.values()) {
      if (ids.length < 2) continue;
      const sorted = ids.slice().sort(asciiCompare);
      const first = sorted[0];
      for (let i = 1; i < sorted.length; i += 1) {
        findings.push(
          makeFinding(
            'DUPLICATE_COLLECTION_SLUG',
            sorted[i],
            first,
            MESSAGES.DUPLICATE_COLLECTION_SLUG
          )
        );
      }
    }
  }

  return sortFindings(findings);
}

/**
 * Build the normalized audit projection from a live site project object.
 * Used by the app (SiteIntegrityDoctor / admin) and by tests.
 */
export function buildSiteProjection(site) {
  const project = isPlainObject(site) ? site : {};
  const pagesIn = asArray(project.pages).filter(isPlainObject);
  const componentsIn = asArray(project.components).filter(isPlainObject);
  const collectionsIn = asArray(project.collections).filter(isPlainObject);

  const pages = pagesIn.map((page) => {
    const componentRefs = [];
    const collectionRefs = [];
    if (typeof page.collectionId === 'string' && page.collectionId.length > 0) {
      collectionRefs.push(page.collectionId);
    }
    const walk = (nodes) => {
      for (const node of asArray(nodes)) {
        if (!isPlainObject(node)) continue;
        const props = isPlainObject(node.props) ? node.props : {};
        if (node.type === 'componentInstance' && typeof props.componentId === 'string') {
          if (!componentRefs.includes(props.componentId)) componentRefs.push(props.componentId);
        }
        if (node.type === 'collectionList' && typeof props.collectionId === 'string') {
          if (!collectionRefs.includes(props.collectionId)) collectionRefs.push(props.collectionId);
        }
        if (Array.isArray(node.children)) walk(node.children);
      }
    };
    walk(page.tree);
    return {
      id: asString(page.id),
      kind: typeof page.kind === 'string' ? page.kind : 'static',
      slug: typeof page.slug === 'string' ? page.slug : '',
      parentPageId: page.parentPageId === undefined ? null : page.parentPageId,
      componentRefs,
      collectionRefs,
    };
  });

  const components = componentsIn.map((comp) => {
    const refs = [];
    const walk = (nodes) => {
      for (const node of asArray(nodes)) {
        if (!isPlainObject(node)) continue;
        const props = isPlainObject(node.props) ? node.props : {};
        if (node.type === 'componentInstance' && typeof props.componentId === 'string') {
          if (!refs.includes(props.componentId)) refs.push(props.componentId);
        }
        if (Array.isArray(node.children)) walk(node.children);
      }
    };
    walk(comp.tree);
    return { id: asString(comp.id), componentRefs: refs };
  });

  const collections = collectionsIn.map((coll) => ({
    id: asString(coll.id),
    slug: typeof coll.slug === 'string' ? coll.slug : '',
    fields: asArray(coll.fields)
      .filter(isPlainObject)
      .map((field) => ({
        id: asString(field.id),
        type: typeof field.type === 'string' ? field.type : '',
        required: field.required === true,
      })),
    entries: asArray(coll.entries)
      .filter(isPlainObject)
      .map((entry) => ({
        id: asString(entry.id),
        slug: typeof entry.slug === 'string' ? entry.slug : '',
        values: isPlainObject(entry.values) ? entry.values : {},
      })),
  }));

  const assetIds = [];
  if (Array.isArray(project.assets)) {
    for (const asset of project.assets) {
      if (isPlainObject(asset) && typeof asset.id === 'string') assetIds.push(asset.id);
    }
  } else if (isPlainObject(project.assets)) {
    for (const id of Object.keys(project.assets).sort(asciiCompare)) assetIds.push(id);
  }

  return {
    homePageId: asString(project.homePageId),
    assetIds,
    pages,
    components,
    collections,
  };
}
