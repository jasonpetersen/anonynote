#!/bin/bash
# Anonynote pre-flight: checks everything needed to work on Anonynote and release it, fixes what is safe to fix
# automatically, and reports the rest. Never prints secret values (only names) and never changes production.
#
#   preflight.sh               run every check
#
# The skill lives in the repo (.claude/skills/anonynote/), usually reached through the link
# ~/.claude/skills/anonynote -> <repo>/.claude/skills/anonynote, so the repo is found from this script's own location.
#
# Output: one line per check, starting with
#   [PASS]    all good
#   [FIXED]   was wrong, fixed automatically (safe, local-only fixes)
#   [ACTION]  needs Claude to act after asking, or the user to act: see references/fixes.md under the check's id
#   [INFO]    worth knowing, not a problem
# Exit status: 0 when nothing needs action, 1 otherwise.

SKILL_DIR="$(cd "$(dirname "$0")/.." && pwd -P)"   # -P: the real folder, through the link
REPO_GUESS="$(cd "$SKILL_DIR/../../.." && pwd -P)"
REMOTE_RE='github\.com[:/]jasonpetersen/anonynote(\.git)?$'
SITE="https://anonynote.org"
STAGING_URL="https://anonynote-staging.anonynote.workers.dev"
NODE_MIN=20
ACTIONS=0

pass()   { echo "[PASS]   $1 — $2"; }
fixed()  { echo "[FIXED]  $1 — $2"; }
action() { echo "[ACTION] $1 — $2"; ACTIONS=$((ACTIONS + 1)); }
info()   { echo "[INFO]   $1 — $2"; }

# A folder is the Anonynote repo if it is a git repository whose origin is jasonpetersen/anonynote and it has
# wrangler.jsonc. Folder names don't count: backups, zips and the old PHP copies fail this test.
is_repo() {
	[ -d "$1/.git" ] && [ -f "$1/wrangler.jsonc" ] || return 1
	git -C "$1" remote get-url origin 2>/dev/null | grep -qE "$REMOTE_RE"
}

echo "Anonynote pre-flight ($(date '+%Y-%m-%d %H:%M'))"

# ---------------------------------------------------------------------------------------------------- tools
for t in git curl python3; do
	if command -v $t >/dev/null; then pass "tool-$t" "$($t --version 2>&1 | head -1)"; else action "tool-$t" "$t is not installed"; fi
done
if command -v node >/dev/null && command -v npm >/dev/null; then
	nv=$(node -p 'process.versions.node.split(".")[0]')
	if [ "$nv" -ge "$NODE_MIN" ]; then pass "tool-node" "Node $(node --version), npm $(npm --version)"
	else action "tool-node" "Node $(node --version) is older than the required $NODE_MIN"; fi
else action "tool-node" "Node.js/npm not installed"; fi
if command -v gh >/dev/null; then pass "tool-gh" "$(gh --version | head -1)"; else action "tool-gh" "GitHub CLI (gh) not installed"; fi
command -v brew >/dev/null && info "homebrew" "available for installing tools" || info "homebrew" "not installed (needed to install missing tools)"

# ---------------------------------------------------------------------------------------------------- repo
if is_repo "$REPO_GUESS"; then
	REPO="$REPO_GUESS"
	pass "repo-found" "$REPO"
else
	action "repo-missing" "this skill isn't inside a clone of the Anonynote repo ($SKILL_DIR): see SETUP.md, \"Claude Code skill\""
	REPO=""
fi
if [ -n "$REPO" ]; then
	link="$HOME/.claude/skills/anonynote"
	if [ -L "$link" ] && [ "$(cd "$link" && pwd -P)" = "$SKILL_DIR" ]; then pass "skill-link" "$link points at the repo's copy"
	else action "skill-link" "$link is not a link to $SKILL_DIR"; fi
fi

if [ -n "$REPO" ]; then
	cd "$REPO" || exit 1
	branch=$(git rev-parse --abbrev-ref HEAD)
	dirty=$(git status --porcelain | wc -l | tr -d ' ')
	[ "$branch" = "master" ] && pass "repo-branch" "on master" || action "repo-branch" "on branch '$branch', not master"
	[ "$dirty" -eq 0 ] && pass "repo-clean" "no uncommitted changes" || action "repo-clean" "$dirty uncommitted change(s): ask the user what they are before touching them"
	if git fetch -q origin 2>/dev/null; then
		read -r ahead behind < <(git rev-list --left-right --count master...origin/master)
		if [ "$behind" -gt 0 ] && [ "$ahead" -eq 0 ] && [ "$dirty" -eq 0 ] && [ "$branch" = "master" ]; then
			git pull -q --ff-only origin master && fixed "repo-current" "pulled $behind new commit(s) from GitHub" || action "repo-current" "pull failed"
		elif [ "$behind" -gt 0 ]; then action "repo-current" "$behind commit(s) behind GitHub (not pulled automatically: see repo-branch/repo-clean)"
		else pass "repo-current" "up to date with GitHub"; fi
		[ "$ahead" -gt 0 ] && action "repo-unpushed" "$ahead local commit(s) not on GitHub: $(git log --format=%s origin/master..master | head -3 | paste -sd ';' -)"
	else
		action "repo-current" "could not reach GitHub (git fetch failed)"
	fi
	git config user.name >/dev/null && git config user.email >/dev/null \
		&& pass "git-identity" "commits will be authored as $(git config user.name)" \
		|| action "git-identity" "git user.name/user.email not set"

	# ------------------------------------------------------------------------------------------------ dependencies
	if [ ! -d node_modules ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
		npm install --silent >/dev/null 2>&1 && fixed "npm-install" "installed dependencies" || action "npm-install" "npm install failed"
	fi
	if WV=$(npx --no-install wrangler --version 2>/dev/null | tail -1); then pass "wrangler" "Wrangler $WV"
	else action "wrangler" "Wrangler not runnable (npm install needed?)"; WV=""; fi

	# ------------------------------------------------------------------------------------------------ logins
	if command -v gh >/dev/null; then
		if gh auth status >/dev/null 2>&1; then
			[ "$(gh api repos/jasonpetersen/anonynote -q .permissions.push 2>/dev/null)" = "true" ] \
				&& pass "gh-auth" "signed in with push access to jasonpetersen/anonynote" \
				|| action "gh-auth" "signed in, but without push access to jasonpetersen/anonynote"
		else action "gh-auth" "GitHub CLI not signed in"; fi
	fi
	CF_OK=0
	if [ -n "$WV" ]; then
		if npx --no-install wrangler whoami 2>&1 | grep -q "You are logged in"; then
			dbs=$(npx --no-install wrangler d1 list --json 2>/dev/null | python3 -c 'import sys,json; print(" ".join(sorted(d["name"] for d in json.load(sys.stdin))))' 2>/dev/null)
			if [[ " $dbs " == *" anonynote "* && " $dbs " == *" anonynote-staging "* ]]; then
				pass "cf-auth" "Wrangler signed in; account has the anonynote and anonynote-staging databases"; CF_OK=1
			else action "cf-auth" "Wrangler signed in, but to an account without the Anonynote databases"; fi
		else action "cf-auth" "Wrangler not signed in to Cloudflare"; fi
	fi

	# ------------------------------------------------------------------------------------------------ secrets
	names() { grep -oE '^[A-Z_]+=' "$1" | tr -d '=' | sort; }
	if [ ! -f .dev.vars ]; then
		action "dev-vars" ".dev.vars missing (create from .dev.vars.example; the user fills in values from Apple Passwords)"
	else
		[ "$(stat -f %Lp .dev.vars 2>/dev/null || stat -c %a .dev.vars)" = "600" ] || { chmod 600 .dev.vars && fixed "dev-vars-mode" "made .dev.vars readable only by its owner"; }
		missing=$(comm -23 <(names .dev.vars.example) <(names .dev.vars) | paste -sd ' ' -)
		extra=$(comm -13 <(names .dev.vars.example) <(names .dev.vars) | paste -sd ' ' -)
		# A value identical to the example's placeholder hasn't been filled in. Compares values without printing any.
		unfilled=$(python3 - <<'EOF'
import re
def load(p):
    return {m.group(1): m.group(2) for m in re.finditer(r'^([A-Z_]+)=(.*)$', open(p, encoding="utf-8").read(), re.M)}
ex, real = load(".dev.vars.example"), load(".dev.vars")
# TURNSTILE_SECRET_KEY's example value is Cloudflare's public test secret, which IS the right local value.
print(" ".join(k for k in sorted(ex) if k in real and real[k] == ex[k] and ex[k] not in ('""', "") and k != "TURNSTILE_SECRET_KEY"))
EOF
)
		if [ -z "$missing$extra$unfilled" ]; then pass "dev-vars" ".dev.vars has all $(names .dev.vars.example | wc -l | tr -d ' ') names, filled in (values not shown)"
		else action "dev-vars" ".dev.vars problems — missing: ${missing:-none}; unexpected: ${extra:-none}; still placeholders: ${unfilled:-none}"; fi
	fi
	if [ "$CF_OK" = 1 ]; then
		want=$(names .dev.vars.example | paste -sd ' ' -)
		for env in production staging; do
			flag=""; [ "$env" = staging ] && flag="--env staging"
			have=$(npx --no-install wrangler secret list $flag --format json 2>/dev/null | python3 -c 'import sys,json; print(" ".join(sorted(s["name"] for s in json.load(sys.stdin))))' 2>/dev/null)
			miss=$(comm -23 <(tr ' ' '\n' <<<"$want") <(tr ' ' '\n' <<<"$have") | paste -sd ' ' -)
			[ "$env" = staging ] && miss=$(sed -E 's/(^| )GTM_ID( |$)/\1/' <<<"$miss" | xargs)  # staging has no GTM by design
			[ -z "$miss" ] && pass "cf-secrets-$env" "all secrets set on Cloudflare (names only)" || action "cf-secrets-$env" "missing on Cloudflare: $miss"
		done
	fi

	# ------------------------------------------------------------------------------------------------ databases
	if [ -n "$WV" ]; then
		if npx --no-install wrangler d1 migrations list anonynote --local 2>&1 | grep -q "No migrations to apply"; then
			pass "db-local" "local database has every migration"
		else
			npx --no-install wrangler d1 migrations apply anonynote --local >/dev/null 2>&1 \
				&& fixed "db-local" "applied migrations to the local database" || action "db-local" "could not apply local migrations"
		fi
	fi
	if [ "$CF_OK" = 1 ]; then
		npx --no-install wrangler d1 migrations list anonynote --remote 2>&1 | grep -q "No migrations to apply" \
			&& pass "db-production" "production database has every migration" \
			|| action "db-production" "production database has unapplied migrations (never applied automatically)"
	fi

	# ------------------------------------------------------------------------------------------------ live site
	repo_v=$(grep -oE 'APP_VERSION = "[^"]+"' src/version.js | cut -d'"' -f2)
	live_v=$(curl -s -m 15 -A "anonynote-preflight" "$SITE/" | grep -oE 'var appVer = "[^"]+"' | cut -d'"' -f2)
	ic=$(curl -s -m 15 -o /dev/null -w '%{http_code}' -A "anonynote-preflight" "$SITE/api/is-connected")
	if [ -z "$live_v" ]; then action "site-version" "could not read the version from $SITE"
	elif [ "$live_v" = "$repo_v" ]; then pass "site-version" "$SITE serves $live_v, same as the repo"
	else action "site-version" "$SITE serves $live_v but the repo says $repo_v"; fi
	[ "$ic" = "200" ] && pass "site-health" "is-connected answers 200 (Worker and database up)" || action "site-health" "is-connected answered $ic"

	# ------------------------------------------------------------------------------------------------ staging
	grep -A3 '"name": "anonynote-staging"' wrangler.jsonc | grep -q '"workers_dev": false' \
		&& pass "staging-config" "staging address is off in wrangler.jsonc" \
		|| action "staging-config" "wrangler.jsonc has the staging address switched on"
	if [ -n "$STAGING_URL" ]; then
		sc=$(curl -s -m 15 -o /dev/null -w '%{http_code}' -A "anonynote-preflight" "$STAGING_URL/")
		[ "$sc" = "404" ] && pass "staging-live" "staging address is off (404)" || action "staging-live" "staging address answers $sc: it is publicly reachable"
	fi
fi

echo
[ "$ACTIONS" -eq 0 ] && echo "READY: every check passed." || echo "NOT READY: $ACTIONS item(s) need action (see references/fixes.md)."
[ "$ACTIONS" -eq 0 ]
