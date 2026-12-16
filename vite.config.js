import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { VitePWA } from 'vite-plugin-pwa';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { computeStackAudit } from './scripts/stack-audit-lib.mjs';

const ROOT = new URL('.', import.meta.url).pathname;

/* ------------------------------------------------------------------ */
/* Build-time stack audit: measured source-language composition       */
/* ------------------------------------------------------------------ */

const ROOT_DIR = ROOT;

function loadParityReport() {
  // Committed report produced by `node scripts/compare-parity.mjs --report`.
  const reportPath = join(ROOT, 'backend', 'parity-report.json');
  const goldenPath = join(ROOT, 'backend', 'golden_vectors.json');
  if (!existsSync(reportPath)) return null;
  try {
    const report = JSON.parse(readFileSync(reportPath, 'utf8'));
    const goldenHash = createHash('sha256').update(readFileSync(goldenPath)).digest('hex');
    return { ...report, goldenSha256Matches: report.goldenSha256 === goldenHash, goldenSha256Current: goldenHash };
  } catch {
    return null;
  }
}

const stackAudit = computeStackAudit(ROOT_DIR);
const parityReport = loadParityReport();
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

export default defineConfig({
  plugins: [
    vue(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: ['icons/icon-192.png', 'icons/icon-512.png'],
      manifest: {
        name: 'SITE-FORGE — Visual Website Builder & Static CMS',
        short_name: 'SITE-FORGE',
        description:
          'Offline-first visual website builder, local static CMS, responsive preview, and accessible static-site export.',
        theme_color: '#080b12',
        background_color: '#080b12',
        display: 'standalone',
        start_url: '/',
        scope: '/',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,webmanifest}'],
        globIgnores: ['artifacts/**', 'demo/**'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/artifacts\//, /^\/api\//, /\.(zip|apk|aab)$/],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: false,
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
      },
    }),
  ],
  define: {
    __SITE_FORGE_STACK_AUDIT__: JSON.stringify(stackAudit),
    __SITE_FORGE_PARITY_REPORT__: JSON.stringify(parityReport),
    __SITE_FORGE_APP_VERSION__: JSON.stringify(pkg.version),
  },
  server: {
    host: true,
    port: 5173,
    // Accept preview-proxy hosts (e.g. *.e2b.app) in addition to localhost.
    allowedHosts: ['.e2b.app', 'localhost', '127.0.0.1'],
  },
  preview: {
    host: true,
    port: 4173,
    allowedHosts: ['.e2b.app', 'localhost', '127.0.0.1'],
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 1600,
  },
});
