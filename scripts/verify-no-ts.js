#!/usr/bin/env node
/**
 * SITE-FORGE zero-TypeScript guard.
 *
 * Fails (exit 1) and prints every offending path when ANY of these exist:
 *   - a `.ts` or `.tsx` file anywhere in the repository
 *   - a `tsconfig.json` anywhere in the repository
 *   - a script-language attribute set to ts or tsx (any quote style) in Vue, JS or HTML files
 *
 * Only machine-generated / dependency directories are excluded. Android source
 * code is deliberately NOT excluded.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, extname, basename, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');

/** Directory basenames that are generated output or third-party dependencies. */
const EXCLUDED_DIRS = new Set([
  'node_modules',
  'dist',
  'dist-ssr',
  '.git',
  '.gradle',
  '.idea',
  '.vscode',
  '.vite',
  '.vercel',
  'build',
  'out',
  'coverage',
  '.cache',
  '.parcel-cache',
  '.turbo',
]);

/**
 * Android build output is excluded; Android *source* (app/src, gradle files) is not.
 * Paths are matched with forward slashes relative to the repo root.
 */
function isExcludedDir(relPath) {
  const parts = relPath.split('/');
  const name = parts[parts.length - 1];
  if (EXCLUDED_DIRS.has(name)) return true;
  // android/.gradle, android/build, android/app/build, android/capacities...
  if (parts[0] === 'android') {
    if (name === 'build' || name === '.gradle' || name === 'captures' || name === '.cxx') return true;
    if (parts[parts.length - 2] === 'build') return true;
  }
  return false;
}

const TEXT_EXTS = new Set(['.vue', '.js', '.mjs', '.cjs', '.html', '.htm', '.jsx']);
const TS_LANG_RE = /\blang\s*=\s*(["'])\s*tsx?\s*\1/i;

/** @type {{file: string, reason: string}[]} */
const violations = [];
let filesScanned = 0;

function scan(dirRel) {
  const abs = dirRel ? join(ROOT, dirRel) : ROOT;
  let entries;
  try {
    entries = readdirSync(abs, { withFileTypes: true });
  } catch (err) {
    violations.push({ file: dirRel || '.', reason: `unreadable directory: ${err.message}` });
    return;
  }
  // Deterministic order.
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const rel = dirRel ? `${dirRel}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (isExcludedDir(rel)) continue;
      scan(rel);
      continue;
    }
    if (!entry.isFile()) continue;
    filesScanned += 1;
    const ext = extname(entry.name).toLowerCase();
    const lower = entry.name.toLowerCase();
    if (ext === '.ts' || ext === '.tsx' || ext === '.mts' || ext === '.cts') {
      violations.push({ file: rel, reason: `TypeScript source file (${ext})` });
      continue;
    }
    if (lower === 'tsconfig.json' || lower.startsWith('tsconfig.') && lower.endsWith('.json')) {
      violations.push({ file: rel, reason: 'TypeScript configuration file' });
      continue;
    }
    if (TEXT_EXTS.has(ext)) {
      let text = '';
      try {
        text = readFileSync(join(ROOT, rel), 'utf8');
      } catch {
        continue;
      }
      const match = TS_LANG_RE.exec(text);
      if (match) {
        const line = text.slice(0, match.index).split('\n').length;
        violations.push({ file: rel, reason: 'script-language attribute set to ts/tsx at line ' + line });
      }
    }
  }
}

scan('');

if (violations.length > 0) {
  console.error('ZERO-TYPESCRIPT GUARD FAILED');
  console.error(`Scanned ${filesScanned} files; found ${violations.length} violation(s):`);
  for (const v of violations) {
    console.error(`  - ${v.file}  (${v.reason})`);
  }
  process.exit(1);
}

console.log(`ZERO-TYPESCRIPT GUARD PASSED — ${filesScanned} files scanned; no .ts/.tsx, tsconfig.json, or ts script-language attribute found.`);
