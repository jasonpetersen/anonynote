#!/usr/bin/env python3
"""Worker-only tests: behaviour that deliberately differs from the old PHP, so tools/api_diff.py can't check it.

Usage (from the Worker project root; the local D1 must already hold data, e.g. after running tools/api_diff.py):
    python3 tools/worker_tests.py [name-filter]

Starts `wrangler dev`, runs each test against the local Worker and D1, and deletes everything it created (notepads named
zz_wt...). Prints test names and pass/fail details only, never note text from real data.
"""
import json, os, subprocess, sys, time, urllib.error, urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mysql_to_d1 as m2d  # noqa: E402

WORKER = "http://localhost:8787"
PREFIX = "zz_wt"
ORPHAN_NPID = 999999
TESTS = []


def test(fn):
    TESTS.append(fn)
    return fn


# ---------------------------------------------------------------------------------------------------- helpers
def call(method, path, body=None, xhr=True):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(WORKER + path, data=data, method=method)
    if xhr:
        req.add_header("X-Requested-With", "XMLHttpRequest")
    req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            status, payload = r.status, r.read()
    except urllib.error.HTTPError as e:
        status, payload = e.code, e.read()
    try:
        return status, json.loads(payload.decode("utf-8")) if payload else None
    except json.JSONDecodeError:
        return status, None


def post(path, body):
    status, data = call("POST", path, body)
    assert status == 200, f"{path} returned HTTP {status}"
    return data


def get(path):
    status, data = call("GET", path)
    assert status == 200, f"{path} returned HTTP {status}"
    return data


def d1(sql):
    return m2d.d1_query(sql, "--local")


def new_pad(suffix):
    r = post("/api/find-notepad-by-name", {"npname": f"{PREFIX}_{suffix}"})
    npid = d1(f"SELECT id FROM notepads WHERE npname = '{PREFIX}_{suffix}'")[0]["id"]
    return r["nphash"], npid


def encode(n):
    """Hash for an arbitrary notepad ID, using the Worker's own secrets (read from .dev.vars, never printed)."""
    env = dict(os.environ)
    for line in open(".dev.vars", encoding="utf-8"):
        if "=" in line:
            k, v = line.rstrip("\n").split("=", 1)
            env[k] = json.loads(v) if v.startswith('"') else v
    js = ("const H=require('hashids').default||require('hashids');"
          f"process.stdout.write(new H(process.env.HASH_NP_SALT,6,process.env.HASH_NP_ALPHABET).encode({int(n)}))")
    return subprocess.run(["node", "-e", js], env=env, capture_output=True, text=True, check=True).stdout


def note(id_remote=0, org=1, text="x", deleted=0, color=0, checked=0, last_edit=None):
    return {"idRemote": id_remote, "org": org, "color": color, "isChecked": checked, "text": text,
            "lastEdit": last_edit or int(time.time()), "deleted": deleted, "synced": 0}


def pad_entry(name, nphash=None, synced=1, **notes):
    entry = {"notepad": {"npname": name, "nphash": nphash, "lastEdit": int(time.time()), "synced": synced}}
    entry.update(notes)
    return entry


# ---------------------------------------------------------------------------------------------------- legacy sync-all fixes
@test
def sync_all_skips_note_created_and_deleted_offline():
    h, npid = new_pad("a")
    r = post("/api/sync-all", {"oosNotes": {"1": pad_entry(f"{PREFIX}_a", h, **{"5": note(deleted=1), "6": note(org=2, text="kept")})}})
    assert r["warning"] is False, r
    rows = d1(f"SELECT text FROM notes WHERE npid = {npid}")
    assert [x["text"] for x in rows] == ["kept"], f"expected only the live note, got {len(rows)} rows"


@test
def sync_all_creates_no_orphans_on_findfail():
    r = post("/api/sync-all", {"oosNotes": {"1": pad_entry("gone", encode(ORPHAN_NPID), **{"0": note(text="orphan?")})}, "override": "override"})
    assert r["1"]["result"] == "findfail" and r["warning"] is False, r
    assert d1(f"SELECT COUNT(*) AS n FROM notes WHERE npid = {ORPHAN_NPID}")[0]["n"] == 0, "orphan note was created"


@test
def sync_all_places_new_notes_above_existing_in_order():
    h, npid = new_pad("b")
    for t in ("one", "two", "three"):
        post("/api/quick-add", {"nphash": h, "notetext": t})  # orgs 1, 2, 3
    # Device-side orgs collide with the existing ones; "upper" was above "lower" on the device.
    post("/api/sync-all", {"oosNotes": {"1": pad_entry(f"{PREFIX}_b", h, **{"7": note(org=2, text="lower"), "8": note(org=5, text="upper")})}})
    order = [x["text"] for x in d1(f"SELECT text FROM notes WHERE npid = {npid} ORDER BY org DESC")]
    orgs = [x["org"] for x in d1(f"SELECT org FROM notes WHERE npid = {npid} ORDER BY org DESC")]
    assert order == ["upper", "lower", "three", "two", "one"], f"order was {order}"
    assert len(set(orgs)) == len(orgs), f"duplicate orgs {orgs}"


@test
def sync_all_skips_malformed_note_instead_of_failing():
    h, npid = new_pad("c")
    status, r = call("POST", "/api/sync-all", {"oosNotes": {"1": pad_entry(f"{PREFIX}_c", h, **{"1": note(text=None), "2": note(org=2, text="fine")})}})
    assert status == 200, f"HTTP {status}"
    assert [x["text"] for x in d1(f"SELECT text FROM notes WHERE npid = {npid}")] == ["fine"]


# ---------------------------------------------------------------------------------------------------- Sync v2 (/api/sync)
import uuid  # noqa: E402


def cid():
    return str(uuid.uuid4())


def sync(ops, expect_status=200):
    for i, op in enumerate(ops):
        op.setdefault("seq", i + 1)
    status, data = call("POST", "/api/sync", {"ops": ops})
    assert status == expect_status, f"/api/sync returned HTTP {status}"
    return data


def by_seq(data):
    return {r["seq"]: r for r in data["results"]}


def notes_of(npid):
    return d1(f"SELECT id, org, color, checked, text, cid FROM notes WHERE npid = {npid} ORDER BY org DESC")


def pad_named(name):
    rows = d1(f"SELECT id, npname, npdesc, cid FROM notepads WHERE npname = '{name}'")
    return rows[0] if rows else None


@test
def v2_creates_pad_and_notes_and_a_retry_changes_nothing():
    pc, n1, n2 = cid(), cid(), cid()
    ops = [{"type": "pad.create", "cid": pc, "name": f"{PREFIX}_v2a", "desc": "d"},
           {"type": "note.create", "cid": n1, "pad": {"cid": pc}, "text": "first", "color": 3, "checked": 0},
           {"type": "note.create", "cid": n2, "pad": {"cid": pc}, "text": "second", "color": 0, "checked": 1}]
    r1 = by_seq(sync([dict(o) for o in ops]))
    assert r1[1]["status"] == "ok" and r1[1]["name"] == f"{PREFIX}_v2a" and r1[1].get("hash"), r1[1]
    assert r1[2]["id"] and r1[2]["org"] == 1 and r1[3]["org"] == 2, (r1[2], r1[3])
    pad = pad_named(f"{PREFIX}_v2a")
    assert pad and pad["cid"] == pc and pad["npdesc"] == "d"
    assert [n["text"] for n in notes_of(pad["id"])] == ["second", "first"]
    # The same request again (a retry after a lost response): same answers, no duplicates.
    r2 = by_seq(sync([dict(o) for o in ops]))
    assert r2[1]["hash"] == r1[1]["hash"] and r2[2]["id"] == r1[2]["id"] and r2[3]["id"] == r1[3]["id"], (r1, r2)
    assert len(notes_of(pad["id"])) == 2 and d1(f"SELECT COUNT(*) AS n FROM notepads WHERE npname LIKE '{PREFIX}_v2a%'")[0]["n"] == 1


@test
def v2_new_pad_with_taken_name_gets_a_number():
    post("/api/find-notepad-by-name", {"npname": f"{PREFIX}_taken"})
    post("/api/find-notepad-by-name", {"npname": f"{PREFIX}_taken1"})
    r = by_seq(sync([{"type": "pad.create", "cid": cid(), "name": f"{PREFIX}_taken"}]))[1]
    assert r["status"] == "renamed" and r["name"] == f"{PREFIX}_taken2", r


@test
def v2_numbering_replaces_characters_at_the_16_character_limit():
    full = "zz_wt_abcdefghij"  # 16 characters
    assert len(full) == 16
    post("/api/find-notepad-by-name", {"npname": full})
    taken = [full[:15] + str(d) for d in range(1, 10)]  # zz_wt_abcdefghi1 ... 9
    for name in taken:
        post("/api/find-notepad-by-name", {"npname": name})
    r = by_seq(sync([{"type": "pad.create", "cid": cid(), "name": full}]))[1]
    assert r["status"] == "renamed" and r["name"] == full[:14] + "10", r


@test
def v2_numbering_never_splits_an_emoji():
    base = "zz_wt_🇯🇵👨‍👩‍👧‍👦abcdefg"  # 6 + 2 emoji + 7 letters... trimmed to 16 graphemes by the server
    r1 = by_seq(sync([{"type": "pad.create", "cid": cid(), "name": base}]))[1]
    r2 = by_seq(sync([{"type": "pad.create", "cid": cid(), "name": base}]))[1]
    assert r2["status"] == "renamed", r2
    assert r2["name"].startswith("zz_wt_🇯🇵👨‍👩‍👧‍👦") and r2["name"].endswith("1"), "an emoji was split or lost"


@test
def v2_rename_conflict_gets_a_number_and_own_name_is_a_no_op():
    post("/api/find-notepad-by-name", {"npname": f"{PREFIX}_rn"})
    h = post("/api/find-notepad-by-name", {"npname": f"{PREFIX}_rn_src"})["nphash"]
    r = by_seq(sync([{"type": "pad.update", "pad": {"hash": h}, "fields": {"name": f"{PREFIX}_rn"}},
                     {"type": "pad.update", "pad": {"hash": h}, "fields": {"name": f"{PREFIX}_rn1"}},
                     {"type": "pad.update", "pad": {"hash": h}, "fields": {"desc": "new desc"}}]))
    assert r[1]["status"] == "renamed" and r[1]["name"] == f"{PREFIX}_rn1", r[1]
    assert r[2]["status"] == "ok" and r[2]["name"] == f"{PREFIX}_rn1", r[2]
    assert pad_named(f"{PREFIX}_rn1")["npdesc"] == "new desc"


@test
def v2_field_level_update_keeps_other_fields():
    h, npid = new_pad("v2f")
    nid = post("/api/quick-add", {"nphash": h, "notetext": "original"})["idRemote"]
    # Another device fixes the text (legacy endpoint); this device only checked the box.
    post("/api/save-note", {"nphash": h, "ntid": nid, "notetext": "fixed typo", "notecolor": 4})
    r = by_seq(sync([{"type": "note.update", "pad": {"hash": h}, "note": {"id": nid}, "cid": cid(), "fields": {"checked": 1},
                      "snapshot": {"text": "original", "color": 0, "checked": 1}}]))[1]
    assert r["status"] == "ok", r
    n = notes_of(npid)[0]
    assert (n["text"], n["color"], n["checked"]) == ("fixed typo", 4, 1), n


@test
def v2_note_deleted_elsewhere_is_recreated_once():
    h, npid = new_pad("v2r")
    nid = post("/api/quick-add", {"nphash": h, "notetext": "buy milk"})["idRemote"]
    post("/api/delete-note", {"nphash": h, "ntid": nid})
    op = {"type": "note.update", "pad": {"hash": h}, "note": {"id": nid}, "cid": cid(), "fields": {"text": "buy oat milk"},
          "snapshot": {"text": "buy milk", "color": 2, "checked": 0}}
    r1 = by_seq(sync([dict(op)]))[1]
    assert r1["status"] == "recreated" and r1["id"] != nid, r1
    r2 = by_seq(sync([dict(op)]))[1]  # retry: must update the recreated note, not make another
    assert r2["status"] == "ok" and r2["id"] == r1["id"], r2
    rows = notes_of(npid)
    assert [(n["text"], n["color"]) for n in rows] == [("buy oat milk", 2)], rows


@test
def v2_ops_for_missing_notepad_are_gone_and_rest_still_applies():
    h, npid = new_pad("v2g")
    r = by_seq(sync([{"type": "note.create", "cid": cid(), "pad": {"hash": encode(ORPHAN_NPID)}, "text": "x"},
                     {"type": "pad.update", "pad": {"cid": cid()}, "fields": {"desc": "x"}},
                     {"type": "note.create", "cid": cid(), "pad": {"hash": h}, "text": "lands"}]))
    assert r[1]["status"] == "gone" and r[2]["status"] == "gone" and r[3]["status"] == "ok", r
    assert d1(f"SELECT COUNT(*) AS n FROM notes WHERE npid = {ORPHAN_NPID}")[0]["n"] == 0
    assert [n["text"] for n in notes_of(npid)] == ["lands"]


@test
def v2_invalid_ops_are_skipped_without_failing_the_request():
    h, npid = new_pad("v2i")
    r = by_seq(sync([{"type": "note.create", "cid": "bad", "pad": {"hash": h}, "text": "x"},
                     {"type": "note.create", "cid": cid(), "pad": {"hash": h}, "text": None},
                     {"type": "no.such.op"},
                     {"type": "pad.create", "cid": cid(), "name": ""},
                     {"type": "note.create", "cid": cid(), "pad": {"hash": h}, "text": "valid"}]))
    assert [r[i]["status"] for i in range(1, 6)] == ["invalid"] * 4 + ["ok"], r
    assert [n["text"] for n in notes_of(npid)] == ["valid"]


@test
def v2_delete_is_idempotent_and_works_on_notes_created_in_the_same_request():
    h, npid = new_pad("v2d")
    nid = post("/api/quick-add", {"nphash": h, "notetext": "doomed"})["idRemote"]
    c = cid()
    r = by_seq(sync([{"type": "note.delete", "pad": {"hash": h}, "note": {"id": nid}},
                     {"type": "note.delete", "pad": {"hash": h}, "note": {"id": nid}},
                     {"type": "note.create", "cid": c, "pad": {"hash": h}, "text": "brief"},
                     {"type": "note.delete", "pad": {"hash": h}, "note": {"cid": c}}]))
    assert all(x["status"] == "ok" for x in r.values()), r
    assert notes_of(npid) == []


@test
def v2_reorder_sets_org_and_new_notes_go_on_top():
    h, npid = new_pad("v2o")
    ids = [post("/api/quick-add", {"nphash": h, "notetext": t})["idRemote"] for t in ("a", "b", "c")]  # orgs 1..3
    # Reverse the order, then add a note: it must land above everything.
    ops = [{"type": "note.update", "pad": {"hash": h}, "note": {"id": i}, "cid": cid(), "fields": {"org": org},
            "snapshot": {"text": "?", "color": 0, "checked": 0}} for i, org in zip(ids, (3, 2, 1))]
    ops.append({"type": "note.create", "cid": cid(), "pad": {"hash": h}, "text": "new"})
    r = by_seq(sync(ops))
    assert r[4]["org"] == 4, r[4]
    assert [n["text"] for n in notes_of(npid)] == ["new", "a", "b", "c"]


@test
def v2_rejects_oversized_requests():
    sync([{"type": "no.such.op"} for _ in range(501)], expect_status=413)


@test
def v2_names_are_unique_even_against_a_racing_insert():
    # Simulate a name taken between the server's lookup and its write: the unique index must stop a duplicate.
    post("/api/find-notepad-by-name", {"npname": f"{PREFIX}_race"})
    try:
        d1(f"INSERT INTO notepads (npname, npdesc, lastedit) VALUES ('{PREFIX}_race', NULL, datetime('now'))")
        raise AssertionError("duplicate name was inserted")
    except SystemExit:
        pass  # wrangler reported the UNIQUE constraint failure


@test
def note_text_cap_is_cheap_and_never_splits_an_emoji():
    # 65,535 is the limit in UTF-16 units; an emoji straddling the cut is dropped whole rather than split.
    h, npid = new_pad("cap")
    text = "a" * 65530 + "👨‍👩‍👧‍👦" * 10
    r = post("/api/quick-add", {"nphash": h, "notetext": text})
    assert r["result"] == "success" and r["ssv"] is True, r
    assert r["text"] == "a" * 65530, f"kept {len(r['text'])} units"
    r2 = sync([{"type": "note.create", "cid": cid(), "pad": {"hash": h}, "text": "👍🏽" * 30000}])
    stored = d1(f"SELECT length(text) AS n FROM notes WHERE npid = {npid} ORDER BY id DESC LIMIT 1")[0]["n"]
    assert r2["results"][0]["status"] == "ok" and stored == 16383 * 2, f"stored {stored} characters"  # SQLite length() counts code points


# ---------------------------------------------------------------------------------------------------- logging (7.0.8)
@test
def is_connected_checks_the_database():
    status, _ = call("GET", "/api/is-connected", xhr=False)
    assert status == 200, f"HTTP {status}"


@test
def client_log_accepts_reports_and_rejects_junk():
    ok = {"kind": "error", "message": "TypeError: test report", "source": "/js/anonynote.js", "line": 12, "column": 3,
          "version": "7.0.8", "screen": "notepad", "standalone": False, "ua": "worker_tests"}
    assert call("POST", "/api/client-log", ok)[0] == 204
    assert call("POST", "/api/client-log", {**ok, "kind": "nonsense"})[0] == 400
    assert call("POST", "/api/client-log", ok, xhr=False)[0] == 404
    status, _ = call("POST", "/api/client-log", {**ok, "message": "x" * 6000})
    assert status == 413, f"oversized report got HTTP {status}"


@test
def structured_events_reach_the_log():
    h, npid = new_pad("log")
    post("/api/quick-add", {"nphash": h, "notetext": "legacy call"})  # a legacy endpoint
    sync([{"type": "no.such.op"}])  # an invalid sync op
    call("POST", "/api/client-log", {"kind": "error", "message": "log probe", "version": "7.0.8"})
    time.sleep(1.5)
    log = open("data/wrangler-dev-tests.log", encoding="utf-8").read()
    for event in ("legacy_endpoint", "client_error", "event: 'sync'"):
        assert event in log, f"{event} not found in the Worker's log output"
    assert "zz_wt_log" not in log, "a notepad name leaked into the log"


# ---------------------------------------------------------------------------------------------------- contact (7.1.4)
# None of these may reach Gmail: each is rejected before sending. Local pages use Turnstile's test keys.
CONTACT = {"name": "zz_wt test", "email": "zz_wt@mail.anonynote.org", "message": "worker test", "website": ""}


@test
def contact_without_turnstile_token_is_rejected():
    assert post("/api/send-contact", CONTACT) == {"result": "verify"}
    assert post("/api/send-contact", {**CONTACT, "turnstile": ""}) == {"result": "verify"}
    assert post("/api/send-contact", {**CONTACT, "turnstile": "x" * 3000}) == {"result": "verify"}


@test
def contact_rejects_reserved_domains_but_not_lookalikes():
    for email in ("alex@example.com", "a@mail.example.org", "x@EXAMPLE.NET", "y@foo.test", "q@thing.invalid"):
        assert post("/api/send-contact", {**CONTACT, "email": email}) == {"result": "invalid_email"}, email
    # Look-alikes pass the address check and then stop at the missing Turnstile token, still before Gmail.
    for email in ("ok@example-shop.com", "ok@notexample.com", "ok@testing.io"):
        assert post("/api/send-contact", {**CONTACT, "email": email}) == {"result": "verify"}, email


@test
def contact_honeypot_and_missing_fields_still_work():
    assert post("/api/send-contact", {**CONTACT, "website": "http://spam"}) == {"result": "success"}
    assert post("/api/send-contact", {**CONTACT, "message": ""}) == {"result": "invalid"}


@test
def contact_page_has_the_test_site_key_locally():
    with urllib.request.urlopen(WORKER + "/contact", timeout=30) as r:
        html = r.read().decode("utf-8")
    assert 'data-sitekey="1x00000000000000000000AA"' in html, "local page should use the Turnstile test site key"
    assert "challenges.cloudflare.com/turnstile/v0/api.js" in html


@test
def contact_rejections_are_logged_without_details():
    post("/api/send-contact", {**CONTACT, "email": "alex@example.com"})
    time.sleep(1.5)
    log = open("data/wrangler-dev-tests.log", encoding="utf-8").read()
    assert "contact_rejected" in log and "reserved_email" in log, "rejection not logged"
    assert "zz_wt test" not in log and "alex@example.com" not in log, "contact details leaked into the log"


# ---------------------------------------------------------------------------------------------------- the domain's move (7.2.0)
# Needs its own server, playing the old domain. The browser side (public/js/move.js) is tested by hand in Chrome.
def fetch_text(url):
    with urllib.request.urlopen(url, timeout=30) as r:
        return r.headers, r.read().decode("utf-8")


@test
def local_and_primary_hosts_never_move():
    headers, _ = fetch_text(WORKER + "/api/is-connected")
    assert headers["X-Anonynote-Primary"] is None
    _, about = fetch_text(WORKER + "/about")
    assert "location.replace(" not in about
    assert f'<link rel="canonical" href="{WORKER}/about">' in about


@test
def old_domain_points_to_the_new_one_only_while_the_move_is_on():
    old, new = "http://localhost:8789", "https://new.example"
    for move in ("1", "0"):
        with open("data/wrangler-dev-move.log", "w") as log:
            dev = subprocess.Popen(["npx", "wrangler", "dev", "--port", "8789", "--inspector-port", "9789", "--local-upstream", "localhost:8789",
                                    "--var", f"PRIMARY_ORIGIN:{new}", "--var", f"LEGACY_ORIGIN:{old}", "--var", f"MOVE:{move}"],
                                   stdout=log, stderr=subprocess.STDOUT)
            try:
                for _ in range(60):
                    try:
                        headers, _ = fetch_text(old + "/api/is-connected")
                        break
                    except Exception:
                        time.sleep(1)
                else:
                    raise AssertionError("the old-domain server didn't start")
                assert headers["X-Anonynote-Primary"] == (new if move == "1" else None), f"MOVE={move}"
                _, about = fetch_text(old + "/about")
                assert ("location.replace(" in about) == (move == "1"), f"MOVE={move}"
                home_headers, home = fetch_text(old + "/")  # cached by service workers: must not depend on the switch
                assert "location.replace(" not in home
                for page, path in ((about, "/about"), (home, "/")):
                    assert f'<link rel="canonical" href="{new}{path}">' in page
                assert home.index("_moveData") < home.index("<title>"), "the address must be cleaned before other scripts run"
                _, sw = fetch_text(old + "/sw.php")  # installed apps update from the old domain: never redirected
                assert "workbox" in sw
                _, sitemap = fetch_text(old + "/sitemap.php")
                assert old not in sitemap and new in sitemap
            finally:
                dev.terminate()
                dev.wait()


# ---------------------------------------------------------------------------------------------------- runner
def cleanup():
    pads = f"SELECT id FROM notepads WHERE npname LIKE '{PREFIX}%'"
    d1(f"DELETE FROM notes WHERE npid IN ({pads}) OR npid = {ORPHAN_NPID}")
    d1(f"DELETE FROM notepads WHERE npname LIKE '{PREFIX}%'")


def main():
    only = sys.argv[1] if len(sys.argv) > 1 else ""
    assert d1(f"SELECT COUNT(*) AS n FROM notepads WHERE npname LIKE '{PREFIX}%'")[0]["n"] == 0, "leftover zz_wt notepads"
    os.makedirs("data", exist_ok=True)
    log = open("data/wrangler-dev-tests.log", "w")
    # --local-upstream: the routes in wrangler.jsonc would otherwise make local requests look like anonynote.org
    dev = subprocess.Popen(["npx", "wrangler", "dev", "--port", "8787", "--local-upstream", "localhost:8787"], stdout=log, stderr=subprocess.STDOUT)
    fails = 0
    try:
        for _ in range(60):
            try:
                urllib.request.urlopen(WORKER + "/api/is-connected", timeout=2)
                break
            except Exception:
                time.sleep(1)
        for fn in TESTS:
            if only not in fn.__name__:
                continue
            try:
                fn()
                print(f"PASS {fn.__name__}")
            except AssertionError as e:
                fails += 1
                print(f"FAIL {fn.__name__}\n    {e}")
            except Exception as e:  # a crash in one test shouldn't stop the others
                fails += 1
                print(f"FAIL {fn.__name__}\n    {type(e).__name__}: {e}")
    finally:
        dev.terminate()
        dev.wait()
        cleanup()
    print(f"\n{fails} failed." if fails else "\nAll passed.")
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
