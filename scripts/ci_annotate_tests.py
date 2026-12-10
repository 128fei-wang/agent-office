#!/usr/bin/env python3
"""Print GitHub Actions annotations for unittest failures.

Usage: python3 scripts/ci_annotate_tests.py /tmp/tests.log
"""
from __future__ import annotations

import pathlib
import sys


def escape(value: str) -> str:
    return value.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")


def main() -> int:
    path = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/tests.log")
    if not path.is_file():
        return 0
    text = path.read_text("utf-8", errors="replace")
    failures = [line for line in text.splitlines()
                if line.startswith(("FAIL: ", "ERROR: "))]
    for line in failures[:20]:
        print("::error title=%s::%s" % (escape(line)[:120], escape(line)))
    trace = []
    capture = False
    for line in text.splitlines():
        if line.startswith(("FAIL: ", "ERROR: ")):
            capture = True
            trace.append(line)
            continue
        if capture and line.startswith(("=" * 20, "----")):
            capture = False
            continue
        if capture and len(trace) < 40:
            trace.append(line)
    if trace:
        print("::error title=test-tracebacks::%s" % escape("\n".join(trace))[:6000])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
