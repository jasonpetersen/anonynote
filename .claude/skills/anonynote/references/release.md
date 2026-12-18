# Releasing a new version

A release is anything users will get. Production deploys and GitHub pushes each need the user's go-ahead for that
release: ask once, after staging has been checked.

## 1. Prepare
1. Pre-flight `READY`.
   - Review `references/compatibility.md`: add anything this release keeps for older versions; propose retiring any item whose condition is met (only with the user's OK).
2. Bump `APP_VERSION` in `src/version.js` (X.Y.Z). It busts the browser cache for CSS/JS (`?v=`) and names the service
   worker's caches, so any change to `public/` or the pages **must** bump it, or visitors keep the old files.
3. Schema changes go in a new numbered file in `migrations/`. Apply locally: `npx wrangler d1 migrations apply anonynote --local`.
4. `python3 tools/worker_tests.py`: all tests must pass. Test the front end in Chrome against `npm run dev`.
5. Commit with a descriptive subject and a body saying what changed and why. End with the attribution line the
   session's instructions give.

## 2. Staging check
The staging address is normally off. Switch it on only for this check, and off again before the session ends.
1. In `wrangler.jsonc`, `env.staging`: set `"workers_dev": true`. Don't commit this.
2. Schema change? `npx wrangler d1 migrations apply anonynote-staging --remote --env staging`.
3. `npx wrangler deploy --env staging`. Read the output with `grep -iE "error|uploaded"` (case-insensitive: Wrangler
   prints `[ERROR]` in capitals) or read it unfiltered.
4. Wait until staging serves the new version (`var appVer = "X.Y.Z"` in the home page; can take a few seconds), then
   check what the release changed. The staging address is https://anonynote-staging.anonynote.workers.dev.
5. Set `"workers_dev": false` again, `npx wrangler deploy --env staging`, and confirm the address answers 404.
   `git status` must be clean afterwards.

## 3. Production (after the user's go-ahead)
1. Check `git status` is clean and HEAD is the release commit.
2. Schema change? `npx wrangler d1 migrations apply anonynote --remote` first. Make a backup before any destructive
   migration: `npx wrangler d1 export anonynote --remote --output <somewhere outside the repo>`.
3. `npx wrangler deploy`.
4. Verify: https://anonynote.app/ and https://anonynote.org/ both serve `var appVer = "X.Y.Z"`; `/api/is-connected` answers 200.
   For a secret that can't be read back, probe a path that fails safely (e.g. a fake Turnstile token must answer
   `verify`), with `npx wrangler tail --env="" --format json` running so each response shows its `scriptVersion`.
   Old-version isolates keep answering for some seconds after a deploy: never send a probe that would succeed on the
   old version (it may send real mail) until tail shows only the new version ID.
- Setting secrets: `!` commands can't answer Wrangler's hidden prompt, and it then stores an EMPTY value while still
  printing "Success". The user runs `wrangler secret put` in their own Terminal app.

## 4. GitHub (after the user's go-ahead; often given together with production)
```sh
git tag -a vX.Y.Z HEAD -m "Release X.Y.Z" -m "<one-line summary>"
git push origin master --follow-tags
```
Confirm `git ls-remote origin refs/heads/master` matches local HEAD. GitHub push protection blocks anything that
looks like a credential: write placeholders as plain words, and if a push is blocked, fix and amend the unpushed
commit (never use the "allow secret" link).

## 5. Afterwards
- Add a dated `### X.Y.Z (YYYY-MM-DD)` entry to `CHANGELOG.md` for every release, in the release commit or the next one. Give good detail: each user-visible change and fix, in plain words (what changed for visitors and why), plus notable internal changes (security, library versions, platform). Newest first; one line per bullet, no hard wrapping.
- Tell the user what shipped, in plain words: what changed for visitors, and what was verified.
