# Setting up Anonynote on Cloudflare

Everything needed to run Anonynote is in this repository except three things that must never be in it: the secret
values, the database contents, and access to a Cloudflare account. This guide covers creating each of them and
deploying the site from scratch.

## How the site is put together

| Piece | Where it is | Where it runs |
|---|---|---|
| Static files (CSS, JS, images, fonts, translations, manifest) | `public/` | Cloudflare static assets |
| The Worker: pages, API, sync, service worker, redirects, headers | `src/` (entry point `src/index.js`) | Cloudflare Workers |
| Database schema | `migrations/` | Cloudflare D1 (SQLite) |
| Configuration: names, routes, database bindings, logging | `wrangler.jsonc` | read by Wrangler at deploy |
| Secrets (Hashids salt, Gmail credentials, GTM ID) | not in the repo; see `.dev.vars.example` | Worker secrets on Cloudflare |
| Notepads and notes | not in the repo | the D1 database |

Requests for files in `public/` are answered by Cloudflare directly. Everything else runs the Worker, which serves the
pages, the `/api/*` endpoints and `/sw.php`, and reproduces the old Apache `.htaccess` rules (redirects, security
headers). `public/_headers` sets the security headers on static files; `public/.assetsignore` keeps `.DS_Store` out.

## Prerequisites

- A Cloudflare account (the free plan is enough) with the site's domain added to it, using Cloudflare's nameservers.
- Node.js (current LTS) and npm.
- For the contact form: a Google Workspace or Gmail account and access to Google Cloud Console.

## 1. Install and sign in

```sh
npm install
npx wrangler login        # opens a browser to authorise Wrangler for your Cloudflare account
```

## 2. Create the database

```sh
npx wrangler d1 create anonynote
```

Copy the `database_id` it prints into the top-level `d1_databases` entry in `wrangler.jsonc`, then create the tables:

```sh
npx wrangler d1 migrations apply anonynote --remote
```

To restore from a backup instead of starting empty, skip the migrations step: a backup made with
`npx wrangler d1 export` already contains the tables and the migration history. Load it into the new, empty database:

```sh
npx wrangler d1 execute anonynote --remote --file anonynote-backup.sql
```

(Make a backup at any time with `npx wrangler d1 export anonynote --remote --output anonynote-backup.sql`. Backups
contain everyone's notes: never commit them.)

## 3. Set the secrets

The Worker needs the nine values listed in `.dev.vars.example`. Set each on Cloudflare, from a Terminal window (the
command prompts for the value, hidden; a non-interactive shell stores an empty value while still reporting success):

```sh
npx wrangler secret put HASH_NP_SALT
npx wrangler secret put HASH_NP_ALPHABET
npx wrangler secret put GTM_ID
npx wrangler secret put OAUTH_CLIENT_ID
npx wrangler secret put OAUTH_CLIENT_SECRET
npx wrangler secret put OAUTH_REFRESH_TOKEN
npx wrangler secret put MAIL_FROM
npx wrangler secret put MAIL_TO
npx wrangler secret put TURNSTILE_SECRET_KEY
```

Each command prompts for the value. `HASH_NP_SALT` and `HASH_NP_ALPHABET` must be the same values the site has always
used, or every existing `/np/{hash}` link breaks. Only a brand-new site should get new ones.

## 4. Deploy

```sh
npx wrangler deploy
```

## 5. Point the domain at the Worker

The site's address is `anonynote.app`, attached in `wrangler.jsonc` as custom domains (`custom_domain: true`, also for `www`). The domain must be in the same Cloudflare account, with no other A, AAAA or CNAME records for those names; `wrangler deploy` then creates the DNS records and certificates itself. A new site needs only this: replace the two names, remove the `anonynote.org` routes, and remove `PRIMARY_ORIGIN`, `LEGACY_ORIGIN` and `MOVE` from `vars`.

`anonynote.org`, the address until 7.2.0, runs the same Worker. Browser tabs there hand their data over and move to the new domain (see `public/js/move.js`); installed apps belong to the domain they were installed from, so they stay. `MOVE` in `vars` is the switch (`"1"` on, `"0"` off). The old domain must never become a plain redirect while installed apps still use it.

The old domain uses routes: `anonynote.org/*` and `www.anonynote.org/*`. A route only receives
traffic for a hostname that has a **proxied** DNS record, so in the Cloudflare dashboard (DNS → Records) create:

| Type | Name | Content | Proxy status |
|---|---|---|---|
| AAAA | `@` | `100::` | Proxied |
| CNAME | `www` | the root domain | Proxied |

`100::` is a placeholder address: the Worker answers every request, so Cloudflare never contacts it. For a different
domain, change the `routes` patterns and `zone_name` in `wrangler.jsonc` and create the same records there. Mail
records (MX, SPF, DKIM) are separate and unaffected.

## 6. Staging (optional)

`wrangler.jsonc` defines a `staging` environment: a separate Worker (`anonynote-staging`) with its own database, served
at a `workers.dev` address, not indexed by search engines. The address is switched off by default (`workers_dev: false`),
because a public staging site shares the account's free-plan limits with production. To check a release on staging, set
`workers_dev` to `true` in `env.staging`, deploy, test, then set it back to `false` and deploy again. To set it up:

```sh
npx wrangler d1 create anonynote-staging      # put its database_id in env.staging.d1_databases
npx wrangler d1 migrations apply anonynote-staging --remote --env staging
npx wrangler secret put HASH_NP_SALT --env staging   # and the other secrets; use a different salt from production
npx wrangler deploy --env staging
```

## Account-specific values in `wrangler.jsonc`

These belong to the Cloudflare account the site was built in. A copy in another account must replace them:

| Setting | Why |
|---|---|
| `d1_databases[].database_id` (production and staging) | each `wrangler d1 create` gives a new ID |
| `routes` (both domains) and `vars` (`PRIMARY_ORIGIN`, `LEGACY_ORIGIN`, `MOVE`) | the domains the Worker answers for |
| `env.staging.name` | the `workers.dev` address is `<name>.<account subdomain>.workers.dev` |

## Contact form (Gmail API)

The contact form sends mail through the Gmail API as `MAIL_FROM`, delivering to `MAIL_TO`. It needs a Google OAuth
client and a long-lived refresh token:

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project (or use an existing one) and enable
   the **Gmail API** for it (APIs & Services → Library → Gmail API → Enable).
2. Configure the OAuth consent screen. With Google Workspace, choose **Internal** so no app verification is needed.
3. Create an OAuth client (APIs & Services → Credentials → Create credentials → OAuth client ID → Web application).
   Add `https://developers.google.com/oauthplayground` as an authorised redirect URI. Note the client ID and secret.
4. Get a refresh token with the [OAuth 2.0 Playground](https://developers.google.com/oauthplayground): open the gear
   icon, tick "Use your own OAuth credentials" and enter the client ID and secret; authorise the scope
   `https://mail.google.com/` while signed in as the `MAIL_FROM` account; then exchange the authorisation code for
   tokens and copy the **refresh token**.
5. Set `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET`, `OAUTH_REFRESH_TOKEN`, `MAIL_FROM` and `MAIL_TO` as secrets (step 3).

Bot protection is [Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/): create a widget (Turnstile →
Add widget manually; Managed mode; hostnames `anonynote.app`, `anonynote.org` and the staging address), put its **site key** in
`TURNSTILE_SITE_KEY` under `vars` in `wrangler.jsonc` (top level and `env.staging`), and set its **secret key** as the
`TURNSTILE_SECRET_KEY` secret. Local development uses Cloudflare's published test keys automatically.

## Local development

```sh
cp .dev.vars.example .dev.vars          # then fill in real values; .dev.vars is gitignored
npx wrangler d1 migrations apply anonynote --local
npm run dev                             # http://localhost:8787
python3 tools/worker_tests.py           # Worker tests against a local copy (needs a local database with the schema)
```

`npm run dev` passes `--local-upstream localhost:8787`, which is needed because `wrangler.jsonc` has production routes
(without it, local requests look like `http://anonynote.org` and get redirected to HTTPS). The local database is a
SQLite file under `.wrangler/`; it starts empty. To fill it with real data, load a backup with `--local` instead of
`--remote`.

## Releasing

1. Bump `APP_VERSION` in `src/version.js`. It busts the browser cache for CSS and JS and names the service worker's
   caches, so every release that changes anything in `public/` must bump it.
2. Deploy to staging and check it: `npx wrangler deploy --env staging`.
3. Deploy to production: `npx wrangler deploy`. Schema changes go in a new file in `migrations/`, applied with
   `npx wrangler d1 migrations apply anonynote --remote` (and `--env staging` for staging).
4. Commit, tag `vX.Y.Z`, and push with tags.

## Logs

Workers Logs is enabled in `wrangler.jsonc`: every request and log line is searchable in the Cloudflare dashboard
(Workers & Pages → anonynote → Logs) for 3 days on the free plan. The Worker writes structured events through
`src/lib/log.js` and never logs note text, notepad names or contact details.

## Claude Code skill

`.claude/skills/anonynote/` is the [Claude Code](https://claude.com/claude-code) skill used to work on and release the
site: a pre-flight check (`scripts/preflight.sh`), the release procedure and working notes. It isn't part of the site
and is never deployed. Claude Code loads it in sessions started in this folder; to have it everywhere, link it into
your personal skills folder once per computer:

```sh
git clone https://github.com/jasonpetersen/anonynote.git ~/Documents/GitHub/anonynote
mkdir -p ~/.claude/skills
ln -s ~/Documents/GitHub/anonynote/.claude/skills/anonynote ~/.claude/skills/anonynote
```

Then ask Claude Code to work on Anonynote: the skill's pre-flight checks and sets up the rest (tools, sign-ins,
`.dev.vars`, local database).
