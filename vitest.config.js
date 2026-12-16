import { defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';

/**
 * Vitest configuration for the UI smoke tests (`npm run test:ui`).
 *
 * These mount the real App.vue shell in jsdom and exercise the panels,
 * inspector tabs, modals and commands to catch template/runtime errors.
 * The pure-logic suites in src/**\/*.test.js use node:test (`npm run test:js`).
 */
export default defineConfig({
  plugins: [vue()],
  define: {
    __SITE_FORGE_STACK_AUDIT__: JSON.stringify({
      measured: { 'Vue 3.5': { lines: 100, files: 1, percent: 100 } },
      planned: { 'Vue 3.5': 55 },
      totalLines: 100,
      tsAudit: { tsFiles: 0, tsconfigFiles: 0, langTsHits: 0, status: 'PASS', scannedFiles: 1 },
    }),
    __SITE_FORGE_PARITY_REPORT__: 'null',
    __SITE_FORGE_APP_VERSION__: JSON.stringify('ui-smoke'),
  },
  test: {
    environment: 'jsdom',
    environmentOptions: { jsdom: { url: 'http://localhost:5173/' } },
    include: ['tests/ui/**/*.test.js'],
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
