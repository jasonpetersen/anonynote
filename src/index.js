// Anonynote Worker: entry point and router.
// Static files in public/ are served by Cloudflare before this Worker runs (headers from public/_headers). Everything
// else lands here: the .htaccess redirects, the pages, /api/* (same URLs and JSON as the old api/*.php), and the 404 page.
import { readJsonBody } from "./lib/common.js";
import { appPage, articlePage, notFoundPage, notepadJson, serviceWorker, sitemap } from "./pages/routes.js";
import { buildNotepad, changeNotepadDesc, deleteAllNotes, findNotepadByHash, findNotepadByName, renameNotepad } from "./api/notepads.js";
import { changeColor, changeColorAll, checkAllBox, checkBox, deleteNote, quickAdd, reorderEntry, saveNote } from "./api/notes.js";
import { syncAll } from "./api/sync-legacy.js";
import { sync } from "./api/sync.js";
import { sendContact } from "./api/contact.js";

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

// Local development hosts keep plain http, as the .htaccess allowed (the iPhone tests use the Mac's LAN address).
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)$/;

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
	if (path === "/sitemap") return sitemap();
	if (path === "/sw") return serviceWorker();
	return notFoundPage(request, env);
}

async function handleApi(request, env, name) {
	// is-connected answers everyone (the PHP had no X-Requested-With check): an empty, uncached 200.
	if (name === "is-connected") {
		return new Response(null, { headers: { "Cache-Control": "no-store", "Content-Type": "text/html; charset=UTF-8" } });
	}
	const endpoint = API[name];
	// Unknown endpoints and requests without the XHR header get the 404 page, as with PHP.
	if (!endpoint || request.headers.get("X-Requested-With") !== "XMLHttpRequest") return notFoundPage(request, env);
	try {
		const ctx = { env, query: new URL(request.url).searchParams, body: endpoint.body ? await readJsonBody(request) : null };
		return await endpoint.handler(ctx);
	} catch (err) {
		// The PHP returned an empty 500 on a database error; the front end shows its "database error" message.
		console.error(`api/${name}:`, err && err.stack ? err.stack : err);
		return new Response(null, { status: 500 });
	}
}

export default {
	async fetch(request, env) {
		return withSecurityHeaders(await route(request, env), env);
	},
};
