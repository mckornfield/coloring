# Coloring

A coloring-book app for kids. No build step, no dependencies — just `index.html`, `style.css`, `app.js` and `segment.js`.

Import a line drawing (paste it, pick a file, or load it from a URL), then tap a section to fill it with color. Works on iPad Safari and macOS; designed to be added to the iPad Home Screen.

Everything runs client-side. Pictures are stored locally per-device in IndexedDB — there's no sync or backend.

Run the tests for the segmentation core with `npm test` (uses Node's built-in test runner).

Hosted on GitHub Pages via the workflow in `.github/workflows/pages.yml`.
