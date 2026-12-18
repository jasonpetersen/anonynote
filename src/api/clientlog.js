// POST /api/client-log: the app reports its own uncaught errors and server-caused sync failures here, so problems that
// happen on visitors' devices (like iOS-only bugs) show up in the Worker's logs next to everything else.
// Anonymous by design: an error message, where in the code, the app version, the screen, the browser. The app never
// sends note text, notepad names or the page address (which contains the notepad's hash). Nothing is stored in D1.
import { field } from "../lib/common.js";
import { logEvent } from "../lib/log.js";

const KINDS = new Set(["error", "unhandledrejection", "sync", "move", "launch-stall"]);
const MAX_BODY = 4096;
const text = (v, max) => (typeof v === "string" ? v.slice(0, max) : undefined);
const int = (v) => (Number.isInteger(v) ? v : undefined);

export async function clientLog({ request, body }) {
	if (Number(request.headers.get("Content-Length") || 0) > MAX_BODY) return new Response(null, { status: 413 });
	const kind = field(body, "kind");
	if (!KINDS.has(kind)) return new Response(null, { status: 400 });
	logEvent("client_error", {
		kind,
		message: text(field(body, "message"), 300),
		source: text(field(body, "source"), 200),
		line: int(field(body, "line")),
		column: int(field(body, "column")),
		version: text(field(body, "version"), 20),
		screen: text(field(body, "screen"), 10),
		standalone: field(body, "standalone") === true,
		ua: text(field(body, "ua"), 200),
	});
	return new Response(null, { status: 204 });
}
