// Notepad name conflict rule (Sync v2): when a name is taken, try n = 1, 2, 3, ... and use the first free
// "name shortened to fit, then n" within the 16-character limit. With room to spare the number is appended
// (groceries -> groceries1 ... groceries10); at the limit it replaces characters from the end
// (abcdefghijklmnop -> abcdefghijklmno1 ... abcdefghijklmn10). Characters are graphemes, as the browser counts them,
// so an emoji is replaced whole, never split.
import { NPNAME_MAX_CHAR } from "./common.js";

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function numberedName(base, n) {
	const suffix = String(n);
	const keep = Math.max(0, NPNAME_MAX_CHAR - suffix.length);
	const parts = Array.from(graphemes.segment(base), (s) => s.segment);
	return parts.slice(0, keep).join("") + suffix;
}

// The first candidates the conflict rule would try for this name (the name itself first).
export function nameCandidates(base, count) {
	const out = [base];
	for (let n = 1; n < count; n++) out.push(numberedName(base, n));
	return out;
}
