"""M4 renderer fallback + feature switch (ANIMATION-PIXI-PLAN.md §4).

fallback.js is pure browser JS with no build step and no Node in this repo, so
the unit tests split into two layers:

* FallbackSourceTest — structural invariants on the module source (always run,
  guards against a branch being dropped or the persistence key drifting).
* FallbackBrowserTest — the real execution: drive the dev-pixi.html self-check
  through scripts/browser_suite.py (its 20+ assertions exercise the full decision
  matrix, localStorage persistence, live boot and the no-remote-request guard).
  Skipped when no Chromium is available.
"""
import os
import shutil
import subprocess
import sys
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
FALLBACK = REPO_ROOT / "src" / "pixi" / "fallback.js"
SUITE = REPO_ROOT / "scripts" / "browser_suite.py"


def _chrome():
    candidates = [
        os.environ.get("CHROME_BIN", ""),
        "/Applications/AgentOffice.app/Contents/MacOS/chromium-bin",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        shutil.which("google-chrome") or "",
        shutil.which("chromium") or "",
        shutil.which("chromium-browser") or "",
    ]
    for candidate in candidates:
        if candidate and Path(candidate).exists():
            return candidate
    return ""


class FallbackSourceTest(unittest.TestCase):
    def test_module_exists_and_exports_api(self):
        self.assertTrue(FALLBACK.is_file(), "src/pixi/fallback.js missing")
        src = FALLBACK.read_text(encoding="utf-8")
        for token in ("AO.PixiFallback", "resolve", "apply", "detect",
                      "canWebGL", "reducedMotion", "persist", "readStored",
                      "clearStored", "select", "VALID"):
            self.assertIn(token, src)
        # persistence key must stay namespaced + versioned (plan §4.2)
        self.assertIn('"agent-office.renderer.v1"', src)

    def test_decision_branches_present(self):
        src = FALLBACK.read_text(encoding="utf-8")
        for branch in ('choose(param, "param")', 'reason = "no-webgl"',
                       'reason = "reduced-motion"', 'reason = "default"',
                       'choose(stored, "stored")', 'reason = "invalid-param"',
                       'get("fx") !== "off"'):
            self.assertIn(branch, src)

    def test_reduced_motion_forces_dom(self):
        # plan §4.1: reduced-motion 全部回 DOM — the source must gate pixi on it.
        src = FALLBACK.read_text(encoding="utf-8")
        self.assertIn("reducedMotion", src)
        self.assertIn("reduced-motion", src)

    def test_apply_does_not_persist(self):
        # M4 gate 5: URL params are session-only. `apply` must never call the
        # storage write path — only `select` persists a validated choice. This
        # guards the exact regression the owner flagged: an explicit
        # ?renderer=... must not corrupt the stored choice.
        src = FALLBACK.read_text(encoding="utf-8")
        apply_body = src.split("function apply")[1].split("\n  // Persist")[0]
        self.assertNotIn("persist(", apply_body)
        self.assertNotIn("localStorage.setItem", apply_body)


@unittest.skipUnless(_chrome(), "chromium not found — set CHROME_BIN")
class FallbackBrowserTest(unittest.TestCase):
    def test_dev_pixi_page_passes(self):
        result = subprocess.run(
            [sys.executable, "-I", str(SUITE), "--pages", "dev-pixi.html",
             "--chrome", _chrome(), "--jobs", "1",
             # SwiftShader on shared CI runners can take well over the default
             # 240s. Keep the page timeout below the subprocess timeout so the
             # assertion reports the page result instead of a Python timeout.
             "--timeout", "480"],
            cwd=str(REPO_ROOT), capture_output=True, text=True, timeout=540,
        )
        self.assertEqual(
            result.returncode, 0,
            "browser_suite failed:\n" + (result.stdout or "") + (result.stderr or ""),
        )


if __name__ == "__main__":
    unittest.main()
