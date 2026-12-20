---
name: anonynote
description: >-
  Work on Anonynote (anonynote.app, formerly anonynote.org), the user's note-taking Progressive Web App running on Cloudflare Workers + D1,
  with code at github.com/jasonpetersen/anonynote. Use for any Anonynote task: code changes, bug fixes, features,
  releases and deploys, database work, logs, staging, or setting Anonynote up on a new computer. Runs a pre-flight
  checklist (tools, repo, logins, secrets, databases, live site) and fixes or guides setup before any work begins.
---

# Anonynote

Anonynote is a public repo (`jasonpetersen/anonynote`) deployed to Cloudflare: a Worker (`src/`) serving pages, API
and service worker; static files (`public/`); a D1 database (`migrations/`). The repo's `SETUP.md` explains how the
pieces fit and how to build the site from scratch; `CHANGELOG.md` has the history. Read them when the task needs them.

## 1. Pre-flight (always, before any Anonynote work)

Run:

```sh
~/.claude/skills/anonynote/scripts/preflight.sh
```

It checks tools, finds the repo, checks logins, secrets, databases, the live site and staging. It fixes safe, local
things itself (`[FIXED]`) and never prints secret values or changes production. For every `[ACTION]` line, look up its
id in `references/fixes.md`, which says whether Claude fixes it (sometimes after asking) or the user must, and how.
Then run the script again. **Start the actual work only when it ends with `READY`.**

The skill lives in the repo at `.claude/skills/anonynote/`, and `~/.claude/skills/anonynote` is a link to that
folder, so the repo is wherever this skill really is. Work in that repo; never clone a second copy without asking.
Changes to this skill are repo changes: commit them like any other (they're public, like the rest of the repo).

If `site-version` reports a mismatch, tell the user before starting: either the repo has unreleased work, or
production is running something that isn't in the repo.

## 2. The work

- Anything kept only for older versions of the app goes in `references/compatibility.md`, with its retirement condition.
- Read `references/project-notes.md` before changing code: the platform limits, the sync design, known browser bugs
  and how things are tested.
- Make changes in the repo folder; run `python3 tools/worker_tests.py` for anything touching the Worker or API.
- Test in the browser against `npm run dev` (http://localhost:8787). Don't ask the user to test on their devices;
  test in Chrome and use judgement.
- Never leave a dev server behind. Before starting one, check port 8787 (`lsof -nP -iTCP:8787 -sTCP:LISTEN`) and reuse an Anonynote server that is already running. Before finishing, stop every server you started and confirm its port is free; leave ones you didn't start alone, but tell the user about them.
- Releasing (anything users will get): follow `references/release.md` exactly.

## 3. Standing rules

These are the user's rules. They apply on every computer, whatever else is in memory.

- **Never deploy to production or push to GitHub without the user's go-ahead for that specific release.** Ask once,
  plainly. Deploying to staging and committing locally are fine.
- **The repo is public.** No secret values, no database exports, no user data in it, ever.
- **Never print secrets.** Show names, lengths or same/different, never values, and never print `.dev.vars` or pass
  it through a "masking" regex. The user enters secret values themselves (from their Apple Passwords note).
- **Never print user content.** Notepad names work as passwords and hashes are in links; note text is private. When
  looking at data, count and summarise; never dump rows. Logs must never contain user content either.
- **Test writes on throwaway notepads** (names starting `zz_`), then delete them from the database *and* from the
  browser's local storage (IndexedDB) if a browser was used. Never test against real notepads.
- **Production database:** never written to by hand without the user's explicit request. Migrations are applied to
  production only as part of an approved release.
- **The staging address stays off** except during a release check in the same session (see `release.md`).
- **Answer the question asked**, in its scope, briefly. No unsolicited suggestion lists. Take what the user says about
  their own setup as given. An unanswered question means no: don't ask it again.
