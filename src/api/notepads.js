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
	let npid, npdesc = "", lastEdit;
	const row = await env.DB.prepare("SELECT id, npdesc, lastedit FROM notepads WHERE npname = ?1 LIMIT 1")
		.bind(npname).first();
	if (row) {
		npid = row.id;
		if (row.npdesc !== null) npdesc = row.npdesc;
		lastEdit = strtotime(row.lastedit);
	} else {
		lastEdit = now();
		const inserted = await env.DB.prepare("INSERT INTO notepads (npname, npdesc, lastedit) VALUES (?1, NULL, ?2) RETURNING id")
			.bind(npname, phpDate(lastEdit)).first();
		npid = inserted.id;
	}
	return json({ nphash: npEncode(env, npid), npname, npdesc, lastEdit, ssv });
}

export async function buildNotepad({ env, query }) {
	const ids = npDecode(env, query.get("nphash"));
	if (ids.length === 0) return json({ result: "hashfail" });
	const npid = npidFrom(ids);
	const [pad, notes] = await env.DB.batch([
		env.DB.prepare("SELECT npname, npdesc, lastedit FROM notepads WHERE id = ?1").bind(npid),
		env.DB.prepare("SELECT id, org, color, checked, text, lastedit FROM notes WHERE npid = ?1 ORDER BY org DESC").bind(npid),
	]);
	const row = pad.results[0];
	const out = {
		result: "success",
		size: notes.results.length,
		npname: row ? row.npname : null,
		npdesc: row && row.npdesc !== null ? row.npdesc : null,
		lastEdit: row ? strtotime(row.lastedit) : null,
	};
	notes.results.forEach((n, i) => {
		out[i] = { id: n.id, org: n.org, color: n.color, isChecked: n.checked, text: n.text, lastEdit: strtotime(n.lastedit) };
	});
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
	const taken = await env.DB.prepare("SELECT id FROM notepads WHERE npname = ?1 LIMIT 1").bind(npname).first();
	if (taken) return json({ result: "actionfail" });
	await env.DB.prepare("UPDATE notepads SET npname = ?1, lastedit = ?2 WHERE id = ?3")
		.bind(npname, phpDate(t), npidFrom(ids)).run();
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
