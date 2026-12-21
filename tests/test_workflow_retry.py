#!/usr/bin/env python3
"""Workflow retry, approval write-back and run action tests (E2)."""
from __future__ import annotations

import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import workflows  # noqa: E402
from tests.test_workflows import BridgeHarness, wait_run, wait_until  # noqa: E402


class WorkflowRetryStoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-workflow-retry-")
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.workspace = self.root / "workspace"
        self.workspace.mkdir()
        self.flag = self.workspace / "flag.txt"
        self.gate_script = self.workspace / "gate.py"
        self.gate_script.write_text(
            "import sys\n"
            "from pathlib import Path\n"
            "flag = Path(sys.argv[1])\n"
            "if not flag.exists():\n"
            "    sys.stderr.write('not-ready\\n')\n"
            "    sys.exit(2)\n"
            "print('ready:' + sys.argv[2])\n",
            encoding="utf-8",
        )
        self.store = workflows.WorkflowsStore(
            self.state, max_concurrent_runs=4)
        self.addCleanup(
            lambda: self.store.stop_background(timeout=2.0))
        self.store.start_background(interval=0.05)

    def make_definition(self, name="审批后运行"):
        return self.store.create_definition({
            "name": name,
            "workspace": str(self.workspace),
            "steps": [
                {
                    "id": "approve",
                    "type": "ask",
                    "question": "批准 {{payload.change}}？",
                    "options": ["批准", "拒绝"],
                    "requiredReason": True,
                },
                {
                    "id": "run",
                    "type": "code",
                    "argv": [
                        sys.executable,
                        "-B",
                        str(self.gate_script),
                        str(self.flag),
                        "{{steps.approve.answer}}",
                    ],
                },
            ],
        })

    def test_retry_failed_run_links_original_and_reruns_steps(self):
        definition = self.make_definition()
        run1, created = self.store.start_workflow(
            definition["id"], {"payload": {"change": "v1"}})
        self.assertTrue(created)
        wait_run(self.store, run1["id"], {"waiting_ask"})

        with self.assertRaises(workflows.WorkflowError) as ctx:
            self.store.retry_run(run1["id"])
        self.assertEqual(ctx.exception.code, "run_not_terminal")
        self.assertEqual(ctx.exception.status, 409)

        asks = self.store.list_asks(status="pending")
        ask = next(row for row in asks if row["runId"] == run1["id"])
        self.assertEqual(ask["stepId"], "approve")
        self.assertIn("v1", ask["question"])
        resolved, run_after = self.store.resolve_ask(
            run1["id"], "approve",
            {"answer": "批准", "reason": "看起来没问题"})
        self.assertEqual(resolved["status"], "resolved")
        self.assertEqual(resolved["answer"], "批准")
        self.assertEqual(resolved["reason"], "看起来没问题")
        self.assertEqual(run_after["status"], "queued")

        failed = wait_run(self.store, run1["id"], {"failed"})
        detail = self.store.get_run(failed["id"])
        self.assertEqual(detail["stepStates"][0]["status"], "succeeded")
        self.assertEqual(detail["stepStates"][0]["output"], "批准")
        self.assertEqual(detail["stepStates"][1]["status"], "failed")
        self.assertIn("not-ready", detail["stepStates"][1]["error"])

        with self.assertRaises(workflows.WorkflowError) as ctx:
            self.store.retry_run("wr-ffffffffffff")
        self.assertEqual(ctx.exception.code, "not_found")
        self.assertEqual(ctx.exception.status, 404)

        # First retry creates a new run linked to the failed run.
        self.flag.write_text("ready\n", encoding="utf-8")
        retried, created = self.store.retry_run(run1["id"])
        self.assertTrue(created)
        self.assertEqual(retried["status"], "queued")
        self.assertEqual(retried["trigger"]["type"], "retry")
        self.assertEqual(retried["retryOf"], run1["id"])
        self.assertEqual(retried["retriedFromStatus"], "failed")
        self.assertEqual(retried["payload"], {"change": "v1"})
        self.assertNotEqual(retried["id"], run1["id"])

        # The retried run goes through the approval step again, then succeeds
        # with the template variable rendered from the new answer.
        wait_run(self.store, retried["id"], {"waiting_ask"})
        self.store.resolve_ask(
            retried["id"], "approve",
            {"answer": "批准", "reason": "重试确认"})
        succeeded = wait_run(self.store, retried["id"], {"succeeded"})
        full = self.store.get_run(succeeded["id"])
        self.assertEqual(full["stepStates"][0]["output"], "批准")
        self.assertIn("ready:批准", full["stepStates"][1]["output"])
        self.assertEqual(full["retryOf"], run1["id"])

        # A succeeded run is not retryable.
        with self.assertRaises(workflows.WorkflowError) as ctx:
            self.store.retry_run(retried["id"])
        self.assertEqual(ctx.exception.code, "run_not_retryable")
        self.assertEqual(ctx.exception.status, 409)

        # Idempotent retry returns the existing retry run.
        run3, created = self.store.retry_run(
            run1["id"], {"idempotencyKey": "retry-key-1"})
        self.assertTrue(created)
        again, created_again = self.store.retry_run(
            run1["id"], {"idempotencyKey": "retry-key-1"})
        self.assertFalse(created_again)
        self.assertEqual(again["id"], run3["id"])

        # run_action dispatches both cancel and retry.
        cancelled_payload, status = self.store.run_action(
            run3["id"], "cancel", {})
        self.assertEqual(status, 200)
        self.assertEqual(cancelled_payload["run"]["status"], "cancelled")
        ask_back, status = self.store.run_action(
            run1["id"], "retry", {"idempotencyKey": "retry-key-2"})
        self.assertEqual(status, 201)
        self.assertEqual(ask_back["run"]["retryOf"], run1["id"])
        again_payload, status = self.store.run_action(
            run1["id"], "retry", {"idempotencyKey": "retry-key-2"})
        self.assertEqual(status, 200)
        self.assertTrue(again_payload.get("existing"))
        self.assertEqual(again_payload["run"]["id"], ask_back["run"]["id"])


class WorkflowRetryBridgeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.harness = BridgeHarness().start()

    @classmethod
    def tearDownClass(cls):
        cls.harness.close()

    def wait_api_run(self, run_id, statuses, timeout=15.0):
        wanted = set(statuses)

        def ready():
            status, payload = self.harness.api(
                "/workflows/runs/" + run_id, method="GET")
            if status != 200:
                return None
            run = payload.get("run") or {}
            return run if run.get("status") in wanted else None

        return wait_until(
            ready, timeout=timeout,
            message="bridge run %s status %s" % (run_id, sorted(wanted)))

    def test_ask_approval_writeback_retry_and_cancel_routes(self):
        h = self.harness
        status, created = h.api("/workflows", "POST", {
            "name": "审批后打印",
            "workspace": str(h.workspace),
            "steps": [
                {
                    "id": "approve",
                    "type": "ask",
                    "question": "批准 {{payload.change}}？",
                    "options": ["批准", "拒绝"],
                },
                {
                    "id": "run",
                    "type": "code",
                    "argv": [
                        sys.executable,
                        "-B",
                        "-c",
                        "import sys; print('approved:' + sys.argv[1])",
                        "{{steps.approve.answer}}",
                    ],
                },
            ],
        })
        self.assertEqual(status, 201, created)
        workflow_id = created["workflow"]["id"]

        status, started = h.api(
            "/workflows/%s/start" % workflow_id, "POST",
            {"payload": {"change": "v2"}})
        self.assertEqual(status, 201, started)
        run_id = started["run"]["id"]
        waiting = self.wait_api_run(run_id, {"waiting_ask"})
        self.assertEqual(waiting["currentStepId"], "approve")

        status, denied = h.api(
            "/workflows/runs/%s/retry" % run_id, "POST", {})
        self.assertEqual(status, 409, denied)
        self.assertEqual(denied["code"], "run_not_terminal")

        status, asks = h.api("/workflows/asks")
        self.assertEqual(status, 200, asks)
        ask = next(row for row in asks["asks"] if row["runId"] == run_id)
        self.assertEqual(ask["stepId"], "approve")
        self.assertIn("v2", ask["question"])

        status, resolved = h.api(
            "/workflows/runs/%s/ask/approve/resolve" % run_id, "POST",
            {"answer": "批准", "reason": "同意发布"})
        self.assertEqual(status, 200, resolved)
        self.assertEqual(resolved["ask"]["answer"], "批准")

        done = self.wait_api_run(run_id, {"succeeded"})
        states = {state["stepId"]: state for state in done["stepStates"]}
        self.assertEqual(states["approve"]["status"], "succeeded")
        self.assertEqual(states["approve"]["output"], "批准")
        self.assertEqual(states["run"]["status"], "succeeded")
        self.assertIn("approved:批准", states["run"]["output"])

        status, not_retryable = h.api(
            "/workflows/runs/%s/retry" % run_id, "POST", {})
        self.assertEqual(status, 409, not_retryable)
        self.assertEqual(not_retryable["code"], "run_not_retryable")

        # Cancel route still works through the shared run action dispatcher.
        status, cancelled = h.api(
            "/workflows/runs/%s/cancel" % run_id, "POST", {})
        self.assertEqual(status, 200, cancelled)
        self.assertEqual(cancelled["run"]["status"], "succeeded")

    def test_failed_run_retry_route_is_idempotent(self):
        h = self.harness
        status, created = h.api("/workflows", "POST", {
            "name": "必败工作流",
            "workspace": str(h.workspace),
            "steps": [{
                "id": "fail",
                "type": "code",
                "argv": [
                    sys.executable, "-B", "-c",
                    "import sys; sys.stderr.write('boom-fail'); sys.exit(3)",
                ],
            }],
        })
        self.assertEqual(status, 201, created)
        workflow_id = created["workflow"]["id"]
        status, started = h.api(
            "/workflows/%s/start" % workflow_id, "POST",
            {"payload": {"change": "v3"}})
        self.assertEqual(status, 201, started)
        failed_id = started["run"]["id"]
        self.wait_api_run(failed_id, {"failed"})

        status, first = h.api(
            "/workflows/runs/%s/retry" % failed_id, "POST",
            {"idempotencyKey": "bridge-retry-1"})
        self.assertEqual(status, 201, first)
        retried = first["run"]
        self.assertEqual(retried["retryOf"], failed_id)
        self.assertEqual(retried["retriedFromStatus"], "failed")
        self.assertEqual(retried["trigger"]["type"], "retry")
        self.assertEqual(retried["payload"], {"change": "v3"})

        status, second = h.api(
            "/workflows/runs/%s/retry" % failed_id, "POST",
            {"idempotencyKey": "bridge-retry-1"})
        self.assertEqual(status, 200, second)
        self.assertTrue(second.get("existing"))
        self.assertEqual(second["run"]["id"], retried["id"])

        status, listed = h.api("/workflows/runs?workflowId=" + workflow_id)
        self.assertEqual(status, 200, listed)
        self.assertEqual(len(listed["runs"]), 2)

        status, missing = h.api(
            "/workflows/runs/wr-ffffffffffff/retry", "POST", {})
        self.assertEqual(status, 404, missing)
        self.assertEqual(missing["code"], "not_found")


if __name__ == "__main__":
    unittest.main()
