// Reproductions of the PHP behaviour the original api/*.php endpoints relied on. The browser code depends on the
// exact responses those endpoints gave, quirks included, so these mirror PHP 8 semantics rather than "fixing" them.

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

// grapheme_strlen()/grapheme_substr($s, 0, $max): keep at most $max user-perceived characters.
// A string's grapheme count never exceeds its UTF-16 length, so short strings skip the (CPU-costly) segmentation.
export function truncateGraphemes(s, max) {
	if (typeof s !== "string" || s.length <= max) return s;
	let out = "", n = 0;
	for (const { segment } of graphemes.segment(s)) {
		if (n++ >= max) break;
		out += segment;
	}
	return out;
}

// What PHP's string functions (str_replace etc.) make of a scalar.
export function phpString(v) {
	if (v === null || v === undefined || v === false) return "";
	if (v === true) return "1";
	if (typeof v === "number") return String(v);
	if (typeof v === "string") return v;
	throw new TypeError("array given where PHP expected a string");
}

// str_replace(["\r", "\n"], '', $v)
export function stripNewlines(v) {
	return phpString(v).replace(/[\r\n]/g, "");
}

// PHP truthiness: false, 0, 0.0, "", "0", null and empty arrays are falsy.
export function phpTruthy(v) {
	if (v === null || v === undefined || v === false || v === 0 || v === "" || v === "0") return false;
	if (Array.isArray(v)) return v.length > 0;
	if (typeof v === "object") return Object.keys(v).length > 0;
	return true;
}

const NUMERIC = /^[ \t\n\r\v\f]*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?[ \t\n\r\v\f]*$/;
export function isNumericString(v) {
	return typeof v === "string" && NUMERIC.test(v);
}

// $v == 0 (PHP 8)
export function looseEqualsZero(v) {
	if (v === null || v === undefined || v === false) return true;
	if (typeof v === "number") return v === 0;
	if (typeof v === "string") return isNumericString(v) && Number(v) === 0;
	return false;
}

// $v == "" (PHP 8)
export function looseEqualsEmpty(v) {
	return v === null || v === undefined || v === false || v === "";
}

// $str != $original, where $str is the sanitised string made from $original (PHP 8 loose comparison).
export function looseDiffers(str, original) {
	if (typeof original === "string") {
		if (isNumericString(str) && isNumericString(original)) return Number(str) !== Number(original);
		return str !== original;
	}
	if (typeof original === "number") return !(isNumericString(str) && Number(str) === original);
	if (typeof original === "boolean") return phpTruthy(str) !== original;
	if (original === null || original === undefined) return str !== "";
	return true;
}

// filter_var($v, FILTER_VALIDATE_INT, ['options' => ['min_range' => $min, 'max_range' => $max]]): an int, or false.
export function filterInt(v, min = -Infinity, max = Infinity) {
	let n;
	if (typeof v === "number") {
		if (!Number.isInteger(v)) return false;
		n = v;
	} else if (v === true) {
		n = 1;
	} else if (typeof v === "string") {
		const t = v.trim();
		if (!/^[+-]?(0|[1-9]\d*)$/.test(t)) return false;
		n = Number(t);
	} else {
		return false;
	}
	return n >= min && n <= max ? n : false;
}

// filter_var($v, FILTER_VALIDATE_BOOLEAN): true only for true, 1, "1", "true", "on", "yes".
export function filterBool(v) {
	if (v === true) return true;
	if (typeof v === "number") return v === 1;
	if (typeof v === "string") return ["1", "true", "on", "yes"].includes(v.trim().toLowerCase());
	return false;
}

// A number PHP would compare numerically (int, float or numeric string), else null.
export function asNumber(v) {
	if (typeof v === "number") return v;
	if (isNumericString(v)) return Number(v);
	return null;
}

// The note length limit, cheaply. Walking 65,535 graphemes costs too much CPU for the free plan's 10 ms per request, so
// cut at `max` UTF-16 units instead and only tidy the end, so an emoji or accented letter is never split. The result is
// never more than `max` graphemes; a note full of emoji is cut a little earlier than an exact grapheme count would.
// (Deliberate change from the PHP, which counted graphemes exactly.)
export function capText(s, max) {
	if (typeof s !== "string" || s.length <= max) return s;
	const from = Math.max(0, max - 64);
	let cut = from;
	for (const { index } of graphemes.segment(s.slice(from, max + 64))) {
		if (from + index > max) break;
		cut = from + index;// the last grapheme boundary at or before max
	}
	return s.slice(0, cut);
}

// time()
export function now() {
	return Math.floor(Date.now() / 1000);
}

// date('Y-m-d H:i:s', $t) with the UTC timezone production uses.
export function phpDate(t) {
	return new Date(t * 1000).toISOString().slice(0, 19).replace("T", " ");
}

// strtotime('Y-m-d H:i:s') with the UTC timezone production uses.
export function strtotime(s) {
	if (typeof s !== "string") return false;
	const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(s);
	if (!m) return false;
	return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) / 1000;
}
