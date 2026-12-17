// The site's pages, ported from index.php, about.php, credits.php, contact.php, 404.php, json.php, sitemap.php and sw.php.
import { APP_VERSION } from "../version.js";
import { npDecode, npidFrom, primaryOrigin } from "../lib/common.js";
import { localeFor, renderPage } from "./render.js";
import indexHtml from "./html/index.html";
import aboutHtml from "./html/about.html";
import creditsHtml from "./html/credits.html";
import contactHtml from "./html/contact.html";
import notFoundHtml from "./html/404.html";
import swJs from "./html/sw.js.txt";

const HTML = { "Content-Type": "text/html; charset=UTF-8" };

// The app shell: /, /np/{hash} and /local/{id}. Only this page honours the lang cookie, as in the PHP.
export function appPage(request, env) {
	const locale = localeFor(request, true);
	const html = renderPage(indexHtml, { request, env, locale, title: `${locale.core.app_name} - ${locale.app.tagline}`, desc: locale.app.meta_desc, isApp: true });
	return new Response(html, { headers: HTML });
}

const ARTICLES = { about: aboutHtml, credits: creditsHtml, contact: contactHtml };

export function articlePage(request, env, name) {
	const locale = localeFor(request);
	const html = renderPage(ARTICLES[name], { request, env, locale, title: `${locale[name].title} - ${locale.core.app_name}`, desc: locale[name].meta_desc });
	return new Response(html, { headers: HTML });
}

export function notFoundPage(request, env) {
	const locale = localeFor(request);
	const html = renderPage(notFoundHtml, { request, env, locale, title: `${locale.error.title} - ${locale.core.app_name}`, desc: locale.error.meta_desc });
	return new Response(html, { status: 404, headers: HTML });
}

// /json/{hash}: the notepad's notes as public JSON, newest first. Unknown notepads get the 404 page.
// Deliberate fix: the PHP used JSON_NUMERIC_CHECK, which turned a note whose text was all digits into a number (losing
// precision for long ones); note text stays a string here.
export async function notepadJson(request, env, hash) {
	const ids = npDecode(env, hash);
	if (ids.length) {
		const npid = npidFrom(ids);
		const [pad, notes] = await env.DB.batch([
			env.DB.prepare("SELECT id FROM notepads WHERE id = ?1 LIMIT 1").bind(npid),
			env.DB.prepare("SELECT id, org, checked, color, text FROM notes WHERE npid = ?1 ORDER BY id DESC").bind(npid),
		]);
		if (pad.results.length) {
			return new Response(JSON.stringify(notes.results, null, 4), {
				headers: {
					"Content-Type": "application/json; charset=utf-8",
					"Expires": "Sun, 01 Jan 2014 00:00:00 GMT",
					"Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
					"Pragma": "no-cache",
				},
			});
		}
	}
	return notFoundPage(request, env);
}

export function sitemap(request, env) {
	const origin = primaryOrigin(new URL(request.url), env);
	const urls = [origin, ...["about", "credits", "contact"].map((p) => `${origin}/${p}`)];
	const body = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
		urls.map((u) => `  <url>\n    <loc>${u}</loc>\n    <changefreq>weekly</changefreq>\n    <priority>1.0</priority>\n  </url>\n`).join("") +
		"</urlset>\n";
	return new Response(body, { headers: { "Content-Type": "text/xml; charset=utf-8" } });
}

// The service worker stays at /sw.php: every installed copy of the app checks that exact URL for updates.
export function serviceWorker() {
	return new Response(swJs.replaceAll("{{v}}", APP_VERSION), { headers: { "Content-Type": "application/javascript" } });
}
