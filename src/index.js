// Anonynote Worker: entry point. Placeholder until the real router is ported from api/*.php.
export default {
	async fetch(request, env) {
		const row = await env.DB.prepare("SELECT datetime('now') AS now").first();
		return new Response(`Hello from the Anonynote Worker. D1 is reachable; its clock reads ${row.now} UTC.\n`, {
			headers: { "Content-Type": "text/plain; charset=utf-8" },
		});
	},
};
