/**
 * SITE-FORGE — DemoSite.
 *
 * Builds the editable "Field Notes" demo project created on first run:
 *   - a home page, an about page, and a collection listing
 *   - a reusable navigation component and a reusable article card component
 *   - a small CMS collection (Articles) with sample entries and a detail template
 *   - locally generated PNG illustrations (rasterised in JavaScript, no remote
 *     images, no network)
 *   - mobile navigation responsive overrides and working internal links
 *
 * The demo flows through the exact same editor, CMS, preview, validation and
 * export paths as any user project. It is labelled GENERATED DEMO everywhere
 * it appears.
 */
import { createBlock, validateStylePatch, BREAKPOINTS } from './SiteSchema.js';
import { sha256Hex, utf8Encode, bytesToBase64 } from './CanonicalSitePack.js';
import { zlibSync } from 'fflate';

export const DEMO_MARKER = 'GENERATED DEMO';
export const DEMO_SITE_ID = 'site_field_notes_demo';

/* ------------------------------------------------------------------ */
/* Tiny deterministic PNG encoder (zlib stored blocks + CRC32)         */
/* ------------------------------------------------------------------ */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function u32be(n) {
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}

function pngChunk(type, data) {
  const typeBytes = utf8Encode(type);
  const length = u32be(data.length);
  const crcInput = new Uint8Array(4 + data.length);
  crcInput.set(typeBytes, 0);
  crcInput.set(data, 4);
  const crc = u32be(crc32(crcInput));
  const out = new Uint8Array(4 + 4 + data.length + 4);
  out.set(length, 0);
  out.set(typeBytes, 4);
  out.set(data, 8);
  out.set(crc, 8 + data.length);
  return out;
}

/**
 * Encode RGBA pixels (Uint8Array width*height*4) as a PNG.
 *
 * Rows use the Sub filter (predictor from the pixel to the left) and the
 * resulting stream is deflated with fflate's zlib — deterministic for a given
 * input, so generated assets have stable SHA-256 hashes across runs.
 */
export function encodePng(width, height, rgba) {
  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = new Uint8Array(13);
  ihdr.set(u32be(width), 0);
  ihdr.set(u32be(height), 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const bpp = 4;
  const rowBytes = width * bpp;
  const stride = rowBytes + 1;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y += 1) {
    const inRow = y * rowBytes;
    const outRow = y * stride;
    raw[outRow] = 1; // Sub filter
    for (let x = 0; x < rowBytes; x += 1) {
      const cur = rgba[inRow + x];
      const left = x >= bpp ? rgba[inRow + x - bpp] : 0;
      raw[outRow + 1 + x] = (cur - left) & 0xff;
    }
  }

  // zlib-wrapped deflate stream (level 9 for small assets, deterministic).
  const zlibData = zlibSync(raw, { level: 9 });

  // Split IDAT at 32 KiB boundaries for broad decoder compatibility.
  const idatSize = 32768;
  const parts = [signature, pngChunk('IHDR', ihdr)];
  for (let i = 0; i < zlibData.length; i += idatSize) {
    parts.push(pngChunk('IDAT', zlibData.subarray(i, Math.min(zlibData.length, i + idatSize))));
  }
  parts.push(pngChunk('IEND', new Uint8Array(0)));
  const total = parts.reduce((sum, c) => sum + c.length, 0);
  const png = new Uint8Array(total);
  let offset = 0;
  for (const c of parts) {
    png.set(c, offset);
    offset += c.length;
  }
  return png;
}

/* ------------------------------------------------------------------ */
/* Illustration painters (local raster art, deterministic)             */
/* ------------------------------------------------------------------ */

function hexToRgb(hex) {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

function mix(a, b, t) {
  return a.map((v, i) => Math.round(v + (b[i] - v) * t));
}

function hash2(x, y, seed) {
  let h = (x * 374761393 + y * 668265263 + seed * 144665) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  h = h ^ (h >>> 16);
  return ((h >>> 0) % 10000) / 10000;
}

/**
 * Paint a "Field Notes" illustration: layered hills, sun, contour lines.
 * @param {number} width
 * @param {number} height
 * @param {'meadow'|'dusk'|'ridge'|'harvest'} palette
 */
export function paintFieldIllustration(width, height, palette = 'meadow') {
  const palettes = {
    meadow: { skyTop: '#0f1b22', skyBottom: '#26433f', sun: '#e9c46a', hills: ['#1d3534', '#26433f', '#31584d', '#447a68'], ink: '#fffdf8' },
    dusk: { skyTop: '#1b1226', skyBottom: '#5a2e3a', sun: '#f4a261', hills: ['#2d1e34', '#41293f', '#5a3548', '#7a4b55'], ink: '#fffdf8' },
    ridge: { skyTop: '#101a2b', skyBottom: '#274060', sun: '#f2e8cf', hills: ['#1b2c44', '#26405c', '#35607a', '#6a9a9a'], ink: '#fffdf8' },
    harvest: { skyTop: '#241a10', skyBottom: '#6b4a22', sun: '#ffd166', hills: ['#3a2a15', '#573f1d', '#7a5a26', '#c08a3e'], ink: '#fffdf8' },
  };
  const p = palettes[palette] || palettes.meadow;
  const skyTop = hexToRgb(p.skyTop);
  const skyBottom = hexToRgb(p.skyBottom);
  const sunColor = hexToRgb(p.sun);
  const hillColors = p.hills.map(hexToRgb);
  const rgba = new Uint8Array(width * height * 4);
  const sunX = width * (palette === 'dusk' ? 0.72 : 0.26);
  const sunY = height * (palette === 'dusk' ? 0.3 : 0.24);
  const sunR = Math.min(width, height) * 0.11;

  // Precompute hill ridge heights as sums of sines (deterministic).
  const ridgeY = hillColors.map((_, layer) => {
    const base = height * (0.52 + layer * 0.1);
    const amp = height * (0.05 + layer * 0.012);
    return (x) => base
      - Math.sin((x / width) * Math.PI * (1.2 + layer * 0.7) + layer * 1.3) * amp
      - Math.sin((x / width) * Math.PI * (3.1 + layer * 0.4) + layer * 2.1) * amp * 0.35;
  });

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const tSky = y / height;
      let color = mix(skyTop, skyBottom, Math.pow(tSky, 1.2));
      // Stars / grain in the sky.
      if (tSky < 0.5 && hash2(x, y, 7) > 0.9965) color = mix(color, [255, 255, 255], 0.55);
      // Sun with soft glow.
      const dx = x - sunX;
      const dy = y - sunY;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist < sunR * 2.4) {
        const glow = Math.max(0, 1 - dist / (sunR * 2.4));
        color = mix(color, sunColor, glow * glow * 0.55);
      }
      if (dist < sunR) color = mix(color, sunColor, 0.95);
      // Hills from back to front.
      for (let layer = hillColors.length - 1; layer >= 0; layer -= 1) {
        const line = ridgeY[layer](x);
        if (y >= line) {
          const depth = Math.min(1, (y - line) / (height - line + 1));
          let hill = mix(hillColors[layer], mix(hillColors[layer], [8, 10, 14], 0.35), depth);
          // Contour stripes near ridge line.
          const band = Math.sin((y - line) * 0.09 + layer) > 0.86 ? 0.16 : 0;
          if (band) hill = mix(hill, sunColor, band * 0.5);
          hill = mix(hill, color, 0.06 * layer);
          color = hill;
        }
      }
      // Grass-like texture flecks near the bottom.
      if (tSky > 0.82 && hash2(x, y, 21) > 0.985) color = mix(color, sunColor, 0.22);
      const o = (y * width + x) * 4;
      rgba[o] = color[0];
      rgba[o + 1] = color[1];
      rgba[o + 2] = color[2];
      rgba[o + 3] = 255;
    }
  }
  return encodePng(width, height, rgba);
}

/** Paint the SITE-FORGE mark as a PNG (compass-like sigil on dark ground). */
export function paintSiteForgeMark(size = 128) {
  const rgba = new Uint8Array(size * size * 4);
  const c = (size - 1) / 2;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const nx = (x - c) / c;
      const ny = (y - c) / c;
      const r = Math.sqrt(nx * nx + ny * ny);
      let color = [8, 11, 18];
      // ring
      if (r > 0.72 && r < 0.86) color = [68, 122, 104];
      if (r > 0.78 && r < 0.8) color = [233, 196, 106];
      // four-point compass star
      const star = Math.max(0, 1 - (Math.abs(nx) + Math.abs(ny) * 0.24) * 3.4) + Math.max(0, 1 - (Math.abs(ny) + Math.abs(nx) * 0.24) * 3.4);
      if (star > 0.22) color = mix([68, 122, 104], [233, 196, 106], Math.min(1, star));
      // center hub
      if (r < 0.14) color = [255, 253, 248];
      const o = (y * size + x) * 4;
      rgba[o] = color[0];
      rgba[o + 1] = color[1];
      rgba[o + 2] = color[2];
      rgba[o + 3] = 255;
    }
  }
  return encodePng(size, size, rgba);
}

/* ------------------------------------------------------------------ */
/* Style helpers                                                       */
/* ------------------------------------------------------------------ */

function styles(desktop = {}, tablet = {}, mobile = {}) {
  const out = { desktop: {}, tablet: {}, mobile: {} };
  for (const [bp, patch] of [['desktop', desktop], ['tablet', tablet], ['mobile', mobile]]) {
    const res = validateStylePatch(patch);
    out[bp] = res.patch;
  }
  return out;
}

function block(type, props, styleSet, opts = {}) {
  const node = createBlock(type, props, opts);
  if (styleSet) node.styles = styleSet;
  return node;
}

/* ------------------------------------------------------------------ */
/* Demo asset records                                                  */
/* ------------------------------------------------------------------ */

function makeAsset(id, filename, mime, bytes, width, height, attribution) {
  return {
    id,
    filename,
    mime,
    bytes: bytes.length,
    sha256: sha256Hex(bytes),
    width,
    height,
    attribution,
    createdAt: 0,
    data: bytes,
  };
}

export function buildDemoAssets() {
  const hero = paintFieldIllustration(640, 360, 'meadow');
  const cover1 = paintFieldIllustration(480, 270, 'dusk');
  const cover2 = paintFieldIllustration(480, 270, 'ridge');
  const cover3 = paintFieldIllustration(480, 270, 'harvest');
  const mark = paintSiteForgeMark(96);
  return [
    makeAsset('asset_demo_hero', 'field-notes-hero.png', 'image/png', hero, 640, 360, 'SITE-FORGE generated illustration (local raster art)'),
    makeAsset('asset_demo_cover_1', 'note-cover-dusk.png', 'image/png', cover1, 480, 270, 'SITE-FORGE generated illustration (local raster art)'),
    makeAsset('asset_demo_cover_2', 'note-cover-ridge.png', 'image/png', cover2, 480, 270, 'SITE-FORGE generated illustration (local raster art)'),
    makeAsset('asset_demo_cover_3', 'note-cover-harvest.png', 'image/png', cover3, 480, 270, 'SITE-FORGE generated illustration (local raster art)'),
    makeAsset('asset_demo_mark', 'siteforge-mark.png', 'image/png', mark, 96, 96, 'SITE-FORGE mark (local raster art)'),
  ];
}

/* ------------------------------------------------------------------ */
/* Demo project                                                        */
/* ------------------------------------------------------------------ */

/**
 * Build the complete "Field Notes" demo project.
 * @returns {{site: object, assets: Array<{id, filename, mime, bytes, sha256, width, height, attribution, createdAt, data}>}}
 */
export function buildDemoSite() {
  const assets = buildDemoAssets();
  const siteId = DEMO_SITE_ID;
  const homeId = 'page_demo_home';
  const aboutId = 'page_demo_about';
  const articlesId = 'page_demo_articles';
  const templateId = 'page_demo_article_template';
  const navComponentId = 'component_demo_nav';
  const cardComponentId = 'component_demo_card';
  const collectionId = 'collection_demo_articles';

  const site = {
    schemaVersion: 1,
    id: siteId,
    title: 'Field Notes',
    homePageId: homeId,
    createdAt: 0,
    updatedAt: 0,
    revision: 1,
    locale: 'en',
    baseUrl: '',
    breakpoints: { mobileMaxPx: 767, tabletMaxPx: 1023 },
    tokens: {
      colors: {
        ink: '#1d2730',
        paper: '#fffdf8',
        accent: '#3b6d5d',
        muted: '#5c6b78',
        surface: '#f1ece0',
        line: '#d8d0bd',
      },
      fonts: { body: 'system-ui', heading: 'system-ui' },
      spacingPx: { xs: 8, sm: 16, md: 24, lg: 40, xl: 64 },
      maxContentWidthPx: 1120,
    },
    demo: true,
    demoLabel: DEMO_MARKER,
    assistMode: 'guided',
    theme: 'obsidian',
    role: 'standard',
    assets: assets.map(({ data, ...meta }) => meta),
    components: [
      {
        id: navComponentId,
        siteId,
        name: 'Field Notes Navigation',
        description: 'Shared header with brand, page links and a collapsible mobile menu.',
        props: [
          { id: 'brand', type: 'text', default: 'Field Notes' },
        ],
        tree: [
          block('navigation', {
            brand: '{{brand}}',
            collapsible: true,
            links: [
              { label: 'Home', href: '/' },
              { label: 'About', href: '/about/' },
              { label: 'Articles', href: '/articles/' },
            ],
          }, styles(
            { paddingPx: 0, backgroundToken: 'paper', borderToken: 'line' },
            { paddingPx: 0 },
            { paddingPx: 0 }
          ), { id: 'blk_demo_nav_header' }),
        ],
      },
      {
        id: cardComponentId,
        siteId,
        name: 'Article Card',
        description: 'Reusable card with title, summary and a link to the detail page.',
        props: [
          { id: 'title', type: 'text', default: 'Untitled note' },
          { id: 'summary', type: 'text', default: 'A short summary of the note.' },
          { id: 'href', type: 'url', default: '/' },
          { id: 'linkLabel', type: 'text', default: 'Read the note' },
        ],
        tree: [
          block('stack', {
            // container
          }, styles(
            { display: 'flex', flexDirection: 'column', gapPx: 12, paddingPx: 24, backgroundToken: 'surface', borderToken: 'line', borderRadiusPx: 16 },
            { gapPx: 10, paddingPx: 20 },
            { gapPx: 8, paddingPx: 16 }
          ), { id: 'blk_demo_card_stack' }),
        ],
      },
    ],
    collections: [
      {
        id: collectionId,
        siteId,
        name: 'Articles',
        slug: 'articles',
        fields: [
          { id: 'title', label: 'Title', type: 'text', required: true },
          { id: 'summary', label: 'Summary', type: 'richText', required: false },
          { id: 'cover', label: 'Cover Image', type: 'image', required: false },
          { id: 'publishedDate', label: 'Published Date', type: 'date', required: false },
        ],
        entries: [
          {
            id: 'entry_demo_1',
            slug: 'first-note',
            published: true,
            values: {
              title: 'First Note: Why Local-First',
              summary: [
                { type: 'paragraph', text: 'Notes written offline keep working when the network disappears.' },
                { type: 'list-item', text: 'Everything lives in your browser vault.' },
                { type: 'list-item', text: 'Exports are plain files you own.' },
              ],
              cover: 'asset_demo_cover_1',
              publishedDate: '2026-01-15',
            },
          },
          {
            id: 'entry_demo_2',
            slug: 'second-note',
            published: true,
            values: {
              title: 'Second Note: Blocks Over Markup',
              summary: [{ type: 'paragraph', text: 'Structured blocks keep pages safe, accessible and exportable.' }],
              cover: 'asset_demo_cover_2',
              publishedDate: '2026-02-03',
            },
          },
          {
            id: 'entry_demo_3',
            slug: 'third-note',
            published: true,
            values: {
              title: 'Third Note: Designing at Three Widths',
              summary: [{ type: 'paragraph', text: 'Mobile, tablet and desktop overrides keep layouts honest.' }],
              cover: 'asset_demo_cover_3',
              publishedDate: '2026-02-20',
            },
          },
        ],
      },
    ],
    pages: [],
  };

  // The Article Card component tree is completed here so it can reference CMS content and buttons.
  const card = site.components.find((c) => c.id === cardComponentId);
  const cardStack = card.tree[0];
  cardStack.children = [
    block('heading', { text: '{{title}}', level: 3 }, styles({ fontSizeMilli: 22000, textToken: 'ink' }), { id: 'blk_demo_card_title' }),
    block('paragraph', { text: '{{summary}}' }, styles({ textToken: 'muted' }), { id: 'blk_demo_card_summary' }),
    block('link', { label: '{{linkLabel}}', href: '{{href}}' }, styles({ textToken: 'accent' }), { id: 'blk_demo_card_link' }),
  ];

  // The demo uses stable IDs for repeatable tests/exports.
  const navHome = block('componentInstance', { componentId: navComponentId, overrides: { brand: 'Field Notes' } }, styles({ paddingPx: 20 }, { paddingPx: 16 }, { paddingPx: 12 }), { id: 'blk_demo_home_nav' });
  const navAbout = block('componentInstance', { componentId: navComponentId, overrides: { brand: 'Field Notes' } }, styles({ paddingPx: 20 }), { id: 'blk_demo_about_nav' });
  const navArticles = block('componentInstance', { componentId: navComponentId, overrides: { brand: 'Field Notes' } }, styles({ paddingPx: 20 }), { id: 'blk_demo_articles_nav' });
  const navTemplate = block('componentInstance', { componentId: navComponentId, overrides: { brand: 'Field Notes' } }, styles({ paddingPx: 20 }), { id: 'blk_demo_template_nav' });

  // ------------------------------------------------------------ home page
  const heroSection = block('section', {}, styles(
    { paddingPx: 64, backgroundToken: 'surface', borderToken: 'line' },
    { paddingPx: 40 },
    { paddingPx: 24 }
  ), { id: 'blk_demo_home_hero' });
  heroSection.children = [
    block('grid', {}, styles(
      { display: 'grid', gridColumns: 2, gapPx: 40, alignItems: 'center' },
      { gridColumns: 2, gapPx: 24 },
      { gridColumns: 1, gapPx: 20 }
    ), { id: 'blk_demo_home_hero_grid' }),
  ];
  const heroGrid = heroSection.children[0];
  const heroStack = block('stack', {}, styles(
    { display: 'flex', flexDirection: 'column', gapPx: 16 },
    { gapPx: 12 },
    { gapPx: 12 }
  ), { id: 'blk_demo_home_hero_stack' });
  heroStack.children = [
    block('paragraph', { text: 'GENERATED DEMO · Field Notes' }, styles({ textToken: 'accent', fontWeight: 600, fontSizeMilli: 14000 }), { id: 'blk_demo_home_kicker' }),
    block('heading', { text: 'Notes from the field, built offline.', level: 1 }, styles({ fontSizeMilli: 44000, lineHeightMilli: 1150 }, { fontSizeMilli: 36000 }, { fontSizeMilli: 30000 }), { id: 'blk_demo_home_title' }),
    block('paragraph', { text: 'A local-first journal about building calm, accessible websites. Everything on this page is editable in SITE-FORGE and exports as plain static files.' }, styles({ fontSizeMilli: 18000, textToken: 'muted' }, {}, { fontSizeMilli: 16500 }), { id: 'blk_demo_home_lede' }),
    block('button', { label: 'Read the articles', href: '/articles/', variant: 'primary' }, styles({ borderRadiusPx: 12 }), { id: 'blk_demo_home_cta' }),
    block('link', { label: 'About this notebook', href: '/about/' }, styles({}), { id: 'blk_demo_home_about_link' }),
  ];
  const heroImage = block('image', {
    assetId: 'asset_demo_hero',
    alt: 'Illustration of layered hills beneath a low sun',
    caption: 'Generated local illustration — no remote images.',
  }, styles({ borderRadiusPx: 16, borderToken: 'line' }), { id: 'blk_demo_home_hero_image' });
  heroGrid.children = [heroStack, heroImage];

  const articlesSection = block('section', {}, styles(
    { paddingPx: 64 },
    { paddingPx: 40 },
    { paddingPx: 24 }
  ), { id: 'blk_demo_home_articles' });
  articlesSection.children = [
    block('container', {}, styles({ maxWidthPx: 1120 }), { id: 'blk_demo_home_articles_container' }),
  ];
  const articlesContainer = articlesSection.children[0];
  articlesContainer.children = [
    block('heading', { text: 'Latest articles', level: 2 }, styles({ fontSizeMilli: 30000, textToken: 'ink' }), { id: 'blk_demo_home_articles_heading' }),
    block('collectionList', { collectionId, heading: '', limit: 0 }, styles({}), { id: 'blk_demo_home_articles_list' }),
  ];
  // Insert a spacer between heading and list via stack for clean spacing.
  const articlesStack = block('stack', {}, styles({ gapPx: 20 }), { id: 'blk_demo_home_articles_stack' });
  articlesStack.children = articlesContainer.children;
  articlesContainer.children = [articlesStack];

  const homeFooter = block('footer', { text: '© 2026 Field Notes · Built locally with SITE-FORGE', links: [{ label: 'Contact', href: 'mailto:hello@fieldnotes.example' }, { label: 'About', href: '/about/' }] }, styles({ paddingPx: 24, backgroundToken: 'surface', borderToken: 'line' }), { id: 'blk_demo_home_footer' });

  site.pages.push({
    id: homeId,
    siteId,
    kind: 'static',
    title: 'Home',
    slug: '',
    parentPageId: null,
    status: 'published',
    seo: {
      title: 'Field Notes — Notes from the field',
      description: 'Field Notes is a local-first journal demo site built with SITE-FORGE. Editable, offline, and exportable as static HTML.',
      socialImageAssetId: 'asset_demo_hero',
    },
    tree: [navHome, heroSection, articlesSection, homeFooter],
  });

  // ----------------------------------------------------------- about page
  const aboutSection = block('section', {}, styles({ paddingPx: 64 }, { paddingPx: 40 }, { paddingPx: 24 }), { id: 'blk_demo_about_section' });
  aboutSection.children = [
    block('container', {}, styles({ maxWidthPx: 820 }), { id: 'blk_demo_about_container' }),
  ];
  const aboutStack = block('stack', {}, styles({ gapPx: 20 }), { id: 'blk_demo_about_stack' });
  aboutStack.children = [
    block('heading', { text: 'About Field Notes', level: 1 }, styles({ fontSizeMilli: 40000 }, { fontSizeMilli: 34000 }, { fontSizeMilli: 28000 }), { id: 'blk_demo_about_title' }),
    block('paragraph', { text: 'Field Notes is a demo project that ships with SITE-FORGE. It shows a home page, an about page, a collection listing and a detail template wired to one small CMS collection.' }, styles({ fontSizeMilli: 18000 }), { id: 'blk_demo_about_para1' }),
    block('richText', {
      nodes: [
        { type: 'paragraph', text: 'Everything you see was assembled from safe, structured blocks. No raw HTML or JavaScript runs inside a SITE-FORGE project.' },
        { type: 'heading', text: 'What the demo exercises' },
        { type: 'list-item', text: 'A reusable navigation component with mobile overrides.' },
        { type: 'list-item', text: 'A CMS collection with listing and detail pages.' },
        { type: 'list-item', text: 'Local generated illustrations stored in the offline vault.' },
      ],
    }, styles({ textToken: 'ink' }), { id: 'blk_demo_about_richtext' }),
    block('quote', { text: 'Build calmly. Export plainly.', cite: 'Field Notes' }, styles({}), { id: 'blk_demo_about_quote' }),
    block('divider', {}, styles({ marginBlockPx: 16 }), { id: 'blk_demo_about_divider' }),
    block('button', { label: 'Contact by email', href: 'mailto:hello@fieldnotes.example', variant: 'secondary' }, styles({}), { id: 'blk_demo_about_email' }),
    block('link', { label: 'Back to articles', href: '/articles/' }, styles({}), { id: 'blk_demo_about_back' }),
  ];
  aboutSection.children[0].children = [aboutStack];
  const aboutFooter = block('footer', { text: '© 2026 Field Notes', links: [{ label: 'Home', href: '/' }] }, styles({ paddingPx: 24, backgroundToken: 'surface', borderToken: 'line' }), { id: 'blk_demo_about_footer' });

  site.pages.push({
    id: aboutId,
    siteId,
    kind: 'static',
    title: 'About',
    slug: 'about',
    parentPageId: homeId,
    status: 'published',
    seo: {
      title: 'About Field Notes',
      description: 'What the Field Notes demo project includes and how it was assembled from structured blocks.',
      socialImageAssetId: null,
    },
    tree: [navAbout, aboutSection, aboutFooter],
  });

  // -------------------------------------------------------- listing page
  const listSection = block('section', {}, styles({ paddingPx: 64 }, { paddingPx: 40 }, { paddingPx: 24 }), { id: 'blk_demo_articles_section' });
  const listStack = block('stack', {}, styles({ gapPx: 20 }), { id: 'blk_demo_articles_stack' });
  listStack.children = [
    block('heading', { text: 'Articles', level: 1 }, styles({ fontSizeMilli: 40000 }, { fontSizeMilli: 34000 }, { fontSizeMilli: 28000 }), { id: 'blk_demo_articles_title' }),
    block('paragraph', { text: 'Every entry below comes from the local Articles collection. Published entries each get a real static detail page when the site is exported.' }, styles({ textToken: 'muted' }), { id: 'blk_demo_articles_lede' }),
    block('collectionList', { collectionId, heading: 'All notes', limit: 0 }, styles({}), { id: 'blk_demo_articles_list' }),
  ];
  listSection.children = [
    block('container', {}, styles({ maxWidthPx: 980 }), { id: 'blk_demo_articles_container' }),
  ];
  listSection.children[0].children = [listStack];
  const listFooter = block('footer', { text: '© 2026 Field Notes', links: [{ label: 'Home', href: '/' }] }, styles({ paddingPx: 24, backgroundToken: 'surface', borderToken: 'line' }), { id: 'blk_demo_articles_footer' });

  site.pages.push({
    id: articlesId,
    siteId,
    kind: 'static',
    title: 'Articles',
    slug: 'articles',
    parentPageId: homeId,
    status: 'published',
    seo: {
      title: 'Articles — Field Notes',
      description: 'All published notes in the Field Notes demo collection.',
      socialImageAssetId: null,
    },
    tree: [navArticles, listSection, listFooter],
  });

  // -------------------------------------------------- detail template
  const detailSection = block('section', {}, styles({ paddingPx: 64 }, { paddingPx: 40 }, { paddingPx: 24 }), { id: 'blk_demo_template_section' });
  const detailStack = block('stack', {}, styles({ gapPx: 16 }), { id: 'blk_demo_template_stack' });
  detailStack.children = [
    block('heading', { text: '{{title}}', level: 1 }, styles({ fontSizeMilli: 40000 }, { fontSizeMilli: 34000 }, { fontSizeMilli: 28000 }), { id: 'blk_demo_template_title' }),
    block('paragraph', { text: 'Published {{publishedDate}}' }, styles({ textToken: 'muted', fontSizeMilli: 14000 }), { id: 'blk_demo_template_date' }),
    block('image', { assetId: 'asset_demo_cover_1', alt: 'Entry cover illustration', caption: '', assetBindingField: 'cover' }, styles({ borderRadiusPx: 16 }), { id: 'blk_demo_template_cover' }),
    block('richText', { nodes: [{ type: 'paragraph', text: '{{summary}}' }] }, styles({ fontSizeMilli: 18000 }), { id: 'blk_demo_template_summary' }),
    block('link', { label: 'Back to all articles', href: '/articles/' }, styles({}), { id: 'blk_demo_template_back' }),
    block('componentInstance', { componentId: cardComponentId, overrides: { title: 'Enjoyed this note?', summary: 'The Article Card component is reused here with its own overrides.', href: '/articles/', linkLabel: 'Browse all notes' } }, styles({ marginBlockPx: 24 }), { id: 'blk_demo_template_card' }),
  ];
  detailSection.children = [
    block('container', {}, styles({ maxWidthPx: 820 }), { id: 'blk_demo_template_container' }),
  ];
  detailSection.children[0].children = [detailStack];
  const detailFooter = block('footer', { text: '© 2026 Field Notes', links: [{ label: 'Home', href: '/' }] }, styles({ paddingPx: 24, backgroundToken: 'surface', borderToken: 'line' }), { id: 'blk_demo_template_footer' });

  site.pages.push({
    id: templateId,
    siteId,
    kind: 'collectionTemplate',
    title: 'Article Detail',
    collectionId,
    status: 'published',
    seo: {
      title: '',
      description: '',
      socialImageAssetId: 'asset_demo_cover_1',
    },
    tree: [navTemplate, detailSection, detailFooter],
  });

  return { site, assets, demoLabel: DEMO_MARKER };
}

/** Attach asset bytes as preview-friendly blobs (used by vault seeding). */
export function demoAssetRecordsForVault(assets) {
  return assets.map((a) => ({
    assetId: a.id,
    siteId: DEMO_SITE_ID,
    filename: a.filename,
    mime: a.mime,
    bytes: a.bytes,
    sha256: a.sha256,
    width: a.width,
    height: a.height,
    attribution: a.attribution,
    createdAt: 0,
    blob: typeof Blob !== 'undefined' ? new Blob([a.data], { type: a.mime }) : null,
    data: bytesToBase64(a.data),
  }));
}

/** Stable demo state version, used to decide whether the demo needs seeding. */
export const DEMO_BUILD = 72;

/** Aggregate style validation report for the demo (used in tests). */
export function validateDemoStyles(site) {
  const problems = [];
  const walk = (nodes, where) => {
    for (const node of nodes || []) {
      for (const bp of BREAKPOINTS) {
        if (!node.styles || !node.styles[bp]) continue;
        for (const [k, v] of Object.entries(node.styles[bp])) {
          const res = validateStylePatch({ [k]: v });
          if (!res.ok) problems.push(`${where}/${node.id}/${bp}/${k}: ${res.errors.join('; ')}`);
        }
      }
      if (Array.isArray(node.children)) walk(node.children, where);
    }
  };
  for (const page of site.pages) walk(page.tree, `page:${page.id}`);
  for (const comp of site.components) walk(comp.tree, `component:${comp.id}`);
  return problems;
}
