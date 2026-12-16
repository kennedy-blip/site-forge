/**
 * SITE-FORGE — application entry.
 *
 * Boots the Vue 3.5 app, registers the PWA service worker explicitly
 * (`injectRegister: false` in vite.config.js ⇒ the app owns the prompt), and
 * installs global error handling that never hides a failure.
 */
import { createApp } from 'vue';
import App from './App.vue';
import './app.css';
import { registerSW } from 'virtual:pwa-register';

const app = createApp(App);

app.config.errorHandler = (err, instance, info) => {
  // Surface real errors in the console for diagnosis; the UI also shows toasts.
  console.error('[SITE-FORGE] UI error:', err, info);
};

app.config.warnHandler = (msg, instance, trace) => {
  if (import.meta.env && import.meta.env.DEV) console.warn('[SITE-FORGE] Vue warning:', msg, trace);
};

app.mount('#app');

/* ------------------------------------------------------------------ */
/* Service worker registration (manual — prompt mode)                  */
/* ------------------------------------------------------------------ */

const swState = {
  supported: typeof navigator !== 'undefined' && 'serviceWorker' in navigator,
  updateAvailable: false,
  offlineReady: false,
  applyUpdate: null,
};

if (swState.supported) {
  try {
    const updateSW = registerSW({
      immediate: true,
      onNeedRefresh() {
        swState.updateAvailable = true;
        window.dispatchEvent(new CustomEvent('siteforge:sw-update-available'));
      },
      onOfflineReady() {
        swState.offlineReady = true;
        window.dispatchEvent(new CustomEvent('siteforge:sw-offline-ready'));
      },
      onRegisterError(error) {
        console.warn('[SITE-FORGE] Service worker registration failed:', error);
      },
    });
    swState.applyUpdate = (reload = true) => updateSW(reload);
  } catch (error) {
    console.warn('[SITE-FORGE] Service worker could not be registered:', error);
  }
}

window.__SITE_FORGE_SW__ = swState;
