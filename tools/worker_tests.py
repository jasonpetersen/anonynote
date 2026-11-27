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
    dev = subprocess.Popen(["npx", "wrangler", "dev", "--port", "8787"], stdout=log, stderr=subprocess.STDOUT)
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
