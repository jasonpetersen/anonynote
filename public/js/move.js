// The move from anonynote.org to anonynote.app (7.2.0).
//
// Both domains run the same Worker and database, so every notepad is at the same path on either one. What doesn't follow
// by itself is the data a browser keeps per domain: the list of notepads opened on this device, the settings, and edits
// not sent yet. So the old domain doesn't redirect blindly. In a browser tab, once everything unsent has been delivered,
// it hands the list and settings to the new domain and goes there (moveAway). The new domain merges them (moveReceive).
// Nothing is deleted on the old domain.
//
// An installed app belongs to the domain it was installed from and can't be moved, so it never leaves: it keeps working
// and updating on the old domain.
//
// The server decides whether the move is on: /api/is-connected on the old domain names the new one in a header (MOVE in
// wrangler.jsonc). Turning that off stops new redirects at once, whatever version a browser has cached.
//
// The data travels in the URL fragment, which browsers never send to a server. The receiving page takes it out of the
// address before any other script runs, and only accepts it from the old domain (moveScript in src/pages/render.js).

const MOVE_WAIT = 8000;// milliseconds; longest the launch waits for unsent changes to go out (or for the merge)
const MOVE_MAX_PADS = 200;// most recent notepads to hand over: keeps the address well inside every browser's limit
const MOVE_FILL_PADS = 10;// notepads whose notes are downloaded right after the move, so they open offline as before
const MOVE_SETTINGS = ['_theme', '_language', '_recentNotepads', '_installPromptShown'];

let movePrimary = null;// the new domain's origin, when the server says this one has moved

function moveEncode(obj) {
	let bin = '';
	new TextEncoder().encode(JSON.stringify(obj)).forEach(function(b) { bin += String.fromCharCode(b); });
	return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function moveDecode(str) {
	let bin = atob(str.replace(/-/g, '+').replace(/_/g, '/'));
	return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, function(c) { return c.charCodeAt(0); })));
}

function moveTimeout(ms) { return new Promise(function(r) { setTimeout(r, ms); }); }

//** LEAVING THE OLD DOMAIN **//

// Called at launch. Returns true if the page is on its way to the new domain (the caller then stops launching).
// Any doubt (offline, unsent changes, new domain unreachable) means staying put this time; the next visit tries again.
async function moveAway() {
	if (!movePrimary || movePrimary === location.origin || isInWebApp) return false;
	if (!window.matchMedia('(display-mode: browser)').matches) return false;
	if (!internetConn || ![0, 3].includes(offlineState)) return false;
	try {
		if (idbSupport) {
			await Promise.race([outboxFlush(), moveTimeout(MOVE_WAIT)]);
			await outboxInit();// what the shared store holds now, including other tabs' changes
			if (outbox.size) return false;
			// a notepad the server has never seen exists only here
			if (Object.keys(notepads).some(function(k) { return catalog[k] && !catalog[k]["nphash"]; })) return false;
		}
		// is the new domain reachable from here? (no-cors: an answer of any kind will do)
		await Promise.race([
			fetch(`${movePrimary}/api/is-connected`, { mode: 'no-cors', cache: 'no-store', credentials: 'omit' }),
			moveTimeout(MOVE_WAIT).then(function() { throw new TypeError('timeout'); })
		]);
		let since = Number(localStorage.getItem('_moved')) || 0;// after the first time, hand over only what was opened since
		let pads = Object.keys(notepads).map(function(k) { return catalog[k]; })
			.filter(function(p) { return p && p["nphash"] && (!since || (p["lastOpen"] || 0) >= since); })
			.sort(function(a, b) { return (b["lastOpen"] || 0) - (a["lastOpen"] || 0); })
			.slice(0, MOVE_MAX_PADS)
			.map(function(p) { return [p["nphash"], p["npname"], p["lastOpen"] || 0]; });
		let settings = {};
		if (!since) MOVE_SETTINGS.forEach(function(k) { let v = localStorage.getItem(k); if (v !== null) settings[k] = v; });
		let path = location.pathname;
		if (path.substring(0, 7) === '/local/') {// local addresses mean nothing on another domain
			let pad = catalog[Number(path.substring(7))];
			path = (pad && pad["nphash"]) ? `/np/${pad["nphash"]}` : '/';
		}
		let data = (pads.length || Object.keys(settings).length) ? `#move=${moveEncode({ v: 1, pads: pads, settings: settings })}` : '';
		localStorage.setItem('_moved', String(getUnixTimestamp()));
		location.replace(movePrimary + path + location.search + data);
		return true;
	} catch (err) {
		console.warn('Staying on this domain for now.', err);
		return false;
	}
}

//** ARRIVING ON THE NEW DOMAIN **//

// Called at launch, after this domain's own data is loaded. Adds the notepads handed over to this device's list.
async function moveReceive() {
	let raw = window._moveData;
	window._moveData = null;
	if (!raw || !idbSupport) return;
	try {
		let added = await Promise.race([moveMerge(moveDecode(raw).pads), moveTimeout(MOVE_WAIT)]);
		if (added && added.length) _appReadyPromise.then(function() { setTimeout(function() { moveFill(added); }, 2000); });
	} catch (err) {
		console.warn('Could not bring over the notepad list.', err);
		reportClientError('move', String((err && err.name) || 'Error'), '/js/move.js', 0, 0);// never the data itself
	}
}

// Returns the local IDs of the notepads added, most recent first.
async function moveMerge(pads) {
	let byHash = {}, added = [], changed = [];
	Object.keys(catalog).forEach(function(k) { if (catalog[k]["nphash"]) byHash[catalog[k]["nphash"]] = Number(k); });
	(Array.isArray(pads) ? pads : []).slice(0, MOVE_MAX_PADS).forEach(function(p) {
		if (!Array.isArray(p) || !/^[a-zA-Z0-9]{6,20}$/.test(p[0]) || typeof p[1] !== 'string' || !p[1]) return;
		let lastOpen = Number(p[2]) || 0;
		let known = byHash[p[0]];
		if (known) {
			if (lastOpen > (catalog[known]["lastOpen"] || 0)) { catalog[known]["lastOpen"] = lastOpen; changed.push(known); }
			return;
		}
		localPadCounter++;
		byHash[p[0]] = localPadCounter;
		catalog[localPadCounter] = { 'npname': p[1], 'nphash': p[0], 'npdesc': void 0, 'lastEdit': void 0, 'lastOpen': lastOpen, 'cid': void 0 };
		notepads[localPadCounter] = {};
		added.push(localPadCounter);
	});
	if (!added.length && !changed.length) return added;
	// One version upgrade does it all (each notepad needs its own object store), so it's saved completely or not at all.
	let db = await idb.openDB(idbDB);
	idbVersion = db.version + 1;
	db.close();
	db = await idb.openDB(idbDB, idbVersion, { upgrade: function(udb, oldV, newV, tx) {
		added.concat(changed).forEach(function(n) { if (!udb.objectStoreNames.contains(String(n))) idbDefineNotepadOS(udb, n); });
		added.concat(changed).forEach(function(n) { tx.objectStore('catalog').put(catalogRecord(n)); });
		tx.objectStore('snapshot').put({ entry: "count", padCount: localPadCounter, noteCount: localNoteCounter });
	} });
	db.close();
	return added;
}

// Download the most recent notepads' notes in the background, one at a time. A failure doesn't matter: opening a notepad
// loads it anyway.
async function moveFill(npids) {
	for (let n of npids.slice(0, MOVE_FILL_PADS)) {
		if (!internetConn || offlineState != 0) return;
		if (notepadIdLocal == n || !catalog[n]) continue;// open right now: it has just been loaded
		try {
			let r = await fetch(`/api/build-notepad?nphash=${encodeURIComponent(catalog[n]["nphash"])}`, { headers: { 'X-Requested-With': 'XMLHttpRequest' } });
			if (!r.ok) return;
			let data = await r.json();
			if (data["result"] !== "success" || data["npname"] === null || notepadIdLocal == n || !catalog[n]) continue;
			let notes = [];
			for (let i = 0; i < data["size"]; i++) notes.push(data[i]);
			let merged = await idbNotepadMerge(n, notes);
			if (notepadIdLocal != n && catalog[n]) notepads[n] = merged;
		} catch (err) {
			return;
		}
	}
}
