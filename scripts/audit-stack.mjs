#!/usr/bin/env node
/**
 * SITE-FORGE — `npm run audit:stack`.
 *
 * Prints the same measured stack audit embedded in the build
 * (`__SITE_FORGE_STACK_AUDIT__`), and fails when the zero-TypeScript guard
 * does not pass.
 */
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { computeStackAudit } from './stack-audit-lib.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const audit = computeStackAudit(ROOT);

const pad = (s, n) => String(s).padEnd(n);
const padStart = (s, n) => String(s).padStart(n);

console.log('SITE-FORGE stack audit — measured source composition');
console.log('');
console.log(`${pad('Language', 26)}${padStart('Lines', 9)}${padStart('Files', 7)}${padStart('Share', 8)}${padStart('Planned', 9)}`);
console.log('-'.repeat(59));
const rows = Object.entries(audit.measured).sort((a, b) => b[1].lines - a[1].lines);
for (const [name, m] of rows) {
  const planned = audit.planned[name] != null ? `${audit.planned[name]}%` : '—';
  console.log(`${pad(name, 26)}${padStart(m.lines.toLocaleString('en-US'), 9)}${padStart(m.files, 7)}${padStart(`${m.percent}%`, 8)}${padStart(planned, 9)}`);
}
console.log('-'.repeat(59));
console.log(`${pad('Total', 26)}${padStart(audit.totalLines.toLocaleString('en-US'), 9)}`);
console.log('');
console.log('The "Planned" column is the design target, not a requirement — the measured share drifts as code changes.');
console.log('');
const tsa = audit.tsAudit;
console.log(`Zero-TypeScript guard : ${tsa.status}`);
console.log(`  .ts / .tsx files     : ${tsa.tsFiles}`);
console.log(`  tsconfig*.json files : ${tsa.tsconfigFiles}`);
console.log(`  TypeScript script tags: ${tsa.langTsHits}`);
console.log(`  files scanned        : ${tsa.scannedFiles}`);

if (tsa.status !== 'PASS') {
  console.error('\nSTACK AUDIT FAILED: TypeScript artifacts were found (this project is pure JavaScript).');
  process.exit(1);
}
