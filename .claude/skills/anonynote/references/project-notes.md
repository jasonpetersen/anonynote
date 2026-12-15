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
- **Legacy endpoints** (`src/api/sync-legacy.js` and the per-action endpoints in `src/index.js` `LEGACY`): kept for
  front ends cached from 6.x. Each call is logged as `legacy_endpoint`. Planned retirement: around **March 2027**,
  once the logs show no calls.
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

## Known browser issues
- **iOS WebKit bug 290389:** a scale animation on an element with `overflow: hidden` may not paint. The fix (in the
  delete and tool animations) is `will-change: transform`, a `z-index`, and `translateZ(0)` in the keyframes.
  Animations are fine on Chrome; problems are iOS-only, and the user reports them. All motion uses the Web Animations
  API (`anim()` / `animToggle()`), not CSS transitions or libraries.

## Testing
- `python3 tools/worker_tests.py` starts its own `wrangler dev`, runs the API tests against the local database with
  throwaway `zz_wt_` notepads, and cleans up. Standard library only.
- Local dev: `npm run dev` (it adds `--local-upstream localhost:8787`, needed because production routes are in the
  config; without it local requests redirect to https://anonynote.org).
- A localhost tab can show an old version from the service worker's cache: check `appVer` in the page, hard-reload,
  or unregister the service worker.
- Chrome testing is done with the browser automation tools in a new tab. Don't open test notepads in the user's
  normal anonynote.org tabs: the installed app shares that storage.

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
