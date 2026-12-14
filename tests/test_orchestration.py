#!/usr/bin/env python3
"""Unit tests for the local orchestration store."""
import shutil
import tempfile
import threading
import unittest
from pathlib import Path

import orchestration


class OrchestrationStoreTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ao-orch-test-"))
        self.store = orchestration.OrchestrationStore(self.tmp / "orchestration.json")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def make_run(self):
        return self.store.create_run({
            "objective": "Ship a page", "workspaceId": "ws-1",
            "agentCmd": "printf worker", "agentName": "tester",
            "concurrency": 2,
        })

    def test_run_and_task_lifecycle(self):
        run = self.make_run()
        first = self.store.add_task(run["id"], {"title": "A", "spec": "a"})
        second = self.store.add_task(run["id"], {
            "title": "B", "spec": "b", "deps": [first["id"]],
        })
        ready = [task["id"] for task in self.store.ready_tasks(run["id"])]
        self.assertEqual(ready, [first["id"]])
        dispatch = self.store.create_dispatch(first["id"])
        self.assertEqual(dispatch["status"], "queued")
        self.assertEqual(self.store.ready_tasks(run["id"]), [])
        self.store.settle_dispatch(dispatch["id"], "completed", {
            "id": "cr-1", "runnerRunId": "run-1", "worktree": "/tmp/w",
            "branch": "ao/cr-1", "diff": "diff --git a/x b/x\n+ok\n",
            "claim": {"summary": "done"},
        })
        task = self.store._task(first["id"])
        self.assertEqual(task["status"], "review")
        self.assertEqual(self.store.ready_tasks(run["id"]), [])
        accepted = self.store.accept_task(first["id"])
        self.assertEqual(accepted["status"], "done")
        self.assertEqual([t["id"] for t in self.store.ready_tasks(run["id"])],
                         [second["id"]])
        self.assertFalse(self.store.all_tasks_done(run["id"]))

    def test_dispatch_completion_authority_is_idempotent(self):
        run = self.make_run()
        task = self.store.add_task(run["id"], {"title": "A"})
        dispatch = self.store.create_dispatch(task["id"])
        self.store.settle_dispatch(dispatch["id"], "completed", {
            "id": "cr-1", "diff": "x", "claim": {},
        })
        again = self.store.settle_dispatch(dispatch["id"], "failed", {})
        self.assertEqual(again["status"], "completed")
        self.assertEqual(self.store._task(task["id"])["status"], "review")

    def test_dependencies_must_exist(self):
        run = self.make_run()
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.add_task(run["id"], {"title": "A", "deps": ["otask-missing"]})
        self.assertEqual(raised.exception.code, "bad_dependency")

    def test_tool_policy_and_ledger(self):
        run = self.store.create_run({
            "objective": "tools", "workspaceId": "ws-1",
            "agentCmd": "printf x", "allowedTools": ["edit", "test"],
        })
        task = self.store.add_task(run["id"], {"title": "A"})
        dispatch = self.store.create_dispatch(task["id"])
        entry = self.store.record_tool(dispatch["id"], "edit", {"path": "a"},
                                       "ok", True)
        self.assertTrue(entry["allowed"])
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.record_tool(dispatch["id"], "network", {}, "blocked", False)
        self.assertEqual(raised.exception.code, "tool_not_allowed")
        rows = self.store._dispatch(dispatch["id"])["toolCalls"]
        self.assertEqual(len(rows), 2)
        self.assertFalse(rows[-1]["allowed"])
        public = self.store.public_dispatch(self.store._dispatch(dispatch["id"]))
        self.assertEqual(public["toolCount"], 2)
        self.assertNotIn("token", public)

    def test_nested_worker_depth_and_descendants(self):
        run = self.make_run()
        task = self.store.add_task(run["id"], {"title": "Parent"})
        parent = self.store.create_dispatch(task["id"])
        child_task, child = self.store.spawn_child(parent["id"], {
            "title": "Child", "spec": "child work",
        })
        self.assertEqual(child["depth"], 1)
        self.assertEqual(child["parentDispatchId"], parent["id"])
        grand_task, grand = self.store.spawn_child(child["id"], {"title": "Grand"})
        self.assertEqual(grand["depth"], 2)
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.spawn_child(grand["id"], {"title": "Too deep"})
        self.assertEqual(raised.exception.code, "depth_limit")
        descendants = [d["id"] for d in self.store.descendants(parent["id"])]
        self.assertIn(child["id"], descendants)
        self.assertIn(grand["id"], descendants)

    def test_worker_report_and_ask(self):
        run = self.make_run()
        task = self.store.add_task(run["id"], {"title": "A"})
        dispatch = self.store.create_dispatch(task["id"])
        reported = self.store.report_worker(dispatch["id"], "succeeded", "done it")
        self.assertEqual(reported["workerOutcome"], "succeeded")
        settled = self.store.settle_dispatch(dispatch["id"], "completed", {
            "id": "cr-1", "diff": "x", "claim": {"summary": "done"},
        })
        self.assertEqual(settled["status"], "completed")
        self.assertEqual(self.store._task(task["id"])["status"], "review")

        asked = self.store.create_dispatch(task["id"], {"race": True})
        gate = self.store.worker_ask(asked["id"], "ship?", ["yes", "no"])
        self.assertTrue(self.store._task(task["id"])["gateOpen"])
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.accept_task(task["id"])
        self.assertEqual(raised.exception.code, "gate_open")
        self.store.resolve_gate(gate["id"], "yes")
        accepted = self.store.accept_task(task["id"])
        self.assertEqual(accepted["status"], "done")

    def test_gate_blocks_ready_and_resolves(self):
        run = self.make_run()
        task = self.store.add_task(run["id"], {"title": "A"})
        gate = self.store.create_gate(task["id"], {
            "question": "Ship?",
            "options": ["yes", "no"],
        })
        self.assertEqual(self.store.ready_tasks(run["id"]), [])
        resolved = self.store.resolve_gate(gate["id"], "yes")
        self.assertEqual(resolved["status"], "resolved")
        self.assertFalse(self.store._task(task["id"])["gateOpen"])
        self.assertEqual([t["id"] for t in self.store.ready_tasks(run["id"])],
                         [task["id"]])

    def test_race_can_have_multiple_dispatches_and_one_winner(self):
        run = self.make_run()
        task = self.store.add_task(run["id"], {"title": "Race"})
        first = self.store.create_dispatch(task["id"], {"race": True, "agentName": "a"})
        second = self.store.create_dispatch(task["id"], {"race": True, "agentName": "b"})
        self.assertEqual(self.store._task(task["id"])["status"], "racing")
        self.store.settle_dispatch(first["id"], "completed", {
            "id": "cr-a", "diff": "a", "claim": {"summary": "a"},
        })
        self.store.settle_dispatch(second["id"], "completed", {
            "id": "cr-b", "diff": "b", "claim": {"summary": "b"},
        })
        accepted = self.store.accept_task(task["id"], second["id"])
        self.assertEqual(accepted["status"], "done")
        self.assertEqual(accepted["winnerDispatchId"], second["id"])
        self.assertEqual(self.store._dispatch(first["id"])["status"], "superseded")

    def test_failed_dispatch_can_retry(self):
        run = self.make_run()
        task = self.store.add_task(run["id"], {"title": "A"})
        first = self.store.create_dispatch(task["id"])
        self.store.settle_dispatch(first["id"], "failed", {})
        self.assertEqual(self.store._task(task["id"])["status"], "failed")
        retry = self.store.retry_dispatch(first["id"])
        self.assertEqual(retry["status"], "queued")
        self.assertNotEqual(retry["id"], first["id"])
        self.assertEqual(self.store._task(task["id"])["status"], "dispatched")

    def test_messages_and_snapshot(self):
        run = self.make_run()
        task = self.store.add_task(run["id"], {"title": "A"})
        self.store.add_message(run["id"], {
            "taskId": task["id"], "type": "note", "subject": "hello", "body": "world",
        })
        snap = self.store.snapshot(run["id"])
        self.assertEqual(snap["run"]["id"], run["id"])
        self.assertTrue(any(m["subject"] == "hello" for m in snap["messages"]))
        self.assertEqual(snap["tasks"][0]["title"], "A")

    def test_concurrent_saves_do_not_corrupt(self):
        errors = []
        barrier = threading.Barrier(8)
        def worker():
            barrier.wait()
            for _ in range(20):
                try:
                    self.store._save()
                except Exception as exc:
                    errors.append(exc)
        threads = [threading.Thread(target=worker) for _ in range(8)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertFalse(errors, errors[:3])
        self.assertIsInstance(
            __import__("json").loads(self.store.path.read_text("utf-8")), dict)


if __name__ == "__main__":
    unittest.main()
