#!/usr/bin/env python3
"""Run the same API requests against the PHP site (MAMP, MySQL) and the Worker (wrangler dev, local D1); diff the results.

Usage (from the Worker project root, with MAMP running):
    python3 tools/api_diff.py

It first re-copies MySQL into the local D1 (so both start identical, ID counters included), starts `wrangler dev`, runs
the scenario against each side, compares every response, then compares both databases row by row. Writes go only to
throwaway notepads named zz_diff..., which are deleted from both sides at the end. Output names fields and lengths, never
note text.
"""
import json, os, subprocess, sys, time, urllib.error, urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mysql_to_d1 as m2d  # noqa: E402

PHP = "http://localhost:8888"
WORKER = "http://localhost:8787"
DB = "petersce_anonydb"
PREFIX = "zz_diff"
PHP_BIN = "/Applications/MAMP/bin/php/php8.3.30/bin/php"
PHP_INCLUDES = "/Users/jason/Documents/GitHub/anonynote/includes"
ORPHAN_NPID = 999999


def mysql(sql):
    return subprocess.run(m2d.MYSQL + ["-N", "--batch", DB, "-e", sql], env={**os.environ, "MYSQL_PWD": "root"},
                          capture_output=True, text=True, check=True).stdout


def php_encode(n):
    code = f'require "{PHP_INCLUDES}/config.php"; require "{PHP_INCLUDES}/hashids.php"; define("HASH_NP_CHAR", 6); echo npHasher()->encode({int(n)});'
    return subprocess.run([PHP_BIN, "-r", code], capture_output=True, text=True, check=True).stdout.strip()


def request(base, method, path, body=None, xhr=True, raw_body=None):
    data = raw_body if raw_body is not None else (json.dumps(body).encode() if body is not None else None)
    req = urllib.request.Request(base + path, data=data, method=method)
    if xhr:
        req.add_header("X-Requested-With", "XMLHttpRequest")
    req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            status, headers, payload = r.status, r.headers, r.read()
    except urllib.error.HTTPError as e:
        status, headers, payload = e.code, e.headers, e.read()
    ctype = (headers.get("Content-Type") or "").lower().replace(" ", "")
    parsed, php_warning = None, False
    if "application/json" in ctype:
        text = payload.decode("utf-8")
        try:
            parsed = json.loads(text)
        except json.JSONDecodeError:
            # MAMP shows PHP warnings inline (display_errors); the JSON the browser would use follows the last one.
            tail = text[text.rfind("<br />") + len("<br />"):].strip() if "<br />" in text else ""
            parsed = json.loads(tail)
            php_warning = True
    return {"status": status, "ctype": ctype, "json": parsed, "cache": headers.get("Cache-Control"), "len": len(payload),
            "php_warning": php_warning}


# ---------------------------------------------------------------------------------------------------- the scenario
def scenario(base, fixtures):
    """Yields (label, response, ignore) for one side. Uses only that side's own responses to build later requests."""
    T = int(time.time())
    get = lambda path, **kw: request(base, "GET", path, **kw)
    post = lambda path, body=None, **kw: request(base, "POST", path, body, **kw)
    ctx = {}

    # --- protocol edges
    yield "is-connected (no XHR header)", request(base, "GET", "/api/is-connected", xhr=False), ()
    yield "build-notepad without XHR -> 404", get("/api/build-notepad?nphash=34R8p7", xhr=False), ("body",)
    yield "unknown endpoint -> 404", get("/api/no-such-endpoint"), ("body",)
    yield "build-notepad via .php URL", get("/api/build-notepad.php?nphash=34R8p7"), ()
    for q in ["nphash=test", "", "nphash=", "nphash[]=34R8p7", "nphash=34R8p", "nphash=34R8p7x"]:
        yield f"build-notepad bad hash [{q}]", get(f"/api/build-notepad?{q}"), ()
        yield f"find-notepad-by-hash bad hash [{q}]", get(f"/api/find-notepad-by-hash?{q}"), ()
    yield "save-note with invalid JSON body", post("/api/save-note", raw_body=b"{not json"), ()
    yield "save-note with JSON array body", post("/api/save-note", raw_body=b"[1,2]"), ()

    # --- read-only, real data
    yield "build-notepad 34R8p7 (423 notes)", get("/api/build-notepad?nphash=34R8p7"), ()
    for i, name in enumerate(fixtures["names"]):
        r = post("/api/find-notepad-by-name", {"npname": name})
        yield f"find-notepad-by-name real #{i}", r, ()
        h = (r["json"] or {}).get("nphash")
        if h:
            yield f"find-notepad-by-hash real #{i}", get(f"/api/find-notepad-by-hash?nphash={h}"), ()
            yield f"build-notepad real #{i}", get(f"/api/build-notepad?nphash={h}"), ()

    # --- notepads: create, sanitise, empty
    for key, name in [("A", f"{PREFIX}_a"), ("B", f"{PREFIX}_b\r\n"), ("C", f"{PREFIX}_🇺🇸👨‍👩‍👧‍👦🇯🇵éxyzxyzxyz")]:
        r = post("/api/find-notepad-by-name", {"npname": name})
        ctx[key] = (r["json"] or {}).get("nphash")
        yield f"find-notepad-by-name new {key}", r, ()
    yield "find-notepad-by-name existing A", post("/api/find-notepad-by-name", {"npname": f"{PREFIX}_a"}), ()
    for v in ["", None, False]:
        yield f"find-notepad-by-name empty {v!r}", post("/api/find-notepad-by-name", {"npname": v}), ()
    yield "find-notepad-by-name missing field", post("/api/find-notepad-by-name", {}), ()
    A, B = ctx["A"], ctx["B"]

    # --- notes
    # Grapheme rules shared by old and new ICU only. The rainbow flag (emoji ZWJ) and Devanagari conjuncts like ksha are one
    # character in the Worker (Unicode 15.1+, matching the browser's Intl.Segmenter) but two in MAMP's ICU 57 PHP.
    tricky = ["é", "🇯🇵", "👨‍👩‍👧‍👦", "👍🏽", "각", "a", " ", "x\u0085"]
    # Over the limit in single-unit characters, where the PHP (65,535 graphemes) and the Worker (65,535 UTF-16 units,
    # tidied at a grapheme boundary) agree. Multi-unit text over the limit is a deliberate difference: worker_tests.py.
    long_text = "".join("abcé xyz"[i % 8] for i in range(65540))
    for label, text in [("plain", "first"), ("newlines+unicode", "two\r\nlines ✅   end"), ("over 65535 graphemes", long_text)]:
        r = post("/api/quick-add", {"nphash": A, "notetext": text})
        ctx.setdefault("notes", []).append((r["json"] or {}).get("idRemote"))
        yield f"quick-add {label}", r, ()
    yield "quick-add bad hash", post("/api/quick-add", {"nphash": "nope", "notetext": "x"}), ()
    rb = post("/api/quick-add", {"nphash": B, "notetext": "in B"})
    ctx["noteB"] = (rb["json"] or {}).get("idRemote")
    yield "quick-add to B", rb, ()
    for label, ntid, color in [("ntid 0, color 3", 0, 3), ('ntid "0", color "5"', "0", "5"), ("ntid null, color 0", None, 0),
                               ("ntid missing, color 9", "MISSING", 9), ('color "abc"', 0, "abc"), ("color 8.0", 0, 8.0), ("color true", 0, True)]:
        body = {"nphash": A, "notetext": f"save {label}", "notecolor": color}
        if ntid != "MISSING":
            body["ntid"] = ntid
        r = post("/api/save-note", body)
        if (r["json"] or {}).get("idRemote"):
            ctx["notes"].append(r["json"]["idRemote"])
        yield f"save-note new ({label})", r, ()
    n1 = ctx["notes"][0]
    yield "save-note update", post("/api/save-note", {"nphash": A, "ntid": n1, "notetext": "updated", "notecolor": 2}), ()
    yield 'save-note update, ntid as string', post("/api/save-note", {"nphash": A, "ntid": str(n1), "notetext": "updated2", "notecolor": "2"}), ()
    yield "save-note note from other notepad", post("/api/save-note", {"nphash": A, "ntid": ctx["noteB"], "notetext": "x", "notecolor": 1}), ()
    yield "save-note nonexistent note", post("/api/save-note", {"nphash": A, "ntid": 99999999, "notetext": "x", "notecolor": 1}), ()
    yield 'save-note ntid ""', post("/api/save-note", {"nphash": A, "ntid": "", "notetext": "x", "notecolor": 1}), ()
    for label, color in [("4", 4), ('"7"', "7"), ("0", 0), ("12", 12), ("null", None)]:
        yield f"change-color {label}", post("/api/change-color", {"nphash": A, "ntid": n1, "notecolor": color}), ()
    yield "change-color other notepad's note", post("/api/change-color", {"nphash": A, "ntid": ctx["noteB"], "notecolor": 1}), ()
    yield "change-color-all 6", post("/api/change-color-all", {"nphash": A, "notecolor": 6}), ()
    yield 'change-color-all "x"', post("/api/change-color-all", {"nphash": A, "notecolor": "x"}), ()
    for v in [True, "true", "false", 1, 0, "yes", "on", None, "maybe", " TRUE "]:
        yield f"check-box {v!r}", post("/api/check-box", {"nphash": A, "ntid": n1, "checkaction": v}), ()
    yield "check-box other notepad's note", post("/api/check-box", {"nphash": A, "ntid": ctx["noteB"], "checkaction": True}), ()
    for v in [True, False, "on", 0]:
        yield f"check-all-box {v!r}", post("/api/check-all-box", {"nphash": A, "checkaction": v}), ()

    # --- reorder
    ids = [n for n in ctx["notes"] if n]
    rev = list(reversed(ids))
    yield "reorder valid (reversed)", post("/api/reorder-entry", {"nphash": A, "noteorder": rev}), ()
    yield "build-notepad A after reorder", get(f"/api/build-notepad?nphash={A}"), ()
    yield "reorder as object", post("/api/reorder-entry", {"nphash": A, "noteorder": {f"k{i}": v for i, v in enumerate(ids)}}), ()
    yield "reorder IDs as strings", post("/api/reorder-entry", {"nphash": A, "noteorder": [str(v) for v in rev]}), ()
    for label, order in [("duplicate", [ids[0], ids[0]]), ("foreign note", [ids[0], ctx["noteB"]]), ("empty", []),
                         ("not an array", "x"), ("negative", [-1]), ("float", [1.5]), ("missing", "MISSING"), ("nonexistent", [99999999])]:
        body = {"nphash": A} if order == "MISSING" else {"nphash": A, "noteorder": order}
        yield f"reorder {label}", post("/api/reorder-entry", body), ()
    yield "reorder under nonexistent notepad", post("/api/reorder-entry", {"nphash": fixtures["orphan_hash"], "noteorder": ids}), ()
    yield "check-box twice with same value (row matched, unchanged)", post("/api/check-box", {"nphash": A, "ntid": n1, "checkaction": True}), ()
    yield "build-notepad A after reorders", get(f"/api/build-notepad?nphash={A}"), ()

    # --- rename and description
    yield "rename A", post("/api/rename-notepad", {"nphash": A, "npname": f"{PREFIX}_a2"}), ()
    yield "rename A to B's name", post("/api/rename-notepad", {"nphash": A, "npname": f"{PREFIX}_b"}), ()
    yield "rename A to its own name", post("/api/rename-notepad", {"nphash": A, "npname": f"{PREFIX}_a2"}), ()
    yield "rename empty", post("/api/rename-notepad", {"nphash": A, "npname": ""}), ()
    yield "rename bad hash", post("/api/rename-notepad", {"nphash": "zzz", "npname": f"{PREFIX}_q"}), ()
    yield "rename nonexistent notepad (PHP says success)", post("/api/rename-notepad", {"nphash": fixtures["orphan_hash"], "npname": f"{PREFIX}_ghost"}), ()
    yield "rename with newline and overlong", post("/api/rename-notepad", {"nphash": A, "npname": f"{PREFIX}_\nlong-name-here-xyz"}), ()
    for label, desc in [("text", "hello"), ("empty", ""), ("null", None), ("overlong with newline", "d\n" + "é" * 200), ("emoji", "👨‍👩‍👧‍👦" * 170)]:
        yield f"change-notepad-desc {label}", post("/api/change-notepad-desc", {"nphash": A, "npdesc": desc}), ()

    # --- deletes
    yield "delete-note", post("/api/delete-note", {"nphash": A, "ntid": ids[-1]}), ()
    yield "delete-note again", post("/api/delete-note", {"nphash": A, "ntid": ids[-1]}), ()
    yield "delete-note other notepad's note", post("/api/delete-note", {"nphash": A, "ntid": ctx["noteB"]}), ()
    yield "delete-all-notes B", post("/api/delete-all-notes", {"nphash": B}), ()
    for k in "ABC":
        yield f"build-notepad {k} final", get(f"/api/build-notepad?nphash={ctx[k]}"), ()

    # --- sync-all
    live = [n for n in ids[:-1]]
    s1 = {"oosNotes": {
        "1": {"0": {"idRemote": 0, "org": 1, "color": 2, "isChecked": 1, "text": "s1 new a", "lastEdit": T, "deleted": 0, "synced": 0},
              "1": {"idRemote": 0, "org": 2, "color": "x", "isChecked": "yes", "text": "s1 new b", "lastEdit": T, "deleted": 0, "synced": 0},
              "notepad": {"npname": f"{PREFIX}_s1", "lastEdit": T, "synced": 0}},
        "2": {"3": {"idRemote": live[0], "org": 9, "color": 5, "isChecked": 0, "text": "s1 newer", "lastEdit": T + 999, "deleted": 0, "synced": 0},
              "4": {"idRemote": live[1], "org": 8, "color": 5, "isChecked": 0, "text": "s1 older", "lastEdit": 1000, "deleted": 0, "synced": 0},
              "5": {"idRemote": live[2], "org": 7, "color": 0, "isChecked": 0, "text": "gone", "lastEdit": 1000, "deleted": 1, "synced": 0},
              "7": {"idRemote": "7", "org": 1, "color": 1, "isChecked": 0, "text": "string idRemote, skipped", "lastEdit": T, "deleted": 0, "synced": 0},
              "notepad": {"npname": f"{PREFIX}_s1b", "npdesc": "synced desc\n", "nphash": A, "lastEdit": T + 999, "synced": 0}}},
        "override": None}
    r = post("/api/sync-all", s1)
    ctx["S1"] = ((r["json"] or {}).get("1") or {}).get("nphash")
    yield "sync-all: new notepad + updates, renames, deletes", r, ()
    yield "build-notepad A after sync", get(f"/api/build-notepad?nphash={A}"), ()
    yield "build-notepad S1 after sync", get(f"/api/build-notepad?nphash={ctx['S1']}"), ()
    s2 = {"oosNotes": {
        "1": {"0": {"idRemote": 0, "org": 1, "color": 0, "isChecked": 0, "text": "never", "lastEdit": T, "deleted": 0, "synced": 0},
              "notepad": {"npname": "whatever", "nphash": "badhash", "lastEdit": T, "synced": 0}},
        "2": {"0": {"idRemote": 0, "org": 1, "color": 3, "isChecked": 0, "text": "s2 note", "lastEdit": T, "deleted": 0, "synced": 0},
              "notepad": {"npname": f"{PREFIX}_s2", "npdesc": None, "lastEdit": T, "synced": 0}}},
        "override": "override"}
    yield "sync-all: hashfail + override", post("/api/sync-all", s2), ()
    # (Orphan notes on findfail, new notes in an existing notepad, created-then-deleted and malformed notes are
    # deliberate fixes in the Worker's sync-all; tools/worker_tests.py covers them.)
    s4 = {"oosNotes": {
        "1": {"notepad": {"npname": f"{PREFIX}_s1", "npdesc": "B desc", "nphash": B, "lastEdit": T + 5, "synced": 0}}},
        "override": True}
    yield "sync-all: rename to taken name + override true", post("/api/sync-all", s4), ()
    yield "sync-all: oosNotes null", post("/api/sync-all", {"oosNotes": None}), ()
    yield "sync-all: already-synced notepad", post("/api/sync-all", {"oosNotes": {"1": {"notepad": {"npname": f"{PREFIX}_s1", "nphash": ctx["S1"], "lastEdit": T, "synced": 1}}}}), ()
    # Last, because the PHP's rollback still advances MySQL's AUTO_INCREMENT (D1 writes nothing), so later IDs would differ.
    s5 = {"oosNotes": {
        "1": {"notepad": {"npname": f"{PREFIX}_s1", "lastEdit": T, "synced": 0}},
        "2": {"0": {"idRemote": 0, "org": 1, "color": 0, "isChecked": 0, "text": "rolled back", "lastEdit": T, "deleted": 0, "synced": 0},
              "notepad": {"npname": f"{PREFIX}_s5", "lastEdit": T, "synced": 0}}},
        "override": None}
    yield "sync-all: npnamefail, no override (rollback)", post("/api/sync-all", s5), ("2.nphash",)


# ---------------------------------------------------------------------------------------------------- comparison
def diff(a, b, window, path=""):
    out = []
    if isinstance(a, dict) and isinstance(b, dict):
        for k in sorted(set(a) | set(b), key=str):
            p = f"{path}.{k}" if path else str(k)
            if k not in a or k not in b:
                out.append(f"{p}: only in {'PHP' if k in a else 'Worker'}")
            else:
                out += diff(a[k], b[k], window, p)
        return out
    if path.endswith("lastEdit") and isinstance(a, int) and isinstance(b, int) and not isinstance(a, bool):
        if a == b or (window[0] <= a <= window[1] and window[0] <= b <= window[1]):
            return []
    if type(a) is not type(b) or a != b:
        def show(v):
            return f"str(len {len(v)})" if isinstance(v, str) else repr(v) if isinstance(v, (int, float, bool, type(None))) else type(v).__name__
        out.append(f"{path or '(root)'}: PHP {show(a)} vs Worker {show(b)}")
    return out


def strip(obj, ignore):
    if not isinstance(obj, dict):
        return obj
    obj = json.loads(json.dumps(obj))
    for p in ignore:
        parts = p.split(".")
        node = obj
        for part in parts[:-1]:
            node = node.get(part, {}) if isinstance(node, dict) else {}
        if isinstance(node, dict):
            node.pop(parts[-1], None)
    return obj


def compare_tables(window):
    fails = 0
    for table, cols in m2d.COLUMNS.items():
        m = {r[0]: r for r in m2d.mysql_rows(DB, table)}
        d = {r[cols[0]]: [r[c] for c in cols] for r in m2d.d1_query(f"SELECT {', '.join(cols)} FROM {table}", "--local")}
        bad = []
        for i in sorted(set(m) | set(d)):
            if i not in m or i not in d:
                bad.append(f"id {i} only in {'MySQL' if i in m else 'D1'}")
                continue
            for c, x, y in zip(cols, m[i], d[i]):
                if c == "lastedit" and x != y:
                    tx, ty = (int(time.mktime(time.strptime(v, "%Y-%m-%d %H:%M:%S"))) for v in (x, y))
                    if abs(tx - ty) <= 3:
                        continue
                if x != y:
                    bad.append(f"id {i} column {c} differs")
        fails += bool(bad)
        print(f"{'PASS' if not bad else 'FAIL'} table {table}: {len(m)} rows in MySQL, {len(d)} in D1" + ("".join(f"\n    {b}" for b in bad[:20])))
    return fails


def cleanup():
    pads = f"SELECT id FROM notepads WHERE npname LIKE '{PREFIX}%'"
    mysql(f"DELETE FROM notes WHERE npid IN ({pads}) OR npid = {ORPHAN_NPID}; DELETE FROM notepads WHERE npname LIKE '{PREFIX}%';")
    m2d.d1_query(f"DELETE FROM notes WHERE npid IN ({pads}) OR npid = {ORPHAN_NPID}", "--local")
    m2d.d1_query(f"DELETE FROM notepads WHERE npname LIKE '{PREFIX}%'", "--local")


def main():
    assert mysql(f"SELECT COUNT(*) FROM notepads WHERE npname LIKE '{PREFIX}%'").strip() == "0", "leftover zz_diff notepads in MySQL"
    assert mysql(f"SELECT COUNT(*) FROM notes WHERE npid = {ORPHAN_NPID}").strip() == "0", "notes with the test orphan npid exist"
    print("Re-copying MySQL into the local D1 so both sides start identical...")
    os.makedirs("data", exist_ok=True)
    m2d.export(DB, "data/import-local.sql")
    subprocess.run(["npx", "wrangler", "d1", "execute", "anonynote", "--local", "--file", "data/import-local.sql"], capture_output=True, check=True)
    # Only names the PHP would look up unchanged (<= 16 code points, no line breaks), so these lookups never create a notepad.
    names = [l for l in mysql("SELECT npname FROM notepads WHERE CHAR_LENGTH(npname) <= 16 AND npname NOT REGEXP '[\\r\\n\\t]' AND npname <> '' "
                              "AND (id % 97 = 0 OR id IN (SELECT npid FROM (SELECT npid FROM notes ORDER BY LENGTH(text) DESC LIMIT 5) x)) "
                              "ORDER BY id").split("\n") if l]
    fixtures = {"names": names, "orphan_hash": php_encode(ORPHAN_NPID)}
    log = open("data/wrangler-dev.log", "w")
    # --local-upstream: the routes in wrangler.jsonc would otherwise make local requests look like anonynote.org
    dev = subprocess.Popen(["npx", "wrangler", "dev", "--port", "8787", "--local-upstream", "localhost:8787"], stdout=log, stderr=subprocess.STDOUT)
    try:
        for _ in range(60):
            try:
                urllib.request.urlopen(WORKER + "/api/is-connected", timeout=2)
                break
            except Exception:
                time.sleep(1)
        start = int(time.time())
        php_results = list(scenario(PHP, fixtures))
        worker_results = list(scenario(WORKER, fixtures))
        window = (start - 2, int(time.time()) + 2)
        fails = 0
        for (label, p, ignore), (_, w, _) in zip(php_results, worker_results):
            problems = []
            if p["status"] != w["status"]:
                problems.append(f"status PHP {p['status']} vs Worker {w['status']}")
            if "body" not in ignore:
                if p["ctype"] != w["ctype"]:
                    problems.append(f"content-type PHP {p['ctype']!r} vs Worker {w['ctype']!r}")
                if p["json"] is None and w["json"] is None:
                    if p["len"] != w["len"]:
                        problems.append(f"body length PHP {p['len']} vs Worker {w['len']}")
                else:
                    problems += diff(strip(p["json"], ignore), strip(w["json"], ignore), window)
            if label.startswith("is-connected") and p["cache"] != w["cache"]:
                problems.append(f"Cache-Control PHP {p['cache']!r} vs Worker {w['cache']!r}")
            fails += bool(problems)
            note = "  (PHP printed a warning before its JSON)" if p.get("php_warning") else ""
            print(f"{'PASS' if not problems else 'FAIL'} {label}{note}" + "".join(f"\n    {x}" for x in problems[:15]))
        print(f"\n{len(php_results)} request pairs compared, {fails} differ.")
        print("\nDatabase state after the run (all rows, both tables):")
        fails += compare_tables(window)
    finally:
        dev.terminate()
        dev.wait()
        cleanup()
        left = mysql(f"SELECT COUNT(*) FROM notepads WHERE npname LIKE '{PREFIX}%'").strip()
        print(f"\nCleanup: {left} throwaway notepads left in MySQL.")
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
