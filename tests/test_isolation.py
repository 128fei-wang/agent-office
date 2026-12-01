#!/usr/bin/env python3
"""The test suite must never bind bridge globals to the real state directory."""
import os
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

try:  # package import (`-m unittest tests.test_x`)
    from . import _bootstrap  # noqa: F401
except ImportError:  # top-level module import (`discover -s tests`, direct run)
    import _bootstrap  # noqa: F401

import bridge  # noqa: E402


class SuiteIsolationTest(unittest.TestCase):
    def test_bridge_state_is_temporary(self):
        real_state = (Path.home() / ".agent-office").resolve()
        state = Path(bridge.STATE_DIR).resolve()
        self.assertTrue(os.environ.get("BRIDGE_STATE_DIR"))
        self.assertNotEqual(state, real_state)
        self.assertEqual(Path(bridge.PROVIDERS_FILE).resolve().parent, state)
        self.assertNotEqual(
            Path(bridge.MISSION_STORE.path).resolve(),
            real_state / "missions.json")


if __name__ == "__main__":
    unittest.main()
