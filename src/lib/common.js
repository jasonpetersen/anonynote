// Shared pieces for the API handlers: notepad hashes, request parsing and JSON responses.
import Hashids from "hashids";

export const NPNAME_MAX_CHAR = 16;
export const NPDESC_MAX_CHAR = 160;
export const NOTE_MAX_CHAR = 65535;
const HASH_NP_CHAR = 6;

let hasher = null;
let hasherKey = null;
function npHasher(env) {
	const key = env.HASH_NP_SALT + "\u0000" + env.HASH_NP_ALPHABET;
	if (hasherKey !== key) {
		hasher = new Hashids(env.HASH_NP_SALT, HASH_NP_CHAR, env.HASH_NP_ALPHABET);
		hasherKey = key;
	}
	return hasher;
}

export function npEncode(env, id) {
	return npHasher(env).encode(id);
}

// npDecode(): the decoded numbers, or [] for anything that isn't a valid hash (PHP's npDecode() returns array()).
export function npDecode(env, hash) {
	if (typeof hash !== "string" || hash === "") return [];
	try {
		return npHasher(env).decode(hash);
	} catch {
		return [];
	}
}

// implode($npDecodeArray), as the PHP did; returned as a bindable value (a number when it is a safe integer).
export function npidFrom(ids) {
	const s = ids.map(String).join("");
	const n = Number(s);
	return Number.isSafeInteger(n) ? n : s;
}

// json_decode(file_get_contents("php://input"), true): anything but a JSON object behaves like an empty array.
export async function readJsonBody(request) {
	let data = null;
	try {
		data = JSON.parse(await request.text());
	} catch {
		data = null;
	}
	return data !== null && typeof data === "object" && !Array.isArray(data) ? data : {};
}

// Local development hosts: plain http is allowed (as the .htaccess did; the iPhone tests use the Mac's LAN address), and
// the contact form uses Cloudflare's Turnstile test keys.
export const LOCAL_HOST = /^(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)$/;

// The domain's move (7.2.0). PRIMARY_ORIGIN is the site's address and LEGACY_ORIGIN its old one, which runs the same app.
// primaryOrigin: the address to publish for a page (search engines, link previews); other hosts (local, staging) are themselves.
export function primaryOrigin(url, env) {
	return env.PRIMARY_ORIGIN && url.origin === env.LEGACY_ORIGIN ? env.PRIMARY_ORIGIN : url.origin;
}
// movingTo: where browsers on this host should go, or null. MOVE ("1" or "0") is the switch.
export function movingTo(url, env) {
	return env.MOVE === "1" && env.PRIMARY_ORIGIN && url.origin === env.LEGACY_ORIGIN ? env.PRIMARY_ORIGIN : null;
}

// A JSON object's member, as PHP's $arr['key'] gives it (null when missing).
export function field(obj, key) {
	if (obj === null || typeof obj !== "object" || Array.isArray(obj)) return null;
	return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : null;
}

export function json(data) {
	return new Response(JSON.stringify(data), {
		headers: { "Content-Type": "application/json; charset=utf-8" },
	});
}
