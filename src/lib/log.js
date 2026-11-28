// Structured logs for Cloudflare Workers Logs (enabled by "observability" in wrangler.jsonc). Entries are searchable in
// the dashboard (Workers & Pages -> anonynote -> Logs) for 3 days on the free plan. Each entry is one object, so its
// fields can be filtered on (for example event = "sync").
//
// Never log user content: notepad names work as passwords, notepad hashes appear in links, and note text and contact
// form details are private. Log what happened (events, counts, endpoint names, error messages, versions), not what
// anyone wrote.

export function logEvent(event, fields = {}) {
	console.log({ event, ...fields });
}

export function logError(event, err, fields = {}) {
	console.error({
		event,
		message: err && err.message ? String(err.message).slice(0, 500) : String(err).slice(0, 500),
		stack: err && err.stack ? String(err.stack).slice(0, 2000) : undefined,
		...fields,
	});
}
