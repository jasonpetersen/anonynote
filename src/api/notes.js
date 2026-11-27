// Note-level endpoints, ported from api/quick-add.php, save-note.php, delete-note.php, change-color.php,
// change-color-all.php, check-box.php, check-all-box.php and reorder-entry.php. Responses match the PHP field for field.
import { NOTE_MAX_CHAR, field, json, npDecode, npidFrom } from "../lib/common.js";
import { filterBool, filterInt, looseEqualsZero, now, phpDate, phpTruthy, truncateGraphemes } from "../lib/php.js";

// The PHP colour check: `if (filter_var($c, FILTER_VALIDATE_INT, 0..8) == false) { $c = 0; $ssv = true; }`.
// Note that a valid 0 also counts as false there, and a valid value is passed through with its original type.
function checkColor(input) {
	const v = filterInt(input, 0, 8);
	return v === false || v === 0 ? { color: 0, ssv: true } : { color: input, ssv: false };
}

// The PHP note text check: truncate to 65535 graphemes; ssv when that changed it.
function checkText(input) {
	const text = truncateGraphemes(input, NOTE_MAX_CHAR);
	return { text, ssv: text !== input };
}

// The PHP checked `SELECT npid FROM notes WHERE id = :ntid` against the notepad, answered matchfail on a mismatch, and
// only then wrote. Here the check is part of the write (`... AND npid = ?`), so it is atomic and one round trip:
// no row changed means the note is missing or in another notepad, which is the PHP's matchfail.
async function changedRows(stmt) {
	const { meta } = await stmt.run();
	return meta.changes;
}

// SELECT MAX(org) + 1 and the INSERT, as one statement.
function insertNote(env, npid, color, text, lastedit) {
	return env.DB.prepare(
		"INSERT INTO notes (npid, org, color, checked, text, lastedit) " +
		"SELECT ?1, COALESCE(MAX(org), 0) + 1, ?2, 0, ?3, ?4 FROM notes WHERE npid = ?1 RETURNING id, org"
	).bind(npid, color, text, lastedit).first();
}

export async function quickAdd({ env, body }) {
	const t = now();
	const ids = npDecode(env, field(body, "nphash"));
	if (ids.length === 0) return json({ result: "hashfail" });
	const { text, ssv } = checkText(field(body, "notetext"));
	const row = await insertNote(env, npidFrom(ids), 0, text, phpDate(t));
	return json({ result: "success", idRemote: row.id, org: row.org, text, lastEdit: t, ssv });
}

export async function saveNote({ env, body }) {
	const t = now();
	const textCheck = checkText(field(body, "notetext"));
	const colorCheck = checkColor(field(body, "notecolor"));
	const { text } = textCheck, { color } = colorCheck;
	const ssv = textCheck.ssv || colorCheck.ssv;
	const ids = npDecode(env, field(body, "nphash"));
	if (ids.length === 0) return json({ result: "hashfail" });
	const npid = npidFrom(ids);
	const ntid = field(body, "ntid");
	if (looseEqualsZero(ntid)) {
		const row = await insertNote(env, npid, color, text, phpDate(t));
		return json({ result: "success-new", idRemote: row.id, org: row.org, color, text, lastEdit: t, ssv });
	}
	const changed = await changedRows(env.DB.prepare("UPDATE notes SET color = ?1, text = ?2, lastedit = ?3 WHERE id = ?4 AND npid = ?5")
		.bind(color, text, phpDate(t), ntid, npid));
	if (changed === 0) return json({ result: "matchfail" });
	return json({ result: "success-update", color, text, lastEdit: t, ssv });
}

export async function deleteNote({ env, body }) {
	const ids = npDecode(env, field(body, "nphash"));
	if (ids.length === 0) return json({ result: "hashfail" });
	const changed = await changedRows(env.DB.prepare("DELETE FROM notes WHERE id = ?1 AND npid = ?2").bind(field(body, "ntid"), npidFrom(ids)));
	return json({ result: changed === 0 ? "matchfail" : "success" });
}

export async function changeColor({ env, body }) {
	const t = now();
	const ids = npDecode(env, field(body, "nphash"));
	if (ids.length === 0) return json({ result: "hashfail" });
	const { color, ssv } = checkColor(field(body, "notecolor"));
	const changed = await changedRows(env.DB.prepare("UPDATE notes SET color = ?1, lastedit = ?2 WHERE id = ?3 AND npid = ?4")
		.bind(color, phpDate(t), field(body, "ntid"), npidFrom(ids)));
	if (changed === 0) return json({ result: "matchfail" });
	return json({ result: "success", color, lastEdit: t, ssv });
}

export async function changeColorAll({ env, body }) {
	const t = now();
	const ids = npDecode(env, field(body, "nphash"));
	if (ids.length === 0) return json({ result: "hashfail" });
	const { color, ssv } = checkColor(field(body, "notecolor"));
	await env.DB.prepare("UPDATE notes SET color = ?1, lastedit = ?2 WHERE npid = ?3").bind(color, phpDate(t), npidFrom(ids)).run();
	return json({ result: "success", color, lastEdit: t, ssv });
}

// $checkAction = filter_var($in, FILTER_VALIDATE_BOOLEAN); $ssv = ($checkAction != $in), a loose bool comparison.
function checkAction(input) {
	const isChecked = filterBool(input);
	return { isChecked, ssv: isChecked !== phpTruthy(input) };
}

export async function checkBox({ env, body }) {
	const t = now();
	const ids = npDecode(env, field(body, "nphash"));
	if (ids.length === 0) return json({ result: "hashfail" });
	const { isChecked, ssv } = checkAction(field(body, "checkaction"));
	const changed = await changedRows(env.DB.prepare("UPDATE notes SET checked = ?1, lastedit = ?2 WHERE id = ?3 AND npid = ?4")
		.bind(isChecked ? 1 : 0, phpDate(t), field(body, "ntid"), npidFrom(ids)));
	if (changed === 0) return json({ result: "matchfail" });
	return json({ result: "success", isChecked, lastEdit: t, ssv });
}

export async function checkAllBox({ env, body }) {
	const t = now();
	const ids = npDecode(env, field(body, "nphash"));
	if (ids.length === 0) return json({ result: "hashfail" });
	const { isChecked, ssv } = checkAction(field(body, "checkaction"));
	await env.DB.prepare("UPDATE notes SET checked = ?1, lastedit = ?2 WHERE npid = ?3").bind(isChecked ? 1 : 0, phpDate(t), npidFrom(ids)).run();
	return json({ result: "success", isChecked, lastEdit: t, ssv });
}

export async function reorderEntry({ env, body }) {
	const t = now();
	const ids = npDecode(env, field(body, "nphash"));
	if (ids.length === 0) return json({ result: "hashfail" });
	const npid = npidFrom(ids);
	// Every entry must be a positive integer note ID (a JSON object counts as a PHP array too).
	const order = field(body, "noteorder");
	if (order === null || typeof order !== "object") return json({ result: "matchfail" });
	const values = Array.isArray(order) ? order : Object.values(order);
	if (values.length === 0) return json({ result: "matchfail" });
	const orderIds = [];
	for (const v of values) {
		const id = filterInt(v, 1);
		if (id === false) return json({ result: "matchfail" });
		orderIds.push(id);
	}
	if (new Set(orderIds).size !== orderIds.length) return json({ result: "matchfail" });
	// One atomic statement: it renumbers only if every ID exists and belongs to this notepad (the guard), giving the first
	// ID the highest org (count) and the last 1. IDs travel as one JSON value, since D1 allows 100 bound parameters.
	const changed = await changedRows(env.DB.prepare(
		"UPDATE notes SET org = ?1 - j.key, lastedit = ?2 FROM json_each(?3) AS j " +
		"WHERE notes.id = j.value AND (SELECT COUNT(*) FROM notes WHERE npid = ?4 AND id IN (SELECT value FROM json_each(?3))) = ?1"
	).bind(orderIds.length, phpDate(t), JSON.stringify(orderIds), npid));
	if (changed !== orderIds.length) return json({ result: "matchfail" });
	return json({ result: "success", lastEdit: t });
}
