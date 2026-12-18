# Compatibility register

Code kept only so that older versions of the app keep working. Each version's front end runs from its own service-worker cache, so old *static files* never need to stay on the server. What does need to stay is anything an old front end asks the *server* for, or old *data on the device* that new code has to read.

Old front ends don't live long: a new service worker takes over at once, open pages are offered a reload, and installed apps check for updates when brought to the foreground. The exception is a device that hasn't opened the app in months: its first session runs its cached old code against the new server.

**Rules:**
- Anything added for older versions gets an entry here in the same commit, with its retirement condition.
- Each release, review this list (release.md, step 1). Retire an item only when its condition is met **and** the user agrees; record the release that removed it under "Retired".
- Prefer a signal (a log event) over a date: a date only guesses when users have updated.

## Active

| What | Where | Why | Retire when |
|---|---|---|---|
| Per-action API endpoints and `sync-all` | `src/index.js` (`LEGACY`), `src/api/sync-legacy.js` | Front ends cached from 6.x save through them | No `legacy_endpoint` events in the logs for several weeks; planned around **March 2027** |
| Upgrade of 6.x device data to the outbox (Sync v2) | `public/js/sync.js`: `idbPrepareOutbox`, `outboxMigrateLegacy` | A device last opened on 6.x may hold offline edits that haven't been sent; removing this would lose them | No signal yet: it runs silently. To retire it, first make it report through `/api/client-log`, then remove once the reports stop. Cheap to keep meanwhile |
| A page from before 7.2.0 that links the Google Font directly | `public/js/anonynote.js`, the `font-css` check in the font hold | New script on a cached 7.1.x page (no `#font-css` link) would otherwise wait the full 3 seconds | 7.2.0 has been out a few months (for example at 7.3.0) |
| The Recent notepads button's text found by position, and skipped if missing | `public/js/anonynote.js`, `_recentText` | A cached page paired with a newer script must still launch | No need to retire: it costs nothing |
| anonynote.org, and the move to anonynote.app | `wrangler.jsonc` routes, `MOVE`; `public/js/move.js`; the handover code | Installed apps can't change their domain, so .org must keep serving the app | Not planned: as long as any app installed from .org may exist. The move code can go only if .org is ever shut down |
| Manifest `id` set to the value browsers already assumed | the web manifest | A different `id` would make browsers treat installed apps as a different app | Never (it is the app's identity) |

## Decided against

- Keeping the old `themes.desert_sunset` key in the language files after the rename to Desert (7.2.0). A 7.1.x page left open that switches language without reloading would show "undefined" for that theme until it reloads. Cosmetic and brief; not worth it.

## Retired

(none yet)
