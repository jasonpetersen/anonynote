# Fixing pre-flight items

Each heading is a check id from `preflight.sh`. **Claude** = Claude does it (asking first where noted). **User** = the
user has to do it; give them the exact command. Interactive commands (browser sign-ins) must be run by the user with
the `!` prefix in the Claude Code prompt, e.g. `! gh auth login`, so they run in this session.

After fixing, run `preflight.sh` again.

## tool-git, tool-curl, tool-python3
On macOS these come with the Xcode Command Line Tools. **User:** `! xcode-select --install` (a system dialog), then rerun.

## tool-node, tool-gh
**Claude**, if Homebrew is available (`[INFO] homebrew — available`): ask once, then `brew install node` or
`brew install gh` (for an outdated Node: `brew upgrade node`).
Without Homebrew, **User:** install it first from https://brew.sh (it needs their admin password), then Claude installs
the rest.

## repo-missing
The skill isn't running from inside a clone of the repo (for example an old standalone copy in `~/.claude/skills`).
Ask the user, then follow SETUP.md, "Claude Code skill": clone the repo (once), and replace `~/.claude/skills/anonynote`
with a link to the clone's `.claude/skills/anonynote`. Move an old standalone copy aside rather than deleting it.

## skill-link
`~/.claude/skills/anonynote` should be a link to the repo's `.claude/skills/anonynote`, so the skill loads from any
folder and edits land in the repo. **Claude**, after asking: move whatever is there aside (don't delete it), then
`ln -s <repo>/.claude/skills/anonynote ~/.claude/skills/anonynote`.

## repo-branch
Not on `master`. Ask the user before switching: there may be work in progress on that branch.

## repo-clean
Uncommitted changes. Show `git status --short` (file names only) and ask the user what they are. Never discard,
stash or commit them without being told to.

## repo-current, repo-unpushed
Behind GitHub and couldn't fast-forward, or local commits not on GitHub. Show `git log --oneline` for the difference
and ask. Never force-push; never reset.

## git-identity
**Claude**, after asking the user for the name and email to use:
`git config --global user.name "…"` and `git config --global user.email "…"`.

## npm-install, wrangler
**Claude:** `npm install` in the repo folder. If it fails, read the error (often an outdated Node: see tool-node).

If `repo-clean` then flags only `package-lock.json` with `"libc"` lines removed, the local npm is older than the one
that wrote the lockfile (npm 10 strips the `libc` fields npm 11 adds). Harmless: `git checkout -- package-lock.json`.
Never commit that change. Lasting fix: a newer npm (`npm install -g npm@11`; Node here is nvm-managed, not Homebrew).

## gh-auth
**User:** `! gh auth login` (choose GitHub.com, HTTPS, sign in with a browser). Then **Claude:** `gh auth setup-git`
so `git push` uses the same login. If signed in without push access, they're signed in to the wrong GitHub account.

## cf-auth
**User:** `! npx wrangler login` (run from the repo folder; opens a browser to authorise Wrangler for their Cloudflare
account). If signed in but the databases aren't visible, it's the wrong Cloudflare account: `! npx wrangler logout`,
then log in again with the right one.

## dev-vars
`.dev.vars` holds the secrets for running the site locally. It's gitignored and must never be committed or printed.
1. **Claude:** `cp .dev.vars.example .dev.vars && chmod 600 .dev.vars`, then `open -e .dev.vars` (opens it in TextEdit).
2. **User:** replace each placeholder with the real value from their Apple Passwords note, save, close.
   Tell them not to paste the values into the chat.
3. Rerun the pre-flight; it reports any names still missing or still holding the placeholder, without showing values.
   Exception: `TURNSTILE_SECRET_KEY` keeps the example's value locally (Cloudflare's public always-pass test secret);
   the real secret goes only on Cloudflare.

## dev-vars-mode
Fixed automatically (chmod 600). Nothing to do.

## cf-secrets-production, cf-secrets-staging
A secret is missing on Cloudflare. Cloudflare secrets are write-only: they can be set or replaced, never read back.
**User**, in their own Terminal app, NOT with the `!` prefix (a `!` command can't answer the hidden prompt and
Wrangler then stores an empty value while printing "Success"): `cd <repo> && npx wrangler secret put NAME --env=""`
(`--env staging` for staging). Then verify the value works (release.md, production step 4). Staging must use its own salt, never production's; staging has no GTM_ID by design.
Changing production's HASH_NP_SALT or HASH_NP_ALPHABET breaks every notepad link: never do it.

## db-local
Couldn't apply migrations to the local database. Read the error from
`npx wrangler d1 migrations apply anonynote --local`. The local database is disposable: if it's corrupted, ask the
user, then delete `.wrangler/state` and apply again.

## db-production
Migrations in the repo haven't been applied to production. Don't apply them. Tell the user: this normally means a
release with a schema change is half-done. Applying them is part of a release, with the user's go-ahead
(`release.md`).

## site-version
Production's version differs from the repo's `src/version.js`. Tell the user before starting work:
- Repo newer: there's committed work not yet released.
- Production newer, or different: production is running something not in this repo copy (check repo-current first).

## site-health
`/api/is-connected` didn't answer 200: the Worker or database is having trouble. Tell the user. Check the logs
(Cloudflare dashboard → Workers & Pages → anonynote → Logs, or `npx wrangler tail`) and
https://www.cloudflarestatus.com.

## staging-config, staging-live
The staging address is switched on. If it's on in `wrangler.jsonc`, it's probably leftover from an interrupted release
check: tell the user, set `"workers_dev": false` in `env.staging`, then `npx wrangler deploy --env staging` and
recheck (staging deploys don't need a go-ahead). If the config says off but the address still answers, staging was
deployed from a different copy: redeploy staging from this one.
