# Project notes

Knowledge that isn't in the repo, or is easy to miss. Read before changing code.

## Platform limits (Cloudflare free plan)
- **10 ms CPU per request.** Time waiting on the database doesn't count; JSON parsing, loops and hashing do. Measure
  with `npx wrangler tail --format json` (each request's `cpuTime`), not in code. `tools/staging_cpu.py` runs a heavy
  workload on staging (needs `STAGING_URL` and the staging address switched on). The first ~20 requests after a
  deploy run hotter.
- **D1:** 5 million rows read and 100,000 rows written per day, **for the whole account** (production and staging
  share them). The counters reset at **00:00 UTC** (7 PM Eastern in winter, 8 PM in summer). 50 queries per request;
  a `db.batch()` counts as one round trip. 100 bound parameters per statement.
- **Workers:** 100,000 requests per day, account-wide. This is why the staging address stays off.
- Workers Logs: 3 days' retention.

## Architecture worth knowing
- `src/index.js` routes everything: canonical redirects (HTTPS, www, trailing slash), pages, `/api/*`, `/sw.php` (the
  service worker, still at its PHP-era URL so installed apps keep updating), security headers.
- **Sync v2** (`src/api/sync.js` server, `public/js/sync.js` client): every change is a marker in an IndexedDB outbox
  until the server confirms it, so nothing is lost. Batches of 25 (`SYNC_BATCH`), halved on failure; a change that
  keeps failing alone is moved to the back of the queue. Field-level merge, last arrival wins. Receipt IDs (`cid`)
  make retries safe. A notepad name taken on the server gets a numbered name (`src/lib/names.js`) and a modal tells
  the user. Web Locks keep one sender across tabs.
- **Code kept for older versions** (the legacy endpoints, the 6.x data upgrade, the .org domain and others) is listed in
  `references/compatibility.md`, with when each can go. Add to it whenever something is kept for older versions.
- **Launch is device-first (7.2.0):** the app opens without waiting for `/api/is-connected`; its answer is applied when it comes (`connApply`). A notepad on the device renders from IndexedDB at once and `notepadRefreshQuietly` fetches the server copy behind it, redrawing only when something changed and the user isn't busy (`notepadBusy`). A server copy requested before a local change (`localEdits` in sync.js) is discarded and fetched again: merging it would drop a note created and sent meanwhile. Only browser tabs on the old domain wait for the check (`waitForServer`). Test slow answers with Chrome DevTools Protocol `Fetch` at the response stage: delaying the request only makes the server's copy newer.
- **Connectivity:** `/api/is-connected` runs `SELECT 1` and answers 503 if D1 is down, so a database outage puts the
  app in Offline Mode. The reconnect loop (`reconnectStart` etc. in `public/js/anonynote.js`) backs off 5 s → 60 s and
  never gives up; a successful sync also flips the app back online.
- **Logs:** structured events through `src/lib/log.js` (`api_error`, `db_unreachable`, `legacy_endpoint`, `sync`,
  `contact_error`, `client_error`). Browsers report their own errors to `/api/client-log`. Never log user content.
- **Hashids:** notepad URLs are Hashids of the notepad ID, with the production salt (secret). The npm `hashids`
  package matches the old PHP output exactly.
- Contact form: Gmail API with an OAuth refresh token (`src/api/contact.js`). Bot check: Cloudflare Turnstile (7.1.4),
  site key in `wrangler.jsonc` vars, secret `TURNSTILE_SECRET_KEY`; local hosts use Cloudflare's test keys. Rejections
  log as `contact_rejected` with a reason only.

- **Two domains since 7.2.0.** `anonynote.app` is primary; `anonynote.org` runs the same Worker and must keep doing so, because installed apps can't change domain: redirecting its `/sw.php`, `/api/*` or pages would strand them. Browser tabs move through `public/js/move.js`, switched by `MOVE` in `wrangler.jsonc` (the old domain's `/api/is-connected` then sends `X-Anonynote-Primary`). Never make the app page's HTML depend on the switch: service workers cache it. The transfer travels in the URL fragment, accepted only with an `anonynote.org` referrer.

- **The splash screen is fully inlined** in `src/pages/html/index.html` so it never waits for anything, web fonts included: its Reload button is Arial on purpose (pinned with `#splash .button`, or `main.css` would change it). Don't "fix" it to match the app. Its exit (7.2.0) is `splashOutro()` in anonynote.js: a canvas eraser over `SPLASH_ERASE_MS`, a 200 ms fade under Reduce Motion; the spinner fades in at 0.5 s by inline CSS and is held until 1 s once shown. Launch stalls (7.2.0): each `holdRelease(step)` names its step; `launchStall(reason)` shows the Reload button and reports `launch-stall` to /api/client-log with the steps still waiting. It is triggered by stylesheets missing at 5 s, IndexedDB silent for 4 s, the inline 7.5 s timer (which reports by itself if anonynote.js never ran), or "doa". It never launches the app early, because an unstyled app is never acceptable (the user's rule).

## Known browser issues
- **iOS WebKit bug 290389:** a scale animation on an element with `overflow: hidden` may not paint. The fix (in the
  delete and tool animations) is `will-change: transform`, a `z-index`, and `translateZ(0)` in the keyframes.
  Animations are fine on Chrome; problems are iOS-only, and the user reports them. All motion uses the Web Animations
  API (`anim()` / `animToggle()`), not CSS transitions or libraries.
- **Never change layout to measure it (iOS).** Briefly toggling a class to measure (fold, read, unfold in one task) is invisible in Chrome, but iOS WebKit clamps the scroll position to the momentarily shorter page. Near the bottom of a notepad this made a bouncing "wall" (7.1.0–7.1.1). Measure with a hidden, out-of-flow copy instead (`notesMeasure`).
- **Writing `textContent` counts as a DOM change even when the text is identical.** The Expand all label was rewritten on every measurement, inside the area the note MutationObserver watches, so measuring re-triggered itself every frame. Only write when the value differs; filter out the observer's own changes.

## Testing
- `python3 tools/worker_tests.py` starts its own `wrangler dev`, runs the API tests against the local database with
  throwaway `zz_wt_` notepads, and cleans up. Standard library only.
- **Install screenshots** (`public/img/screenshots/`, listed in `public/site.webmanifest`): after a visible design change, retake them with `node tools/pwa_screenshots.mjs` while `npm run dev` runs. If their sizes change, update `sizes` in the manifest. Never change the manifest's `id`: it is what ties existing installs to the app.
- **Testing the domain move locally:** run two dev servers as the two domains, started one after the other (starting together locks the local database): `npx wrangler dev --port 8787 --inspector-port 9787 --local-upstream localhost:8787 --var PRIMARY_ORIGIN:http://localhost:8788 --var LEGACY_ORIGIN:http://localhost:8787 --var MOVE:1`, and the same with 8788/9788 as the port and upstream. Afterwards clear the 8788 origin's storage and remove `_moved` from 8787's localStorage.
- Local dev: `npm run dev` (it adds `--local-upstream localhost:8787`, needed because production routes are in the
  config; without it local requests redirect to the production domain).
- A localhost tab can show an old version from the service worker's cache: check `appVer` in the page, hard-reload,
  or unregister the service worker.
- Chrome testing is done with the browser automation tools in a new tab. Don't open test notepads in the user's
  normal anonynote.app or anonynote.org tabs: installed apps share that storage.
- **Stop any running `npm run dev` before `worker_tests.py`.** With a dev server already up, `structured_events_reach_the_log` fails ("legacy_endpoint not found in the Worker's log output"); everything else passes. Stopping the dev server fixes it.
- **Never delete the `workbox-precache-*` cache while any localhost:8787 tab is open (including the user's own).** Chrome can't retire a service worker while a page it controls is open, so unregistering only marks it, and the next `register()` revives the same worker without reinstalling (the script is byte-identical). It then has no precache, and every `/np/` page load fails with ERR_FAILED. To get fresh CSS/JS, delete only the runtime caches (`css-*`, `javascript-*`, `json-*`). To recover: close every localhost:8787 tab (or DevTools → Application → Service workers → Unregister) before reopening.
- **Page-template and font changes need a full service-worker reset to show locally.** The page HTML (`/`, `/np/…`) and the icon fonts are precached under the version number, so deleting runtime caches isn't enough. Reset: unregister and delete all caches, navigate the tab to `http://127.0.0.1:8787/about` (a different origin, so no localhost page is left open), wait a few seconds, then come back. Users get the new files through the version bump at release.
- **When a script change depends on a template change, test the new script on the old cached page too.** A normal reload on localhost does exactly that (cached page, new script). In 7.2.2 a script looked up an id added to the template in the same change; on the cached page the lookup returned null and launch crashed, leaving the splash screen up. A test in a fresh-page iframe had passed. Find elements in a way that works on both pages, and look at the real tab, not only the test frame, before calling it done.
- **Phone widths can't be shown directly in Chrome:** the window won't go below ~500px wide, and the site's security headers block loading it in an iframe. To check a phone layout (rules under `max-width: 480px`), narrow the element and inject the phone rules as a temporary `<style>`, then measure positions; remove the style afterwards. The ~500px window is still below the 768px `desktopWidth`, so the mobile note tools (⋯ menu) can be tested for real: resize, then reload (rows pick their tool layout when built).
- **Simulating standalone (installed-app) mode in Chrome:** `isInWebApp` is a `const` read at load, so it can't be flipped in a running page, and `document.write` over the page keeps the old globals. What works: fetch `/`, insert `<base href="http://localhost:8787/">` plus a script overriding `window.matchMedia` for `(display-mode: standalone)` at the top of `<head>`, and load it as an iframe `srcdoc` (same origin, so the framing headers don't apply). The splash screen sticks in the frame; call `splashHandler('clear')` inside it. Remove the iframe and any test localStorage keys after.

## Shell gotchas (zsh on the user's Mac)
- `.dev.vars` is read literally (dotenv), not as JSON: a value copied with `\/` escapes (as from the PHP-era config)
  keeps the backslashes. Symptom: contact form fails locally with `token endpoint HTTP 400` while production works.
  Check shapes without printing values (e.g. refresh token must start `1//`).
- Brace variables before a colon: `"${sha}:path"` (zsh reads `$sha:s` as a modifier).
- Multi-step Bash calls don't stop at the first failure: put `|| exit 1` on critical lines; never pipe a critical
  command (the pipe's exit status is the last command's).
- Filter tool output for errors case-insensitively.
- Cloudflare blocks Python's default User-Agent: set a custom one in scripts.
- Never use `awk '/start/,/end/'` ranges on database dumps: they run on into user data.

## Icons (since 7.2.0)

- One inline SVG sprite, `src/pages/html/icons.svg`, inserted into every page by top.html (`{{icons}}`). There's no icon font or icon CSS file, and no extra request.
- **Markup:** use `icon('trash')` in JavaScript (main.js); add a class with `icon('x', 'cls')`; change an existing icon with `iconSet(el, 'name')`. In templates, write `<svg class="icon icon-trash" aria-hidden="true"><use href="#i-trash"></use></svg>`.
- **Symbol ids start with `i-`.** Plain ids collided with page ids (`#menu`, `#home`) and broke the app.
- **The standard for new icons:**
  - a 24-high viewBox, 24×24 unless the shape is wide (the toggles are 29×24)
  - the shape centered both ways in its box
  - a solid fill, no stroke
  - sized at today's relative size, not stretched to fill the box
- **Placement:** `.icon` is 1em square with `fill: currentColor` and `vertical-align: -0.125em`, and centers in flex containers. Never position a single icon by hand; if one looks off, fix the container's geometry (the header buttons were moved to `top: 10px`, centered in the 60px header).
- **States:** checkboxes, the Online/Offline switch (the Settings toggle, on = online) and the Recent notepads plus/minus hold one icon per state, and CSS shows the right one by attribute or class. Each color swatch holds the check icon, shown on the active one.
- **Everything icon-like comes from the sprite:** no CSS-drawn shapes, no symbol characters (▾, ✕) and no copied paths. If something is missing, add a symbol to the standard. `plus-bold` and `minus-bold` match the weight of the close ✕; `caret-down` and `caret-up` are used on a long note's More and Less.
- **Sync indicator (`statusIndicator`):** 34px, so no state is taller than the gear. `process` shows the spinner only after `STATUS_SPIN_DELAY` (500 ms); `success` shows the check for `STATUS_CHECK_MS` (1.5 s); `error` keeps the warning up until the next success. `success`/`error` with no action under way and nothing showing do nothing (launch calls `success`). Spinning and scaling stay under Reduce Motion: they're small and the spinner carries meaning (the user's call, 7.2.0).
- **Before and after:** the 7.2.0 conversion was checked screen by screen against screenshots of the font version, in all four themes, on phone, desktop and landscape.