// Page rendering: the old PHP pages, as templates (src/pages/html/*.html, converted from the PHP files) filled in with
// the visitor's language strings, the request URL and the app version. Values are inserted raw, as the PHP echoed them;
// they all come from our own locale files and config, never from the request (except the URL, which is escaped).
import { APP_VERSION } from "../version.js";
import { LOCAL_HOST, movingTo, primaryOrigin } from "../lib/common.js";
import headHtml from "./html/head.html";
import topHtml from "./html/top.html";
import bottomHtml from "./html/bottom.html";
import gtmHeadHtml from "./html/gtm-head.html";
import gtmBodyHtml from "./html/gtm-body.html";
import logoSvg from "../../public/img/logo-homepage.svg";
import iconsSvg from "./html/icons.svg";
import elGR from "../../public/locales/el-GR.json";
import enUS from "../../public/locales/en-US.json";
import esMX from "../../public/locales/es-MX.json";
import hiIN from "../../public/locales/hi-IN.json";
import itIT from "../../public/locales/it-IT.json";
import jaJP from "../../public/locales/ja-JP.json";
import ptBR from "../../public/locales/pt-BR.json";
import zhCN from "../../public/locales/zh-CN.json";

const DEFAULT_LANG_CODE = "en-US";
// Cloudflare's published Turnstile test site key (always passes, visible widget), for local development.
const TURNSTILE_TEST_SITE_KEY = "1x00000000000000000000AA";
// Same order as the PHP's glob() over locales/*.json (alphabetical by file name).
const LOCALES = Object.fromEntries([elGR, enUS, esMX, hiIN, itIT, jaJP, ptBR, zhCN].map((l) => [l.core.lang_code, l]));
export const AVAILABLE_LANGS = Object.fromEntries(Object.values(LOCALES).map((l) => [l.core.lang_code, l.core.lang]));

// requestedLang($allowCookie): ?lang=, then (index page only) the lang cookie, else the default; unknown codes fall back.
export function localeFor(request, allowCookie = false) {
	const url = new URL(request.url);
	let code = url.searchParams.get("lang") || "";
	if (!code && allowCookie) {
		const m = /(?:^|;\s*)lang=([^;]*)/.exec(request.headers.get("Cookie") || "");
		code = m ? decodeURIComponent(m[1]) : "";
	}
	return LOCALES[code] || LOCALES[DEFAULT_LANG_CODE];
}

// htmlspecialchars($s, ENT_QUOTES, 'UTF-8')
export function escapeHtml(s) {
	return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}

// json_encode() with PHP's defaults: non-ASCII characters and "/" escaped (\u00f1, \/), so output matches the PHP's.
function phpJsonEncode(value) {
	return JSON.stringify(value)
		.replace(/\//g, "\\/")
		.replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
}

function fill(template, vars, locale) {
	return template.replace(/\{\{(t:)?([a-z_.]+)\}\}/g, (whole, isText, key) => {
		if (isText) {
			const [section, item] = key.split(".");
			const value = locale[section] && locale[section][item];
			if (value === undefined) throw new Error(`missing locale string ${key}`);
			return value;
		}
		if (!(key in vars)) throw new Error(`template variable ${key} not provided`);
		return vars[key];
	});
}

// The move to the new domain (see public/js/move.js), as a script at the very top of the page.
// App pages: take handed-over data out of the address before any other script (Google Tag Manager) can read it, keep it
// only if it came from the old domain, and apply the settings if this browser has none here yet.
// Other pages on the old domain, while the move is on: go to the same page on the new one, unless inside an installed app.
function moveScript(url, env, isApp) {
	const js = (s) => JSON.stringify(s).replace(/</g, "\\u003C");
	if (isApp) {
		return `\t\t<script>(function(){var h=location.hash;if(h.indexOf("#move=")!==0)return;history.replaceState(null,"",location.pathname+location.search);` +
			`if(document.referrer.indexOf(${js((env.LEGACY_ORIGIN || "") + "/")})!==0)return;window._moveData=h.slice(6);` +
			`try{if(localStorage.getItem("_theme")!==null)return;var s=JSON.parse(atob(window._moveData.replace(/-/g,"+").replace(/_/g,"/"))).settings;` +
			`["_theme","_language","_recentNotepads","_installPromptShown"].forEach(function(k){if(typeof s[k]==="string")localStorage.setItem(k,s[k])})}catch(e){}})();</script>\n`;
	}
	if (!movingTo(url, env)) return "";
	return `\t\t<script>if(!navigator.standalone&&matchMedia("(display-mode: browser)").matches)location.replace(${js(env.PRIMARY_ORIGIN)}+location.pathname+location.search+location.hash)</script>\n`;
}

// Renders a full page template, including the shared head/top/bottom parts, for this request.
export function renderPage(template, { request, env, locale, title, desc, isApp = false }) {
	const url = new URL(request.url);
	const origin = primaryOrigin(url, env);
	const gtmId = env.GTM_ID || "";
	const vars = {
		title,
		desc,
		url: escapeHtml(origin + url.pathname + url.search),
		canonical: escapeHtml(origin + url.pathname),
		origin,
		move: moveScript(url, env, isApp),
		// a browser tab on the old domain waits for the server before launching: it may be about to move (public/js/move.js)
		wait_for_server: String(Boolean(env.LEGACY_ORIGIN) && url.origin === env.LEGACY_ORIGIN),
		v: APP_VERSION,
		langs_json: phpJsonEncode(AVAILABLE_LANGS),
		logo_svg: logoSvg,
		icons: iconsSvg,
		turnstile_site_key: escapeHtml(LOCAL_HOST.test(url.hostname) ? TURNSTILE_TEST_SITE_KEY : env.TURNSTILE_SITE_KEY || ""),
	};
	const part = (html, gtmHtml) => fill(html, {
		...vars,
		gtm: gtmId ? fill(gtmHtml, { gtm_id_json: JSON.stringify(gtmId).replace(/</g, "\\u003C").replace(/>/g, "\\u003E"), gtm_id_url: encodeURIComponent(gtmId) }, locale) : "",
	}, locale);
	return fill(template, { ...vars, head: part(headHtml, gtmHeadHtml), top: part(topHtml, gtmBodyHtml), bottom: part(bottomHtml, "") }, locale);
}
