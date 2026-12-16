/**
 * SITE-FORGE — stack audit (shared by vite.config.js and scripts/audit-stack.mjs).
 *
 * Measures the real source tree and reports:
 *   - lines/files/percent per language group (Vue 3.5, Rust, Pure ES2024
 *     JavaScript, Java 17, Go 1.22, GLSL and CSS)
 *   - the planned composition (the design targets, for comparison only)
 *   - the zero-TypeScript guard: .ts/.tsx files, tsconfig*.json files and
 *     script blocks marked as TypeScript (the lang attribute) in .vue/.js/.mjs/.html files
 *
 * Pure Node builtins only — no Vite imports — so the same numbers appear in
 * the Vite build (`__SITE_FORGE_STACK_AUDIT__`), in `npm run audit:stack`,
 * and in CI.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, extname, relative, basename } from 'node:path';

export const STACK_PLANNED = Object.freeze({
  'Vue 3.5': 55,
  'Rust': 12,
  'Pure ES2024 JavaScript': 14,
  'Java 17': 8,
  'Go 1.22': 6,
  'GLSL and CSS': 5,
});

const SKIP_DIRS = new Set([
  'node_modules', 'dist', '.git', '.gradle', 'build', 'target', 'coverage',
  '.vercel', '.vite', '__pycache__', 'public', '.tmp',
  'capacitor-cordova-android-plugins', '.gradle-cache', '.arena', '.playwright-cli',
]);

function walk(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(abs, out);
    } else if (entry.isFile()) {
      out.push(abs);
    }
  }
  return out;
}

function classify(relPath) {
  const ext = extname(relPath).toLowerCase();
  if (ext === '.vue') return 'Vue';
  if (ext === '.rs') return 'Rust';
  if (ext === '.go') return 'Go';
  if (ext === '.java') return 'Java';
  if (ext === '.glsl') return 'GLSL';
  if (ext === '.css') return 'CSS';
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return 'JavaScript';
  return null;
}

/**
 * Compute the stack audit for a repository root.
 * @param {string} root absolute path of the repository root
 * @returns {object}
 */
export function computeStackAudit(root) {
  const files = walk(root);
  const buckets = {};
  let tsFiles = 0;
  let tsconfigFiles = 0;
  let langTsHits = 0;

  for (const abs of files) {
    const rel = relative(root, abs).split('\\').join('/');
    const name = basename(rel).toLowerCase();
    if (rel.endsWith('.ts') || rel.endsWith('.tsx')) tsFiles += 1;
    if (name === 'tsconfig.json' || (name.startsWith('tsconfig.') && name.endsWith('.json'))) tsconfigFiles += 1;
    if (/\.(vue|js|mjs|html?)$/i.test(rel)) {
      try {
        const text = readFileSync(abs, 'utf8');
        if (/\blang\s*=\s*["']\s*tsx?\s*["']/i.test(text)) langTsHits += 1;
      } catch {
        /* ignore */
      }
    }
    const category = classify(rel);
    if (!category) continue;
    let lines = 0;
    try {
      lines = readFileSync(abs, 'utf8').split('\n').length;
    } catch {
      continue;
    }
    if (!buckets[category]) buckets[category] = { lines: 0, files: 0 };
    buckets[category].lines += lines;
    buckets[category].files += 1;
  }

  const groups = {
    'Vue 3.5': buckets.Vue?.lines || 0,
    'Rust': buckets.Rust?.lines || 0,
    'Pure ES2024 JavaScript': buckets.JavaScript?.lines || 0,
    'Java 17': buckets.Java?.lines || 0,
    'Go 1.22': buckets.Go?.lines || 0,
    'GLSL and CSS': (buckets.GLSL?.lines || 0) + (buckets.CSS?.lines || 0),
  };
  const filesByGroup = {
    'Vue 3.5': buckets.Vue?.files || 0,
    'Rust': buckets.Rust?.files || 0,
    'Pure ES2024 JavaScript': buckets.JavaScript?.files || 0,
    'Java 17': buckets.Java?.files || 0,
    'Go 1.22': buckets.Go?.files || 0,
    'GLSL and CSS': (buckets.GLSL?.files || 0) + (buckets.CSS?.files || 0),
  };
  const total = Object.values(groups).reduce((a, b) => a + b, 0) || 1;
  const measured = {};
  for (const [name, lines] of Object.entries(groups)) {
    measured[name] = {
      lines,
      files: filesByGroup[name],
      percent: Math.round((lines / total) * 1000) / 10,
    };
  }
  return {
    planned: STACK_PLANNED,
    measured,
    totalLines: total,
    tsAudit: {
      tsFiles,
      tsconfigFiles,
      langTsHits,
      status: tsFiles + tsconfigFiles + langTsHits === 0 ? 'PASS' : 'FAIL',
      scannedFiles: files.length,
    },
  };
}
