// Anonynote Worker: entry point and router.
// Static files in public/ are served by Cloudflare before this Worker runs (headers from public/_headers). Everything
// else lands here: the .htaccess redirects, the pages, /api/* (same URLs and JSON as the old api/*.php), and the 404 page.
import { LOCAL_HOST, movingTo, readJsonBody } from "./lib/common.js";
import { appPage, articlePage, notFoundPage, notepadJson, serviceWorker, sitemap } from "./pages/routes.js";
import { buildNotepad, changeNotepadDesc, deleteAllNotes, findNotepadByHash, findNotepadByName, renameNotepad } from "./api/notepads.js";
import { changeColor, changeColorAll, checkAllBox, checkBox, deleteNote, quickAdd, reorderEntry, saveNote } from "./api/notes.js";
import { syncAll } from "./api/sync-legacy.js";
import { sync } from "./api/sync.js";
import { sendContact } from "./api/contact.js";
import { clientLog } from "./api/clientlog.js";
import { logError, logEvent } from "./lib/log.js";

// GET endpoints read the query string; the rest read a JSON body (the PHP didn't check the method, and neither do we).
const API = {
	"find-notepad-by-hash": { handler: findNotepadByHash },
	"build-notepad": { handler: buildNotepad },
	"find-notepad-by-name": { handler: findNotepadByName, body: true },
	"rename-notepad": { handler: renameNotepad, body: true },
	"change-notepad-desc": { handler: changeNotepadDesc, body: true },
	"delete-all-notes": { handler: deleteAllNotes, body: true },
	"quick-add": { handler: quickAdd, body: true },
	"save-note": { handler: saveNote, body: true },
	"delete-note": { handler: deleteNote, body: true },
	"change-color": { handler: changeColor, body: true },
	"change-color-all": { handler: changeColorAll, body: true },
	"check-box": { handler: checkBox, body: true },
	"check-all-box": { handler: checkAllBox, body: true },
	"reorder-entry": { handler: reorderEntry, body: true },
	"sync-all": { handler: syncAll, body: true }, // legacy: front ends from before Sync v2
	"sync": { handler: sync, body: true }, // Sync v2
	"send-contact": { handler: sendContact, body: true },
	"client-log": { handler: clientLog, body: true }, // browser error reports (see src/api/clientlog.js)
};

// The .htaccess security headers, for every response this Worker produces (public/_headers covers static files).
const SECURITY_HEADERS = {
	"Strict-Transport-Security": "max-age=31536000",
	"X-Content-Type-Options": "nosniff",
	"X-Frame-Options": "SAMEORIGIN",
	"Referrer-Policy": "strict-origin-when-cross-origin",
	"Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
};

function withSecurityHeaders(response, env) {
	const r = new Response(response.body, response);
	for (const [k, v] of Object.entries(SECURITY_HEADERS)) r.headers.set(k, v);
	if (env.NOINDEX === "1") r.headers.set("X-Robots-Tag", "noindex, nofollow"); // staging: keep it out of search results
	return r;
}

function redirect(location) {
	return new Response(null, { status: 301, headers: { Location: location } });
}

// The .htaccess redirects, in its order. Returns a redirect Response, or null to carry on.
function canonicalRedirect(url) {
	if (url.pathname.length > 1 && url.pathname.endsWith("/")) return redirect(url.pathname.replace(/\/+$/, "") + url.search);
	if (/(^|\/)favicon\.ico$/.test(url.pathname) && url.pathname !== "/favicons/favicon.ico") return redirect("/favicons/favicon.ico");
	if (/^www\./i.test(url.hostname)) return redirect(`https://${url.host.replace(/^www\./i, "")}${url.pathname}${url.search}`);
	if (url.protocol === "http:" && !LOCAL_HOST.test(url.hostname)) return redirect(`https://${url.host}${url.pathname}${url.search}`);
	const index = /^(.*\/)index\.php$/.exec(url.pathname);
	if (index) return redirect(index[1] + url.search);
	return null;
}

async function route(request, env) {
	const url = new URL(request.url);
	const redirected = canonicalRedirect(url);
	if (redirected) return redirected;
	const path = url.pathname.replace(/\.php$/, ""); // extension-less URLs, as the .htaccess rewrote them
	const api = /^\/api\/([a-z-]+)$/.exec(path);
	if (api) return handleApi(request, env, api[1]);
	if (path === "/" || /^\/np\/[a-zA-Z0-9]+$/.test(path) || /^\/local\/[0-9]+$/.test(path)) return appPage(request, env);
	if (path === "/about" || path === "/credits" || path === "/contact") return articlePage(request, env, path.slice(1));
	const json = /^\/json\/([a-zA-Z0-9]+)$/.exec(path);
	if (json) return notepadJson(request, env, json[1]);
	if (path === "/json") return notepadJson(request, env, url.searchParams.get("np") || ""); // the old /json.php?np= form
	if (path === "/sitemap") return sitemap(request, env);
	if (path === "/sw") return serviceWorker();
	return notFoundPage(request, env);
}

// Endpoints only front ends from before 7.0.0 (cached 6.x) still call. Logged, so their use can be seen before retiring them.
const LEGACY = new Set(["save-note", "quick-add", "delete-note", "delete-all-notes", "reorder-entry", "change-color",
	"change-color-all", "check-box", "check-all-box", "change-notepad-desc", "sync-all"]);

async function handleApi(request, env, name) {
	// is-connected answers everyone (the PHP had no X-Requested-With check), uncached. "Connected" means this Worker and its
	// database both answer: during a D1 outage the app then treats itself as offline, keeps working from the device and
	// queues edits until the database is back. SELECT 1 reads no table rows, so it costs nothing against D1's limits.
	if (name === "is-connected") {
		let dbOk = true;
		try {
			await env.DB.prepare("SELECT 1").first();
		} catch (err) {
			dbOk = false;
			logError("db_unreachable", err);
		}
		const headers = { "Cache-Control": "no-store", "Content-Type": "text/html; charset=UTF-8" };
		const primary = movingTo(new URL(request.url), env);
		if (primary) headers["X-Anonynote-Primary"] = primary; // tells browser tabs on the old domain to move (public/js/move.js)
		return new Response(null, { status: dbOk ? 200 : 503, headers });
	}
	const endpoint = API[name];
	// Unknown endpoints and requests without the XHR header get the 404 page, as with PHP.
	if (!endpoint || request.headers.get("X-Requested-With") !== "XMLHttpRequest") return notFoundPage(request, env);
	if (LEGACY.has(name)) logEvent("legacy_endpoint", { endpoint: name });
	try {
		const ctx = { env, request, query: new URL(request.url).searchParams, body: endpoint.body ? await readJsonBody(request) : null };
		return await endpoint.handler(ctx);
	} catch (err) {
		// The PHP returned an empty 500 on a database error; the front end shows its "database error" message.
		logError("api_error", err, { endpoint: name });
		return new Response(null, { status: 500 });
	}
}

export default {
	async fetch(request, env) {
		return withSecurityHeaders(await route(request, env), env);
	},
};
