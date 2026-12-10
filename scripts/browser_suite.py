#!/usr/bin/env python3
"""Run Agent Office's headless browser self-checks.

The app is a static, zero-build frontend. Each dev-*.html page runs a
deterministic scenario and writes PASS/FAIL into its document title and/or
<pre id="out">. This runner serves the repo, launches Chromium, and asserts those
results in parallel, so the browser suite can run locally or in CI without
Playwright or Node.

Usage:
    python3 scripts/browser_suite.py --chrome /path/to/chromium
    python3 scripts/browser_suite.py --pages dev-check.html,dev-paths.html
"""
from __future__ import annotations

import argparse
import concurrent.futures
import html
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_PAGES = sorted(path.name for path in ROOT.glob("dev-*.html")) + ["starring.html"]
SMOKE_PAGES = [
    "dev-check.html", "dev-consistency.html", "dev-paths.html",
    # The star ring runs its own canvas/model self-test with ?e2e=1.
    "starring.html",
    "dev-actions.html", "dev-path-debug.html", "dev-brand.html",
    "dev-pixi.html", "dev-pixi-m2.html", "dev-pixi-m3.html",
    "dev-blocked-check.html", "dev-code.html",
]
# These pages read or mutate the shared local bridge (agents, missions, chats,
# company state, memory). Running them in parallel makes counts flaky because
# one page can delete an agent another page is asserting on. Run this set
# sequentially; engine-only pages stay parallel.
BRIDGE_PAGES = {
    "dev-ai-setup.html", "dev-audit.html", "dev-chat.html", "dev-company.html",
    "dev-delegation.html", "dev-external.html", "dev-features.html",
    "dev-merge-e2e.html", "dev-memory.html", "dev-missions.html", "dev-team.html", "dev-usage.html",
}
PASS_TITLES = {"PASS", "CLEAN", "DEBUG"}


def chrome_binary(explicit=""):
    candidates = [
        explicit,
        os.environ.get("CHROME_BIN", ""),
        "/Applications/AgentOffice.app/Contents/MacOS/chromium-bin",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        shutil.which("google-chrome") or "",
        shutil.which("chromium") or "",
        shutil.which("chromium-browser") or "",
    ]
    for candidate in candidates:
        if candidate and Path(candidate).exists():
            return candidate
    raise SystemExit("Chromium/Chrome not found; pass --chrome or set CHROME_BIN")


class StaticHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, fmt, *args):
        pass


def start_server():
    server = ThreadingHTTPServer(("127.0.0.1", 0), StaticHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, server.server_address[1]


def result_from_page(source):
    title_match = re.search(r"<title>(.*?)</title>", source, re.S | re.I)
    title = html.unescape(title_match.group(1)).strip() if title_match else ""
    pre_match = re.search(r'<pre id="out">(.*?)</pre>', source, re.S | re.I)
    pre = html.unescape(pre_match.group(1)) if pre_match else ""
    if title == "FAIL" or title.startswith("ERROR") or re.search(r"^FAIL\s", pre, re.M):
        return False, title or "FAIL", pre
    # dev-trace is an informational capture, not a pass/fail assertion. Accept
    # only its explicit TRACE <tick> DONE|NOTDONE titles; a broad `.*DONE$`
    # would also accept unrelated titles such as "NOTDONE".
    if title in PASS_TITLES or re.match(r"^TRACE \d+ (?:DONE|NOTDONE)$", title):
        return True, title, pre
    if "ALL CHECKS PASS" in pre:
        return True, title or "PASS", pre
    return False, title or "NO RESULT", pre


# Pages that build a Pixi renderer need a WebGL context — SwiftShader provides
# software GL so the suite exercises the real render path in headless CI.
SWIFTSHADER = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"]
PIXI_GL_PAGES = {"dev-pixi-m2.html", "dev-pixi-m3.html"}


def expand_pages(pages):
    """Map raw page names to (label, page, query, gpu_flags) logical pages.

    dev-pixi.html expands to three runs covering the three M4 fallback/switch
    paths: the real pixi path, the forced-dom path, and the WebGL-unavailable
    fallback path (?webgl=fail). The latter two need no GPU, so they run even
    on a machine without SwiftShader — the fallback path is tested, never
    skipped (M4 gate #7).
    """
    expanded = []
    for page in pages:
        if page == "dev-pixi.html":
            expanded.append(("dev-pixi.html[pixi]", "dev-pixi.html", "renderer=pixi",
                             list(SWIFTSHADER)))
            expanded.append(("dev-pixi.html[dom]", "dev-pixi.html", "renderer=dom",
                             ["--disable-gpu"]))
            expanded.append(("dev-pixi.html[webgl-fail]", "dev-pixi.html",
                             "renderer=pixi&webgl=fail", ["--disable-gpu"]))
        elif page in PIXI_GL_PAGES:
            expanded.append((page, page, "", list(SWIFTSHADER)))
        else:
            expanded.append((page, page, "", ["--disable-gpu"]))
    return expanded


def run_page(chrome, port, label, page, query, gpu_flags, budget, timeout, base_url=""):
    profile = tempfile.mkdtemp(prefix="ao-e2e-")
    if base_url:
        url = base_url.rstrip("/") + "/" + quote(page) + "?e2e=1"
    else:
        url = "http://127.0.0.1:%s/%s?e2e=1" % (port, quote(page))
    if query:
        url += "&" + query
    command = [
        chrome, "--headless=new", "--no-sandbox",
        "--hide-scrollbars", "--user-data-dir=" + profile,
        "--virtual-time-budget=" + str(budget), "--dump-dom", url,
    ] + gpu_flags
    started = time.time()
    try:
        result = subprocess.run(command, capture_output=True, text=True, timeout=timeout)
        ok, title, pre = result_from_page(result.stdout or "")
        failures = [line for line in pre.splitlines() if line.startswith("FAIL")]
        return {
            "page": label, "ok": ok, "title": title,
            "durationMs": int((time.time() - started) * 1000),
            "failures": failures[-8:],
            "stderr": (result.stderr or "")[-400:] if not ok else "",
        }
    except subprocess.TimeoutExpired:
        return {"page": label, "ok": False, "title": "TIMEOUT",
                "durationMs": int((time.time() - started) * 1000),
                "failures": [], "stderr": ""}
    finally:
        shutil.rmtree(profile, ignore_errors=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--chrome", default="")
    parser.add_argument("--pages", default="", help="comma-separated dev pages")
    parser.add_argument("--smoke", action="store_true", help="run the CI smoke subset")
    parser.add_argument("--jobs", type=int, default=4)
    parser.add_argument("--budget", type=int, default=110000)
    parser.add_argument("--timeout", type=int, default=240)
    parser.add_argument("--base-url", default="",
                        help="use an already-running app origin (e.g. http://127.0.0.1:5174) instead of starting a temporary static server")
    args = parser.parse_args()
    chrome = chrome_binary(args.chrome)
    if args.smoke:
        pages = SMOKE_PAGES
    elif args.pages:
        pages = [part.strip() for part in args.pages.split(",") if part.strip()]
    else:
        pages = DEFAULT_PAGES
    missing = [page for page in pages if not (ROOT / page).exists()]
    if missing:
        raise SystemExit("missing pages: " + ", ".join(missing))
    specs = expand_pages(pages)
    server = None
    port = 0
    if not args.base_url:
        server, port = start_server()
    started = time.time()
    print("browser suite: %s logical pages, %s workers, chromium=%s" %
          (len(specs), args.jobs, chrome), flush=True)
    results = []
    bridge_specs = [spec for spec in specs if spec[1] in BRIDGE_PAGES]
    safe_specs = [spec for spec in specs if spec[1] not in BRIDGE_PAGES]
    # SwiftShader pages share one software GL context; running them in the
    # parallel pool makes the pixi page randomly time out when it loses the
    # CPU/GL race. Keep CPU-only pages parallel, run GPU pages strictly one at
    # a time. This is determinism, not a retry.
    gpu_specs = [spec for spec in safe_specs
                 if "--use-angle=swiftshader" in (spec[3] or [])]
    cpu_specs = [spec for spec in safe_specs if spec not in gpu_specs]
    try:
        if cpu_specs:
            with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.jobs)) as pool:
                futures = [pool.submit(run_page, chrome, port, spec[0], spec[1],
                                       spec[2], spec[3], args.budget, args.timeout,
                                       args.base_url)
                           for spec in cpu_specs]
                for future in concurrent.futures.as_completed(futures):
                    row = future.result()
                    results.append(row)
                    print(("PASS  " if row["ok"] else "FAIL  ") + row["page"] +
                          "  " + row["title"] + "  " + str(row["durationMs"]) + "ms", flush=True)
        if gpu_specs:
            print("gpu: serial (%d page%s)" % (len(gpu_specs), "" if len(gpu_specs) == 1 else "s"),
                  flush=True)
        for spec in gpu_specs:
            row = run_page(chrome, port, spec[0], spec[1], spec[2], spec[3],
                           args.budget, args.timeout, args.base_url)
            results.append(row)
            print(("PASS  " if row["ok"] else "FAIL  ") + row["page"] +
                  "  " + row["title"] + "  " + str(row["durationMs"]) + "ms", flush=True)
        for spec in bridge_specs:
            row = run_page(chrome, port, spec[0], spec[1], spec[2], spec[3],
                           args.budget, args.timeout, args.base_url)
            results.append(row)
            print(("PASS  " if row["ok"] else "FAIL  ") + row["page"] +
                  "  " + row["title"] + "  " + str(row["durationMs"]) + "ms", flush=True)
    finally:
        if server:
            server.shutdown()
            server.server_close()
    failed = [row for row in results if not row["ok"]]
    print("\n%d/%d browser pages passed in %.1fs" %
          (len(results) - len(failed), len(results), time.time() - started), flush=True)
    for row in failed:
        print("\nFAILED: " + row["page"] + " (" + row["title"] + ")")
        for line in row["failures"]:
            print("  " + line)
        if row["stderr"]:
            print("  stderr: " + row["stderr"].replace("\n", " ")[-300:])
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
