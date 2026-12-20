# Picture search (short design)

## Why
Finding a picture now means leaving the app, searching Google, copying, and coming back to paste. A built-in search lets her find something to color without leaving the app, and it only shows images the app can actually load.

## Goals
- A search box on the import screen. Tapping a result loads it into the existing preview with the 🔎 gap slider and ✓, the same as a pasted picture.
- Results are free-to-use images that allow downloads from other pages (CORS), so a tap never fails because a site blocked the download.
- Line art comes first in the results.

## Non-goals and anti-goals
- No Google or DuckDuckGo: they have no usable API and can't be embedded.
- No API keys, servers, or proxies. The app stays static on GitHub Pages.
- No mature content. Turning safety off is never offered.
- No attribution display or stored credit, since this is for personal use. The result objects carry the creator and license if that is wanted later.

## Approaches
1. **Openverse + Wikimedia Commons in the app (picked).** Both are free, need no key, allow CORS on the API and on the images (checked 2026-12-19), and support content filtering.
2. A link that opens Google Images. Gives the most results, but she has to switch apps and paste.
3. Coloring-page sites. They have no API and block downloads from other pages.

## Design
- **New module `search.js`.**
  - `searchImages(term)` runs both searches in parallel and does not fail just because one source does.
    - Openverse: `/v1/images/?q=<term> coloring page&mature=false&page_size=20`.
    - Commons: `generator=search`, namespace 6, `<term> coloring page filetype:bitmap`, `iiurlwidth=1280` for the import URL and a 330 px thumbnail. Uses `origin=*`.
  - Results from the two sources are merged by alternating between them, and duplicates by URL are dropped.
  - Each result has the shape `{thumb, full, title, creator, license, source}`.
  - `lineArtScore(imageData)` is a pure function that is unit tested. It returns the share of pixels that are near-white or near-black, minus a penalty for saturated color. Line art scores high and photos score low.
- **UI.**
  - At the top of the import screen, above Paste: a row with a search field and a 🔍 button (the Enter key also searches).
  - Results appear as a grid of tappable thumbnails. Thumbnails are loaded and scored first (up to 6 s; late ones are dropped), then shown with line art first and search relevance kept within each group, so nothing jumps around under her finger.
  - Results that score as photos are dimmed but not hidden.
  - Tapping a thumbnail runs the existing `importUrl(full)`. If that fails, the app falls back to the thumbnail.
  - Messages: "Looking…", "No pictures found. Try another word.", and "Can't search right now. Check the internet."
  - Results are cleared by a new search or by leaving the screen. Generation tokens guard against races, the same pattern as `impGen`.
- **Tests:** `lineArtScore` and the response-to-result mappers for both APIs, run against recorded JSON fixtures. No network in tests.

## Revision (2026-12-20)
- Commons requires every word to match: "truck coloring page" found 1 file. Commons is now searched twice, `<term> coloring` and `<term> "line art"`, and the results are merged.
- Openverse's thumbnail endpoint counts against its anonymous rate limit, and a day of testing locked out the home network. Thumbnails now come from the original host (Flickr `_n` size, otherwise the picture itself), so a search costs one Openverse request.

## Left to the builder
Grid sizing on phone and iPad, and exact score thresholds, tuned on real results.
