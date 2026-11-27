#!/usr/bin/env python3
"""Compare pages, redirects, static files and headers between the PHP site (MAMP) and the Worker (wrangler dev).

Usage (from the Worker project root, with MAMP running and the local D1 loaded):
    python3 tools/page_diff.py

Bodies are compared after normalising the app version and the host (localhost:8888 vs :8787). Prints paths and the
first differing line number only.
"""
import http.client, json, re, subprocess, sys, time, urllib.request

PHP = ("localhost", 8888)
WORKER = ("localhost", 8787)
PHP_VERSION = open("/Users/jason/Documents/GitHub/anonynote/includes/version.php").read().split('"')[3]
WORKER_VERSION = re.search(r'APP_VERSION = "([^"]+)"', open("src/version.js").read()).group(1)
# What production (anonynote.org) sends on every response. MAMP's Apache omits these on PHP output, so the Worker is
# checked against these values rather than against MAMP.
SECURITY = {
    "strict-transport-security": "max-age=31536000",
    "x-content-type-options": "nosniff",
    "x-frame-options": "SAMEORIGIN",
    "referrer-policy": "strict-origin-when-cross-origin",
    "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=()",
}
# Cases where MAMP differs from production; the Worker is checked against production's behaviour instead.
PRODUCTION = {"/favicon.ico": (301, "/favicons/favicon.ico")}

CASES = [
    # (path, extra request headers, what to compare)
    ("/", {}, "body"),
    ("/?lang=ja-JP", {}, "body"),
    ("/", {"Cookie": "lang=el-GR"}, "body"),
    ("/?lang=xx-XX", {}, "body"),
    ("/np/34R8p7", {}, "body"),
    ("/local/5", {}, "body"),
    ("/about", {}, "body"),
    ("/about?lang=zh-CN", {}, "body"),
    ("/about", {"Cookie": "lang=el-GR"}, "body"),  # only the app page honours the cookie
    ("/credits", {}, "body"),
    ("/contact", {}, "body"),
    ("/about.php", {}, "body"),
    ("/no-such-page", {}, "body"),
    ("/404", {}, "body"),
    ("/np/bad-hash!", {}, "body"),
    ("/json/34R8p7", {}, "json"),
    ("/json/test", {}, "body"),
    ("/json.php?np=34R8p7", {}, "json"),
    ("/sitemap", {}, "body"),
    ("/sitemap.php", {}, "body"),
    ("/sw.php", {}, "body"),
    ("/about/", {}, "redirect"),
    ("/index.php", {}, "redirect"),
    ("/index.php?lang=ja-JP", {}, "redirect"),
    ("/favicon.ico", {}, "redirect"),
    ("/img/favicon.ico", {}, "redirect"),
    ("/css/main.css", {}, "static"),
    ("/js/anonynote.js", {}, "served"),  # changed for Sync v2: served, not byte-identical
    ("/locales/en-US.json", {}, "served"),  # sync strings changed for Sync v2
    ("/site.webmanifest", {}, "static"),
    ("/favicons/favicon.ico", {}, "static"),
    ("/img/headshot.jpg", {}, "static"),
    ("/api/build-notepad?nphash=34R8p7", {}, "body"),  # no XHR header: the 404 page
]


def fetch(hostport, path, headers):
    c = http.client.HTTPConnection(*hostport, timeout=30)
    c.request("GET", path, headers=headers)
    r = c.getresponse()
    body = r.read()
    return r.status, {k.lower(): v for k, v in r.getheaders()}, body


# Deliberate additions in the Worker's pages (removed before comparing).
WORKER_ADDITIONS = ['\t\t<script src="/js/sync.js?v=VERSION"></script>\n']  # Sync v2 (7.0.0)


def normalise(text, port, version):
    text = text.replace(f"localhost:{port}", "HOST").replace(version, "VERSION")
    for extra in WORKER_ADDITIONS:
        text = text.replace(extra, "")
    return text


def main():
    for _ in range(60):
        try:
            urllib.request.urlopen(f"http://{WORKER[0]}:{WORKER[1]}/api/is-connected", timeout=2)
            break
        except Exception:
            time.sleep(1)
    fails = 0
    for path, hdrs, mode in CASES:
        ps, ph, pb = fetch(PHP, path, hdrs)
        ws, wh, wb = fetch(WORKER, path, hdrs)
        problems = []
        if path in PRODUCTION:
            ps, ph = PRODUCTION[path][0], {"location": PRODUCTION[path][1]}
        if ps != ws:
            problems.append(f"status PHP {ps} vs Worker {ws}")
        pct = (ph.get("content-type") or "").lower().replace(" ", "")
        wct = (wh.get("content-type") or "").lower().replace(" ", "")
        if mode not in ("redirect", "static", "served") and pct.split(";")[0] != wct.split(";")[0]:
            problems.append(f"content-type PHP {pct!r} vs Worker {wct!r}")
        for h, v in SECURITY.items():
            if wh.get(h) != v:
                problems.append(f"header {h}: Worker sent {wh.get(h)!r}")
        if mode == "redirect":
            pl = normalise(ph.get("location", ""), PHP[1], PHP_VERSION)
            wl = normalise(wh.get("location", ""), WORKER[1], WORKER_VERSION)
            pl, wl = re.sub(r"^https?://HOST", "", pl), re.sub(r"^https?://HOST", "", wl)
            if pl != wl:
                problems.append(f"Location PHP {pl!r} vs Worker {wl!r}")
        elif mode == "served":
            if not wb:
                problems.append("empty body")
        elif mode == "static":
            if pb != wb:
                problems.append(f"bytes differ ({len(pb)} vs {len(wb)})")
        elif mode == "json":
            # PHP's JSON_NUMERIC_CHECK turned all-digit note text into numbers; the Worker keeps text as text.
            pj, wj = json.loads(pb), json.loads(wb)
            for n in pj:
                if not isinstance(n["text"], str):
                    n["text"] = None
            for n in wj:
                if isinstance(n["text"], str) and re.fullmatch(r"-?\d+(\.\d+)?([eE][+-]?\d+)?", n["text"].strip()):
                    n["text"] = None
            if pj != wj:
                problems.append(f"JSON differs ({len(pj)} vs {len(wj)} notes)")
        else:
            pt = normalise(pb.decode("utf-8"), PHP[1], PHP_VERSION).strip()
            wt = normalise(wb.decode("utf-8"), WORKER[1], WORKER_VERSION).strip()
            if pt != wt:
                pl, wl = pt.split("\n"), wt.split("\n")
                i = next((i for i, (a, b) in enumerate(zip(pl, wl)) if a != b), min(len(pl), len(wl)))
                problems.append(f"body differs at line {i + 1} (PHP {len(pl)} lines, Worker {len(wl)})")
        fails += bool(problems)
        label = path + (f"  [{', '.join(f'{k}: {v}' for k, v in hdrs.items())}]" if hdrs else "")
        print(f"{'PASS' if not problems else 'FAIL'} {label}" + "".join(f"\n    {p}" for p in problems))
    print(f"\n{len(CASES)} cases, {fails} differ.")
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
