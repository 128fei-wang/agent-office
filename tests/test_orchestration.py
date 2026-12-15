#!/usr/bin/env python3
"""Unit tests for the local orchestration store."""
import json
import shutil
import tempfile
import threading
import unittest
from pathlib import Path

import handoff
import local_agents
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

    def test_task_parent_and_source_audit(self):
        run = self.store.create_run({
            "objective": "Parented work", "workspaceId": "ws-1",
            "agentCmd": "printf worker", "agentName": "tester",
            "from": "run-source",
        })
        self.assertEqual(run["source"], "run-source")
        self.assertEqual(run["from"], "run-source")
        parent = self.store.add_task(run["id"], {
            "title": "Parent", "source": "planner",
        })
        child = self.store.add_task(run["id"], {
            "title": "Child", "parent": parent["id"],
            "from": "delegator",
        })
        self.assertEqual(child["parentTaskId"], parent["id"])
        self.assertEqual(child["parent"], parent["id"])
        self.assertEqual(child["parentId"], parent["id"])
        self.assertEqual(child["source"], "delegator")
        self.assertEqual(child["from"], "delegator")
        refreshed = self.store.public_task(self.store._task(parent["id"]))
        self.assertEqual(refreshed["childTaskIds"], [child["id"]])
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.add_task(run["id"], {
                "title": "Broken child", "parent": "otask-missing"})
        self.assertEqual(raised.exception.code, "parent_not_found")
        self.assertIn("parent task not found", str(raised.exception))

        other = self.make_run()
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.add_task(other["id"], {
                "title": "Cross-run child", "parent": parent["id"]})
        self.assertEqual(raised.exception.code, "parent_not_found")

        message = self.store.add_message(run["id"], {
            "type": "note", "subject": "Audit", "body": "from coordinator",
            "from": "coordinator-handle",
        })
        self.assertEqual(message["source"], "coordinator-handle")
        self.assertEqual(message["from"], "coordinator-handle")
        snap = self.store.snapshot(run["id"])
        self.assertEqual(
            next(t for t in snap["tasks"] if t["id"] == child["id"])
            ["parent"], parent["id"])
        self.assertEqual(snap["messages"][-1]["source"], "coordinator-handle")

    def test_run_history_removed_binding_and_old_data_backfill(self):
        first = self.store.create_run({
            "objective": "First", "workspaceId": "ws-1",
            "coordinatorCmd": "true", "agentCmd": "printf worker",
            "source": "creator",
        })
        second = self.store.create_run({
            "objective": "Second", "workspaceId": "ws-1",
            "coordinatorCmd": "true", "agentCmd": "printf worker",
        })
        task = self.store.add_task(first["id"], {"title": "Keep history"})
        used = self.store.bind_run(second["id"], ["token:first"], "alice")
        self.assertEqual(used["lastUsedBy"], "alice")
        self.assertEqual(
            self.store.current_run(["token:first"])["id"], second["id"])
        self.assertTrue(self.store.is_run_bound(["token:first"], second["id"]))
        self.assertFalse(self.store.is_run_bound(["token:first"], first["id"]))

        removed = self.store.remove_run(first["id"], "alice")
        self.assertTrue(removed["removed"])
        self.assertTrue(removed["removedAt"])
        self.assertEqual(removed["removedBy"], "alice")
        self.assertEqual(removed["source"], "creator")
        self.assertIsNone(self.store._run(first["id"]))
        self.assertNotIn(first["id"], [r["id"] for r in self.store.list_runs()])
        all_runs = self.store.list_runs(include_removed=True)
        self.assertIn(first["id"], [r["id"] for r in all_runs])
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.snapshot(first["id"])
        self.assertEqual(raised.exception.code, "run_removed")
        archived = self.store.snapshot(first["id"], include_removed=True)
        self.assertTrue(archived["run"]["removed"])
        self.assertTrue(archived["removed"]["run"])
        self.assertIn(task["id"], [t["id"] for t in archived["tasks"]])
        self.assertIn(task["id"], [
            row["id"] for row in archived["removed"]["tasks"]])
        again = self.store.remove_run(first["id"], "someone-else")
        self.assertEqual(again["removedBy"], "alice")
        self.assertEqual(
            len([r for r in self.store.data["runs"]
                 if r["id"] == first["id"]]), 1)
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.bind_run(first["id"], ["token:first"])
        self.assertEqual(raised.exception.code, "run_removed")

        legacy_path = self.tmp / "legacy-orchestration.json"
        legacy_path.write_text(json.dumps({
            "version": 1,
            "runs": [{
                "id": "run-legacy", "objective": "Legacy",
                "workspaceId": "ws-1", "agentCmd": "true",
                "agentName": "legacy-worker",
                "createdAt": "2025-01-01T00:00:00Z",
                "archived": True,
            }],
            "tasks": [{
                "id": "otask-parent", "runId": "run-legacy",
                "title": "Legacy parent",
            }, {
                "id": "otask-child", "runId": "run-legacy",
                "title": "Legacy child", "parent": "otask-parent",
            }],
            "dispatches": [],
            "messages": [{
                "id": "omsg-legacy", "runId": "run-legacy",
                "body": "legacy note", "createdBy": "legacy-user",
            }],
            "gates": [], "handoffs": [], "next": 1,
        }), "utf-8")
        legacy = orchestration.OrchestrationStore(legacy_path)
        public_run = legacy.public_run(legacy._run(
            "run-legacy", include_removed=True))
        self.assertTrue(public_run["removed"])
        self.assertIn("permissionMode", public_run)
        self.assertEqual(public_run["source"], "")
        child = legacy.public_task(legacy._task("otask-child"))
        self.assertEqual(child["parentTaskId"], "otask-parent")
        self.assertEqual(child["result"], "")
        self.assertEqual(child["note"], "")
        self.assertEqual(child["source"], "")
        self.assertEqual(
            legacy.public_message(legacy.data["messages"][0])["source"],
            "legacy-user")
        normalized = legacy_path.read_text("utf-8")
        orchestration.OrchestrationStore(legacy_path)
        self.assertEqual(legacy_path.read_text("utf-8"), normalized)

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

    def test_message_queue_persistence_order_state_machine_and_idempotency(self):
        run = self.store.create_run({
            "objective": "queue persistence", "workspaceId": "ws-1",
            "coordinatorCmd": "true", "agentCmd": "printf worker",
        })
        task = self.store.add_task(run["id"], {"title": "A"})
        dispatch = self.store.create_dispatch(task["id"])
        first = self.store.enqueue_message(run["id"], {
            "target": "coordinator", "mode": "queue",
            "text": "first coordinator message",
            "createdBy": "user", "requestId": "queue-req-1",
        })
        second = self.store.enqueue_message(run["id"], {
            "target": dispatch["id"], "mode": "queue",
            "text": "second worker message",
        })
        third = self.store.enqueue_message(run["id"], {
            "target": dispatch["id"], "mode": "immediate",
            "text": "third worker message",
        })
        self.assertFalse(first["replayed"])
        self.assertEqual([row["order"] for row in self.store.list_queue(run["id"])],
                         [first["order"], second["order"], third["order"]])
        self.assertEqual(third["deliveryBoundary"], "worker_turn_end")
        self.assertIn("不支持无打断注入", third["deferredReason"])
        replay = self.store.enqueue_message(run["id"], {
            "target": "coordinator", "mode": "queue",
            "text": "first coordinator message",
            "createdBy": "user", "requestId": "queue-req-1",
        })
        self.assertTrue(replay["replayed"])
        self.assertEqual(replay["id"], first["id"])
        self.assertEqual(len(self.store.list_queue(run["id"])), 3)

        edited = self.store.edit_queue_message(
            run["id"], first["id"], {"text": "edited coordinator message"})
        self.assertEqual(edited["text"], "edited coordinator message")
        self.assertTrue(edited["editedAt"])
        self.assertEqual(edited["status"], "queued")
        self.assertEqual(edited["originalText"], "first coordinator message")
        event_ids = [event.get("messageId")
                     for event in self.store.pending_coordinator_events(run["id"])]
        self.assertIn(first["id"], event_ids)

        requested = self.store.request_queue_send_now(run["id"], third["id"])
        self.assertEqual(requested["mode"], "immediate")
        self.assertTrue(requested["sentNowAt"])
        events = self.store.pending_coordinator_events(run["id"])
        events = [event for event in events if event.get("messageId") == first["id"]]
        self.assertTrue(events)
        moved = self.store.request_queue_send_now(run["id"], first["id"])
        self.assertEqual(moved["mode"], "immediate")
        self.assertEqual(
            self.store.pending_coordinator_events(run["id"])[0].get("messageId"),
            first["id"])

        cancelled = self.store.cancel_queue_message(
            run["id"], second["id"], "no longer needed")
        self.assertEqual(cancelled["status"], "cancelled")
        self.assertTrue(cancelled["cancelledAt"])
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.cancel_queue_message(run["id"], second["id"])
        self.assertEqual((raised.exception.code, raised.exception.status),
                         ("message_cancelled", 409))
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.edit_queue_message(run["id"], second["id"], {"text": "x"})
        self.assertEqual((raised.exception.code, raised.exception.status),
                         ("message_cancelled", 409))

        delivered = self.store.complete_queue_delivery(
            run["id"], third["id"], action="followup",
            delivered_to_dispatch_id="disp-next", keep_open=True)
        self.assertEqual(delivered["status"], "delivered")
        self.assertTrue(delivered["deliveredAt"])
        for action in (
                lambda: self.store.edit_queue_message(
                    run["id"], third["id"], {"text": "late edit"}),
                lambda: self.store.cancel_queue_message(
                    run["id"], third["id"]),
                lambda: self.store.request_queue_send_now(
                    run["id"], third["id"])):
            with self.assertRaises(orchestration.OrchestrationError) as raised:
                action()
            self.assertEqual((raised.exception.code, raised.exception.status),
                             ("message_already_delivered", 409))

        for mode in ("", "later", None, 1):
            with self.assertRaises(orchestration.OrchestrationError) as raised:
                self.store.enqueue_message(run["id"], {
                    "target": dispatch["id"], "mode": mode, "text": "bad mode",
                })
            self.assertEqual((raised.exception.code, raised.exception.status),
                             ("bad_mode", 400))
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.enqueue_message(run["id"], {
                "target": "", "mode": "queue", "text": "missing target",
            })
        self.assertEqual((raised.exception.code, raised.exception.status),
                         ("bad_target", 400))
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.enqueue_message(run["id"], {
                "target": "disp-missing", "mode": "queue", "text": "missing",
            })
        self.assertEqual((raised.exception.code, raised.exception.status),
                         ("target_not_found", 404))
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.enqueue_message(run["id"], {
                "target": dispatch["id"], "mode": "queue", "text": "  ",
            })
        self.assertEqual((raised.exception.code, raised.exception.status),
                         ("text_required", 400))
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.list_queue(run["id"], status="unknown")
        self.assertEqual((raised.exception.code, raised.exception.status),
                         ("bad_status", 400))
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.edit_queue_message(
                run["id"], first["id"], {"text": "x", "mode": "bogus"})
        self.assertEqual((raised.exception.code, raised.exception.status),
                         ("bad_mode", 400))
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.edit_queue_message(
                run["id"], first["id"], {"text": "x", "status": "bogus"})
        self.assertEqual((raised.exception.code, raised.exception.status),
                         ("bad_status", 400))

        reloaded = orchestration.OrchestrationStore(self.store.path)
        rows = reloaded.list_queue(run["id"])
        self.assertEqual([row["id"] for row in rows],
                         [first["id"], second["id"], third["id"]])
        self.assertEqual(rows[0]["text"], "edited coordinator message")
        self.assertEqual(rows[1]["status"], "cancelled")
        self.assertEqual(rows[2]["status"], "delivered")
        snap = reloaded.snapshot(run["id"])
        self.assertEqual(len(snap["queue"]), 3)
        self.assertEqual(len(snap["run"]["messageQueue"]), 3)
        self.assertEqual(snap["run"]["queuedMessageCount"], 1)

        # Older runs without messageQueue still load as an empty queue.
        raw = reloaded._run(run["id"])
        raw.pop("messageQueue", None)
        reloaded._save()
        legacy = orchestration.OrchestrationStore(self.store.path)
        self.assertEqual(legacy.snapshot(run["id"])["queue"], [])

    def test_message_queue_restart_recovery_does_not_duplicate_delivery(self):
        run = self.store.create_run({
            "objective": "queue recovery", "workspaceId": "ws-1",
            "coordinatorCmd": "true", "agentCmd": "printf worker",
        })
        task = self.store.add_task(run["id"], {"title": "Work", "spec": "do it"})
        dispatch = self.store.create_dispatch(task["id"])
        self.store.settle_dispatch(dispatch["id"], "completed", {
            "id": "cr-old", "worktree": "/tmp/old-worktree",
            "branch": "ao/old", "claim": {"summary": "old summary"},
        })
        coord_msg = self.store.enqueue_message(run["id"], {
            "target": "coordinator", "mode": "queue",
            "text": "survive restart",
        })
        worker_msg = self.store.enqueue_message(run["id"], {
            "target": dispatch["id"], "mode": "queue",
            "text": "continue after restart", "requestId": "recover-worker-1",
        })
        self.store.begin_queue_delivery(run["id"], coord_msg["id"])
        self.assertEqual(
            self.store.pop_coordinator_event(run["id"]).get("messageId"),
            coord_msg["id"])
        prepared = self.store.queue_worker_continuation(
            dispatch["id"], worker_msg["id"], {
                "base": "/tmp/checkpoint",
                "contextSummary": "keep-open context",
                "task": {
                    "title": "Follow-up: Work",
                    "spec": "original context\ncontinue after restart",
                    "keepOpen": True,
                },
                "dispatch": {
                    "agentName": "worker-1", "agentCmd": "printf worker",
                    "base": "/tmp/checkpoint", "keepOpen": True,
                },
            })
        continuation_dispatch = prepared["dispatch"]["id"]

        recovered = orchestration.OrchestrationStore(self.store.path)
        recovered.recover_message_queue(run["id"])
        coord_after = recovered.get_queue_message(run["id"], coord_msg["id"])
        worker_after = recovered.get_queue_message(run["id"], worker_msg["id"])
        self.assertEqual(coord_after["status"], "queued")
        self.assertEqual(worker_after["status"], "delivering")
        self.assertEqual(worker_after["deliveryDispatchId"],
                         continuation_dispatch)
        self.assertEqual(len(recovered.tasks_for_run(run["id"])), 2)
        self.assertEqual(
            [event.get("messageId")
             for event in recovered.pending_coordinator_events(run["id"])],
            [coord_msg["id"]])
        replay = recovered.enqueue_message(run["id"], {
            "target": dispatch["id"], "mode": "queue",
            "text": "continue after restart", "requestId": "recover-worker-1",
        })
        self.assertTrue(replay["replayed"])
        self.assertEqual(replay["id"], worker_msg["id"])
        self.assertEqual(len(recovered.tasks_for_run(run["id"])), 2)

        recovered.attach_code_run(continuation_dispatch, {
            "id": "cr-cont", "runnerRunId": "runner-cont",
            "worktree": "/tmp/cont-worktree", "branch": "ao/cont",
        })
        restarted_again = orchestration.OrchestrationStore(recovered.path)
        restarted_again.recover_message_queue(run["id"])
        delivered = restarted_again.get_queue_message(
            run["id"], worker_msg["id"])
        self.assertEqual(delivered["status"], "delivered")
        self.assertEqual(delivered["deliveredToDispatchId"],
                         continuation_dispatch)
        self.assertTrue(delivered["deliveredAt"])
        self.assertEqual(len(restarted_again.tasks_for_run(run["id"])), 2)
        before = json.dumps(restarted_again.data, sort_keys=True)
        self.assertEqual(restarted_again.recover_message_queue(run["id"]), 0)
        self.assertEqual(json.dumps(restarted_again.data, sort_keys=True), before)

    def test_message_queue_recovery_fails_unstarted_failed_continuation(self):
        run = self.store.create_run({
            "objective": "failed continuation recovery", "workspaceId": "ws-1",
            "agentCmd": "printf worker",
        })
        task = self.store.add_task(run["id"], {"title": "Work", "spec": "do it"})
        dispatch = self.store.create_dispatch(task["id"])
        self.store.settle_dispatch(dispatch["id"], "completed", {
            "id": "cr-old", "worktree": "/tmp/old-worktree",
            "claim": {"summary": "old summary"},
        })
        queued = self.store.enqueue_message(run["id"], {
            "target": dispatch["id"], "mode": "queue",
            "text": "continue after restart",
        })
        prepared = self.store.queue_worker_continuation(
            dispatch["id"], queued["id"], {
                "base": "/tmp/checkpoint",
                "task": {"title": "Follow-up: Work", "spec": "continue"},
                "dispatch": {"agentName": "worker-1"},
            })
        continuation_id = prepared["dispatch"]["id"]
        self.store.fail_dispatch(
            continuation_id, "worker command missing", stage="worker_start")

        recovered = orchestration.OrchestrationStore(self.store.path)
        self.assertGreaterEqual(recovered.recover_message_queue(run["id"]), 1)
        row = recovered.get_queue_message(run["id"], queued["id"])
        self.assertEqual(row["status"], "failed")
        self.assertIn("worker command missing", row["error"])
        # A failed continuation must never be promoted to delivered.
        self.assertEqual(row["deliveredAt"], "")

    def test_coordinator_event_trim_keeps_queued_message_events(self):
        run = self.store.create_run({
            "objective": "event retention", "workspaceId": "ws-1",
            "coordinatorCmd": "true",
        })
        message_ids = []
        for index in range(20):
            message = self.store.enqueue_message(run["id"], {
                "target": "coordinator", "mode": "queue",
                "text": "queued message %d" % index,
            })
            message_ids.append(message["id"])
        for index in range(220):
            self.store.enqueue_coordinator_event(
                run["id"], "generic wake %d" % index)

        events = self.store.pending_coordinator_events(run["id"])
        retained = {
            event.get("messageId") for event in events
            if event.get("messageId")
        }
        self.assertLessEqual(len(events), 200)
        self.assertTrue(set(message_ids).issubset(retained),
                        (message_ids, events))

    def test_finish_coordinator_run_guards_queue_and_acknowledges_delivery(self):
        run = self.store.create_run({
            "objective": "finish queue guard", "workspaceId": "ws-1",
            "coordinatorCmd": "true",
        })
        message = self.store.enqueue_message(run["id"], {
            "target": "coordinator", "mode": "queue",
            "text": "still pending",
        })
        following = self.store.enqueue_message(run["id"], {
            "target": "coordinator", "mode": "queue",
            "text": "arrived during the turn",
        })
        self.store.begin_queue_delivery(run["id"], message["id"])
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.finish_coordinator_run(run["id"])
        self.assertEqual((raised.exception.code, raised.exception.status),
                         ("pending_queue_messages", 409))
        self.assertEqual(
            self.store.get_queue_message(run["id"], message["id"])["status"],
            "delivered")
        self.assertEqual(
            self.store.get_queue_message(run["id"], following["id"])["status"],
            "queued")
        self.store.cancel_queue_message(run["id"], following["id"])
        second = self.store.enqueue_message(run["id"], {
            "target": "coordinator", "mode": "queue",
            "text": "current turn delivery",
        })
        self.store.begin_queue_delivery(run["id"], second["id"])
        finished = self.store.finish_coordinator_run(run["id"])
        self.assertEqual(finished["status"], "done")
        self.assertFalse(finished["auto"])
        delivered = self.store.get_queue_message(run["id"], second["id"])
        self.assertEqual(delivered["status"], "delivered")
        self.assertEqual(delivered["deliveryAction"], "coordinator_turn")
        self.assertTrue(delivered["deliveredAt"])

    def test_keep_open_continuation_preserves_context_and_worktree_binding(self):
        run = self.store.create_run({
            "objective": "keep open", "workspaceId": "ws-1",
            "agentCmd": "printf worker", "permissionMode": "auto",
        })
        task = self.store.add_task(run["id"], {
            "title": "Build", "spec": "original spec plus constraints",
        })
        dispatch = self.store.create_dispatch(
            task["id"], {"permissionMode": "auto-edits"})
        self.store.settle_dispatch(dispatch["id"], "completed", {
            "id": "cr-original", "worktree": "/tmp/original-worktree",
            "branch": "ao/original", "claim": {"summary": "first attempt"},
        })
        first = self.store.enqueue_message(run["id"], {
            "target": dispatch["id"], "mode": "queue", "text": "step two",
        })
        second = self.store.enqueue_message(run["id"], {
            "target": dispatch["id"], "mode": "queue", "text": "step three",
        })
        prepared = self.store.queue_worker_continuation(
            dispatch["id"], first["id"], {
                "base": "/tmp/checkpoint-commit",
                "contextSummary": "keep-open carries original worker context",
                "task": {
                    "title": "Follow-up: Build",
                    "spec": ("original spec plus constraints\n\nstep two\n\n"
                             "上一次 Worker 结果摘要：\nfirst attempt"),
                    "keepOpen": True,
                },
                "dispatch": {
                    "agentName": "tester", "agentCmd": "printf worker",
                    "base": "/tmp/checkpoint-commit",
                    "keepOpen": True,
                },
            })
        follow_task = prepared["task"]
        follow_dispatch = prepared["dispatch"]
        message = prepared["message"]
        self.assertEqual(follow_task["title"], "Follow-up: Build")
        self.assertTrue(follow_task["keepOpen"])
        self.assertEqual(follow_task["continuationOfDispatchId"], dispatch["id"])
        self.assertEqual(follow_task["sourceMessageId"], first["id"])
        self.assertIn("original spec plus constraints", follow_task["spec"])
        self.assertIn("step two", follow_task["spec"])
        self.assertIn("first attempt", follow_task["spec"])
        self.assertTrue(follow_dispatch["keepOpen"])
        self.assertEqual(follow_dispatch["continuedFromDispatchId"], dispatch["id"])
        self.assertEqual(follow_dispatch["continuedFromCodeRunId"], "cr-original")
        self.assertEqual(follow_dispatch["continuedFromWorktree"],
                         "/tmp/original-worktree")
        self.assertEqual(follow_dispatch["continuationBase"],
                         "/tmp/checkpoint-commit")
        self.assertEqual(follow_dispatch["deliveryMessageId"], first["id"])
        self.assertEqual(follow_dispatch["permissionMode"], "auto-edits")
        self.assertEqual(message["status"], "delivering")
        self.assertTrue(message["keepOpen"])
        self.assertEqual(message["deliveryDispatchId"], follow_dispatch["id"])
        moved = self.store.retarget_worker_queue(
            run["id"], dispatch["id"], follow_dispatch["id"],
            exclude_id=first["id"])
        self.assertEqual([row["id"] for row in moved], [second["id"]])
        moved_row = self.store.get_queue_message(run["id"], second["id"])
        self.assertEqual(moved_row["target"], follow_dispatch["id"])
        self.assertEqual(moved_row["originalTarget"], dispatch["id"])
        delivered = self.store.complete_queue_delivery(
            run["id"], first["id"], action="followup",
            delivered_to_dispatch_id=follow_dispatch["id"], keep_open=True)
        self.assertEqual(delivered["status"], "delivered")
        self.assertTrue(delivered["deliveredAt"])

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

    def test_builtin_agent_permission_capabilities_are_enforced(self):
        gemini_cmd = local_agents._command(
            local_agents._CANDIDATES[2]["command"], "/tmp/bin/gemini")
        run_count = len(self.store.data["runs"])
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.create_run({
                "objective": "Gemini unsupported policy",
                "workspaceId": "ws-1",
                "agentCmd": gemini_cmd,
                "permissionMode": "full",
            })
        self.assertEqual(raised.exception.code, "permission_mode_unsupported")
        self.assertEqual(raised.exception.status, 409)
        self.assertIn("gemini", str(raised.exception))
        self.assertIn("auto-edits", str(raised.exception))
        self.assertEqual(len(self.store.data["runs"]), run_count)

        run = self.store.create_run({
            "objective": "dispatch capability check",
            "workspaceId": "ws-1",
            "agentCmd": "printf worker",
            "permissionMode": "auto",
        })
        task = self.store.add_task(run["id"], {"title": "Gemini worker"})
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.create_dispatch(task["id"], {
                "agentCmd": gemini_cmd,
                "permissionMode": "auto",
            })
        self.assertEqual(raised.exception.code, "permission_mode_unsupported")
        self.assertEqual(raised.exception.status, 409)
        self.assertEqual(self.store._task(task["id"])["dispatchIds"], [])

        supported_task = self.store.add_task(
            run["id"], {"title": "Gemini auto-edits"})
        dispatch = self.store.create_dispatch(supported_task["id"], {
            "agentCmd": gemini_cmd,
            "permissionMode": "auto-edits",
        })
        self.assertEqual(dispatch["permissionMode"], "auto-edits")
        self.assertEqual(dispatch["agentCmd"], gemini_cmd)

        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.update_run(
                run["id"], {"agentCmd": gemini_cmd, "permissionMode": "full"})
        self.assertEqual(raised.exception.code, "permission_mode_unsupported")
        stored = self.store._run(run["id"])
        self.assertEqual(stored["agentCmd"], "printf worker")
        self.assertEqual(stored["permissionMode"], "auto")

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

    def test_retry_dispatch_preserves_permission_mode(self):
        run = self.store.create_run({
            "objective": "retry permissions",
            "workspaceId": "ws-1",
            "permissionMode": "auto",
        })
        task = self.store.add_task(run["id"], {"title": "Retry"})
        first = self.store.create_dispatch(
            task["id"], {"permissionMode": "supervised"})
        self.store.settle_dispatch(first["id"], "failed", {"id": "cr-retry"})
        retried = self.store.retry_dispatch(first["id"])
        self.assertEqual(retried["permissionMode"], "supervised")
        self.assertEqual(
            self.store.public_dispatch(
                self.store._dispatch(retried["id"]))["permissionMode"],
            "supervised")

    def test_child_thread_lineage_transitions_and_cascade_metadata(self):
        run = self.store.create_run({
            "objective": "child thread lineage",
            "workspaceId": "ws-1",
            "agentCmd": "printf worker",
            "permissionMode": "auto",
        })
        parent_task = self.store.add_task(run["id"], {"title": "Parent"})
        parent = self.store.create_dispatch(
            parent_task["id"], {"permissionMode": "auto-edits"})
        self.store.attach_code_run(parent["id"], {
            "id": "cr-parent", "worktree": "/tmp/parent-worktree",
            "branch": "ao/parent",
        })
        child_task, child = self.store.spawn_child(parent["id"], {
            "title": "Helper", "spec": "help parent",
        })
        self.store.attach_code_run(child["id"], {
            "id": "cr-child", "worktree": "/tmp/child-worktree",
            "branch": "ao/child",
        })
        grand_task, grand = self.store.spawn_child(child["id"], {
            "title": "Grandchild",
        })
        public_child = self.store.public_dispatch(
            self.store._dispatch(child["id"]))
        self.assertEqual(public_child["parentDispatchId"], parent["id"])
        self.assertEqual(public_child["depth"], 1)
        self.assertEqual(public_child["parentWorktree"],
                         "/tmp/parent-worktree")
        self.assertEqual(public_child["permissionMode"], "auto-edits")
        self.assertEqual(public_child["parentPermissionMode"], "auto-edits")
        self.assertEqual(public_child["lineage"]["rootDispatchId"], parent["id"])
        self.assertEqual(public_child["lineage"]["ancestorIds"], [parent["id"]])
        self.assertEqual(public_child["lineage"]["path"],
                         [parent["id"], child["id"]])
        self.assertIn(grand["id"], public_child["childDispatchIds"])
        public_grand = self.store.public_dispatch(
            self.store._dispatch(grand["id"]))
        self.assertEqual(public_grand["depth"], 2)
        self.assertEqual(public_grand["lineage"]["path"],
                         [parent["id"], child["id"], grand["id"]])

        other = self.store.create_run({
            "objective": "other", "workspaceId": "ws-2",
            "agentCmd": "printf other", "permissionMode": "auto",
        })
        other_task = self.store.add_task(other["id"], {"title": "Other"})
        other_dispatch = self.store.create_dispatch(other_task["id"])
        other_dispatch = self.store.attach_code_run(other_dispatch["id"], {
            "id": "cr-other-run", "branch": "ao/reviewer",
            "worktree": "/tmp/reviewer",
        })
        other_task_2 = self.store.add_task(run["id"], {"title": "Cross-run"})
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.create_dispatch(other_task_2["id"], {
                "parentDispatchId": other_dispatch["id"],
            })
        self.assertEqual(raised.exception.code, "parent_not_found")

        self.store.settle_dispatch(child["id"], "completed", {
            "id": "cr-child", "worktree": "/tmp/child-worktree",
            "claim": {"summary": "child done"},
        })
        message = self.store.enqueue_message(run["id"], {
            "target": child["id"], "mode": "queue",
            "text": "continue the helper work",
        })
        prepared = self.store.queue_worker_continuation(
            child["id"], message["id"], {
                "base": "/tmp/checkpoint",
                "task": {"title": "Follow-up: Helper", "spec": "continue"},
                "dispatch": {"agentCmd": "printf worker", "keepOpen": True},
            })
        follow = prepared["dispatch"]
        follow_task = prepared["task"]
        self.assertEqual(follow["parentDispatchId"], parent["id"])
        self.assertEqual(follow["depth"], 1)
        self.assertEqual(follow["permissionMode"], "auto-edits")
        self.assertEqual(follow["lineage"]["rootDispatchId"], parent["id"])
        self.assertEqual(follow["lineage"]["path"],
                         [parent["id"], follow["id"]])
        self.assertEqual(follow_task["depth"], 1)

        escalation = self.store.enqueue_message(run["id"], {
            "target": grand["id"], "mode": "queue",
            "text": "try to elevate",
        })
        task_count = len(self.store.tasks_for_run(run["id"]))
        dispatch_count = len(self.store._all_dispatches())
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.queue_worker_continuation(
                grand["id"], escalation["id"], {
                    "task": {"title": "Escalated helper"},
                    "dispatch": {
                        "agentCmd": "printf worker",
                        "permissionMode": "auto",
                    },
                })
        self.assertEqual(raised.exception.code, "permission_escalation")
        self.assertEqual(len(self.store.tasks_for_run(run["id"])), task_count)
        self.assertEqual(len(self.store._all_dispatches()), dispatch_count)
        self.assertEqual(
            self.store.get_queue_message(run["id"], escalation["id"])["status"],
            "queued")

        self.store.settle_dispatch(grand["id"], "stopped", {
            "id": "cr-grand",
        })
        before_retry = len(self.store._all_dispatches())
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.retry_dispatch(grand["id"], {
                "permissionMode": "auto",
            })
        self.assertEqual(raised.exception.code, "permission_escalation")
        self.assertEqual(len(self.store._all_dispatches()), before_retry)
        self.assertEqual(self.store._task(grand_task["id"])["status"], "ready")

        cascade_task, cascade_child = self.store.spawn_child(parent["id"], {
            "title": "Cascade helper",
        })
        settled = self.store.settle_dispatch(
            cascade_child["id"], "stopped", {"id": "cr-cascade"},
            stop_info={
                "reason": "cascade_parent_stop",
                "cascadeStopped": True,
                "stoppedByDispatchId": parent["id"],
                "proof": {"confirmed": True, "reason": "signaled"},
            })
        self.assertEqual(settled["status"], "stopped")
        self.assertTrue(settled["cascadeStopped"])
        self.assertEqual(settled["stoppedByDispatchId"], parent["id"])
        self.assertEqual(settled["stopReason"], "cascade_parent_stop")
        self.assertTrue(settled["stopProof"]["confirmed"])

    def test_gate_kind_validation_and_defaults(self):
        run = self.make_run()
        task = self.store.add_task(run["id"], {"title": "Gate kinds"})
        for invalid in ("authorization", "", 1, []):
            with self.assertRaises(orchestration.OrchestrationError) as raised:
                self.store.create_gate(task["id"], {
                    "question": "Proceed?", "kind": invalid,
                })
            self.assertEqual(raised.exception.code, "bad_gate_kind")
            self.assertEqual(raised.exception.status, 400)
        self.assertFalse(self.store._task(task["id"])["gateOpen"])

        gate = self.store.create_gate(task["id"], {"question": "Proceed?"})
        self.assertEqual(gate["kind"], "question")
        self.assertEqual(gate["agentName"], "")
        self.assertEqual(gate["parentDispatchId"], "")
        self.assertEqual(gate["depth"], 0)

    def test_worker_approval_messages_and_gate_open_block(self):
        run = self.make_run()
        task = self.store.add_task(run["id"], {"title": "Approval"})
        dispatch = self.store.create_dispatch(
            task["id"], {"agentName": "alice"})
        gate = self.store.worker_approval(dispatch["id"], {
            "action": "write config",
            "detail": "update settings.json",
            "kind": "action",
        })
        self.assertEqual(gate["kind"], "approval")
        self.assertEqual(gate["options"], ["批准", "拒绝"])
        self.assertEqual(gate["agentName"], "alice")
        self.assertIn("alice", gate["question"])
        self.assertIn("write config", gate["question"])
        self.assertIn("update settings.json", gate["question"])
        self.assertTrue(self.store._task(task["id"])["gateOpen"])
        approval_messages = [
            m for m in self.store.snapshot(run["id"])["messages"]
            if m.get("type") == "approval"
        ]
        self.assertEqual(len(approval_messages), 1)
        self.assertIn("Worker approval request", approval_messages[0]["subject"])
        self.assertIn("alice", approval_messages[0]["subject"])
        self.assertIn("write config", approval_messages[0]["body"])
        self.assertIn("update settings.json", approval_messages[0]["body"])

        self.store.settle_dispatch(dispatch["id"], "completed", {
            "id": "cr-approval", "diff": "x", "claim": {"summary": "ok"},
        })
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.accept_task(task["id"])
        self.assertEqual(raised.exception.code, "gate_open")
        self.store.resolve_gate(gate["id"], "批准", "coordinator")
        self.assertEqual(self.store.accept_task(task["id"])["status"], "done")

        push_task = self.store.add_task(run["id"], {"title": "Push"})
        push_dispatch = self.store.create_dispatch(
            push_task["id"], {"agentName": "bob"})
        push_gate = self.store.worker_approval(push_dispatch["id"], {
            "action": "git push origin ao/test",
            "detail": "publish reviewed branch",
            "kind": "push",
        })
        self.assertEqual(push_gate["kind"], "push")
        self.assertEqual(push_gate["options"], ["批准", "拒绝"])
        self.assertIn("bob", push_gate["question"])
        push_messages = [
            m for m in self.store.snapshot(run["id"])["messages"]
            if m.get("type") == "approval"
        ]
        self.assertTrue(any("Push approval request" in m["subject"] and
                            "bob" in m["subject"] and
                            "git push origin ao/test" in m["body"]
                            for m in push_messages))
        asked = self.store.worker_ask(push_dispatch["id"], "Which remote?")
        self.assertEqual(asked["kind"], "question")
        self.assertEqual(asked["agentName"], "bob")

    def test_spawn_child_approval_metadata_and_legacy_gate_defaults(self):
        run = self.store.create_run({
            "objective": "child approval",
            "workspaceId": "ws-1",
            "permissionMode": "auto",
        })
        parent_task = self.store.add_task(run["id"], {"title": "Parent"})
        parent = self.store.create_dispatch(
            parent_task["id"], {"agentName": "parent-worker"})
        child_task, child = self.store.spawn_child(parent["id"], {
            "title": "Child", "agentName": "child-worker",
        })
        self.assertEqual(child["depth"], 1)

        gate = self.store.worker_approval(child["id"], {
            "action": "write child output", "kind": "action",
        })
        self.assertEqual(gate["dispatchId"], child["id"])
        self.assertEqual(gate["agentName"], "child-worker")
        self.assertEqual(gate["parentDispatchId"], parent["id"])
        self.assertEqual(gate["depth"], 1)
        child_messages = [
            m for m in self.store.snapshot(run["id"])["messages"]
            if m.get("type") == "approval"
        ]
        self.assertTrue(any("child-worker" in m["subject"] for m in child_messages))

        explicit = self.store.create_gate(child_task["id"], {
            "question": "Confirm direct metadata?",
            "dispatchId": child["id"],
            "agentName": "wrong",
            "parentDispatchId": "wrong-parent",
            "depth": 9,
        })
        self.assertEqual(explicit["agentName"], "child-worker")
        self.assertEqual(explicit["parentDispatchId"], parent["id"])
        self.assertEqual(explicit["depth"], 1)
        self.store.settle_dispatch(child["id"], "completed", {
            "id": "cr-child", "diff": "x", "claim": {"summary": "ok"},
        })
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.accept_task(child_task["id"])
        self.assertEqual(raised.exception.code, "gate_open")
        self.store.resolve_gate(gate["id"], "批准")
        self.store.resolve_gate(explicit["id"], "批准")
        self.assertEqual(
            self.store.accept_task(child_task["id"])["status"], "done")

        legacy_task = self.store.add_task(run["id"], {"title": "Legacy gate"})
        legacy = self.store.create_gate(legacy_task["id"], {
            "question": "Legacy?", "options": ["yes", "no"],
        })
        raw = next(g for g in self.store.data["gates"]
                   if g["id"] == legacy["id"])
        for key in ("kind", "agentName", "parentDispatchId", "depth"):
            raw.pop(key, None)
        self.store._save()
        for row in (
                self.store.get_gate(legacy["id"]),
                self.store.list_gates(run["id"])[-1],
                self.store.snapshot(run["id"])["gates"][-1]):
            self.assertEqual(row["kind"], "question")
            self.assertEqual(row["agentName"], "")
            self.assertEqual(row["parentDispatchId"], "")
            self.assertEqual(row["depth"], 0)

    def test_model_effort_setup_and_base_branch_validate_and_persist(self):
        run = self.store.create_run({
            "objective": "runtime options",
            "workspaceId": "ws-1",
            "agentCmd": "printf worker",
            "providerId": "anthropic",
            "model": "claude-sonnet-4-5",
            "effort": "high",
            "baseBranch": "release/1.0",
            "setupCommand": "printf setup-ok",
            "setupMode": "run",
        })
        self.assertEqual(run["model"], "claude-sonnet-4-5")
        self.assertEqual(run["effort"], "high")
        self.assertEqual(run["providerId"], "anthropic")
        self.assertEqual(run["baseBranch"], "release/1.0")
        self.assertEqual(run["setupCommand"], "printf setup-ok")
        self.assertEqual(run["setupMode"], "run")

        for payload, code in (
                ({"model": "bad model;rm"}, "bad_model"),
                ({"effort": "impossible"}, "bad_effort"),
                ({"providerId": "bad provider!"}, "bad_provider"),
                ({"baseBranch": "bad..branch"}, "bad_base_branch"),
                ({"setupMode": "sometimes"}, "bad_setup_mode")):
            with self.assertRaises(orchestration.OrchestrationError) as raised:
                self.store.update_run(run["id"], payload)
            self.assertEqual(raised.exception.code, code)

        task = self.store.add_task(run["id"], {
            "title": "Override", "model": "gpt-5-codex",
            "effort": "xhigh", "providerId": "openai",
        })
        self.assertEqual(task["model"], "gpt-5-codex")
        self.assertEqual(task["effort"], "xhigh")
        dispatch = self.store.create_dispatch(task["id"], {
            "model": "claude-opus-4-1", "effort": "max",
            "worktreeMode": "new-top-level",
        })
        self.assertEqual(dispatch["model"], "claude-opus-4-1")
        self.assertEqual(dispatch["effort"], "max")
        self.assertEqual(dispatch["providerId"], "openai")
        self.assertEqual(dispatch["baseBranch"], "release/1.0")
        self.assertEqual(dispatch["setupCommand"], "printf setup-ok")
        self.assertEqual(dispatch["setupMode"], "run")
        self.assertEqual(dispatch["setupKey"], dispatch["id"])
        self.assertEqual(dispatch["setupStatus"], "pending")
        self.assertFalse(dispatch["modelApplied"])
        self.assertFalse(dispatch["effortApplied"])
        self.assertEqual(dispatch["worktreeMode"], "new-top-level")
        self.assertEqual(dispatch["parentWorktree"], "")

        # Failed dispatch retry keeps options and the setup marker key so the
        # bridge/code workspace cannot execute the setup hook a second time.
        self.store.settle_dispatch(dispatch["id"], "failed", {"id": "cr-opt"})
        retry = self.store.retry_dispatch(dispatch["id"])
        self.assertEqual(retry["model"], "claude-opus-4-1")
        self.assertEqual(retry["effort"], "max")
        self.assertEqual(retry["baseBranch"], "release/1.0")
        self.assertEqual(retry["setupCommand"], "printf setup-ok")
        self.assertEqual(retry["setupKey"], dispatch["setupKey"])
        self.assertEqual(retry["retryOf"], dispatch["id"])

        # Legacy records without these fields remain safe to read.
        legacy_run = self.make_run()
        legacy_task = self.store.add_task(legacy_run["id"], {"title": "Legacy"})
        legacy_dispatch = self.store.create_dispatch(legacy_task["id"])
        for record in (
                self.store._run(legacy_run["id"]),
                self.store._task(legacy_task["id"]),
                self.store._dispatch(legacy_dispatch["id"])):
            for key in ("model", "effort", "providerId", "provider",
                        "baseBranch", "setupCommand", "setupMode",
                        "setupKey", "setupStatus", "worktreeMode"):
                record.pop(key, None)
        public_run = self.store.public_run(self.store._run(legacy_run["id"]))
        public_dispatch = self.store.public_dispatch(
            self.store._dispatch(legacy_dispatch["id"]))
        self.assertEqual(public_run["model"], "")
        self.assertEqual(public_run["effort"], "")
        self.assertEqual(public_run["setupMode"], "run")
        self.assertEqual(public_dispatch["model"], "")
        self.assertEqual(public_dispatch["effort"], "")
        self.assertFalse(public_dispatch["modelApplied"])
        self.assertFalse(public_dispatch["effortApplied"])
        self.assertEqual(public_dispatch["setupStatus"], "not_configured")
        self.assertEqual(public_dispatch["worktreeMode"], "new-top-level")

    def test_child_reuse_and_keep_open_placement_records_lineage(self):
        run = self.store.create_run({
            "objective": "placement", "workspaceId": "ws-1",
            "agentCmd": "printf worker", "model": "gpt-5-codex",
            "effort": "high", "setupCommand": "prepare-once",
        })
        parent_task = self.store.add_task(run["id"], {"title": "Parent"})
        parent = self.store.create_dispatch(parent_task["id"])
        attached = self.store.attach_code_run(parent["id"], {
            "id": "cr-parent", "worktree": "/tmp/parent-worktree",
            "branch": "ao/parent", "worktreeMode": "new-top-level",
            "model": "gpt-5-codex", "effort": "high",
            "modelApplied": True, "effortApplied": True,
            "setupStatus": "succeeded", "setupExecuted": True,
        })
        self.assertEqual(attached["worktree"], "/tmp/parent-worktree")
        self.assertTrue(attached["modelApplied"])
        self.assertTrue(attached["setupExecuted"])

        child_task, child = self.store.spawn_child(parent["id"], {
            "title": "Child", "model": "claude-sonnet-4-5",
            "effort": "max",
        })
        self.assertEqual(child_task["parentDispatchId"], parent["id"])
        self.assertEqual(child["parentDispatchId"], parent["id"])
        self.assertEqual(child["parentWorktree"], "/tmp/parent-worktree")
        self.assertEqual(child["worktreeMode"], "new-child")
        self.assertEqual(child["model"], "claude-sonnet-4-5")
        self.assertEqual(child["effort"], "max")
        self.assertEqual(child["setupCommand"], "prepare-once")
        self.assertNotEqual(child["setupKey"], parent["setupKey"])

        reuse_task = self.store.add_task(run["id"], {"title": "Reuse"})
        reuse = self.store.create_dispatch(reuse_task["id"], {
            "worktreeMode": "reuse",
            "reuseFromDispatchId": parent["id"],
        })
        self.assertEqual(reuse["worktreeMode"], "reuse")
        self.assertEqual(reuse["reuseFromDispatchId"], parent["id"])
        self.assertEqual(reuse["setupKey"], parent["setupKey"])
        self.assertEqual(reuse["parentWorktree"], "")

        bad_task = self.store.add_task(run["id"], {"title": "Bad placement"})
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.create_dispatch(bad_task["id"], {
                "worktreeMode": "reuse"})
        self.assertEqual(raised.exception.code, "bad_worktree_mode")
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.create_dispatch(bad_task["id"], {
                "worktreeMode": "new-child"})
        self.assertEqual(raised.exception.code, "parent_required")

        # Keep-open continuation creates a new worktree from a checkpoint but
        # preserves the original setup key so setup evidence is reused.
        self.store.settle_dispatch(parent["id"], "completed", {
            "id": "cr-parent", "worktree": "/tmp/parent-worktree",
            "branch": "ao/parent", "claim": {"summary": "done"},
        })
        message = self.store.enqueue_message(run["id"], {
            "target": parent["id"], "mode": "queue", "text": "continue",
        })
        prepared = self.store.queue_worker_continuation(
            parent["id"], message["id"], {
                "base": "/tmp/checkpoint",
                "dispatch": {
                    "agentCmd": "printf worker",
                    "base": "/tmp/checkpoint",
                    "keepOpen": True,
                },
            })
        follow = prepared["dispatch"]
        self.assertEqual(follow["setupKey"], parent["setupKey"])
        self.assertEqual(follow["model"], "gpt-5-codex")
        self.assertEqual(follow["effort"], "high")
        self.assertEqual(follow["continuedFromDispatchId"], parent["id"])
        self.assertEqual(follow["continuedFromWorktree"],
                         "/tmp/parent-worktree")
        self.assertEqual(follow["parentWorktree"], "/tmp/parent-worktree")

    def test_readiness_validation_persistence_failure_and_legacy_defaults(self):
        run = self.store.create_run({
            "objective": "readiness",
            "workspaceId": "ws-1",
            "agentCmd": "printf worker",
            "readinessCommand": "test -f ready",
            "readinessTimeout": 12.5,
        })
        self.assertEqual(run["readinessCommand"], "test -f ready")
        self.assertEqual(run["readinessTimeout"], 12.5)
        updated = self.store.update_run(run["id"], {
            "readinessCommand": "true",
            "readinessTimeout": 3,
        })
        self.assertEqual(updated["readinessCommand"], "true")
        self.assertEqual(updated["readinessTimeout"], 3.0)
        for payload in (
                {"readinessTimeout": 0},
                {"readinessTimeout": "not-a-number"},
                {"readinessTimeout": 601}):
            with self.assertRaises(orchestration.OrchestrationError) as raised:
                self.store.update_run(run["id"], payload)
            self.assertEqual(raised.exception.code, "bad_readiness_timeout")

        task = self.store.add_task(run["id"], {
            "title": "Probe",
            "readinessCommand": "printf ready",
            "readinessTimeout": 1.5,
        })
        dispatch = self.store.create_dispatch(task["id"])
        self.assertEqual(dispatch["readinessCommand"], "printf ready")
        self.assertEqual(dispatch["readinessTimeout"], 1.5)
        self.assertEqual(dispatch["readinessStatus"], "pending")
        self.assertFalse(dispatch["readinessReady"])
        self.assertFalse(dispatch["readinessProbed"])

        attached = self.store.attach_code_run(dispatch["id"], {
            "id": "cr-ready", "runnerRunId": "run-ready",
            "worktree": "/tmp/ready", "branch": "ao/ready",
            "readinessCommand": "printf ready", "readinessTimeout": 1.5,
            "readinessStatus": "ready", "readinessReady": True,
            "readinessProbed": True, "readinessExitCode": 0,
            "readinessOutput": "ready", "readinessLog": "/tmp/ready.log",
        })
        self.assertEqual(attached["status"], "running")
        self.assertEqual(attached["readinessStatus"], "ready")
        self.assertTrue(attached["readinessReady"])
        self.assertTrue(attached["readinessProbed"])
        self.assertEqual(attached["failedStage"], "")

        second_task = self.store.add_task(run["id"], {
            "title": "Probe failure",
            "readinessCommand": "exit 7",
            "readinessTimeout": 0.5,
        })
        failed_dispatch = self.store.create_dispatch(second_task["id"])
        failed = self.store.fail_dispatch(
            failed_dispatch["id"], "readiness probe failed", stage="readiness",
            details={
                "codeRunId": "cr-failed",
                "readinessCommand": "exit 7",
                "readinessTimeout": 0.5,
                "readinessStatus": "failed",
                "readinessReady": False,
                "readinessProbed": True,
                "readinessExitCode": 7,
                "readinessError": "readiness probe failed (exit 7)",
            })
        self.assertEqual(failed["status"], "failed")
        self.assertEqual(failed["failedStage"], "readiness")
        self.assertEqual(failed["readinessStatus"], "failed")
        self.assertFalse(failed["readinessReady"])
        self.assertTrue(failed["readinessProbed"])
        retry = self.store.retry_dispatch(failed["id"])
        self.assertEqual(retry["readinessCommand"], "exit 7")
        self.assertEqual(retry["readinessTimeout"], 0.5)
        self.assertEqual(retry["readinessStatus"], "pending")

        legacy_run = self.make_run()
        legacy_task = self.store.add_task(
            legacy_run["id"], {"title": "Legacy readiness"})
        legacy = self.store.create_dispatch(legacy_task["id"])
        for record in (
                self.store._run(legacy_run["id"]),
                self.store._task(legacy_task["id"]),
                self.store._dispatch(legacy["id"])):
            for key in (
                    "readinessCommand", "readinessTimeout", "readinessStatus",
                    "readinessReady", "readinessProbed", "readinessError",
                    "readinessLog", "queuedForSlot", "queueReason",
                    "queuePosition"):
                record.pop(key, None)
        public_run = self.store.public_run(self.store._run(legacy_run["id"]))
        public_dispatch = self.store.public_dispatch(
            self.store._dispatch(legacy["id"]))
        self.assertEqual(public_run["readinessCommand"], "")
        self.assertEqual(public_run["readinessTimeout"], 30.0)
        self.assertEqual(public_dispatch["readinessStatus"], "not_configured")
        self.assertFalse(public_dispatch["readinessReady"])
        self.assertFalse(public_dispatch["readinessProbed"])
        self.assertFalse(public_dispatch["queuedForSlot"])
        self.assertEqual(public_dispatch["queuePosition"], 0)

    def test_start_group_slot_queue_claim_order_and_default_concurrency(self):
        run = self.store.create_run({
            "objective": "group queue",
            "workspaceId": "ws-1",
            "agentCmd": "printf worker",
        })
        self.assertEqual(run["concurrency"], 4)
        self.assertEqual(run["maxWorkers"], 4)
        updated_run = self.store.update_run(run["id"], {"concurrency": 2})
        self.assertEqual(updated_run["concurrency"], 2)
        self.assertEqual(updated_run["maxWorkers"], 2)
        tasks = [
            self.store.add_task(run["id"], {"title": name})
            for name in ("A", "B", "C", "D")
        ]
        first = self.store.create_dispatch(
            tasks[0]["id"], slot_limit=2, queue_for_slot=True)
        second = self.store.create_dispatch(
            tasks[1]["id"], slot_limit=2, queue_for_slot=True)
        third = self.store.create_dispatch(
            tasks[2]["id"], slot_limit=2, queue_for_slot=True)
        fourth = self.store.create_dispatch(
            tasks[3]["id"], slot_limit=2, queue_for_slot=True)
        self.assertFalse(first["queuedForSlot"])
        self.assertFalse(second["queuedForSlot"])
        self.assertTrue(third["queuedForSlot"])
        self.assertEqual(third["queuePosition"], 1)
        self.assertEqual(third["queueReason"], "concurrency_limit")
        self.assertTrue(fourth["queuedForSlot"])
        self.assertEqual(fourth["queuePosition"], 2)
        self.assertEqual(
            [row["id"] for row in self.store.occupying_dispatches(run["id"])],
            [first["id"], second["id"]])
        self.assertEqual(
            [row["id"] for row in self.store.queued_dispatches(run["id"])],
            [third["id"], fourth["id"]])
        extra_task = self.store.add_task(run["id"], {"title": "E"})
        with self.assertRaises(orchestration.OrchestrationError) as full:
            self.store.create_dispatch(
                extra_task["id"], slot_limit=2, queue_for_slot=False)
        self.assertEqual(full.exception.code, "concurrency_limit")
        self.assertIsNone(self.store.claim_queued_dispatch(third["id"]))

        self.store.settle_dispatch(first["id"], "completed", {"id": "cr-a"})
        claimed = self.store.claim_queued_dispatch(third["id"])
        self.assertIsNotNone(claimed)
        self.assertEqual(claimed["status"], "starting")
        self.assertTrue(claimed["queueStartedAt"])
        self.assertEqual(
            [row["id"] for row in self.store.occupying_dispatches(run["id"])],
            [second["id"], third["id"]])
        self.assertIsNone(self.store.claim_queued_dispatch(fourth["id"]))

    def test_portable_handoff_provider_switch_retry_and_queue_continuation(self):
        run = self.store.create_run({
            "objective": "Switch providers safely",
            "workspaceId": "ws-1",
            "coordinatorCmd": "true",
            "agentCmd": "printf worker",
            "providerId": "anthropic",
            "model": "claude-sonnet-4-5",
            "effort": "high",
            "handoffTokenBudget": 320,
        })
        self.assertEqual(run["handoffTokenBudget"], 320)
        task = self.store.add_task(run["id"], {
            "title": "Portable work",
            "spec": "MUST preserve constraints\nDo not edit work.html",
        })
        first = self.store.create_dispatch(task["id"], {
            "providerId": "anthropic",
            "model": "claude-sonnet-4-5",
            "effort": "high",
        })
        self.store.settle_dispatch(first["id"], "failed", {
            "id": "cr-first",
            "summary": "first attempt failed",
            "diff": "diff --git a/a.py b/a.py\n+one\n",
        })
        instruction = "NEW_START\n" + ("i" * 18000) + "\nNEW_END"
        built = handoff.build_handoff(
            run=self.store.public_run(self.store._run(run["id"])),
            task=self.store.public_task(self.store._task(task["id"])),
            source_dispatch=self.store.public_dispatch(
                self.store._dispatch(first["id"])),
            history=[{
                "id": "worker-log", "kind": "worker",
                "label": "long worker log",
                "text": ("filler " * 5000) + "OMITTED_NEEDLE",
            }],
            instruction=instruction,
            target={"providerId": "openai", "model": "gpt-5-codex"},
            reason="retry", budget_tokens=320)
        recorded = self.store.record_handoff(run["id"], built)
        self.assertEqual(recorded["budgetTokens"], 320)
        self.assertLessEqual(recorded["estimatedTokens"], 320)

        retry = self.store.retry_dispatch(first["id"], {
            "providerId": "openai",
            "model": "gpt-5-codex",
            "effort": "xhigh",
            "handoffId": recorded["id"],
            "newInstruction": instruction,
            "handoffTokenBudget": 320,
            "instruction": instruction,
        })
        self.assertEqual(retry["providerId"], "openai")
        self.assertEqual(retry["model"], "gpt-5-codex")
        self.assertEqual(retry["effort"], "xhigh")
        self.assertTrue(retry["providerSwitched"])
        self.assertTrue(retry["modelSwitched"])
        self.assertEqual(retry["previousProviderId"], "anthropic")
        self.assertEqual(retry["previousModel"], "claude-sonnet-4-5")
        self.assertEqual(retry["handoffId"], recorded["id"])
        self.assertEqual(retry["newInstruction"], instruction)
        self.assertEqual(retry["handoff"]["id"], recorded["id"])
        self.assertEqual(retry["handoff"]["budgetTokens"], 320)
        self.assertEqual(len(self.store.list_handoffs(run["id"])), 1)
        detail = self.store.get_handoff(recorded["id"], run["id"])
        self.assertEqual(detail["instruction"], instruction)
        found = handoff.readback(
            [{"id": "worker-log", "kind": "worker",
              "text": ("filler " * 5000) + "OMITTED_NEEDLE"}],
            query="OMITTED_NEEDLE")
        self.assertEqual(found["total"], 1)
        self.assertIn("OMITTED_NEEDLE", found["matches"][0]["preview"])

        self.store.settle_dispatch(retry["id"], "completed", {
            "id": "cr-retry", "summary": "retry done",
        })
        long_message = "QUEUE_START " + ("q" * 16000) + " QUEUE_END"
        message = self.store.enqueue_message(run["id"], {
            "target": retry["id"], "mode": "queue", "text": long_message,
            "providerId": "claude", "model": "claude-opus-4-1",
            "effort": "max", "handoffTokenBudget": 320,
        })
        self.assertEqual(message["text"], long_message)
        self.assertEqual(message["providerId"], "claude")
        second_handoff = self.store.record_handoff(run["id"], {
            "id": "handoff-queue-2",
            "runId": run["id"],
            "taskId": task["id"],
            "sourceDispatchId": retry["id"],
            "reason": "continue",
            "budgetTokens": 320,
            "estimatedTokens": 100,
            "fields": {"goal": "Continue safely"},
        })
        prepared = self.store.queue_worker_continuation(
            retry["id"], message["id"], {
                "base": "/tmp/checkpoint",
                "handoffId": second_handoff["id"],
                "handoffReason": "continue",
                "newInstruction": long_message,
                "handoffTokenBudget": 320,
                "task": {
                    "title": "Follow-up: Portable work",
                    "spec": "continue with constraints",
                    "providerId": "claude",
                    "model": "claude-opus-4-1",
                    "effort": "max",
                },
                "dispatch": {
                    "agentCmd": "printf worker",
                    "providerId": "claude",
                    "model": "claude-opus-4-1",
                    "effort": "max",
                    "keepOpen": True,
                },
            })
        follow = prepared["dispatch"]
        self.assertEqual(follow["providerId"], "claude")
        self.assertEqual(follow["model"], "claude-opus-4-1")
        self.assertEqual(follow["effort"], "max")
        self.assertTrue(follow["providerSwitched"])
        self.assertEqual(follow["handoffId"], second_handoff["id"])
        self.assertEqual(follow["newInstruction"], long_message)
        self.assertEqual(follow["handoffTokenBudget"], 320)

    def test_selection_baseline_and_queued_instruction_verbatim(self):
        run = self.store.create_run({
            "objective": "Preserve selection lineage",
            "workspaceId": "ws-1",
            "agentCmd": "printf worker",
            "providerId": "anthropic",
            "model": "claude-sonnet-4-5",
            "effort": "high",
        })
        switched = self.store.add_task(run["id"], {
            "title": "Switch provider without leaking model",
            "providerId": "openai",
        })
        first = self.store.create_dispatch(switched["id"])
        self.assertEqual(first["providerId"], "openai")
        self.assertEqual(first["model"], "")
        self.assertEqual(first["effort"], "")
        self.assertEqual(first["previousProviderId"], "anthropic")
        self.assertTrue(first["providerSwitched"])

        explicit = self.store.add_task(run["id"], {
            "title": "Explicit provider model",
            "providerId": "openai",
            "model": "gpt-5-codex",
            "effort": "xhigh",
        })
        second = self.store.create_dispatch(explicit["id"])
        self.assertEqual(second["model"], "gpt-5-codex")
        self.assertEqual(second["effort"], "xhigh")
        self.assertTrue(second["modelSwitched"])

        instruction = (
            "\n  QUEUE_START preserve leading and trailing whitespace\n"
            + ("x" * 15000) + "\nQUEUE_END  \n")
        message = self.store.enqueue_message(run["id"], {
            "target": second["id"],
            "mode": "queue",
            "text": instruction,
            "providerId": "claude",
            "model": "claude-opus-4-1",
            "effort": "max",
            "handoffTokenBudget": 512,
        })
        self.assertEqual(message["text"], instruction)
        self.assertEqual(message["providerId"], "claude")
        self.assertEqual(message["handoffTokenBudget"], 512)

    def test_host_placement_defaults_inheritance_and_retry(self):
        local_run = self.store.create_run({
            "objective": "local default",
            "workspaceId": "ws-1",
            "agentCmd": "printf worker",
        })
        local_task = self.store.add_task(local_run["id"], {"title": "Local"})
        local = self.store.create_dispatch(local_task["id"])
        self.assertEqual(local["environment"], "local")
        self.assertEqual(local["hostId"], "local")
        self.assertEqual(local["transport"], "local")

        remote_run = self.store.create_run({
            "objective": "remote default",
            "workspaceId": "ws-1",
            "agentCmd": "printf worker",
            "environment": "build",
            "hostId": "host-build",
            "transport": "lan",
        })
        first_task = self.store.add_task(
            remote_run["id"], {"title": "Inherits build host"})
        inherited = self.store.create_dispatch(first_task["id"])
        self.assertEqual(inherited["environment"], "build")
        self.assertEqual(inherited["hostId"], "host-build")
        self.assertEqual(inherited["transport"], "lan")
        self.store.settle_dispatch(inherited["id"], "failed", {"id": "cr-x"})
        retried = self.store.retry_dispatch(inherited["id"], {
            "environment": "staging",
            "on": "host-staging",
            "transport": "tailscale",
        })
        self.assertEqual(retried["environment"], "staging")
        self.assertEqual(retried["hostId"], "host-staging")
        self.assertEqual(retried["transport"], "tailscale")
        self.assertEqual(retried["retryOf"], inherited["id"])

        second_task = self.store.add_task(
            remote_run["id"], {"title": "Explicit placement override"})
        explicit = self.store.create_dispatch(second_task["id"], {
            "environment": "test",
            "hostId": "host-test",
            "transport": "lan",
        })
        self.assertEqual(explicit["environment"], "test")
        self.assertEqual(explicit["hostId"], "host-test")

    def test_host_project_setup_and_remote_sync_metadata(self):
        run = self.store.create_run({
            "objective": "remote sync",
            "workspaceId": "ws-remote",
            "agentCmd": "printf worker",
            "environment": "build",
            "hostId": "host-build",
            "transport": "lan",
        })
        task = self.store.add_task(run["id"], {"title": "Remote"})
        dispatch = self.store.create_dispatch(task["id"])
        configured = self.store.configure_dispatch_host(
            dispatch["id"], "host-build", "build", "lan",
            {"command": "printf setup", "mode": "run"})
        self.assertTrue(configured["hostSetupApplied"])
        self.assertEqual(configured["setupCommand"], "printf setup")
        self.assertEqual(configured["setupStatus"], "pending")

        explicit_task = self.store.add_task(run["id"], {
            "title": "Explicit setup",
        })
        explicit = self.store.create_dispatch(explicit_task["id"], {
            "setupCommand": "printf explicit",
            "setupMode": "run",
        })
        kept = self.store.configure_dispatch_host(
            explicit["id"], "host-build", "build", "lan",
            {"command": "printf host-setup", "mode": "run"})
        self.assertFalse(kept["hostSetupApplied"])
        self.assertEqual(kept["setupCommand"], "printf explicit")

        attached = self.store.attach_remote_run(dispatch["id"], {
            "remoteHostId": "host-build",
            "remoteJobId": "disp-remote-job",
            "remoteRunId": "run-remote",
            "remoteTaskId": "otask-remote",
            "status": "running",
        })
        self.assertEqual(attached["status"], "running")
        self.assertEqual(attached["remoteJobId"], "disp-remote-job")
        synced = self.store.sync_remote_dispatch(dispatch["id"], {
            "remoteStatus": "running",
            "remoteCodeRunId": "cr-remote",
            "remoteEvents": [{"kind": "text", "text": "remote output"}],
            "remoteOutputTail": "remote output",
            "setupStatus": "succeeded",
            "setupExecuted": True,
        })
        self.assertEqual(synced["remoteCodeRunId"], "cr-remote")
        self.assertEqual(synced["setupStatus"], "succeeded")
        self.assertTrue(synced["setupExecuted"])
        self.assertEqual(synced["remoteEvents"][0]["text"], "remote output")
        self.assertNotIn("token", synced)

        failed = self.store.mark_remote_failure(
            dispatch["id"], "remote unreachable", code="remote_host_unreachable",
            stage="remote_transport", retryable=True,
            automatic_retry=False)
        self.assertEqual(failed["status"], "failed")
        self.assertEqual(failed["failedStage"], "remote_transport")
        self.assertEqual(failed["errorDetails"]["code"],
                         "remote_host_unreachable")
        self.assertTrue(failed["errorDetails"]["retryable"])
        self.assertFalse(failed["errorDetails"]["automaticRetry"])
        self.assertEqual(failed["errorDetails"]["retryPolicy"], "manual_only")

    def test_multirun_binding_persistence_and_message_isolation(self):
        first = self.store.create_run({
            "objective": "First run", "workspaceId": "ws-1",
            "coordinatorCmd": "true", "agentCmd": "printf worker",
        })
        second = self.store.create_run({
            "objective": "Second run", "workspaceId": "ws-1",
            "coordinatorCmd": "true", "agentCmd": "printf worker",
        })
        self.store.bind_run(first["id"], ["token:multi"], "planner")
        self.store.bind_run(second["id"], ["token:multi"], "planner")
        reloaded = orchestration.OrchestrationStore(self.store.path)
        self.assertEqual(
            reloaded.current_run(["token:multi"])["id"], second["id"])
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            reloaded.bind_run("run-missing", ["token:multi"])
        self.assertEqual(raised.exception.code, "not_found")

        msg_a = reloaded.enqueue_message(first["id"], {
            "target": "coordinator", "text": "only first",
            "mode": "queue", "priority": "high",
        })
        msg_b = reloaded.enqueue_message(second["id"], {
            "target": "coordinator", "text": "only second",
            "mode": "queue", "priority": "urgent",
        })
        note_a = reloaded.add_message(first["id"], {
            "type": "note", "subject": "A", "body": "alpha",
        })
        note_b = reloaded.add_message(second["id"], {
            "type": "note", "subject": "B", "body": "beta",
        })
        self.assertEqual(
            [row["id"] for row in reloaded.list_queue(first["id"])],
            [msg_a["id"]])
        self.assertEqual(
            [row["id"] for row in reloaded.list_queue(second["id"])],
            [msg_b["id"]])
        first_messages = reloaded.list_messages(first["id"])
        second_messages = reloaded.list_messages(second["id"])
        self.assertIn(note_a["id"], [row["id"] for row in first_messages])
        self.assertNotIn(note_b["id"], [row["id"] for row in first_messages])
        self.assertIn(note_b["id"], [row["id"] for row in second_messages])
        self.assertNotIn(note_a["id"], [row["id"] for row in second_messages])
        self.assertTrue(all(
            row["runId"] == first["id"] for row in first_messages))
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            reloaded.enqueue_message(second["id"], {
                "target": "coordinator", "text": "cross-run reply",
                "parentMessageId": msg_a["id"], "mode": "queue",
            })
        self.assertEqual(raised.exception.code, "parent_not_found")

        marked = reloaded.mark_messages_read(
            first["id"], all_messages=True, actor="planner")
        self.assertEqual(marked["unreadCount"], 0)
        self.assertEqual(
            reloaded.unread_counts(second["id"])["unreadCount"], 1)
        self.assertEqual(
            reloaded.get_queue_message(second["id"], msg_b["id"])["read"],
            False)
        self.assertEqual(
            reloaded.snapshot(first["id"])["queue"][0]["id"], msg_a["id"])
        self.assertNotIn(
            msg_b["id"],
            [row["id"] for row in reloaded.snapshot(first["id"])["queue"]])

        reloaded.remove_run(second["id"], "planner")
        active = reloaded.list_runs()
        self.assertNotIn(second["id"], [row["id"] for row in active])
        self.assertIsNone(reloaded.current_run(["token:multi"]))
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            reloaded.bind_run(second["id"], ["token:multi"])
        self.assertEqual(
            (raised.exception.code, raised.exception.status),
            ("run_removed", 404))
        archived = reloaded.list_runs(include_removed=True)
        self.assertIn(second["id"], [row["id"] for row in archived])

    def test_routed_broadcasts_targets_are_live_scoped_and_deterministic(self):
        other = self.store.create_run({
            "objective": "Other run", "workspaceId": "ws-1",
            "agentCmd": "printf other", "agentName": "reviewer",
        })
        other_task = self.store.add_task(other["id"], {"title": "Other"})
        other_dispatch = self.store.create_dispatch(other_task["id"])

        run = self.store.create_run({
            "objective": "Routed run", "workspaceId": "ws-1",
            "agentCmd": "printf worker", "agentName": "worker",
            "concurrency": 4,
        })

        def dispatch(title, agent, branch="", worktree=""):
            task = self.store.add_task(run["id"], {"title": title})
            row = self.store.create_dispatch(
                task["id"], {"agentName": agent})
            if branch or worktree:
                self.store.attach_code_run(row["id"], {
                    "id": "cr-" + row["id"], "branch": branch,
                    "worktree": worktree,
                })
            return task, self.store.public_dispatch(
                self.store._dispatch(row["id"]))

        _, running = dispatch(
            "running", "reviewer", "ao/reviewer", "/tmp/reviewer")
        idle_task, idle = dispatch("idle", "reviewer")
        self.store.attach_code_run(idle["id"], {
            "id": "cr-idle", "branch": "ao/idle",
            "worktree": "/tmp/idle",
        })
        self.store.create_gate(idle_task["id"], {"question": "Need input?"})
        _, other_agent = dispatch(
            "other", "builder", "ao/builder", "/tmp/builder")
        _, completed = dispatch(
            "completed", "reviewer", "ao/reviewer", "/tmp/reviewer")
        self.store.settle_dispatch(completed["id"], "completed", {
            "id": "cr-completed", "diff": "x", "claim": {"summary": "done"},
        })
        _, failed = dispatch("failed", "reviewer", "ao/failed", "/tmp/failed")
        self.store.settle_dispatch(failed["id"], "failed", {
            "id": "cr-failed", "error": "boom",
        })
        _, stopped = dispatch("stopped", "reviewer", "ao/stopped", "/tmp/stopped")
        self.store.settle_dispatch(stopped["id"], "stopped", {
            "id": "cr-stopped", "error": "stopped",
        })
        _, released = dispatch(
            "released", "reviewer", "ao/released", "/tmp/released")
        raw_released = self.store._dispatch(released["id"])
        raw_released["released"] = True
        raw_released["releasedAt"] = "2026-12-15T00:00:00Z"
        self.store._save()

        expected_live = [running["id"], idle["id"], other_agent["id"]]
        all_route = self.store.resolve_message_route(run["id"], "@all")
        self.assertEqual(all_route["targetIds"], expected_live)
        self.assertEqual(
            set(all_route["excludedTargetIds"]),
            {completed["id"], failed["id"], stopped["id"], released["id"]})

        idle_route = self.store.resolve_message_route(run["id"], "@idle")
        self.assertEqual(idle_route["targetIds"], [idle["id"]])
        agent_route = self.store.resolve_message_route(
            run["id"], "@agent:reviewer")
        self.assertEqual(
            agent_route["targetIds"], [running["id"], idle["id"]])
        branch_route = self.store.resolve_message_route(
            run["id"], "@worktree:ao/reviewer")
        self.assertEqual(branch_route["targetIds"], [running["id"]])
        path_route = self.store.resolve_message_route(
            run["id"], {"kind": "worktree", "path": "/tmp/reviewer/"})
        self.assertEqual(path_route["targetIds"], [running["id"]])
        explicit_agent = self.store.resolve_message_route(
            run["id"], {"kind": "agent", "name": "reviewer"})
        self.assertEqual(
            explicit_agent["targetIds"], [running["id"], idle["id"]])
        self.assertNotIn(
            other_dispatch["id"], agent_route["targetIds"])
        self.assertNotIn(
            other_dispatch["id"], branch_route["targetIds"])
        self.assertNotIn(
            other_dispatch["id"], all_route["targetIds"])

        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.resolve_message_route(
                run["id"], "@agent:missing", require_match=True)
        self.assertEqual(raised.exception.code, "route_no_match")
        self.assertEqual(raised.exception.status, 404)
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.resolve_message_route(run["id"], "@nobody")
        self.assertEqual(raised.exception.code, "bad_route")

        batch = self.store.enqueue_routed_messages(run["id"], {
            "route": "@agent:reviewer", "text": "fan out",
            "mode": "queue", "priority": "high",
            "requestId": "routed-replay",
        })
        self.assertEqual(
            [row["target"] for row in batch["messages"]],
            [running["id"], idle["id"]])
        self.assertEqual(
            [row["order"] for row in batch["messages"]], [1, 2])
        self.assertTrue(batch["broadcastId"])
        self.assertTrue(all(
            row["priority"] == "high" and
            row["threadId"] == batch["messages"][0]["threadId"]
            for row in batch["messages"]))
        replay = self.store.enqueue_routed_messages(run["id"], {
            "route": "@agent:reviewer", "text": "fan out",
            "mode": "queue", "priority": "high",
            "requestId": "routed-replay",
        })
        self.assertTrue(replay["replayed"])
        self.assertEqual(
            [row["id"] for row in replay["messages"]],
            [row["id"] for row in batch["messages"]])
        self.assertEqual(len(self.store.list_queue(run["id"])), 2)

        everyone = self.store.enqueue_routed_messages(run["id"], {
            "target": "@all", "text": "live only", "mode": "queue",
        })
        self.assertEqual(
            [row["target"] for row in everyone["messages"]], expected_live)
        queued_targets = {
            row["target"] for row in self.store.list_queue(run["id"])}
        self.assertNotIn(completed["id"], queued_targets)
        self.assertNotIn(failed["id"], queued_targets)
        self.assertNotIn(stopped["id"], queued_targets)
        self.assertNotIn(released["id"], queued_targets)
        self.assertNotIn(other_dispatch["id"], queued_targets)

    def test_priority_thread_unread_and_queue_compatibility(self):
        run = self.store.create_run({
            "objective": "Priority mailbox", "workspaceId": "ws-1",
            "coordinatorCmd": "true", "agentCmd": "printf worker",
        })
        low = self.store.enqueue_message(run["id"], {
            "target": "coordinator", "text": "low", "mode": "queue",
            "priority": "low",
        })
        normal = self.store.enqueue_message(run["id"], {
            "target": "coordinator", "text": "normal", "mode": "queue",
            "priority": "normal",
        })
        high = self.store.enqueue_message(run["id"], {
            "target": "coordinator", "text": "high", "mode": "queue",
            "priority": "high",
        })
        urgent = self.store.enqueue_message(run["id"], {
            "target": "coordinator", "text": "urgent", "mode": "queue",
            "priority": "urgent",
        })
        urgent_two = self.store.enqueue_message(run["id"], {
            "target": "coordinator", "text": "urgent two", "mode": "queue",
            "priority": "urgent",
        })
        ordered = self.store.list_queue(run["id"], target="coordinator")
        self.assertEqual(
            [row["id"] for row in ordered],
            [urgent["id"], urgent_two["id"], high["id"],
             normal["id"], low["id"]])
        self.assertEqual(
            [row["id"] for row in self.store.pending_queue_messages(
                run["id"], priority=True)],
            [row["id"] for row in ordered])
        self.assertEqual(
            [event.get("messageId")
             for event in self.store.pending_coordinator_events(run["id"])],
            [row["id"] for row in ordered])

        reply = self.store.enqueue_message(run["id"], {
            "target": "coordinator", "text": "reply",
            "parentMessageId": low["id"], "mode": "queue",
        })
        self.assertEqual(reply["threadId"], low["threadId"])
        self.assertEqual(reply["parentMessageId"], low["id"])
        explicit = self.store.enqueue_message(run["id"], {
            "target": "coordinator", "text": "thread root",
            "threadId": "thread-custom", "mode": "queue",
        })
        child = self.store.enqueue_message(run["id"], {
            "target": "coordinator", "text": "thread child",
            "parentMessageId": explicit["id"], "mode": "queue",
        })
        self.assertEqual(child["threadId"], "thread-custom")
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.enqueue_message(run["id"], {
                "target": "coordinator", "text": "wrong thread",
                "parentMessageId": explicit["id"],
                "threadId": "thread-other", "mode": "queue",
            })
        self.assertEqual(raised.exception.code, "thread_mismatch")
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.enqueue_message(run["id"], {
                "target": "coordinator", "text": "bad priority",
                "priority": "critical", "mode": "queue",
            })
        self.assertEqual(raised.exception.code, "bad_priority")

        before = self.store.unread_counts(run["id"])
        self.assertEqual(before["unreadCount"], 8)
        mailbox = self.store.list_mailbox(
            run["id"], thread_id="thread-custom")
        self.assertEqual(
            [row["id"] for row in mailbox["messages"]],
            [explicit["id"], child["id"]])
        marked_one = self.store.mark_messages_read(
            run["id"], message_id=low["id"], actor="planner")
        self.assertEqual(marked_one["updated"], 1)
        self.assertEqual(marked_one["unreadCount"], 7)
        marked_thread = self.store.mark_messages_read(
            run["id"], thread_id="thread-custom", actor="planner")
        self.assertEqual(marked_thread["updated"], 2)
        self.assertEqual(marked_thread["unreadCount"], 5)
        marked_all = self.store.mark_messages_read(
            run["id"], all_messages=True, actor="planner")
        self.assertEqual(marked_all["unreadCount"], 0)
        # Five queued mailbox messages and the legacy "Run created" note.
        self.assertEqual(len(marked_all["messageIds"]), 6)

        reloaded = orchestration.OrchestrationStore(self.store.path)
        rows = reloaded.list_queue(run["id"], target="coordinator")
        self.assertEqual(
            [row["priority"] for row in rows],
            ["urgent", "urgent", "high", "normal", "normal", "normal",
             "normal", "low"])
        self.assertTrue(all(row["read"] and row["readAt"] for row in rows))
        self.assertEqual(reloaded.unread_counts(run["id"])["unreadCount"], 0)
        delivered = reloaded.begin_queue_delivery(run["id"], urgent["id"])
        self.assertEqual(delivered["status"], "delivering")
        finished = reloaded.complete_queue_delivery(
            run["id"], urgent["id"], action="coordinator_turn")
        self.assertEqual(finished["status"], "delivered")

    def test_auto_release_schedule_keep_open_due_and_continuation_guard(self):
        run = self.store.create_run({
            "objective": "auto release", "workspaceId": "ws-1",
            "agentCmd": "printf worker", "autoReleaseSeconds": 60,
        })
        task = self.store.add_task(run["id"], {
            "title": "Task policy",
            "autoReleaseSeconds": 5,
        })
        dispatch = self.store.create_dispatch(task["id"])
        self.assertEqual(dispatch["autoReleaseSeconds"], 5)
        self.assertEqual(dispatch["autoReleaseSource"],
                         "task:autoReleaseSeconds")
        self.assertEqual(dispatch["autoReleaseAt"], "")
        self.assertEqual(
            self.store.due_auto_release_candidates(now_epoch=10 ** 12), [])

        settled = self.store.settle_dispatch(dispatch["id"], "completed", {
            "id": "cr-release", "worktree": "/tmp/release",
            "branch": "ao/release", "claim": {"summary": "done"},
        })
        self.assertEqual(settled["releaseState"], "scheduled")
        self.assertTrue(settled["autoReleaseAt"])
        due = orchestration._parse_utc_timestamp(
            settled["autoReleaseAt"]).timestamp()
        self.assertEqual(
            self.store.due_auto_release_candidates(now_epoch=due - 1), [])
        due_rows = self.store.due_auto_release_candidates(now_epoch=due + 1)
        self.assertEqual([row["id"] for row in due_rows], [dispatch["id"]])

        kept = self.store.configure_dispatch_lifecycle(
            dispatch["id"], {"keepOpen": True}, actor="tester")
        self.assertTrue(kept["keepOpen"])
        self.assertEqual(kept["releaseState"], "retained")
        self.assertEqual(kept["releaseRetainReason"], "keep_open")
        self.assertEqual(kept["autoReleaseAt"], settled["autoReleaseAt"])
        self.assertEqual(
            self.store.due_auto_release_candidates(now_epoch=due + 3600), [])

        resumed = self.store.configure_dispatch_lifecycle(
            dispatch["id"], {"keepOpen": False}, actor="tester")
        self.assertFalse(resumed["keepOpen"])
        self.assertEqual(resumed["releaseState"], "scheduled")
        self.assertEqual(
            [row["id"] for row in self.store.due_auto_release_candidates(
                now_epoch=due + 1)],
            [dispatch["id"]])

        released, already = self.store.mark_dispatch_released(
            dispatch["id"], mode="manual", reason="cleanup",
            actor="tester", proof={"confirmed": True},
            worktree={
                "state": "retained", "released": False,
                "reason": "uncommitted_changes",
            })
        self.assertFalse(already)
        self.assertTrue(released["released"])
        self.assertEqual(released["releaseState"], "released")
        self.assertEqual(released["worktreeState"], "retained")
        self.assertEqual(released["worktreeRetainReason"],
                         "uncommitted_changes")
        self.assertTrue(released["lifecycle"]["destroyed"])
        again, already_again = self.store.mark_dispatch_released(
            dispatch["id"], mode="auto", reason="different")
        self.assertTrue(already_again)
        self.assertEqual(again["releasedAt"], released["releasedAt"])
        self.assertEqual(again["releaseMode"], "manual")
        self.assertEqual(
            self.store.due_auto_release_candidates(now_epoch=due + 3600), [])

        zero_task = self.store.add_task(run["id"], {
            "title": "Disabled auto release", "autoReleaseSeconds": 0,
        })
        zero = self.store.create_dispatch(zero_task["id"])
        zero = self.store.settle_dispatch(zero["id"], "failed", {})
        self.assertEqual(zero["autoReleaseAt"], "")
        self.assertEqual(zero["releaseState"], "retained")
        self.assertEqual(zero["releaseRetainReason"],
                         "auto_release_disabled")

        absolute_task = self.store.add_task(run["id"], {
            "title": "Absolute override",
        })
        absolute = self.store.create_dispatch(absolute_task["id"], {
            "autoReleaseAt": "2000-01-01T00:00:00Z",
        })
        absolute = self.store.settle_dispatch(absolute["id"], "completed", {
            "id": "cr-absolute",
        })
        self.assertEqual(absolute["autoReleaseAt"],
                         "2000-01-01T00:00:00Z")
        self.assertEqual(absolute["autoReleaseSource"],
                         "dispatch:autoReleaseAt")
        self.store.mark_dispatch_released(
            absolute["id"], mode="auto", reason="due_absolute",
            proof={"confirmed": True},
            worktree={"state": "not_created", "released": False,
                      "reason": "no_worktree"})

        first_task = self.store.add_task(run["id"], {"title": "Continued"})
        first = self.store.create_dispatch(first_task["id"], {
            "autoReleaseSeconds": 1,
        })
        self.store.attach_code_run(first["id"], {
            "id": "cr-first", "worktree": "/tmp/first",
            "branch": "ao/first",
        })
        self.store.settle_dispatch(first["id"], "completed", {
            "id": "cr-first", "worktree": "/tmp/first",
            "branch": "ao/first",
        })
        follow_task = self.store.add_task(run["id"], {
            "title": "Continuation",
        })
        self.store.create_dispatch(follow_task["id"], {
            "continuedFromDispatchId": first["id"],
            "autoReleaseSeconds": 1,
        })
        guarded = self.store.public_dispatch(
            self.store._dispatch(first["id"]))
        self.assertEqual(guarded["autoReleaseSeconds"], 0)
        self.assertEqual(guarded["autoReleaseAt"], "")
        self.assertEqual(guarded["releaseState"], "retained")
        self.assertEqual(guarded["releaseRetainReason"], "continued")

        retry_task = self.store.add_task(run["id"], {"title": "Retry cleanup"})
        retry_dispatch = self.store.create_dispatch(retry_task["id"], {
            "autoReleaseSeconds": 1,
        })
        retry_dispatch = self.store.settle_dispatch(
            retry_dispatch["id"], "completed", {"id": "cr-retry"})
        retry_due = orchestration._parse_utc_timestamp(
            retry_dispatch["autoReleaseAt"]).timestamp()
        failed_release = self.store.mark_dispatch_release_failed(
            retry_dispatch["id"], "simulated remove failure",
            code="worktree_remove_failed",
            retry_after_epoch=retry_due + 60)
        self.assertEqual(failed_release["releaseState"], "release_failed")
        self.assertEqual(failed_release["autoReleaseError"],
                         "simulated remove failure")
        self.assertTrue(failed_release["autoReleaseRetryAt"])
        self.assertEqual(
            self.store.due_auto_release_candidates(
                now_epoch=retry_due + 1), [])
        self.assertEqual(
            [row["id"] for row in self.store.due_auto_release_candidates(
                now_epoch=retry_due + 61)],
            [retry_dispatch["id"]])

        reloaded = orchestration.OrchestrationStore(self.store.path)
        persisted = reloaded.public_dispatch(
            reloaded._dispatch(dispatch["id"]))
        self.assertEqual(persisted["releasedAt"], released["releasedAt"])
        self.assertEqual(persisted["releaseReason"], "cleanup")
        self.assertEqual(persisted["worktreeRetainReason"],
                         "uncommitted_changes")
        self.assertEqual(persisted["autoReleaseAt"],
                         settled["autoReleaseAt"])

    def test_abandon_release_and_remote_metadata_persist_across_reload(self):
        run = self.store.create_run({
            "objective": "remote lifecycle", "workspaceId": "ws-1",
            "agentCmd": "printf worker",
        })
        task = self.store.add_task(run["id"], {"title": "Remote"})
        dispatch = self.store.create_dispatch(task["id"], {
            "autoReleaseSeconds": 30,
            "environment": "gpu-box",
            "hostId": "host-1",
            "on": "gpu-box",
        })
        self.store.attach_remote_run(dispatch["id"], {
            "remoteHostId": "host-1", "remoteJobId": "job-1",
            "remoteRunId": "remote-run-1", "remoteTaskId": "remote-task-1",
            "status": "running",
        })
        self.store.sync_remote_dispatch(dispatch["id"], {
            "remoteCodeRunId": "remote-cr-1",
            "remoteCodeRun": {"id": "remote-cr-1", "status": "running"},
            "remoteStatus": "running",
        })
        settled = self.store.settle_dispatch(
            dispatch["id"], "completed", {
                "id": "", "remoteCodeRunId": "remote-cr-1",
                "worktree": "/remote/worktree", "branch": "ao/remote",
                "remoteCodeRun": {"id": "remote-cr-1", "status": "done"},
            })
        self.assertEqual(settled["remoteHostId"], "host-1")
        self.assertEqual(settled["remoteJobId"], "job-1")
        self.assertEqual(settled["remoteRunId"], "remote-run-1")
        self.assertEqual(settled["releaseState"], "scheduled")

        configured = self.store.configure_dispatch_lifecycle(
            dispatch["id"], {
                "keepOpen": True,
                "autoReleaseAt": "2030-01-01T00:00:00Z",
            }, actor="operator")
        self.assertEqual(configured["autoReleaseAt"],
                         "2030-01-01T00:00:00Z")
        self.assertEqual(configured["remoteJobId"], "job-1")
        abandoned, first_abandon = self.store.abandon_dispatch(
            dispatch["id"], reason="handoff", actor="operator")
        self.assertFalse(first_abandon)
        self.assertTrue(abandoned["abandoned"])
        self.assertTrue(abandoned["fenced"])
        self.assertEqual(abandoned["status"], "completed")
        self.assertEqual(abandoned["releasedAt"], "")
        abandoned_again, second_abandon = self.store.abandon_dispatch(
            dispatch["id"], reason="ignored")
        self.assertTrue(second_abandon)
        self.assertEqual(abandoned_again["abandonReason"], "handoff")

        released, already = self.store.mark_dispatch_released(
            dispatch["id"], mode="auto", reason="auto_release",
            actor="auto-release", proof={
                "confirmed": True, "liveness": {"state": "exited"},
            }, worktree={
                "state": "remote", "released": False,
                "reason": "remote_worktree_unmanaged",
            })
        self.assertFalse(already)
        self.assertEqual(released["remoteHostId"], "host-1")
        self.assertEqual(released["remoteJobId"], "job-1")
        self.assertEqual(released["remoteCodeRunId"], "remote-cr-1")
        self.assertEqual(released["worktreeState"], "remote")
        self.assertEqual(released["worktreeRetainReason"],
                         "remote_worktree_unmanaged")

        reloaded = orchestration.OrchestrationStore(self.store.path)
        persisted = reloaded.public_dispatch(
            reloaded._dispatch(dispatch["id"]))
        self.assertEqual(persisted["remoteHostId"], "host-1")
        self.assertEqual(persisted["remoteJobId"], "job-1")
        self.assertEqual(persisted["autoReleaseAt"],
                         "2030-01-01T00:00:00Z")
        self.assertTrue(persisted["keepOpen"])
        self.assertTrue(persisted["abandoned"])
        self.assertTrue(persisted["released"])
        self.assertEqual(persisted["worktreeState"], "remote")

        bad_task = self.store.add_task(run["id"], {"title": "Bad policy"})
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.create_dispatch(bad_task["id"], {
                "autoReleaseSeconds": -1,
            })
        self.assertEqual(raised.exception.code, "bad_auto_release_seconds")
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            self.store.create_dispatch(bad_task["id"], {
                "autoReleaseAt": "not-a-time",
            })
        self.assertEqual(raised.exception.code, "bad_auto_release_at")
        updated = self.store.update_task(bad_task["id"], {
            "autoReleaseSeconds": 9,
            "autoReleaseAt": "2031-02-03T04:05:06Z",
        })
        self.assertEqual(updated["autoReleaseSeconds"], 9)
        self.assertEqual(updated["autoReleaseAt"],
                         "2031-02-03T04:05:06Z")


if __name__ == "__main__":
    unittest.main()
