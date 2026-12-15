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


    def test_coordinator_event_queue_and_request_replay(self):
        run = self.store.create_run({
            "objective": "coord", "workspaceId": "ws-1",
            "coordinatorCmd": "true", "agentCmd": "true",
        })
        first = self.store.enqueue_coordinator_event(run["id"], "worker_done")
        second = self.store.enqueue_coordinator_event(run["id"], "user_message")
        self.assertEqual(len(self.store.pending_coordinator_events(run["id"])), 2)
        popped = self.store.pop_coordinator_event(run["id"])
        self.assertEqual(popped["id"], first["id"])
        self.assertEqual(self.store.pop_coordinator_event(run["id"])["id"], second["id"])
        self.assertIsNone(self.store.pop_coordinator_event(run["id"]))
        self.assertIsNone(self.store.get_coordinator_request(run["id"], "req-1"))
        self.store.remember_coordinator_request(
            run["id"], "req-1", {"action": "task-add", "status": 201,
                                 "payload": {"task": {"id": "otask-x"}}})
        cached = self.store.get_coordinator_request(run["id"], "req-1")
        self.assertEqual(cached["payload"]["task"]["id"], "otask-x")
        public = self.store.public_run(self.store._run(run["id"]))
        self.assertNotIn("coordinatorRequests", public)
        self.assertNotIn("coordinatorToken", public)

    def test_cancel_task_refuses_done_and_active_dispatch(self):
        run = self.make_run()
        task = self.store.add_task(run["id"], {"title": "A"})
        dispatch = self.store.create_dispatch(task["id"])
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.cancel_task(task["id"], "unused")
        self.assertEqual(raised.exception.code, "active_dispatch")
        self.store.settle_dispatch(dispatch["id"], "failed", {"id": "cr-1"})
        cancelled = self.store.cancel_task(task["id"], "not needed")
        self.assertEqual(cancelled["status"], "failed")
        self.assertTrue(cancelled["cancelled"])
        done_task = self.store.add_task(run["id"], {"title": "B"})
        done_dispatch = self.store.create_dispatch(done_task["id"])
        self.store.settle_dispatch(done_dispatch["id"], "completed",
                                   {"id": "cr-2", "diff": "x"})
        self.store.accept_task(done_task["id"])
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.cancel_task(done_task["id"])
        self.assertEqual(raised.exception.code, "task_done")

    def test_start_failure_circuit_breaker_and_worker_failure_not_counted(self):
        run = self.make_run()
        task = self.store.add_task(run["id"], {"title": "flush"})
        dispatch = self.store.create_dispatch(task["id"])
        first = self.store.fail_dispatch(dispatch["id"], "boom 1", stage="worker_start")
        self.assertEqual(first["startFailures"], 1)
        self.assertEqual(first["failedStage"], "worker_start")
        second = self.store.retry_dispatch(dispatch["id"])
        self.assertEqual(second["attempt"], 2)
        self.assertEqual(second["retryOf"], dispatch["id"])
        failed2 = self.store.fail_dispatch(second["id"], "boom 2")
        self.assertEqual(failed2["startFailures"], 2)
        third = self.store.retry_dispatch(second["id"])
        self.assertEqual(third["attempt"], 3)
        broken = self.store.fail_dispatch(third["id"], "boom 3")
        self.assertTrue(broken["circuitBroken"])
        self.assertTrue(self.store._task(task["id"])["circuitBroken"])
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.retry_dispatch(third["id"])
        self.assertEqual(raised.exception.code, "circuit_broken")

        other = self.store.add_task(run["id"], {"title": "worker fail"})
        disp = self.store.create_dispatch(other["id"])
        self.store.report_worker(disp["id"], "failed", "tests failed")
        reported = self.store.settle_dispatch(disp["id"], "failed", {"id": "cr-w"})
        self.assertEqual(reported["status"], "failed")
        self.assertEqual(self.store._dispatch(disp["id"])["startFailures"], 0)
        retried = self.store.retry_dispatch(disp["id"])
        self.assertEqual(retried["startFailures"], 0)
        self.assertEqual(retried["attempt"], 2)

    def test_gate_answer_metadata_and_dispatch_gate(self):
        run = self.make_run()
        task = self.store.add_task(run["id"], {"title": "ask"})
        dispatch = self.store.create_dispatch(task["id"])
        gate = self.store.worker_ask(dispatch["id"], "Which db?", ["sqlite", "pg"])
        self.assertEqual(gate["dispatchId"], dispatch["id"])
        self.assertEqual(gate["status"], "open")
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.resolve_gate(gate["id"], "  ")
        self.assertEqual(raised.exception.code, "answer_required")
        resolved = self.store.resolve_gate(gate["id"], "sqlite", "coordinator")
        self.assertEqual(resolved["resolution"], "sqlite")
        self.assertEqual(resolved["resolvedBy"], "coordinator")
        self.assertEqual(self.store.get_gate(gate["id"])["status"], "resolved")
        self.assertEqual(self.store.list_gates(run["id"])[-1]["id"], gate["id"])


    def test_task_update_result_note_and_followup_task(self):
        run = self.make_run()
        task = self.store.add_task(run["id"], {"title": "Original", "spec": "do a"})
        dispatch = self.store.create_dispatch(task["id"])
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.update_task_status(task["id"], {"status": "ready"})
        self.assertEqual(raised.exception.code, "active_dispatch")
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.update_task_status(task["id"], {"status": "completed"})
        self.assertEqual(raised.exception.code, "use_accept")
        self.store.settle_dispatch(dispatch["id"], "completed",
                                   {"id": "cr-1", "diff": "x"})
        self.store.accept_task(task["id"])
        updated = self.store.update_task_status(
            task["id"], {"result": "verified ok", "note": "keep tests green"})
        self.assertEqual(updated["result"], "verified ok")
        self.assertEqual(updated["note"], "keep tests green")
        follow = self.store.followup_task(task["id"], {
            "title": "Follow-up: Original", "spec": "do a + append",
            "parentDispatchId": dispatch["id"]})
        self.assertEqual(follow["deps"], [task["id"]])
        self.assertEqual(follow["followupOfTaskId"], task["id"])
        self.assertEqual(follow["status"], "pending")
        ready = [t["id"] for t in self.store.ready_tasks(run["id"])]
        self.assertEqual(ready, [follow["id"]])
        blocked = self.store.update_task_status(follow["id"], {"status": "blocked"})
        self.assertEqual(blocked["status"], "blocked")
        note_disp = self.store.add_task(run["id"], {"title": "n"})
        d2 = self.store.create_dispatch(note_disp["id"])
        noted = self.store.append_dispatch_note(d2["id"], "progress")
        self.assertEqual(noted["notes"][-1]["text"], "progress")

    def test_run_permission_mode_defaults_validation_and_update(self):
        default_run = self.make_run()
        self.assertEqual(default_run["permissionMode"], "auto-edits")
        self.assertEqual(
            self.store.public_run(self.store._run(default_run["id"]))["permissionMode"],
            "auto-edits")

        for mode in orchestration.PERMISSION_MODES:
            created = self.store.create_run({
                "objective": "mode " + mode,
                "workspaceId": "ws-1",
                "permissionMode": mode,
            })
            self.assertEqual(created["permissionMode"], mode)
            self.assertEqual(
                self.store.public_run(self.store._run(created["id"]))["permissionMode"],
                mode)

        for invalid in ("", "read-only", "AUTO", None, 1, []):
            with self.assertRaises(orchestration.OrchestrationError) as raised:
                self.store.create_run({
                    "objective": "invalid",
                    "workspaceId": "ws-1",
                    "permissionMode": invalid,
                })
            self.assertEqual(raised.exception.code, "bad_permission_mode")
            self.assertEqual(raised.exception.status, 400)

        updated = self.store.update_run(
            default_run["id"], {"permissionMode": "full"})
        self.assertEqual(updated["permissionMode"], "full")
        for invalid in ("", None, "read-only", True):
            with self.assertRaises(orchestration.OrchestrationError) as raised:
                self.store.update_run(
                    default_run["id"], {"permissionMode": invalid})
            self.assertEqual(raised.exception.code, "bad_permission_mode")
            self.assertEqual(raised.exception.status, 400)
        self.assertEqual(
            self.store.public_run(self.store._run(default_run["id"]))["permissionMode"],
            "full")
        reloaded = orchestration.OrchestrationStore(self.store.path)
        self.assertEqual(
            reloaded.public_run(reloaded._run(default_run["id"]))["permissionMode"],
            "full")

    def test_dispatch_permission_mode_inherits_and_respects_run_limit(self):
        run = self.store.create_run({
            "objective": "dispatch permissions",
            "workspaceId": "ws-1",
            "permissionMode": "auto",
        })

        inherited_task = self.store.add_task(run["id"], {"title": "Inherited"})
        inherited = self.store.create_dispatch(inherited_task["id"])
        self.assertEqual(inherited["permissionMode"], "auto")
        self.assertEqual(
            self.store.public_dispatch(self.store._dispatch(inherited["id"]))
            ["permissionMode"],
            "auto")

        lower_task = self.store.add_task(run["id"], {"title": "Lower"})
        lower = self.store.create_dispatch(
            lower_task["id"], {"permissionMode": "supervised"})
        self.assertEqual(lower["permissionMode"], "supervised")

        equal_task = self.store.add_task(run["id"], {"title": "Equal"})
        equal = self.store.create_dispatch(
            equal_task["id"], {"permissionMode": "auto"})
        self.assertEqual(equal["permissionMode"], "auto")

        blocked_task = self.store.add_task(run["id"], {"title": "Too high"})
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.create_dispatch(
                blocked_task["id"], {"permissionMode": "full"})
        self.assertEqual(raised.exception.code, "permission_escalation")
        self.assertEqual(raised.exception.status, 409)
        self.assertEqual(
            self.store._task(blocked_task["id"])["dispatchIds"], [])

        invalid_task = self.store.add_task(run["id"], {"title": "Invalid"})
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.create_dispatch(
                invalid_task["id"], {"permissionMode": "read-only"})
        self.assertEqual(raised.exception.code, "bad_permission_mode")
        self.assertEqual(raised.exception.status, 400)

    def test_child_dispatch_inherits_parent_and_cannot_escalate(self):
        run = self.store.create_run({
            "objective": "child permissions",
            "workspaceId": "ws-1",
            "permissionMode": "auto",
        })
        parent_task = self.store.add_task(run["id"], {"title": "Parent"})
        parent = self.store.create_dispatch(
            parent_task["id"], {"permissionMode": "auto-edits"})

        child_task = self.store.add_task(run["id"], {"title": "Child"})
        child = self.store.create_dispatch(child_task["id"], {
            "parentDispatchId": parent["id"],
        })
        self.assertEqual(child["permissionMode"], "auto-edits")
        self.assertEqual(
            self.store.public_dispatch(self.store._dispatch(child["id"]))
            ["permissionMode"],
            "auto-edits")

        blocked_task = self.store.add_task(run["id"], {"title": "Escalated child"})
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.create_dispatch(blocked_task["id"], {
                "parentDispatchId": parent["id"],
                "permissionMode": "auto",
            })
        self.assertEqual(raised.exception.code, "permission_escalation")
        self.assertEqual(raised.exception.status, 409)

        spawned_task, spawned = self.store.spawn_child(
            parent["id"], {"title": "Spawned child"})
        self.assertEqual(spawned_task["parentDispatchId"], parent["id"])
        self.assertEqual(spawned["permissionMode"], "auto-edits")
        self.assertEqual(
            self.store.public_dispatch(self.store._dispatch(spawned["id"]))
            ["permissionMode"],
            "auto-edits")

        task_count = len(self.store.tasks_for_run(run["id"]))
        dispatch_count = len(self.store._all_dispatches())
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.spawn_child(parent["id"], {
                "title": "Spawned escalation",
                "permissionMode": "auto",
            })
        self.assertEqual(raised.exception.code, "permission_escalation")
        self.assertEqual(raised.exception.status, 409)
        self.assertEqual(len(self.store.tasks_for_run(run["id"])), task_count)
        self.assertEqual(len(self.store._all_dispatches()), dispatch_count)

    def test_legacy_records_without_permission_mode_default(self):
        run = self.make_run()
        task = self.store.add_task(run["id"], {"title": "Legacy"})
        dispatch = self.store.create_dispatch(task["id"])
        del self.store._run(run["id"])["permissionMode"]
        del self.store._dispatch(dispatch["id"])["permissionMode"]

        self.assertEqual(
            self.store.public_run(self.store._run(run["id"]))["permissionMode"],
            "auto-edits")
        self.assertEqual(
            self.store.public_dispatch(self.store._dispatch(dispatch["id"]))
            ["permissionMode"],
            "auto-edits")
        _, child = self.store.spawn_child(
            dispatch["id"], {"title": "Legacy child"})
        self.assertEqual(child["permissionMode"], "auto-edits")


if __name__ == "__main__":
    unittest.main()
