# `public/artifacts/` — optional published Android artifact

This folder is where a **real, verified APK artifact manifest** can be published
so the in-app **Android APK Download Hub** can offer a verified download.

The repository ships with **no APK** here. The hub is honest about that: when
`apk-manifest.json` is missing (the default state of a fresh clone), the hub:

1. builds a local **Bootstrap Package** — a real, deterministic `.zip` with the
   package metadata, the exact build commands and a copy of the CI workflow —
   and clearly labels it **NOT AN APK**; and
2. shows a QR code to the build instructions (GitHub Actions workflow), never a
   fake download link.

## Publishing a real APK later

1. Run the `build-and-bundle-apk` workflow (`.github/workflows/build-and-bundle-apk.yml`).
   It produces `android/app/build/outputs/apk/release/app-release-unsigned.apk`
   as a workflow artifact named `site-forge-apk-unsigned`.
2. If you sign the APK for real (your own keystore / `apksigner`), note that
   signing step's output — the hub displays whether the artifact is signed.
3. Copy the APK here as `site-forge-<version>.apk` and write `apk-manifest.json`:

   ```json
   {
     "filename": "site-forge-1.0.0-build.72.apk",
     "version": "1.0.0-build.72",
     "bytes": 12345678,
     "sha256": "<64 lowercase hex characters of the actual APK bytes>",
     "url": "/artifacts/site-forge-1.0.0-build.72.apk",
     "signed": false,
     "signingNote": "Unsigned debug-class build from CI — not a signed release."
   }
   ```

   `validateArtifactManifest` in `src/services/ApkArtifactService.js` checks
   every field. `filename` must be a plain `.apk` name; `url` must be `https://`
   or a site-relative path.
4. Rebuild (`npm run build`). The hub fetches `/artifacts/apk-manifest.json`,
   downloads the APK bytes, recomputes SHA-256 and byte length, and **only**
   offers the file when both match the manifest exactly. A mismatch is shown as
   “Artifact rejected” — nothing is silently downloaded.

## What is never done here

- The Bootstrap Package is never named, described or labelled as an APK.
- The service worker deliberately ignores `/artifacts/**` and
  `.zip`/`.apk`/`.aab` navigations (see `vite.config.js`), so artifact bytes
  are never precached.
- Nothing in this folder is required for the app to run offline.
