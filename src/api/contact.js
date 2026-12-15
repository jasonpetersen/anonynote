// POST /api/send-contact: the contact form, ported from api/send-contact.php.
// PHPMailer sent over Gmail SMTP with OAuth (XOAUTH2); Workers can't speak SMTP, so this sends the same message through
// the Gmail API over HTTPS, using the same OAuth client and refresh token (scope https://mail.google.com/).
// Secrets: OAUTH_CLIENT_ID, OAUTH_CLIENT_SECRET, OAUTH_REFRESH_TOKEN, MAIL_FROM, MAIL_TO, TURNSTILE_SECRET_KEY.
//
// Bot protection (7.1.4): Cloudflare Turnstile. The page renders the widget; this handler sends its token to Siteverify
// and sends nothing unless it passes. The honeypot stays for bots that post without loading the page. Rejections are
// logged as contact_rejected with a reason only, never the visitor's details.
import { field, json, LOCAL_HOST } from "../lib/common.js";
import { logError, logEvent } from "../lib/log.js";

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

// A practical stand-in for PHP's FILTER_VALIDATE_EMAIL: one @, a dotted domain, no spaces or control characters.
const EMAIL = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

// Domains reserved for documentation and testing (RFC 2606 / 6761): never a real sender. Subdomains included.
const RESERVED_DOMAIN = /(^|\.)(example\.(com|net|org)|[^.]+\.(example|test|invalid|localhost)|example|test|invalid|localhost)$/i;
export const isReservedEmail = (email) => RESERVED_DOMAIN.test(email.slice(email.lastIndexOf("@") + 1));

// trim() of a scalar, as the PHP did; anything else counts as empty.
const clean = (v) => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
// PHP's empty(): "" and "0" are both empty.
const isEmpty = (s) => s === "" || s === "0";
// Header values must never carry line breaks (header injection); PHPMailer stripped them too.
const oneLine = (s) => s.replace(/[\r\n]+/g, " ");

function base64Utf8(s) {
	const bytes = new TextEncoder().encode(s);
	let bin = "";
	for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(bin);
}
// RFC 2047 encoded-word for non-ASCII header text.
const encodeWord = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${base64Utf8(s)}?=`);
// A display name in an address header, quoted if it has specials.
const displayName = (s) => (/^[\x20-\x7e]*$/.test(s) && /[()<>@,;:\\".[\]]/.test(s) ? `"${s.replace(/["\\]/g, "\\$&")}"` : encodeWord(s));

async function accessToken(env) {
	const r = await fetch("https://oauth2.googleapis.com/token", {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			client_id: env.OAUTH_CLIENT_ID,
			client_secret: env.OAUTH_CLIENT_SECRET,
			refresh_token: env.OAUTH_REFRESH_TOKEN,
			grant_type: "refresh_token",
		}),
	});
	if (!r.ok) throw new Error(`token endpoint HTTP ${r.status}`);
	return (await r.json()).access_token;
}

export function buildMessage(env, name, email, message) {
	const lines = [
		`From: Anonynote Contact Form <${env.MAIL_FROM}>`,
		`To: ${env.MAIL_TO}`,
		`Reply-To: ${displayName(oneLine(name))} <${oneLine(email)}>`,
		`Subject: ${encodeWord(oneLine(`Anonynote: Message from ${name}`))}`,
		"MIME-Version: 1.0",
		"Content-Type: text/plain; charset=UTF-8",
		"Content-Transfer-Encoding: base64",
		"",
		base64Utf8(`Name: ${name}\nEmail: ${email}\n\nMessage:\n${message}`).replace(/.{76}/g, "$&\r\n"),
	];
	return lines.join("\r\n");
}

// Siteverify: true only for a token Cloudflare accepts, issued for this site. Fails closed (no secret, Cloudflare
// unreachable, wrong hostname). Local hosts use the test keys, whose tokens report a placeholder hostname.
async function turnstilePasses(env, request, token) {
	if (!env.TURNSTILE_SECRET_KEY) throw new Error("TURNSTILE_SECRET_KEY is not set");
	const form = new URLSearchParams({ secret: env.TURNSTILE_SECRET_KEY, response: token });
	const ip = request.headers.get("CF-Connecting-IP");
	if (ip) form.set("remoteip", ip);
	const r = await fetch(SITEVERIFY, { method: "POST", body: form });
	if (!r.ok) throw new Error(`Siteverify HTTP ${r.status}`);
	const out = await r.json();
	const host = new URL(request.url).hostname;
	if (out.success && (LOCAL_HOST.test(host) || out.hostname === host)) return true;
	logEvent("contact_rejected", { reason: "turnstile", codes: (out["error-codes"] || []).join(",").slice(0, 200), hostnameMatch: out.hostname === host });
	return false;
}

const reject = (reason, result) => {
	logEvent("contact_rejected", { reason });
	return json({ result });
};

export async function sendContact({ env, request, body }) {
	if (!isEmpty(clean(field(body, "website")))) return reject("honeypot", "success"); // honeypot: pretend it worked
	const name = clean(field(body, "name")), email = clean(field(body, "email")), message = clean(field(body, "message"));
	if (isEmpty(name) || isEmpty(email) || isEmpty(message)) return reject("invalid", "invalid");
	if (!EMAIL.test(email) || email.length > 254) return reject("invalid_email", "invalid_email");
	if (isReservedEmail(email)) return reject("reserved_email", "invalid_email");
	const token = clean(field(body, "turnstile"));
	if (token === "" || token.length > 2048) return reject("turnstile_missing", "verify");
	try {
		if (!(await turnstilePasses(env, request, token))) return json({ result: "verify" });
	} catch (err) {
		logError("contact_error", err);
		return json({ result: "error" });
	}
	try {
		const raw = base64Utf8(buildMessage(env, name, email, message)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
		const r = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
			method: "POST",
			headers: { Authorization: `Bearer ${await accessToken(env)}`, "Content-Type": "application/json" },
			body: JSON.stringify({ raw }),
		});
		if (!r.ok) throw new Error(`Gmail API HTTP ${r.status}`);
		return json({ result: "success" });
	} catch (err) {
		logError("contact_error", err);// the error only: never the visitor's name, address or message
		return json({ result: "error" });
	}
}
