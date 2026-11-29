#!/usr/bin/env python3
"""Measure CPU time per request on the staging Worker against the free plan's 10 ms limit.

Usage (from the Worker project root, with staging's workers.dev address switched on; see wrangler.jsonc):
    STAGING_URL=https://anonynote-staging.<subdomain>.workers.dev python3 tools/staging_cpu.py [rounds]

Streams staging's logs (`wrangler tail`), runs a heavy but realistic workload the way the browser sends it (Sync v2
batches of 50), then reports CPU time per kind of request. Uses a notepad named "CPU test" (created once) and deletes
the notes it adds. Synthetic data only.
"""
import collections, json, os, re, subprocess, sys, time, urllib.request, uuid

S = os.environ.get("STAGING_URL", "").rstrip("/")
if not S:
    sys.exit("Set STAGING_URL to the staging address (https://anonynote-staging.<subdomain>.workers.dev).")
H = {"X-Requested-With": "XMLHttpRequest", "Content-Type": "application/json", "User-Agent": "anonynote-staging-test/1.0"}
BATCH = 25  # must match SYNC_BATCH in public/js/sync.js
LIMIT_MS = 10


def call(method, path, body=None):
    req = urllib.request.Request(S + path, data=json.dumps(body).encode() if body is not None else None, method=method, headers=H)
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read() or b"null")


def sync(ops):
    out = []
    for k in range(0, len(ops), BATCH):
        chunk = ops[k:k + BATCH]
        for i, o in enumerate(chunk):
            o["seq"] = i + 1
        out += call("POST", "/api/sync", {"ops": chunk})["results"]
    return out


def workload(rounds):
    r = sync([{"type": "pad.create", "cid": "cpu-test-notepad-0001", "name": "CPU test"}])[0]
    h = r["hash"]
    for _ in range(rounds):
        created = sync([{"type": "note.create", "cid": str(uuid.uuid4()), "pad": {"hash": h}, "text": f"note {i} lorem ipsum dolor",
                         "color": i % 9, "checked": i % 2} for i in range(450)])
        ids = [x["id"] for x in created]
        sync([{"type": "note.create", "cid": str(uuid.uuid4()), "pad": {"hash": h}, "text": ("Long note 🌞 " * 6000)[:70000]}])
        for _ in range(5):
            call("GET", f"/api/build-notepad?nphash={h}")
        sync([{"type": "note.update", "pad": {"hash": h}, "note": {"id": n}, "cid": str(uuid.uuid4()), "fields": {"org": len(ids) - j},
               "snapshot": {"text": "x", "color": 0, "checked": 0}} for j, n in enumerate(ids)])
        call("POST", "/api/reorder-entry", {"nphash": h, "noteorder": ids})
        for _ in range(5):
            call("POST", "/api/quick-add", {"nphash": h, "notetext": "quick add"})
            call("POST", "/api/find-notepad-by-name", {"npname": "CPU test"})
        for p in ["/", "/about", f"/np/{h}", f"/json/{h}", "/sw.php"]:
            urllib.request.urlopen(urllib.request.Request(S + p, headers={"User-Agent": H["User-Agent"]}), timeout=60).read()
        call("POST", "/api/delete-all-notes", {"nphash": h})  # clean up for the next round


def main():
    rounds = int(sys.argv[1]) if len(sys.argv) > 1 else 3
    os.makedirs("data", exist_ok=True)
    log = open("data/staging-cpu-tail.json", "w")
    tail = subprocess.Popen(["npx", "wrangler", "tail", "--env", "staging", "--format", "json"], stdout=log, stderr=subprocess.DEVNULL)
    try:
        time.sleep(8)  # let the log stream connect
        workload(rounds)
        time.sleep(6)
    finally:
        tail.terminate()
        tail.wait()
    raw = open("data/staging-cpu-tail.json", encoding="utf-8").read()
    dec, i, events = json.JSONDecoder(), 0, []
    while True:
        m = re.compile(r"\S").search(raw, i)
        if not m:
            break
        try:
            obj, i = dec.raw_decode(raw, m.start())
            events.append(obj)
        except json.JSONDecodeError:
            i = m.start() + 1
    by, outcomes = collections.defaultdict(list), collections.Counter()
    for e in events:
        req = (e.get("event") or {}).get("request") or {}
        path = re.sub(r"/(np|json)/[A-Za-z0-9]+", r"/\1/{hash}", re.sub(r"^https://[^/]+", "", req.get("url", "")).split("?")[0])
        outcomes[e.get("outcome")] += 1
        if "cpuTime" in e:
            by[f'{req.get("method", "")} {path}'].append(e["cpuTime"])
    over = sum(1 for v in by.values() for x in v if x > LIMIT_MS)
    total = sum(len(v) for v in by.values())
    print(f"{total} requests, outcomes {dict(outcomes)}, over {LIMIT_MS} ms: {over}")
    print(f'{"request":32} {"n":>4} {"max":>5} {"p90":>5} {"median":>7}')
    for k, v in sorted(by.items(), key=lambda kv: -max(kv[1])):
        v = sorted(v)
        print(f"{k:32} {len(v):>4} {v[-1]:>5} {v[int(len(v) * 0.9)]:>5} {v[len(v) // 2]:>7}")
    sys.exit(1 if over else 0)


if __name__ == "__main__":
    main()
