// Retakes the install screenshots listed in public/site.webmanifest, into public/img/screenshots/.
// Usage (from the project root, with `npm run dev` running): node tools/pwa_screenshots.mjs
//
// Drives a headless Chrome with a temporary profile, as an installed app. The notes are made up: they live in throwaway
// zz_ notepads in the LOCAL database, deleted at the end; the names shown are swapped in on screen only.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SITE = "http://localhost:8787";
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PORT = 9333;
const OUT = "public/img/screenshots";
const PAD = "zz_shots";
const SCREENS = [
	{ name: "phone", width: 412, height: 892, scale: 2.5, mobile: true },
	{ name: "desktop", width: 1280, height: 800, scale: 1.5, mobile: false },
];
const TITLE = "Weekend trip", DESC = "Everything for the cabin, in one place";
const RECENT = ["Weekend trip", "Groceries", "Book club", "Garden plans", "Gift ideas"];
const NOTES = [ // top to bottom: text, color, checked
	["Leave Friday by 4 to beat the traffic", 2, 0],
	["Firewood and matches", 8, 0],
	["Pick up the cabin keys from Sam", 5, 0],
	["Board games and a deck of cards", 6, 0],
	["Pancake mix, maple syrup, coffee", 3, 1],
	["Download maps for offline use", 4, 1],
	["Rain jackets", 7, 0],
	["Book the canoe for Saturday morning", 0, 1],
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const d1 = (sql) => execFileSync("npx", ["wrangler", "d1", "execute", "anonynote", "--local", "--command", sql], { stdio: "pipe" });
const cleanup = () => {
	d1(`DELETE FROM notes WHERE npid IN (SELECT id FROM notepads WHERE npname = '${PAD}')`);
	d1(`DELETE FROM notepads WHERE npname = '${PAD}'`);
};

async function seed() {
	const pad = crypto.randomUUID();
	const ops = [{ seq: 1, type: "pad.create", cid: pad, name: PAD, desc: DESC }];
	[...NOTES].reverse().forEach(([text, color, checked], i) => // each new note goes on top
		ops.push({ seq: i + 2, type: "note.create", cid: crypto.randomUUID(), pad: { cid: pad }, text, color, checked }));
	const r = await fetch(`${SITE}/api/sync`, { method: "POST", headers: { "X-Requested-With": "XMLHttpRequest", "Content-Type": "application/json" }, body: JSON.stringify({ ops }) });
	const results = (await r.json()).results;
	if (results.length !== ops.length || !results[0].hash) throw new Error("seeding failed");
	return results[0].hash;
}

async function connect() {
	for (let i = 0; i < 40; i++) {
		try {
			const page = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((t) => t.type === "page");
			const ws = new WebSocket(page.webSocketDebuggerUrl);
			await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
			let id = 0;
			const waiting = new Map();
			ws.onmessage = (e) => {
				const m = JSON.parse(e.data);
				if (!waiting.has(m.id)) return;
				const [ok, no] = waiting.get(m.id);
				waiting.delete(m.id);
				m.error ? no(new Error(m.error.message)) : ok(m.result);
			};
			return (method, params = {}) => new Promise((ok, no) => { waiting.set(++id, [ok, no]); ws.send(JSON.stringify({ id, method, params })); });
		} catch { await sleep(250); }
	}
	throw new Error("Chrome didn't start");
}

const profile = mkdtempSync(join(tmpdir(), "anonynote-shots-"));
let chrome;
try {
	cleanup();
	const hash = await seed();
	mkdirSync(OUT, { recursive: true });
	chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "--no-first-run", "--hide-scrollbars", "about:blank"], { stdio: "ignore" });
	const cdp = await connect();
	const run = async (expression) => {
		const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
		if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || "page error");
		return r.result.value;
	};
	await cdp("Network.enable");
	await cdp("Network.setBlockedURLs", { urls: ["*googletagmanager.com*", "*google-analytics.com*"] });
	await cdp("Page.enable");
	await cdp("Page.addScriptToEvaluateOnNewDocument", { source: "localStorage.setItem('_theme','0');" +
		"{const o=matchMedia.bind(window);window.matchMedia=(q)=>/display-mode: standalone/.test(q)?{matches:true,addEventListener(){},addListener(){}}:o(q);}" });
	for (const s of SCREENS) {
		await cdp("Emulation.setDeviceMetricsOverride", { width: s.width, height: s.height, deviceScaleFactor: s.scale, mobile: s.mobile });
		await cdp("Emulation.setTouchEmulationEnabled", { enabled: s.mobile });
		for (const view of ["notepad", "home"]) {
			await cdp("Page.navigate", { url: `${SITE}/?override=1` });
			for (let i = 0; ; i++) {
				await sleep(250);
				if (await run("typeof appLaunched !== 'undefined' && appLaunched")) break;
				if (i > 60) throw new Error("the app didn't launch");
			}
			if (view === "notepad") {
				await run(`findNotepadByHash(${JSON.stringify(hash)})`);
				await sleep(2500);
				await run(`catalog[notepadIdLocal].npname = ${JSON.stringify(TITLE)}; fillNotepadName(); document.activeElement.blur(); 0`);
			} else {
				await run(`catalog = {}; ${JSON.stringify(RECENT)}.forEach((n, i) => { catalog[i + 1] = { npname: n, nphash: 'x' + i, lastOpen: 100 - i }; });
					buildRecentNotepads(); document.getElementById('recent-notepads-button').click(); document.activeElement.blur(); 0`);
			}
			await sleep(4000); // animations and the status icon
			const shot = await cdp("Page.captureScreenshot", { format: "png" });
			writeFileSync(join(OUT, `${s.name}-${view}.png`), Buffer.from(shot.data, "base64"));
			console.log(`${s.name}-${view}.png  ${Math.round(s.width * s.scale)}x${Math.round(s.height * s.scale)}`);
		}
	}
} finally {
	if (chrome) { chrome.kill(); await sleep(1500); }
	rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
	cleanup();
}
process.exit(0);
