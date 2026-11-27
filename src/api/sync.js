// Ported from api/sync-all.php: commits a device's offline changes for every notepad it holds.
//
// The PHP ran everything inside one MySQL transaction, reading and writing as it went, and rolled back if any notepad
// produced a warning (unless the client sent override). D1 has no interactive transactions, so this works in two phases:
//   1. Read everything needed up front (three queries), then walk the payload in the PHP's exact order, deciding each
//      write against an in-memory view that reflects the writes planned so far (names taken or freed, notes deleted).
//   2. If the PHP would have committed, run all planned writes as one atomic db.batch() (one query against D1's limit).
//      If it would have rolled back, run nothing.
// Known difference: when the PHP rolled back, it still reported a hash for each new notepad it had inserted and then
// discarded; here those hashes are null. The browser ignores them in that case (it only shows the warnings).
//
// Deliberate fixes over the PHP (this endpoint only serves front ends from before Sync v2):
//   1. A note created and deleted while offline (idRemote 0, deleted) is skipped instead of inserted.
//   2. Notes for a notepad that doesn't exist (findfail) are skipped instead of saved as orphans.
//   3. New notes go above the notepad's existing notes, in their relative order, instead of taking the client's
//      org (which ignored notes added elsewhere and could collide).
//   4. A note whose text isn't a string or number is skipped instead of failing the whole sync.
import { NOTE_MAX_CHAR, NPDESC_MAX_CHAR, NPNAME_MAX_CHAR, field, json, npDecode, npEncode, npidFrom } from "../lib/common.js";
import { asNumber, filterBool, filterInt, now, phpDate, stripNewlines, strtotime, truncateGraphemes } from "../lib/php.js";

export async function syncAll({ env, body }) {
	const t = now();
	const ts = phpDate(t);
	const out = { warning: false };
	const oos = field(body, "oosNotes");
	const entries = oos !== null && typeof oos === "object" ? Object.entries(oos) : [];

	// ---- Phase 1a: gather everything the walk will need to look up, and fetch it in three queries.
	const padIds = new Set(), names = new Set(), noteIds = new Set();
	for (const [, v] of entries) {
		const pad = field(v, "notepad");
		names.add(truncateGraphemes(stripNewlines(field(pad, "npname")), NPNAME_MAX_CHAR));
		const hash = field(pad, "nphash");
		if (hash !== null) {
			const ids = npDecode(env, hash);
			if (ids.length) padIds.add(npidFrom(ids));
		}
		if (v !== null && typeof v === "object") {
			for (const [key, note] of Object.entries(v)) {
				const idRemote = field(note, "idRemote");
				if (key !== "notepad" && Number.isInteger(idRemote) && idRemote !== 0) noteIds.add(idRemote);
			}
		}
	}
	const [padRows, nameRows, noteRows] = await env.DB.batch([
		env.DB.prepare("SELECT id, npname, lastedit FROM notepads WHERE id IN (SELECT value FROM json_each(?1))").bind(JSON.stringify([...padIds])),
		env.DB.prepare("SELECT npname FROM notepads WHERE npname IN (SELECT value FROM json_each(?1))").bind(JSON.stringify([...names])),
		env.DB.prepare("SELECT id, npid, lastedit FROM notes WHERE id IN (SELECT value FROM json_each(?1))").bind(JSON.stringify([...noteIds])),
	]);
	const pads = new Map(padRows.results.map((r) => [r.id, { npname: r.npname, lastEdit: strtotime(r.lastedit) }]));
	const nameCount = new Map();
	for (const r of nameRows.results) nameCount.set(r.npname, (nameCount.get(r.npname) || 0) + 1);
	const nameTaken = (n) => (nameCount.get(n) || 0) > 0;
	const notes = new Map(noteRows.results.map((r) => [r.id, { npid: r.npid, lastEdit: strtotime(r.lastedit) }]));

	// ---- Phase 1b: walk the payload in the PHP's order, planning writes.
	const writes = [];
	const newPads = []; // { nplid, writeIndex } for each new notepad, to fill in its hash after the batch
	for (const [nplid, v] of entries) {
		const pad = field(v, "notepad");
		const npname = truncateGraphemes(stripNewlines(field(pad, "npname")), NPNAME_MAX_CHAR);
		const descIn = field(pad, "npdesc");
		const npdesc = descIn === null ? "" : truncateGraphemes(stripNewlines(descIn), NPDESC_MAX_CHAR);
		const npSynced = filterBool(field(pad, "synced"));
		let npLastEdit = asNumber(field(pad, "lastEdit"));
		if (npLastEdit !== null && npLastEdit > t) npLastEdit = t;
		const nphash = field(pad, "nphash");
		const res = { result: "success", npname, nphash };
		out[nplid] = res;
		let target = null; // what the PHP's $npid pointed at: { id } for an existing ID, { name } for a notepad inserted here

		if (nphash === null) {
			// NEW NOTEPAD. Possible error: the name already exists.
			if (!nameTaken(npname)) {
				newPads.push({ nplid, writeIndex: writes.length });
				writes.push(env.DB.prepare("INSERT INTO notepads (npname, npdesc, lastedit) VALUES (?1, ?2, ?3) RETURNING id").bind(npname, npdesc, ts));
				nameCount.set(npname, 1);
				target = { name: npname };
			} else {
				res.result = "npnamefail";
				out.warning = true;
			}
		} else {
			// EXISTING NOTEPAD
			const ids = npDecode(env, nphash);
			if (ids.length === 0) {
				res.result = "hashfail";
				out.warning = true;
			} else {
				const npid = npidFrom(ids);
				const row = pads.get(npid);
				if (row) target = { id: npid }; // fix 2: the PHP set this before the existence check, creating orphans
				if (!row) {
					res.result = "findfail";
					out.warning = true;
				} else if (!npSynced) {
					// Possible errors: the server copy is newer (silently kept); the new name already exists.
					if (npLastEdit !== null && npLastEdit >= row.lastEdit) {
						writes.push(env.DB.prepare("UPDATE notepads SET npdesc = ?1, lastedit = ?2 WHERE id = ?3").bind(npdesc, ts, npid));
						row.lastEdit = t;
						if (npname !== row.npname) {
							if (!nameTaken(npname)) {
								writes.push(env.DB.prepare("UPDATE notepads SET npname = ?1 WHERE id = ?2").bind(npname, npid));
								nameCount.set(row.npname, (nameCount.get(row.npname) || 1) - 1);
								nameCount.set(npname, 1);
								row.npname = npname;
							} else {
								res.result = "nprenamefail";
								out.warning = true;
							}
						}
					}
				}
			}
		}

		// NOTES: only when the walk above produced a notepad ID.
		if (target === null || v === null || typeof v !== "object") continue;
		const npidExpr = target.name !== undefined
			? { sql: "(SELECT id FROM notepads WHERE npname = ?6 ORDER BY id DESC LIMIT 1)", arg: target.name }
			: { sql: "?6", arg: target.id };
		const newNotes = [];
		for (const [key, note] of Object.entries(v)) {
			if (key === "notepad") continue;
			const idRemote = field(note, "idRemote");
			if (!Number.isInteger(idRemote)) continue; // if someone messed with the remote ID, stop right here
			let org = field(note, "org");
			if (!Number.isInteger(org)) org = 0;
			let color = field(note, "color");
			const c = filterInt(color, 0, 8);
			if (c === false || c === 0) color = 0;
			const checked = filterBool(field(note, "isChecked")) ? 1 : 0;
			let text = field(note, "text");
			if (typeof text === "number") text = String(text);
			if (typeof text !== "string") continue; // fix 4: skip a malformed note rather than fail the whole sync
			text = truncateGraphemes(text, NOTE_MAX_CHAR);
			let noteLastEdit = asNumber(field(note, "lastEdit"));
			if (noteLastEdit !== null && noteLastEdit > t) noteLastEdit = t;
			const deleted = filterBool(field(note, "deleted"));
			if (idRemote === 0) {
				// NEW NOTE (queued below, so they can be placed in order). Fix 1: created and deleted offline means skip.
				if (!deleted) newNotes.push({ org, color, checked, text });
			} else {
				// EXISTING NOTE: it must still exist and be in the notepad the client says it is.
				const row = notes.get(idRemote);
				if (!row || target.id === undefined || asNumber(row.npid) !== asNumber(target.id)) continue;
				if (deleted) {
					writes.push(env.DB.prepare("DELETE FROM notes WHERE id = ?1").bind(idRemote));
					notes.delete(idRemote);
				} else if (noteLastEdit !== null && noteLastEdit >= row.lastEdit) {
					// Possible error: the server copy is newer (silently kept).
					writes.push(env.DB.prepare("UPDATE notes SET org = ?1, color = ?2, checked = ?3, text = ?4, lastedit = ?5 WHERE id = ?6")
						.bind(org, color, checked, text, ts, idRemote));
					row.lastEdit = t;
				}
			}
		}
		// Fix 3: insert new notes lowest client org first, each taking the notepad's current MAX(org) + 1, so they land
		// above everything already there and keep the order they had on the device.
		newNotes.sort((a, b) => a.org - b.org);
		for (const n of newNotes) {
			writes.push(env.DB.prepare(
				`INSERT INTO notes (npid, org, color, checked, text, lastedit) ` +
				`SELECT ${npidExpr.sql}, COALESCE(MAX(org), 0) + 1, ?2, ?3, ?4, ?5 FROM notes WHERE npid = ${npidExpr.sql}`
			).bind(null, n.color, n.checked, n.text, ts, npidExpr.arg));
		}
	}

	// ---- Phase 2: commit, or (like the PHP's rollback) write nothing.
	const commit = !out.warning || field(body, "override") === "override" || field(body, "override") === true;
	if (commit) {
		out.warning = false;
		if (writes.length) {
			const results = await env.DB.batch(writes);
			for (const { nplid, writeIndex } of newPads) out[nplid].nphash = npEncode(env, results[writeIndex].results[0].id);
		}
	}
	return json(out);
}
