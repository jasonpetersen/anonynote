// Anonynote Worker: entry point and router.
// /api/* reproduces the old api/*.php endpoints (same URLs, with or without .php, and the same JSON).
// Pages, static files, the service worker and the 404 page are ported in a later step; until then non-API paths 404.
import { readJsonBody } from "./lib/common.js";
import { buildNotepad, changeNotepadDesc, deleteAllNotes, findNotepadByHash, findNotepadByName, renameNotepad } from "./api/notepads.js";
import { changeColor, changeColorAll, checkAllBox, checkBox, deleteNote, quickAdd, reorderEntry, saveNote } from "./api/notes.js";
import { syncAll } from "./api/sync.js";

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
	"sync-all": { handler: syncAll, body: true },
};

// Placeholder until 404.php is ported.
function notFound() {
	return new Response("Not found\n", { status: 404, headers: { "Content-Type": "text/html; charset=utf-8" } });
}

async function handleApi(request, env, name) {
	// is-connected answers everyone (the PHP had no X-Requested-With check): an empty, uncached 200.
	if (name === "is-connected") {
		return new Response(null, { headers: { "Cache-Control": "no-store", "Content-Type": "text/html; charset=UTF-8" } });
	}
	const route = API[name];
	// Unknown endpoints and requests without the XHR header get the 404 page, as with PHP.
	if (!route || request.headers.get("X-Requested-With") !== "XMLHttpRequest") return notFound();
	try {
		const ctx = { env, query: new URL(request.url).searchParams, body: route.body ? await readJsonBody(request) : null };
		return await route.handler(ctx);
	} catch (err) {
		// The PHP returned an empty 500 on a database error; the front end shows its "database error" message.
		console.error(`api/${name}:`, err && err.stack ? err.stack : err);
		return new Response(null, { status: 500 });
	}
}

export default {
	async fetch(request, env) {
		const { pathname } = new URL(request.url);
		const api = /^\/api\/([a-z-]+?)(?:\.php)?$/.exec(pathname);
		if (api) return handleApi(request, env, api[1]);
		return notFound();
	},
};
