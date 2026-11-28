// POST /api/sync: Sync v2. Applies an ordered list of operations from a browser's outbox and reports a result for each.
//
// Rules (decided 2026-11-27):
//   * Safe to repeat. New notes and notepads carry a client receipt ID (cid); a repeated operation finds the row it
//     already created instead of creating another, so a browser can resend after any failure or timeout.
//   * Field-level merge, last arrival wins. Updates carry only the fields that changed, applied in the order received.
//   * Name conflicts get a number (lib/names.js): a new notepad or a rename whose name is taken becomes "name1",
//     "name2", ... and the result says "renamed", so the browser can tell the user.
//   * A note edited on this device but deleted elsewhere is recreated from the snapshot the operation carries
//     ("recreated"). Operations for a notepad that no longer exists are dropped ("gone"). Malformed ones are skipped
//     ("invalid"). None of these stop the rest of the request.
//
// Like legacy sync-all, it reads everything it needs in one query, plans every write in order against an in-memory view,
// then commits all writes in one atomic db.batch(). If that batch fails (say, a name taken by another request in the
// meantime trips the unique index), the request returns 500 and the browser simply retries it.
//
// Request:  { "ops": [ { "seq": 1, "type": "pad.create", "cid": "...", "name": "groceries", "desc": "" }, ... ] }
// Response: { "time": <unix seconds>, "results": [ { "seq": 1, "status": "ok", "hash": "34R8p7", "name": "groceries" }, ... ] }
import { NOTE_MAX_CHAR, NPDESC_MAX_CHAR, NPNAME_MAX_CHAR, field, json, npDecode, npEncode, npidFrom } from "../lib/common.js";
import { filterBool, filterInt, now, phpDate, stripNewlines, capText, truncateGraphemes } from "../lib/php.js";
import { nameCandidates } from "../lib/names.js";
import { logEvent } from "../lib/log.js";

export const MAX_OPS = 500;
const NAME_TRIES = 200; // candidates considered per conflicting name (name, name1 ... name199)
const CID = /^[A-Za-z0-9-]{8,64}$/;

// ---- input cleaning (same limits and sanitising as the v1 endpoints)
const cleanName = (v) => (typeof v === "string" ? truncateGraphemes(stripNewlines(v), NPNAME_MAX_CHAR) : "");
const cleanDesc = (v) => (v === null || v === undefined ? "" : typeof v === "string" ? truncateGraphemes(stripNewlines(v), NPDESC_MAX_CHAR) : null);
const cleanText = (v) => (typeof v === "string" ? capText(v, NOTE_MAX_CHAR) : typeof v === "number" ? String(v) : null);
const cleanColor = (v) => { const c = filterInt(v, 0, 8); return c === false ? 0 : c; };
const cleanChecked = (v) => (filterBool(v) ? 1 : 0);
const cleanOrg = (v) => (Number.isInteger(v) && v >= 1 && v <= 1e9 ? v : null);
const has = (obj, key) => obj !== null && typeof obj === "object" && Object.prototype.hasOwnProperty.call(obj, key);
const validCid = (v) => typeof v === "string" && CID.test(v);

// Note fields an update may carry, cleaned; returns null if any present field is malformed.
function cleanNoteFields(f) {
	const out = {};
	if (has(f, "text")) { const t = cleanText(f.text); if (t === null) return null; out.text = t; }
	if (has(f, "color")) out.color = cleanColor(f.color);
	if (has(f, "checked")) out.checked = cleanChecked(f.checked);
	if (has(f, "org")) { const o = cleanOrg(f.org); if (o === null) return null; out.org = o; }
	return out;
}

export async function sync({ env, body }) {
	const ops = field(body, "ops");
	if (!Array.isArray(ops)) return json({ error: "ops must be an array" });
	if (ops.length > MAX_OPS) return new Response(JSON.stringify({ error: `at most ${MAX_OPS} ops per request` }), { status: 413, headers: { "Content-Type": "application/json; charset=utf-8" } });
	const t = now();
	const ts = phpDate(t);

	// ---- Phase 1a: gather every lookup, then fetch them all in one batch.
	const padIds = new Set(), padCids = new Set(), noteIds = new Set(), noteCids = new Set(), names = new Set();
	const decodeHash = (h) => { const ids = npDecode(env, h); return ids.length ? npidFrom(ids) : null; };
	for (const op of ops) {
		const pad = field(op, "pad");
		if (has(pad, "hash")) { const id = decodeHash(pad.hash); if (id !== null) padIds.add(id); }
		if (has(pad, "cid") && validCid(pad.cid)) padCids.add(pad.cid);
		const note = field(op, "note");
		if (has(note, "id") && Number.isInteger(note.id)) noteIds.add(note.id);
		if (has(note, "cid") && validCid(note.cid)) noteCids.add(note.cid);
		const type = field(op, "type");
		if (validCid(field(op, "cid"))) (type === "pad.create" ? padCids : noteCids).add(op.cid);
		const wanted = type === "pad.create" ? cleanName(field(op, "name")) : type === "pad.update" ? cleanName(field(field(op, "fields"), "name")) : "";
		if (wanted) for (const c of nameCandidates(wanted, NAME_TRIES)) names.add(c);
	}
	const [padRows, nameRows, noteRows] = await env.DB.batch([
		env.DB.prepare("SELECT id, npname, cid FROM notepads WHERE id IN (SELECT value FROM json_each(?1)) OR cid IN (SELECT value FROM json_each(?2))")
			.bind(JSON.stringify([...padIds]), JSON.stringify([...padCids])),
		env.DB.prepare("SELECT npname FROM notepads WHERE npname IN (SELECT value FROM json_each(?1))").bind(JSON.stringify([...names])),
		env.DB.prepare("SELECT id, npid, cid, org FROM notes WHERE id IN (SELECT value FROM json_each(?1)) OR cid IN (SELECT value FROM json_each(?2))")
			.bind(JSON.stringify([...noteIds]), JSON.stringify([...noteCids])),
	]);

	// In-memory view. A pad created in this request has id null until the batch runs; SQL then finds it by its cid.
	const padById = new Map(), padByCid = new Map();
	for (const r of padRows.results) {
		const pad = { id: r.id, name: r.npname, cid: r.cid };
		padById.set(r.id, pad);
		if (r.cid) padByCid.set(r.cid, pad);
	}
	const taken = new Set(nameRows.results.map((r) => r.npname));
	const noteById = new Map(), noteByCid = new Map();
	for (const r of noteRows.results) {
		const note = { id: r.id, npid: r.npid, cid: r.cid, org: r.org };
		noteById.set(r.id, note);
		if (r.cid) noteByCid.set(r.cid, note);
	}
	const resolvePad = (ref) => {
		if (has(ref, "hash")) { const id = decodeHash(ref.hash); return id === null ? null : padById.get(id) || null; }
		if (has(ref, "cid")) return padByCid.get(ref.cid) || null;
		return null;
	};
	const inPad = (note, pad) => note.pad === pad || (note.pad === undefined && pad.id !== null && Number(note.npid) === pad.id);
	// SQL for "this pad's id": a bound integer for an existing pad, a lookup by cid for one created in this request.
	const padSql = (pad, n) => (pad.id !== null ? { sql: `?${n}`, arg: pad.id } : { sql: `(SELECT id FROM notepads WHERE cid = ?${n})`, arg: pad.cid });
	const noteWhere = (note, n) => (note.id !== null ? { sql: `id = ?${n}`, arg: note.id } : { sql: `cid = ?${n}`, arg: note.cid });
	const firstFreeName = (wanted) => nameCandidates(wanted, NAME_TRIES).find((c) => !taken.has(c)) || null;

	// ---- Phase 1b: walk the operations in order, planning writes and results.
	const writes = [];
	const afterBatch = []; // [writeIndex, fn(row)] to copy RETURNING values into results
	const results = [];
	const insertNote = (pad, cid, f, res) => {
		const p = padSql(pad, 6);
		afterBatch.push([writes.length, (row) => { res.id = row.id; res.org = row.org; note.id = row.id; }]);
		writes.push(env.DB.prepare(
			`INSERT INTO notes (npid, org, color, checked, text, lastedit, cid) ` +
			`SELECT ${p.sql}, COALESCE(MAX(org), 0) + 1, ?1, ?2, ?3, ?4, ?5 FROM notes WHERE npid = ${p.sql} RETURNING id, org`
		).bind(f.color ?? 0, f.checked ?? 0, f.text, ts, cid, p.arg));
		const note = { id: null, cid, pad };
		noteByCid.set(cid, note);
		return note;
	};
	const updateNote = (note, f) => {
		const cols = Object.keys(f);
		const w = noteWhere(note, cols.length + 2);
		const sets = cols.map((c, i) => `${c} = ?${i + 1}`).concat(`lastedit = ?${cols.length + 1}`);
		writes.push(env.DB.prepare(`UPDATE notes SET ${sets.join(", ")} WHERE ${w.sql}`).bind(...cols.map((c) => f[c]), ts, w.arg));
	};

	for (const op of ops) {
		const res = { seq: field(op, "seq"), status: "ok" };
		results.push(res);
		const invalid = (why) => { res.status = "invalid"; res.reason = why; };
		const type = field(op, "type");

		if (type === "pad.create") {
			const cid = field(op, "cid"), wanted = cleanName(field(op, "name")), desc = cleanDesc(field(op, "desc"));
			if (!validCid(cid)) { invalid("cid"); continue; }
			if (!wanted) { invalid("name"); continue; }
			if (desc === null) { invalid("desc"); continue; }
			const existing = padByCid.get(cid);
			if (existing) { // a repeat: report what was created the first time
				res.name = existing.name;
				if (existing.name !== wanted) res.status = "renamed";
				if (existing.id !== null) res.hash = npEncode(env, existing.id);
				else afterBatch.push([existing.writeIndex, (row) => { res.hash = npEncode(env, row.id); }]);
				continue;
			}
			const name = firstFreeName(wanted);
			if (name === null) { invalid("no free name"); continue; }
			const pad = { id: null, name, cid, writeIndex: writes.length };
			afterBatch.push([writes.length, (row) => { pad.id = row.id; res.hash = npEncode(env, row.id); }]);
			writes.push(env.DB.prepare("INSERT INTO notepads (npname, npdesc, lastedit, cid) VALUES (?1, ?2, ?3, ?4) RETURNING id").bind(name, desc, ts, cid));
			padByCid.set(cid, pad);
			taken.add(name);
			res.name = name;
			if (name !== wanted) res.status = "renamed";
			continue;
		}

		const pad = resolvePad(field(op, "pad"));
		if (type === "pad.update") {
			if (!pad) { res.status = "gone"; continue; }
			const f = field(op, "fields");
			const p = padSql(pad, 3);
			if (has(f, "desc")) {
				const desc = cleanDesc(f.desc);
				if (desc === null) { invalid("desc"); continue; }
				writes.push(env.DB.prepare(`UPDATE notepads SET npdesc = ?1, lastedit = ?2 WHERE id = ${p.sql}`).bind(desc, ts, p.arg));
			}
			if (has(f, "name")) {
				const wanted = cleanName(f.name);
				if (!wanted) { invalid("name"); continue; }
				if (wanted !== pad.name) {
					const name = firstFreeName(wanted);
					if (name === null) { invalid("no free name"); continue; }
					writes.push(env.DB.prepare(`UPDATE notepads SET npname = ?1, lastedit = ?2 WHERE id = ${p.sql}`).bind(name, ts, p.arg));
					taken.delete(pad.name);
					taken.add(name);
					pad.name = name;
					if (name !== wanted) res.status = "renamed";
				}
			}
			res.name = pad.name;
			continue;
		}

		if (type === "note.create") {
			if (!pad) { res.status = "gone"; continue; }
			const cid = field(op, "cid");
			if (!validCid(cid)) { invalid("cid"); continue; }
			const f = cleanNoteFields({ text: field(op, "text"), color: field(op, "color"), checked: field(op, "checked") });
			if (f === null) { invalid("fields"); continue; }
			const existing = noteByCid.get(cid);
			if (existing) { // a repeat: bring the note up to date and report it
				if (!inPad(existing, pad)) { invalid("cid belongs to another notepad"); continue; }
				updateNote(existing, f);
				if (existing.id !== null) { res.id = existing.id; res.org = existing.org; }
				continue;
			}
			insertNote(pad, cid, f, res);
			continue;
		}

		if (type === "note.update" || type === "note.delete") {
			if (!pad) { res.status = "gone"; continue; }
			const ref = field(op, "note");
			let note = has(ref, "id") && Number.isInteger(ref.id) ? noteById.get(ref.id) : has(ref, "cid") ? noteByCid.get(ref.cid) : undefined;
			if (note && !inPad(note, pad)) note = undefined;
			const cid = field(op, "cid");
			if (!note && validCid(cid)) { const n = noteByCid.get(cid); if (n && inPad(n, pad)) note = n; } // an earlier recreate

			if (type === "note.delete") {
				if (note) {
					const w = noteWhere(note, 1);
					writes.push(env.DB.prepare(`DELETE FROM notes WHERE ${w.sql}`).bind(w.arg));
					if (note.id !== null) noteById.delete(note.id);
					if (note.cid) noteByCid.delete(note.cid);
				}
				continue; // already gone is fine
			}

			const f = cleanNoteFields(field(op, "fields"));
			if (f === null) { invalid("fields"); continue; }
			if (note) {
				if (Object.keys(f).length) updateNote(note, f);
				if (note.id !== null) res.id = note.id;
				continue;
			}
			// Deleted elsewhere: recreate it from the snapshot, with this operation's changes on top.
			if (!validCid(cid)) { invalid("cid"); continue; }
			const snap = cleanNoteFields(field(op, "snapshot"));
			const merged = snap === null ? null : { ...snap, ...f };
			if (merged === null || typeof merged.text !== "string") { invalid("snapshot"); continue; }
			delete merged.org; // a recreated note goes on top
			insertNote(pad, cid, merged, res);
			res.status = "recreated";
			continue;
		}

		invalid("type");
	}

	// ---- Phase 2: commit everything atomically, then fill in the IDs the inserts returned.
	if (writes.length) {
		const out = await env.DB.batch(writes);
		for (const [i, fn] of afterBatch) if (out[i] && out[i].results && out[i].results[0]) fn(out[i].results[0]);
	}
	// Log anything other than a clean sync: counts per outcome and the reasons for rejections (never names or text).
	const counts = {};
	for (const r of results) counts[r.status] = (counts[r.status] || 0) + 1;
	if (Object.keys(counts).some((s) => s !== "ok")) {
		logEvent("sync", { ops: ops.length, ...counts, reasons: [...new Set(results.filter((r) => r.reason).map((r) => r.reason))] });
	}
	return json({ time: t, results });
}
