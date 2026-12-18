// Anonynote Sync v2 (since 7.0.0): local-first changes with an outbox.
//
// Every edit, online or offline, does the same two things: change the local copy (memory + IndexedDB) and record an
// entry in the IndexedDB "outbox" store saying which note or notepad changed and which fields. The note and its outbox
// entry are written in one transaction, so a change can never be saved without its entry. A single sender delivers the
// outbox to /api/sync whenever it can, removes only what the server confirmed, and retries with backoff otherwise.
// "Synced" simply means "the outbox is empty"; there is no flag to drift out of step with the data.
//
// Outbox entry ("marker"), keyed "n:<notepad local id>:<note local id>" or "p:<notepad local id>":
//   { key, type: 'note'|'pad', npid, idLocal?, kind: 'create'|'update'|'delete', fields: [...], ref?, seq, rev }
// Edits to the same item merge into one entry. rev increases on every change, so the sender can tell whether an item
// changed again while its request was in flight (then the entry stays, and is sent again).
//
// The server (src/api/sync.js) is safe to repeat: new notes and notepads carry a random receipt ID (cid), so a resend
// after a timeout can't create duplicates. It merges field by field (last arrival wins), gives a conflicting notepad name
// a number, and recreates a note edited here but deleted elsewhere.

const OUTBOX_STORE = 'outbox';
const SYNC_BATCH = 25;// operations per request: keeps each one well inside the free plan's 10 ms of CPU (the server accepts up to 500)
const SYNC_TIMEOUT = 30000;// milliseconds; generous, since a resend is harmless
const SYNC_RETRY = [2, 5, 15, 30, 60];// seconds to wait before successive retries after a failure
const NOTE_FIELDS = { text: 'text', color: 'color', checked: 'isChecked', org: 'org' };// server field -> local record field

let outbox = new Map();// in-memory mirror of the outbox store (the store itself is authoritative, shared by all tabs)
let outboxBusy = false, outboxAgain = false, outboxRetryIdx = 0, outboxRetryTimer = null, outboxKickTimer = null;
let outboxSeq = 0;
let outboxBatchSize = SYNC_BATCH;// halves after a failed send (down to 1), doubles back after successes

// A random UUID. crypto.randomUUID() needs a secure context, which a LAN test address (http://192.168.x.x) isn't.
function newCid() {
	if (window.crypto && crypto.randomUUID && window.isSecureContext) return crypto.randomUUID();
	let b = crypto.getRandomValues(new Uint8Array(16));
	b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
	let h = Array.from(b, function(x) { return x.toString(16).padStart(2, '0'); }).join('');
	return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// A random local note ID. Random rather than a counter, so two tabs can never hand out the same one.
function newLocalId() {
	let a = crypto.getRandomValues(new Uint32Array(2));
	return (a[0] & 0x1fffff) * 4294967296 + a[1] + 1;// 1 .. 2^53
}

function nextSeq() { outboxSeq = (outboxSeq + 1) % 1000; return Date.now() * 1000 + outboxSeq; }
function noteKey(npid, idLocal) { return `n:${npid}:${idLocal}`; }
function padKey(npid) { return `p:${npid}`; }
function noteRef(rec) { return rec.idRemote ? { id: rec.idRemote } : { cid: rec.cid }; }
function padRef(pad) { return pad.nphash ? { hash: pad.nphash } : { cid: pad.cid }; }
function union(a, b) { return Array.from(new Set([].concat(a || [], b || []))); }

// Fold a new change into an existing outbox entry for the same item.
function mergeMarker(old, m) {
	if (!old) return Object.assign({ seq: nextSeq(), rev: 1 }, m);
	if (m.kind === 'delete') return Object.assign({}, m, { seq: old.seq, rev: old.rev + 1 });// a never-sent create becomes a harmless delete-by-cid
	if (old.kind === 'delete') return old;
	return Object.assign({}, old, { fields: union(old.fields, m.fields), rev: old.rev + 1 });// create stays create; update gathers fields
}

// Has this notepad (or note) got changes waiting to be sent?
function hasPendingPad(npid) { return outbox.has(padKey(npid)); }
function pendingNoteMarkers(npid) {
	let out = new Map();
	outbox.forEach(function(m) { if (m.type === 'note' && m.npid == npid) out.set(Number(m.idLocal), m); });
	return out;
}

//** RECORDING CHANGES **//

// Persist notes of notepad `npid` and queue them. changes: [{ idLocal, kind: 'create'|'update'|'delete', fields?: [...] }]
// The caller has already updated notepads[npid] (and, for deletes, removed the note there after reading its ref).
function recordNoteChanges(npid, changes) {
	let markers = changes.map(function(c) {
		let m = { key: noteKey(npid, c.idLocal), type: 'note', npid: Number(npid), idLocal: Number(c.idLocal), kind: c.kind, fields: c.fields || [] };
		if (c.kind === 'delete') m.ref = c.ref;
		return m;
	});
	let puts = changes.filter(function(c) { return c.kind !== 'delete'; }).map(function(c) { return Object.assign({ idLocal: Number(c.idLocal) }, notepads[npid][c.idLocal]); });
	let dels = changes.filter(function(c) { return c.kind === 'delete'; }).map(function(c) { return Number(c.idLocal); });
	return outboxCommit(npid, puts, dels, markers, false).then(outboxKick);
}

// Persist the catalog entry of notepad `npid` and queue the change. kind: 'create' (made offline) or 'update'.
function recordPadChange(npid, kind, fields) {
	let m = { key: padKey(npid), type: 'pad', npid: Number(npid), kind: kind, fields: fields };
	return outboxCommit(npid, [], [], [m], true).then(outboxKick);
}

function catalogRecord(npid) {
	let c = catalog[npid];
	return { npidLocal: Number(npid), npname: c.npname, nphash: c.nphash, npdesc: c.npdesc, lastEdit: c.lastEdit, lastOpen: c.lastOpen, cid: c.cid };
}

// How many changes each notepad has had in this tab: a server copy requested before the latest change is out of date.
let localEdits = {};

// One IndexedDB transaction: note puts/deletes, the catalog entry, and the merged outbox entries.
async function outboxCommit(npid, puts, dels, markers, withCatalog) {
	localEdits[npid] = (localEdits[npid] || 0) + 1;
	if (!idbSupport) {// no IndexedDB: the outbox lives in memory only
		markers.forEach(function(m) { outbox.set(m.key, mergeMarker(outbox.get(m.key), m)); });
		return;
	}
	let stores = [OUTBOX_STORE];
	if (withCatalog) stores.push('catalog');
	if (puts.length || dels.length) {
		await idbEnsureNotepadOS(npid);
		stores.push(String(npid));
	}
	let db = await idb.openDB(idbDB);
	try {
		let tx = db.transaction(stores, 'readwrite');
		if (puts.length || dels.length) {
			let ns = tx.objectStore(String(npid));
			puts.forEach(function(rec) { ns.put(rec); });
			dels.forEach(function(id) { ns.delete(id); });
		}
		if (withCatalog) tx.objectStore('catalog').put(catalogRecord(npid));
		let ob = tx.objectStore(OUTBOX_STORE);
		for (let m of markers) {
			let merged = mergeMarker(await ob.get(m.key), m);
			ob.put(merged);
			outbox.set(m.key, merged);
		}
		await tx.done;
	} finally {
		db.close();
	}
}

//** SENDING **//

// Ask the browser to keep this site's storage, so unsent changes survive Safari's habit of clearing data for sites not
// visited in a while. Asked only once there is something unsent (Firefox shows a prompt for it), and once per session.
let storagePersistAsked = false;
function outboxProtectStorage() {
	if (storagePersistAsked || !outbox.size || !navigator.storage || !navigator.storage.persist) return;
	storagePersistAsked = true;
	navigator.storage.persisted().then(function(already) {
		if (already) return true;
		return navigator.storage.persist();
	}).then(function(granted) {
		console.log(`Persistent storage ${granted ? 'granted' : 'not granted'}.`);
	}).catch(function() {});
}

// Ask for a send soon (edits often come in bursts).
function outboxKick() {
	outboxProtectStorage();
	clearTimeout(outboxKickTimer);
	outboxKickTimer = setTimeout(outboxFlush, 250);
}

function outboxScheduleRetry() {
	clearTimeout(outboxRetryTimer);
	let wait = SYNC_RETRY[Math.min(outboxRetryIdx, SYNC_RETRY.length - 1)];
	outboxRetryIdx++;
	outboxRetryTimer = setTimeout(outboxFlush, wait * 1000);
}

// Deliver the whole outbox. Only one sender runs at a time, across tabs (Web Locks), and the user's own Offline Mode
// holds everything until they switch it off.
async function outboxFlush() {
	if (outboxBusy) { outboxAgain = true; return; }
	if (offlineState == 2 || !navigator.onLine) return;
	outboxBusy = true;
	clearTimeout(outboxRetryTimer);
	let notices = { renamed: [] };
	let sentAny = false, failed = false;
	try {
		let run = async function() {
			for (let round = 0; round < 100; round++) {
				let sent = await outboxSendOnce(notices);
				if (!sent) break;
				sentAny = true;
			}
		};
		if (navigator.locks && navigator.locks.request) await navigator.locks.request('anonynote-outbox', run); else await run();
		outboxRetryIdx = 0;
	} catch (err) {
		failed = true;
		console.warn('Sync attempt failed; it will be retried.', err);
		// A smaller batch is cheaper and isolates a change the server can't take. If even a single change keeps failing
		// with a server error, move it to the back of the queue so everything else still gets through.
		if (outboxBatchSize === 1 && err && err.serverError && err.marker) await outboxRequeue(err.marker);
		// Report failures the server caused (an HTTP error), not network ones: being offline is normal.
		if (err && err.serverError && typeof reportClientError === 'function') reportClientError('sync', `${err.message} (batch of ${outboxBatchSize})`, '/js/sync.js', 0, 0);
		outboxBatchSize = Math.max(1, Math.floor(outboxBatchSize / 2));
		outboxScheduleRetry();
	} finally {
		outboxBusy = false;
		// A batch went through, so the server is reachable: leave system-initiated Offline Mode right away.
		if (sentAny && typeof markOnline === 'function') markOnline();
		if (sentAny || failed) statusIndicator(failed ? "error" : "success");
		outboxNotify(notices);
		if (outboxAgain) { outboxAgain = false; outboxKick(); }
	}
}

// Read the outbox (shared by all tabs) and the records it refers to.
async function outboxLoad() {
	if (!idbSupport) {
		return { markers: Array.from(outbox.values()), pad: function(n) { return catalog[n]; }, note: function(n, i) { return notepads[n] && notepads[n][i]; } };
	}
	let db = await idb.openDB(idbDB);
	try {
		let markers = await db.getAll(OUTBOX_STORE);
		let cat = {};
		(await db.getAll('catalog')).forEach(function(c) { cat[c.npidLocal] = c; });
		let notes = {};
		let npids = Array.from(new Set(markers.filter(function(m) { return m.type === 'note' && m.kind !== 'delete'; }).map(function(m) { return m.npid; })));
		for (let n of npids) {
			notes[n] = {};
			if (db.objectStoreNames.contains(String(n))) (await db.getAll(String(n))).forEach(function(r) { notes[n][r.idLocal] = r; });
		}
		outbox = new Map(markers.map(function(m) { return [m.key, m]; }));
		return { markers: markers, pad: function(n) { return cat[n]; }, note: function(n, i) { return notes[n] && notes[n][i]; } };
	} finally {
		db.close();
	}
}

// Send one batch; returns how many entries it handled (0 when the outbox is empty).
async function outboxSendOnce(notices) {
	let data = await outboxLoad();
	// Notepads first (creations before renames), then notes in the order they were changed.
	let rank = function(m) { return m.type === 'pad' ? (m.kind === 'create' ? 0 : 1) : 2; };
	let markers = data.markers.sort(function(a, b) { return rank(a) - rank(b) || a.seq - b.seq; }).slice(0, outboxBatchSize);
	if (!markers.length) return 0;
	let ops = [], sent = [], drop = [], cidWrites = [];
	markers.forEach(function(m) {
		let pad = data.pad(m.npid);
		if (!pad) { drop.push(m); return; }// the notepad was removed from this device
		let op = { seq: ops.length + 1 };
		if (m.type === 'pad') {
			if (m.kind === 'create' && !pad.nphash) {
				if (!pad.cid) { pad.cid = newCid(); cidWrites.push({ pad: pad }); }
				Object.assign(op, { type: 'pad.create', cid: pad.cid, name: pad.npname, desc: pad.npdesc || "" });
			} else {
				let f = {};
				if (m.fields.indexOf('name') !== -1) f.name = pad.npname;
				if (m.fields.indexOf('desc') !== -1) f.desc = pad.npdesc || "";
				Object.assign(op, { type: 'pad.update', pad: padRef(pad), fields: f });
			}
		} else if (m.kind === 'delete') {
			Object.assign(op, { type: 'note.delete', pad: padRef(pad), note: m.ref });
		} else {
			let rec = data.note(m.npid, m.idLocal);
			if (!rec) { drop.push(m); return; }// the note no longer exists locally
			if (!rec.cid) { rec.cid = newCid(); cidWrites.push({ npid: m.npid, rec: rec }); }// needed to recreate it safely
			let snapshot = { text: rec.text, color: rec.color, checked: rec.isChecked };
			if (m.kind === 'create' && !rec.idRemote) {
				Object.assign(op, { type: 'note.create', cid: rec.cid, pad: padRef(pad) }, snapshot);
			} else {
				let f = {};
				m.fields.forEach(function(k) { if (NOTE_FIELDS[k]) f[k] = rec[NOTE_FIELDS[k]]; });
				Object.assign(op, { type: 'note.update', pad: padRef(pad), note: noteRef(rec), cid: rec.cid, fields: f, snapshot: snapshot });
			}
		}
		ops.push(op);
		sent.push({ m: m, op: op });
	});
	// Receipt IDs must be stored before sending, so a retry reuses the same ones.
	if (cidWrites.length) await outboxSaveCids(cidWrites);
	let results = [];
	if (ops.length) {
		statusIndicator("process");
		let response;
		try {
			response = await outboxPost(ops);
		} catch (err) {
			if (err && err.serverError && sent.length === 1) err.marker = sent[0].m;
			throw err;
		}
		results = response.results || [];
		outboxBatchSize = Math.min(SYNC_BATCH, outboxBatchSize * 2);
	}
	await outboxApply(sent, results, drop, notices);
	return markers.length;
}

function outboxPost(ops) {
	let controller = new AbortController();
	let timer = setTimeout(function() { controller.abort(); }, SYNC_TIMEOUT);
	return fetch('/api/sync', {
		method: 'POST',
		signal: controller.signal,
		headers: { 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/json' },
		body: JSON.stringify({ ops: ops })
	}).then(function(r) {
		clearTimeout(timer);
		if (!r.ok) { let e = new Error(`HTTP ${r.status}`); e.serverError = true; throw e; }
		return r.json();
	}, function(err) {
		clearTimeout(timer);
		throw err;
	});
}

// Send this change last from now on (it keeps its contents; it just stops blocking the others).
async function outboxRequeue(marker) {
	let cur = outbox.get(marker.key);
	if (!cur) return;
	let moved = Object.assign({}, cur, { seq: nextSeq() });
	outbox.set(marker.key, moved);
	if (!idbSupport) return;
	let db = await idb.openDB(idbDB);
	try {
		let tx = db.transaction(OUTBOX_STORE, 'readwrite');
		let stored = await tx.objectStore(OUTBOX_STORE).get(marker.key);
		if (stored) tx.objectStore(OUTBOX_STORE).put(Object.assign(stored, { seq: moved.seq }));
		await tx.done;
	} finally {
		db.close();
	}
}

async function outboxSaveCids(writes) {
	writes.forEach(function(w) {
		if (w.pad && catalog[w.pad.npidLocal]) catalog[w.pad.npidLocal].cid = w.pad.cid;
		if (w.rec && notepads[w.npid] && notepads[w.npid][w.rec.idLocal]) notepads[w.npid][w.rec.idLocal].cid = w.rec.cid;
	});
	if (!idbSupport) return;
	let stores = Array.from(new Set(writes.map(function(w) { return w.pad ? 'catalog' : String(w.npid); })));
	let db = await idb.openDB(idbDB);
	try {
		let tx = db.transaction(stores, 'readwrite');
		writes.forEach(function(w) {
			if (w.pad) tx.objectStore('catalog').put(w.pad);
			else tx.objectStore(String(w.npid)).put(w.rec);
		});
		await tx.done;
	} finally {
		db.close();
	}
}

// Apply the server's answers: new IDs and hashes, final names, and remove (or keep) each outbox entry.
async function outboxApply(sent, results, drop, notices) {
	let byseq = {};
	results.forEach(function(r) { byseq[r.seq] = r; });
	let padUpdates = {}, noteUpdates = [], markerDeletes = drop.map(function(m) { return m.key; }), markerDone = [];
	sent.forEach(function(s) {
		let m = s.m, op = s.op, res = byseq[op.seq];
		if (!res) return;// no answer for it: leave the entry for the next attempt
		if (res.status === 'invalid' || res.status === 'gone') {
			if (res.status === 'invalid') console.warn('Sync: the server rejected a change', op.type, res.reason);
			markerDeletes.push(m.key);
			return;
		}
		if (op.type === 'pad.create' || op.type === 'pad.update') {
			let u = padUpdates[m.npid] || (padUpdates[m.npid] = {});
			if (res.hash) u.nphash = res.hash;
			if (res.name) u.npname = res.name;
			if (res.status === 'renamed') notices.renamed.push({ from: op.type === 'pad.create' ? op.name : op.fields.name, to: res.name });
		}
		if (op.type === 'note.create' || res.status === 'recreated') {
			if (res.id) noteUpdates.push({ npid: m.npid, idLocal: m.idLocal, idRemote: res.id, org: res.org, keepOrg: m.fields.indexOf('org') !== -1 });
		}
		markerDone.push(m);// removed below, unless the item changed again while the request was in flight
	});
	// Memory first, so the screen can update right away.
	Object.keys(padUpdates).forEach(function(n) {
		if (!catalog[n]) return;
		Object.assign(catalog[n], padUpdates[n]);
		refreshOpenNotepad(n);
	});
	noteUpdates.forEach(function(u) {
		let rec = notepads[u.npid] && notepads[u.npid][u.idLocal];
		if (!rec) return;
		rec.idRemote = u.idRemote;
		if (!u.keepOrg && u.org) rec.org = u.org;
		if (u.npid == notepadIdLocal) {
			let row = document.querySelector(`#${notePrefix}${u.idLocal}`);
			if (row) row.setAttribute('data-remote-id', u.idRemote);
		}
	});
	// An entry is finished if it is unchanged since it was sent (same rev), or was a delete. If it changed in flight it
	// stays to be sent again, and a create that the server has now made becomes an update.
	let settle = function(cur, m) {
		if (!cur) return null;
		if (m.kind === 'delete') return 'delete';
		// The server puts a new note on top, so a move made before the note was first sent still has to follow as an update.
		let createdWithMove = m.type === 'note' && m.kind === 'create' && cur.fields.indexOf('org') !== -1;
		if (cur.rev === m.rev && !createdWithMove) return 'delete';
		if (cur.kind === 'create') return Object.assign({}, cur, { kind: 'update', fields: createdWithMove && cur.rev === m.rev ? ['org'] : cur.fields });
		return 'keep';
	};
	if (!idbSupport) {
		markerDeletes.forEach(function(k) { outbox.delete(k); });
		markerDone.forEach(function(m) {
			let r = settle(outbox.get(m.key), m);
			if (r === 'delete') outbox.delete(m.key); else if (r && r !== 'keep') outbox.set(m.key, r);
		});
		return;
	}
	let stores = [OUTBOX_STORE, 'catalog'].concat(Array.from(new Set(noteUpdates.map(function(u) { return String(u.npid); }))));
	let db = await idb.openDB(idbDB);
	try {
		stores = stores.filter(function(s) { return db.objectStoreNames.contains(s); });
		let tx = db.transaction(stores, 'readwrite');
		let ob = tx.objectStore(OUTBOX_STORE);
		markerDeletes.forEach(function(k) { ob.delete(k); outbox.delete(k); });
		for (let m of markerDone) {// checked against the shared store, so another tab's newer change is never lost
			let r = settle(await ob.get(m.key), m);
			if (r === 'delete') { ob.delete(m.key); outbox.delete(m.key); }
			else if (r && r !== 'keep') { ob.put(r); outbox.set(m.key, r); }
		}
		let cs = tx.objectStore('catalog');
		for (let n of Object.keys(padUpdates)) {
			let rec = await cs.get(Number(n));
			if (rec) cs.put(Object.assign(rec, padUpdates[n]));
		}
		for (let u of noteUpdates) {
			if (stores.indexOf(String(u.npid)) === -1) continue;
			let ns = tx.objectStore(String(u.npid));
			let rec = await ns.get(Number(u.idLocal));
			if (!rec) continue;
			rec.idRemote = u.idRemote;
			if (!u.keepOrg && u.org) rec.org = u.org;
			ns.put(rec);
		}
		await tx.done;
	} finally {
		db.close();
	}
}

// A sync result changed a notepad's name or gave it its server address: bring whatever is on screen up to date.
// Runs before the renamed-notepads modal opens, so the user sees the new name underneath it.
function refreshOpenNotepad(n) {
	if (appLoc === "home") {
		buildRecentNotepads();// the installed app's recent list shows names
		return;
	}
	if (n != notepadIdLocal) return;
	// The name heading lives in the notepad view, which stays in the page (hidden) while a note is being edited.
	// Leave it alone while the user is typing a new name: finishing or cancelling redraws it from the catalog.
	if (document.getElementById('np-rename') && !document.getElementById('np-rename-input')) fillNotepadName();
	let pad = catalog[n];
	let url = (typeof pad["nphash"] !== 'undefined') ? `/np/${pad["nphash"]}` : `/local/${n}`;
	let title = `${pad["npname"]} - ${locale.core.app_name}`;
	if (appLoc === "notepad") {
		updateState("notepad", "replace");
	} else if (appLoc === "edit") {
		// The edit screen shares the notepad's address; swap it in place without leaving the edit screen.
		history.replaceState(history.state, title, url);
		document.title = title;
	}
}

// The one thing worth telling the user: notepads renamed because their names were taken (a modal listing them).
// Everything else (retries, restored notes, dropped changes) happens silently.
function outboxNotify(notices) {
	if (!notices.renamed.length) return;
	let form = notices.renamed.length === 1 ? 'one' : 'other';
	let rows = notices.renamed.map(function(r) {
		return `<li><span class="bold">${escapeHtml(r.from)}</span> &rarr; <span class="bold">${escapeHtml(r.to)}</span></li>`;
	});
	let modalContent = [
		icon('close', '', `id="modal-close" role="button" aria-label="${locale.general.close}" onclick="modalToggle('off');"`, locale.general.close),
		'<div class="row modal-window-wrapper-top">',
		`	<p class="bold">${locale.modal.sync.renamed['prompt_' + form]}</p>`,
		`	<p class="smaller">${locale.modal.sync.renamed['detail_' + form]}</p>`,
		`	<ul class="no-bullet">${rows.join("")}</ul>`,
		'</div>',
		'<div class="row modal-window-wrapper-bottom">',
		`	<button type="button" class="button color green large" aria-label="${locale.general.continue}" onclick="modalToggle('off');">${locale.general.continue}</button>`,
		'</div>'
	].join("\n");
	document.getElementById('modal-window').innerHTML = modalContent;
	modalToggle("on");
}

//** LOADING FROM THE SERVER **//

// Merge a freshly loaded notepad with what's on this device. Server notes keep the local IDs they already had; notes with
// changes still in the outbox keep their local values (pending creates and recreates are kept whole, pending deletes stay
// hidden); anything else missing from the server was deleted elsewhere and is dropped. Returns the merged records.
async function idbNotepadMerge(npid, serverNotes) {
	let merge = function(existing, markers) {
		let byRemote = {};
		Object.keys(existing).forEach(function(k) { if (existing[k].idRemote) byRemote[existing[k].idRemote] = Number(k); });
		let out = {}, seen = {};
		serverNotes.forEach(function(s) {
			let idLocal = byRemote[s.id] || newLocalId();
			let old = existing[idLocal];
			let rec = { idRemote: s.id, org: s.org, color: s.color, isChecked: s.isChecked, text: s.text, lastEdit: s.lastEdit, cid: old ? old.cid : undefined };
			let m = markers.get(idLocal);
			if (m && m.kind === 'delete') return;
			if (m && old) m.fields.forEach(function(f) { if (NOTE_FIELDS[f]) rec[NOTE_FIELDS[f]] = old[NOTE_FIELDS[f]]; });
			out[idLocal] = rec;
			seen[idLocal] = true;
		});
		markers.forEach(function(m, idLocal) {// pending creates, and pending edits of notes deleted elsewhere (to be recreated)
			if (m.kind !== 'delete' && !seen[idLocal] && existing[idLocal]) out[idLocal] = Object.assign({}, existing[idLocal]);
		});
		return out;
	};
	if (!idbSupport) return merge(notepads[npid] || {}, pendingNoteMarkers(npid));
	await idbEnsureNotepadOS(npid);
	let db = await idb.openDB(idbDB);
	try {
		// One transaction, reading the shared outbox, so a change made in another tab can't be wiped by this load.
		let tx = db.transaction([String(npid), OUTBOX_STORE], 'readwrite');
		let ns = tx.objectStore(String(npid));
		let existing = {};
		(await ns.getAll()).forEach(function(r) { existing[r.idLocal] = r; });
		let markers = new Map();
		(await tx.objectStore(OUTBOX_STORE).getAll()).forEach(function(m) {
			outbox.set(m.key, m);
			if (m.type === 'note' && m.npid == npid) markers.set(Number(m.idLocal), m);
		});
		let merged = merge(existing, markers);
		ns.clear();
		Object.keys(merged).forEach(function(k) { ns.put(Object.assign({ idLocal: Number(k) }, merged[k])); });
		await tx.done;
		return merged;
	} finally {
		db.close();
	}
}

// Forget a notepad on this device: its catalog entry, its stored notes and any outbox entries for it.
async function outboxForgetNotepad(npid) {
	delete catalog[npid];
	delete notepads[npid];
	let keys = [];
	outbox.forEach(function(m) { if (m.npid == npid) keys.push(m.key); });
	keys.forEach(function(k) { outbox.delete(k); });
	if (!idbSupport) return;
	let db = await idb.openDB(idbDB);
	try {
		let stores = ['catalog', OUTBOX_STORE];
		let hasNotes = db.objectStoreNames.contains(String(npid));
		if (hasNotes) stores.push(String(npid));
		let tx = db.transaction(stores, 'readwrite');
		tx.objectStore('catalog').delete(Number(npid));
		let ob = tx.objectStore(OUTBOX_STORE);
		for (let m of await ob.getAll()) if (m.npid == npid) ob.delete(m.key);
		if (hasNotes) tx.objectStore(String(npid)).clear();
		await tx.done;
	} finally {
		db.close();
	}
}

//** SETUP AND UPGRADE **//

// Make sure the per-notepad object store exists (creating one needs a database version upgrade).
async function idbEnsureNotepadOS(npid) {
	let db = await idb.openDB(idbDB);
	let present = db.objectStoreNames.contains(String(npid));
	idbVersion = db.version;
	db.close();
	if (!present) await idbCreateNotepadOS(npid);
}

// At launch, on a database from before Sync v2: create the outbox store (a version upgrade) and convert the old
// unsynced items. Then load the outbox into memory.
async function idbPrepareOutbox() {
	let db = await idb.openDB(idbDB);
	let present = db.objectStoreNames.contains(OUTBOX_STORE);
	idbVersion = db.version;
	db.close();
	if (!present) {
		idbVersion++;
		let up = await idb.openDB(idbDB, idbVersion, { upgrade: function(udb) { udb.createObjectStore(OUTBOX_STORE, { keyPath: 'key' }); } });
		up.close();
		await outboxMigrateLegacy();
	}
	await outboxInit();
}

// Load the outbox into memory at launch.
async function outboxInit() {
	if (!idbSupport) return;
	let db = await idb.openDB(idbDB);
	try {
		outbox = new Map((await db.getAll(OUTBOX_STORE)).map(function(m) { return [m.key, m]; }));
	} finally {
		db.close();
	}
}

// One-time upgrade from the 6.x data layout: turn every unsynced item into an outbox entry, so offline edits made
// before the upgrade still reach the server. Called once, right after the outbox store is created.
async function outboxMigrateLegacy() {
	let db = await idb.openDB(idbDB);
	try {
		let stores = Array.from(db.objectStoreNames).filter(function(n) { return !isNaN(n); });
		let tx = db.transaction([OUTBOX_STORE, 'catalog'].concat(stores), 'readwrite');
		let ob = tx.objectStore(OUTBOX_STORE), cs = tx.objectStore('catalog');
		let converted = 0;
		for (let c of await cs.getAll()) {
			if (c.synced === 0) {
				if (!c.nphash && !c.cid) c.cid = newCid();
				ob.put({ key: padKey(c.npidLocal), type: 'pad', npid: c.npidLocal, kind: c.nphash ? 'update' : 'create', fields: ['name', 'desc'], seq: nextSeq(), rev: 1 });
				converted++;
			}
			delete c.synced;
			cs.put(c);
		}
		for (let s of stores) {
			let ns = tx.objectStore(s);
			for (let r of await ns.getAll()) {
				if (r.synced === 0) {
					if (r.deleted == 1) {
						if (r.idRemote) ob.put({ key: noteKey(s, r.idLocal), type: 'note', npid: Number(s), idLocal: r.idLocal, kind: 'delete', fields: [], ref: { id: r.idRemote }, seq: nextSeq(), rev: 1 });
						ns.delete(r.idLocal);// created and deleted offline: nothing to send
						converted++;
						continue;
					}
					ob.put({ key: noteKey(s, r.idLocal), type: 'note', npid: Number(s), idLocal: r.idLocal, kind: r.idRemote ? 'update' : 'create', fields: ['text', 'color', 'checked', 'org'], seq: nextSeq(), rev: 1 });
					converted++;
				} else if (r.deleted == 1) {
					ns.delete(r.idLocal);
					continue;
				}
				delete r.synced; delete r.deleted;
				ns.put(r);
			}
		}
		await tx.done;
		console.log(`Upgraded local data to Sync v2: ${converted} unsynced change(s) moved to the outbox.`);
	} finally {
		db.close();
	}
}

// Send whenever the chance comes up.
window.addEventListener('online', outboxKick);
document.addEventListener('visibilitychange', function() { if (document.visibilityState === 'visible') outboxKick(); });
