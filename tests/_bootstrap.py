"""Give the whole test run one throw-away bridge state directory.

``bridge`` resolves ``STATE_DIR`` / ``PROVIDERS_FILE`` / ``MISSION_STORE`` at
import time, so the isolation environment must exist before the first test
module imports it. Every test module that imports ``bridge`` imports this
module first (works for ``discover -s tests``, ``-m unittest tests.test_x`` and
direct ``python3 tests/test_x.py``).
"""
import atexit
import os
import shutil
import tempfile
from pathlib import Path

_STATE = tempfile.mkdtemp(prefix="agent-office-tests-")
os.environ["BRIDGE_STATE_DIR"] = _STATE
os.environ["BRIDGE_STATE"] = str(Path(_STATE) / "bridge-state.json")
os.environ["BRIDGE_PROVIDERS"] = str(Path(_STATE) / "providers.json")


def _cleanup():
    shutil.rmtree(_STATE, ignore_errors=True)


atexit.register(_cleanup)
