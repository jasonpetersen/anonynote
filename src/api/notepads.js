// Notepad-level endpoints, ported from api/find-notepad-by-hash.php, find-notepad-by-name.php, build-notepad.php,
// rename-notepad.php, change-notepad-desc.php and delete-all-notes.php. Responses match the PHP field for field.
import { NPDESC_MAX_CHAR, NPNAME_MAX_CHAR, field, json, npDecode, npEncode, npidFrom } from "../lib/common.js";
import { looseDiffers, looseEqualsEmpty, now, phpDate, stripNewlines, strtotime, truncateGraphemes } from "../lib/php.js";

export async function findNotepadByHash({ env, query }) {
	const ids = npDecode(env, query.get("nphash"));
	if (ids.length === 0) return json({ result: "hashfail" });
	const row = await env.DB.prepare("SELECT npname, npdesc, lastedit FROM notepads WHERE id = ?1 LIMIT 1")
		.bind(npidFrom(ids)).first();
	if (!row) return json({ result: "findfail" });
	return json({ result: "success", npname: row.npname, npdesc: row.npdesc, lastEdit: strtotime(row.lastedit) });
}

export async function findNotepadByName({ env, body }) {
	const input = field(body, "npname");
	if (looseEqualsEmpty(input)) return json({ result: "is-empty" });
	const npname = truncateGraphemes(stripNewlines(input), NPNAME_MAX_CHAR);
	const ssv = looseDiffers(npname, input);
	// Find or create in one atomic batch: insert only if the name is missing, then read the notepad. Unlike the PHP's
	// separate SELECT and INSERT, two people opening a new name at the same moment can't create it twice.
	const t = now();
	const [inserted, found] = await env.DB.batch([
		env.DB.prepare("INSERT INTO notepads (npname, npdesc, lastedit) SELECT ?1, NULL, ?2 " +
			"WHERE NOT EXISTS (SELECT 1 FROM notepads WHERE npname = ?1) RETURNING id").bind(npname, phpDate(t)),
		env.DB.prepare("SELECT id, npdesc, lastedit FROM notepads WHERE npname = ?1 ORDER BY id LIMIT 1").bind(npname),
	]);
	if (inserted.results.length) return json({ nphash: npEncode(env, inserted.results[0].id), npname, npdesc: "", lastEdit: t, ssv });
	const row = found.results[0];
	return json({ nphash: npEncode(env, row.id), npname, npdesc: row.npdesc ?? "", lastEdit: strtotime(row.lastedit), ssv });
}

export async function buildNotepad({ env, query }) {
	const ids = npDecode(env, query.get("nphash"));
	if (ids.length === 0) return json({ result: "hashfail" });
	const npid = npidFrom(ids);
	const [pad, notes] = await env.DB.batch([
		env.DB.prepare("SELECT npname, npdesc, lastedit FROM notepads WHERE id = ?1").bind(npid),
		// rows come back already shaped like the response, dates converted by the database (cheaper in the Worker)
		env.DB.prepare("SELECT id, org, color, checked AS isChecked, text, CAST(strftime('%s', lastedit) AS INTEGER) AS lastEdit " +
			// ties on org (they exist in old data) break by id ascending, the order the PHP site showed them in
			"FROM notes WHERE npid = ?1 ORDER BY org DESC, id ASC").bind(npid),
	]);
	const row = pad.results[0];
	const out = {
		result: "success",
		size: notes.results.length,
		npname: row ? row.npname : null,
		npdesc: row && row.npdesc !== null ? row.npdesc : null,
		lastEdit: row ? strtotime(row.lastedit) : null,
	};
	notes.results.forEach((n, i) => { out[i] = n; });
	return json(out);
}

export async function renameNotepad({ env, body }) {
	const input = field(body, "npname");
	if (looseEqualsEmpty(input)) return json({ result: "is-empty" });
	const t = now();
	const ids = npDecode(env, field(body, "nphash"));
	if (ids.length === 0) return json({ result: "hashfail" });
	const npname = truncateGraphemes(stripNewlines(input), NPNAME_MAX_CHAR);
	const ssv = looseDiffers(npname, input);
	// Check and rename in one atomic batch; the UPDATE re-checks so a name taken in between can't be duplicated.
	// (A missing notepad still answers success, as the PHP did, since its UPDATE simply matched nothing.)
	const [taken] = await env.DB.batch([
		env.DB.prepare("SELECT 1 FROM notepads WHERE npname = ?1 LIMIT 1").bind(npname),
		env.DB.prepare("UPDATE notepads SET npname = ?1, lastedit = ?2 WHERE id = ?3 " +
			"AND NOT EXISTS (SELECT 1 FROM notepads WHERE npname = ?1)").bind(npname, phpDate(t), npidFrom(ids)),
	]);
	if (taken.results.length) return json({ result: "actionfail" });
	return json({ result: "success", npname, lastEdit: t, ssv });
}

export async function changeNotepadDesc({ env, body }) {
	const t = now();
	const ids = npDecode(env, field(body, "nphash"));
	if (ids.length === 0) return json({ result: "hashfail" });
	const input = field(body, "npdesc");
	let npdesc = "", ssv = false;
	if (!looseEqualsEmpty(input)) {
		npdesc = truncateGraphemes(stripNewlines(input), NPDESC_MAX_CHAR);
		ssv = looseDiffers(npdesc, input);
	}
	await env.DB.prepare("UPDATE notepads SET npdesc = ?1, lastedit = ?2 WHERE id = ?3")
		.bind(npdesc, phpDate(t), npidFrom(ids)).run();
	return json({ result: "success", npdesc, lastEdit: t, ssv });
}

export async function deleteAllNotes({ env, body }) {
	const ids = npDecode(env, field(body, "nphash"));
	if (ids.length === 0) return json({ result: "hashfail" });
	await env.DB.prepare("DELETE FROM notes WHERE npid = ?1").bind(npidFrom(ids)).run();
	return json({ result: "success" });
}
