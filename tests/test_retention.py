#!/usr/bin/env python3
"""Unit tests for bounded state and log retention."""
import errno
import json
import os
import shutil
import stat
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import retention


def _mode(path):
    return stat.S_IMODE(Path(path).stat().st_mode)


class RetentionTestBase(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ao-retention-test-"))
        self.state = self.tmp / "state"
        self.logs = self.tmp / "logs"
        self.state.mkdir(mode=0o700)
        self.logs.mkdir(mode=0o700)
        self.now = "2026-12-18T12:00:00Z"

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def write_state(self, data, mode=0o600):
        path = self.state / "orchestration.json"
        path.write_text(
            json.dumps(data, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        if mode is not None:
            path.chmod(mode)
        return path

    def read_state(self):
        return json.loads(
            (self.state / "orchestration.json").read_text("utf-8"))

    def snapshot_tree(self, root):
        out = {}
        for path in sorted(Path(root).rglob("*")):
            relative = str(path.relative_to(root))
            if path.is_symlink():
                out[relative] = ("symlink", os.readlink(str(path)))
            elif path.is_dir():
                out[relative] = ("dir", None)
            else:
                out[relative] = ("file", path.read_bytes())
        return out

    @staticmethod
    def make_run(run_id, status, created_at, **extra):
        row = {
            "id": run_id,
            "objective": "Objective for " + run_id,
            "workspaceId": "ws-1",
            "status": status,
            "createdAt": created_at,
            "updatedAt": created_at,
            "coordinatorStatus": "idle",
            "coordinatorSessionActive": False,
            "coordinatorEvents": [],
            "messageQueue": [],
            "messageQueueSeq": 0,
            "removed": False,
            "archived": False,
        }
        row.update(extra)
        return row

    @staticmethod
    def make_task(task_id, run_id, created_at, status="done", **extra):
        row = {
            "id": task_id,
            "runId": run_id,
            "title": "Task " + task_id,
            "spec": "Spec " + task_id,
            "status": status,
            "deps": [],
            "dispatchIds": [],
            "winnerDispatchId": "",
            "parentTaskId": "",
            "parentDispatchId": "",
            "gateOpen": False,
            "createdAt": created_at,
            "updatedAt": created_at,
            "result": "",
            "removed": False,
        }
        row.update(extra)
        return row

    @staticmethod
    def make_dispatch(dispatch_id, run_id, task_id, created_at,
                      status="completed", **extra):
        row = {
            "id": dispatch_id,
            "runId": run_id,
            "taskId": task_id,
            "status": status,
            "agentName": "worker",
            "summary": "Summary " + dispatch_id,
            "error": "",
            "createdAt": created_at,
            "updatedAt": created_at,
            "startedAt": created_at,
            "endedAt": created_at,
            "removed": False,
            "released": False,
            "fenced": False,
            "abandoned": False,
        }
        row.update(extra)
        return row

    @staticmethod
    def make_message(message_id, run_id, created_at, *,
                     task_id="", dispatch_id="", thread_id="",
                     parent_message_id="", **extra):
        row = {
            "id": message_id,
            "runId": run_id,
            "taskId": task_id,
            "dispatchId": dispatch_id,
            "type": "note",
            "subject": "Message " + message_id,
            "body": "Body " + message_id,
            "createdAt": created_at,
            "read": True,
            "threadId": thread_id or message_id,
            "parentMessageId": parent_message_id,
        }
        row.update(extra)
        return row

    @staticmethod
    def make_gate(gate_id, run_id, task_id, dispatch_id, created_at,
                  status="resolved", **extra):
        row = {
            "id": gate_id,
            "runId": run_id,
            "taskId": task_id,
            "dispatchId": dispatch_id,
            "kind": "question",
            "question": "Question " + gate_id,
            "options": ["yes", "no"],
            "status": status,
            "resolution": "yes" if status == "resolved" else "",
            "createdAt": created_at,
            "resolvedAt": created_at if status == "resolved" else "",
            "resolvedBy": "tester" if status == "resolved" else "",
        }
        row.update(extra)
        return row

    @staticmethod
    def make_handoff(handoff_id, run_id, task_id, dispatch_id, created_at,
                     **extra):
        row = {
            "id": handoff_id,
            "runId": run_id,
            "taskId": task_id,
            "sourceDispatchId": dispatch_id,
            "createdAt": created_at,
            "summary": "Handoff " + handoff_id,
        }
        row.update(extra)
        return row

    @staticmethod
    def make_queue(queue_id, run_id, created_at, *,
                   status="delivered", target="coordinator", **extra):
        row = {
            "id": queue_id,
            "runId": run_id,
            "target": target,
            "targetType": (
                "coordinator" if target == "coordinator" else "worker"),
            "mode": "queue",
            "priority": "normal",
            "status": status,
            "createdAt": created_at,
            "updatedAt": created_at,
            "deliveredAt": created_at if status == "delivered" else "",
            "deliveredToDispatchId": "",
            "deliveryDispatchId": "",
            "deliveryTaskId": "",
            "threadId": queue_id,
            "parentMessageId": "",
            "read": True,
        }
        row.update(extra)
        return row

    def add_bundle(self, data, run, label, *, task_status="done",
                   dispatch_status="completed", gate_status="resolved",
                   queue_status="delivered", queue_target="coordinator",
                   event=True, binding=False, body_repeat=0):
        created_at = run["createdAt"]
        run_id = run["id"]
        task_id = "task-" + label
        dispatch_id = "disp-" + label
        message_id = "msg-" + label
        gate_id = "gate-" + label
        handoff_id = "handoff-" + label
        queue_id = "qmsg-" + label
        payload = ("detail-" + label + " ") * body_repeat

        task = self.make_task(
            task_id, run_id, created_at, task_status,
            spec="Spec " + payload,
            dispatchIds=[dispatch_id],
            winnerDispatchId=(
                dispatch_id if dispatch_status == "completed" else ""),
            gateOpen=(gate_status == "open"),
        )
        dispatch = self.make_dispatch(
            dispatch_id, run_id, task_id, created_at, dispatch_status,
            summary="Summary " + payload,
        )
        message = self.make_message(
            message_id, run_id, created_at,
            task_id=task_id, dispatch_id=dispatch_id, body="Body " + payload,
        )
        gate = self.make_gate(
            gate_id, run_id, task_id, dispatch_id, created_at, gate_status,
            question="Question " + payload,
        )
        handoff = self.make_handoff(
            handoff_id, run_id, task_id, dispatch_id, created_at,
            summary="Handoff " + payload,
        )
        queue = self.make_queue(
            queue_id, run_id, created_at, status=queue_status,
            target=queue_target,
            deliveredToDispatchId=(
                dispatch_id if queue_target == dispatch_id else ""),
        )
        data["tasks"].append(task)
        data["dispatches"].append(dispatch)
        data["messages"].append(message)
        data["gates"].append(gate)
        data["handoffs"].append(handoff)
        run.setdefault("messageQueue", []).append(queue)
        run["messageQueueSeq"] = len(run["messageQueue"])
        if event:
            run.setdefault("coordinatorEvents", []).append({
                "id": "cev-" + label,
                "reason": "queued_message",
                "messageId": queue_id,
                "at": created_at,
            })
        if binding:
            data.setdefault("coordinatorBindings", {})[
                "handle-" + label] = run_id
        return {
            "task": task_id,
            "dispatch": dispatch_id,
            "message": message_id,
            "gate": gate_id,
            "handoff": handoff_id,
            "queue": queue_id,
        }

    def simple_state(self):
        old = self.make_run(
            "run-old", "done", "2026-01-01T00:00:00Z",
            objective="Legacy objective " * 80)
        recent = self.make_run(
            "run-recent", "running", "2026-01-02T00:00:00Z")
        data = {
            "version": 1,
            "runs": [old, recent],
            "tasks": [],
            "dispatches": [],
            "messages": [],
            "gates": [],
            "handoffs": [],
            "coordinatorBindings": {},
            "next": 7,
            "customMarker": {"keep": True},
        }
        self.add_bundle(
            data, old, "old", binding=True, body_repeat=80)
        self.add_bundle(
            data, recent, "recent",
            task_status="dispatched", dispatch_status="running",
            queue_status="queued")
        return data

    def assert_references_intact(self, data):
        runs = {
            row["id"]: row for row in data.get("runs", [])
            if isinstance(row, dict) and row.get("id")
        }
        tasks = {
            row["id"]: row for row in data.get("tasks", [])
            if isinstance(row, dict) and row.get("id")
        }
        dispatches = {
            row["id"]: row for row in data.get("dispatches", [])
            if isinstance(row, dict) and row.get("id")
        }
        messages = {
            row["id"]: row for row in data.get("messages", [])
            if isinstance(row, dict) and row.get("id")
        }
        gates = {
            row["id"]: row for row in data.get("gates", [])
            if isinstance(row, dict) and row.get("id")
        }
        handoffs = {
            row["id"]: row for row in data.get("handoffs", [])
            if isinstance(row, dict) and row.get("id")
        }
        queue = {}
        for run in runs.values():
            for row in run.get("messageQueue") or []:
                if isinstance(row, dict) and row.get("id"):
                    queue[row["id"]] = row

        def require(kind, ref_id):
            if ref_id in (None, ""):
                return
            mapping = {
                "task": tasks,
                "dispatch": dispatches,
                "message": {**messages, **queue},
                "gate": gates,
                "handoff": handoffs,
                "run": runs,
            }[kind]
            self.assertIn(ref_id, mapping,
                          "%s reference missing: %s" % (kind, ref_id))

        for run_id, run in runs.items():
            for event in run.get("coordinatorEvents") or []:
                if isinstance(event, dict):
                    require("message", event.get("messageId"))
            for row in run.get("messageQueue") or []:
                require("run", row.get("runId") or run_id)
                target = row.get("target")
                if target not in (None, "", "coordinator"):
                    require("dispatch", target)
                for key in (
                        "deliveryTaskId", "deliveredToDispatchId",
                        "deliveryDispatchId"):
                    kind = "task" if key == "deliveryTaskId" else "dispatch"
                    require(kind, row.get(key))
                parent = row.get("parentMessageId")
                if parent:
                    require("message", parent)
                thread_id = row.get("threadId") or row.get("id")
                if thread_id and thread_id != row.get("id"):
                    self.assertTrue(
                        thread_id in messages or thread_id in queue or
                        any(
                            (item.get("threadId") or item.get("id")) ==
                            thread_id
                            for item in list(messages.values()) +
                            list(queue.values())
                        ),
                        "queue thread reference missing: %s" % thread_id,
                    )

        for task_id, task in tasks.items():
            require("run", task.get("runId"))
            for dep in task.get("deps") or []:
                require("task", dep)
            for key in ("parentTaskId", "followupOfTaskId"):
                require("task", task.get(key))
            for key in (
                    "parentDispatchId", "winnerDispatchId",
                    "continuationOfDispatchId"):
                require("dispatch", task.get(key))
            for dispatch_id in task.get("dispatchIds") or []:
                require("dispatch", dispatch_id)
            require("message", task.get("sourceMessageId"))
            require("handoff", task.get("handoffId"))

        for dispatch_id, dispatch in dispatches.items():
            require("run", dispatch.get("runId"))
            require("task", dispatch.get("taskId"))
            for key in (
                    "parentDispatchId", "retryOf",
                    "continuedFromDispatchId", "reuseFromDispatchId",
                    "stoppedByDispatchId"):
                require("dispatch", dispatch.get(key))
            require("handoff", dispatch.get("handoffId"))
            require("message", dispatch.get("deliveryMessageId"))

        for message_id, message in messages.items():
            require("run", message.get("runId"))
            require("task", message.get("taskId"))
            require("dispatch", message.get("dispatchId"))
            require("message", message.get("parentMessageId"))
            thread_id = message.get("threadId") or message_id
            if thread_id != message_id:
                self.assertTrue(
                    thread_id in messages or thread_id in queue or
                    any(
                        (item.get("threadId") or item.get("id")) == thread_id
                        for item in list(messages.values()) +
                        list(queue.values())
                    ),
                    "message thread reference missing: %s" % thread_id,
                )

        for gate_id, gate in gates.items():
            require("run", gate.get("runId"))
            require("task", gate.get("taskId"))
            require("dispatch", gate.get("dispatchId"))
            require("dispatch", gate.get("parentDispatchId"))

        for handoff_id, row in handoffs.items():
            require("run", row.get("runId"))
            task_id = row.get("taskId")
            if task_id != "coordinator-thread":
                require("task", task_id)
            require("dispatch", row.get("sourceDispatchId"))

        for handle, run_id in (
                data.get("coordinatorBindings") or {}).items():
            self.assertTrue(handle)
            require("run", run_id)


class OrchestrationRetentionTest(RetentionTestBase):
    def test_archives_old_terminal_runs_and_keeps_active_runs(self):
        data = {
            "version": 1,
            "runs": [
                self.make_run(
                    "run-done-old", "done", "2026-01-01T00:00:00Z"),
                self.make_run(
                    "run-removed", "removed", "2026-01-02T00:00:00Z",
                    removed=True, archived=True,
                    removedAt="2026-01-02T01:00:00Z"),
                self.make_run(
                    "run-running-old", "running",
                    "2026-01-03T00:00:00Z"),
                self.make_run(
                    "run-coord-old", "done", "2026-01-04T00:00:00Z",
                    coordinatorStatus="working"),
                self.make_run(
                    "run-done-recent", "done", "2026-01-05T00:00:00Z"),
                self.make_run(
                    "run-running-recent", "running",
                    "2026-01-06T00:00:00Z"),
            ],
            "tasks": [],
            "dispatches": [],
            "messages": [],
            "gates": [],
            "handoffs": [],
            "coordinatorBindings": {},
            "next": 100,
        }
        runs = {row["id"]: row for row in data["runs"]}
        self.add_bundle(
            data, runs["run-done-old"], "done-old", binding=True)
        self.add_bundle(
            data, runs["run-removed"], "removed", binding=True)
        self.add_bundle(
            data, runs["run-running-old"], "running-old",
            task_status="dispatched", dispatch_status="running",
            queue_status="queued", binding=True)
        self.add_bundle(
            data, runs["run-coord-old"], "coord-old")
        self.add_bundle(
            data, runs["run-done-recent"], "done-recent")
        self.add_bundle(
            data, runs["run-running-recent"], "running-recent",
            task_status="dispatched", dispatch_status="running",
            queue_status="queued")
        self.write_state(data)

        policy = {
            "keepRuns": 2,
            "keepTasks": 100,
            "keepDispatches": 100,
            "keepMessages": 100,
            "keepQueue": 100,
        }
        report = retention.archive_orchestration_state(
            self.state, policy=policy, now=self.now)

        self.assertTrue(report["ok"])
        self.assertTrue(report["changed"])
        self.assertEqual(report["archivedRuns"], 2)
        self.assertEqual(report["archivedTasks"], 2)
        self.assertEqual(report["archivedDispatches"], 2)
        self.assertEqual(report["archivedMessages"], 2)
        self.assertEqual(report["archivedGates"], 2)
        self.assertEqual(report["archivedHandoffs"], 2)
        self.assertEqual(report["archivedQueue"], 2)
        self.assertEqual(report["keptRuns"], 4)
        self.assertGreaterEqual(report["skippedByKind"]["runs"], 2)
        self.assertTrue(any(
            key in report["skipReasons"]
            for key in ("active_run", "active_dispatch")))
        self.assertIn("coordinator_working", report["skipReasons"])
        self.assertTrue(Path(report["archivePath"]).is_file())

        live = self.read_state()
        live_runs = {row["id"]: row for row in live["runs"]}
        self.assertEqual(
            set(live_runs),
            {
                "run-running-old", "run-coord-old",
                "run-done-recent", "run-running-recent",
            },
        )
        self.assertEqual(
            {row["id"] for row in live["tasks"]},
            {
                "task-running-old", "task-coord-old",
                "task-done-recent", "task-running-recent",
            },
        )
        self.assertIn("handle-running-old", live["coordinatorBindings"])
        self.assertNotIn("handle-done-old", live["coordinatorBindings"])
        self.assertEqual(
            live_runs["run-running-old"]["messageQueue"][0]["id"],
            "qmsg-running-old")
        self.assert_references_intact(live)

        archive = json.loads(Path(report["archivePath"]).read_text("utf-8"))
        self.assertEqual(
            {row["id"] for row in archive["runs"]},
            {"run-done-old", "run-removed"},
        )
        self.assertIn(
            "run-done-old",
            [row["id"] for row in archive["runs"]],
        )
        self.assertEqual(
            archive["coordinatorBindings"],
            {
                "handle-done-old": "run-done-old",
                "handle-removed": "run-removed",
            },
        )
        self.assertEqual(
            {row["id"] for row in archive["tasks"]},
            {"task-done-old", "task-removed"},
        )

    def test_caps_rows_with_reference_closure_and_is_idempotent(self):
        run = self.make_run(
            "run-live", "running", "2026-02-01T00:00:00Z")
        data = {
            "version": 1,
            "runs": [run],
            "tasks": [
                self.make_task(
                    "task-old", "run-live", "2026-02-01T01:00:00Z",
                    dispatchIds=["disp-old"]),
                self.make_task(
                    "task-target", "run-live", "2026-02-01T02:00:00Z",
                    dispatchIds=["disp-target-old", "disp-target-new"],
                    winnerDispatchId="disp-target-new"),
                self.make_task(
                    "task-newer", "run-live", "2026-02-01T03:00:00Z"),
            ],
            "dispatches": [
                self.make_dispatch(
                    "disp-old", "run-live", "task-old",
                    "2026-02-01T01:10:00Z"),
                self.make_dispatch(
                    "disp-target-old", "run-live", "task-target",
                    "2026-02-01T02:10:00Z"),
                self.make_dispatch(
                    "disp-newer-small", "run-live", "task-newer",
                    "2026-02-01T03:10:00Z"),
                self.make_dispatch(
                    "disp-target-new", "run-live", "task-target",
                    "2026-02-01T06:10:00Z"),
            ],
            "messages": [
                self.make_message(
                    "msg-old", "run-live", "2026-02-01T01:30:00Z"),
                self.make_message(
                    "msg-root", "run-live", "2026-02-01T02:30:00Z"),
                self.make_message(
                    "msg-other", "run-live", "2026-02-01T03:30:00Z"),
                self.make_message(
                    "msg-child", "run-live", "2026-02-01T04:30:00Z",
                    thread_id="msg-root", parent_message_id="msg-root"),
                self.make_message(
                    "msg-thread", "run-live", "2026-02-01T05:10:00Z",
                    thread_id="msg-root", parent_message_id="msg-root"),
                self.make_message(
                    "msg-task", "run-live", "2026-02-01T06:10:00Z",
                    task_id="task-target", dispatch_id="disp-target-old"),
            ],
            "gates": [
                self.make_gate(
                    "gate-old", "run-live", "task-old", "disp-old",
                    "2026-02-01T01:15:00Z"),
                self.make_gate(
                    "gate-target", "run-live", "task-target",
                    "disp-target-old", "2026-02-01T02:15:00Z"),
            ],
            "handoffs": [
                self.make_handoff(
                    "handoff-old", "run-live", "task-old", "disp-old",
                    "2026-02-01T01:16:00Z"),
                self.make_handoff(
                    "handoff-target", "run-live", "task-target",
                    "disp-target-old", "2026-02-01T02:16:00Z"),
            ],
            "coordinatorBindings": {},
            "next": 50,
        }
        data["runs"][0]["messageQueue"] = [
            self.make_queue(
                "qmsg-old", "run-live", "2026-02-01T01:20:00Z"),
            self.make_queue(
                "qmsg-active", "run-live", "2026-02-01T02:20:00Z",
                status="queued"),
            self.make_queue(
                "qmsg-new", "run-live", "2026-02-01T06:20:00Z"),
        ]
        data["runs"][0]["messageQueueSeq"] = 3
        data["runs"][0]["coordinatorEvents"] = [{
            "id": "cev-active",
            "reason": "queued_message",
            "messageId": "qmsg-active",
            "at": "2026-02-01T02:20:00Z",
        }]
        self.write_state(data)

        policy = {
            "keepRuns": 5,
            "keepTasks": 1,
            "keepDispatches": 1,
            "keepMessages": 2,
            "keepQueue": 1,
        }
        report = retention.archive_orchestration_state(
            self.state, policy=policy, now=self.now)
        live = self.read_state()

        self.assertEqual(
            {row["id"] for row in live["tasks"]},
            {"task-target", "task-newer"},
        )
        self.assertEqual(
            {row["id"] for row in live["dispatches"]},
            {"disp-target-old", "disp-target-new"},
        )
        self.assertEqual(
            {row["id"] for row in live["messages"]},
            {"msg-root", "msg-thread", "msg-task"},
        )
        self.assertEqual(
            {row["id"] for row in live["gates"]}, {"gate-target"})
        self.assertEqual(
            {row["id"] for row in live["handoffs"]},
            {"handoff-target"},
        )
        self.assertEqual(
            [row["id"] for row in live["runs"][0]["messageQueue"]],
            ["qmsg-active", "qmsg-new"],
        )
        self.assert_references_intact(live)
        self.assertEqual(report["archivedTasks"], 1)
        self.assertEqual(report["archivedDispatches"], 2)
        self.assertEqual(report["archivedMessages"], 3)
        self.assertEqual(report["archivedQueue"], 1)
        self.assertEqual(report["archivedGates"], 1)
        self.assertEqual(report["archivedHandoffs"], 1)
        self.assertGreaterEqual(report["skippedByKind"]["tasks"], 1)
        self.assertGreaterEqual(report["skippedByKind"]["dispatches"], 1)
        self.assertGreaterEqual(report["skippedByKind"]["messages"], 1)
        self.assertGreaterEqual(report["skippedByKind"]["queue"], 1)
        self.assertIn("reference_integrity", report["skipReasons"])
        self.assertIn("thread_integrity", report["skipReasons"])
        self.assertIn("active_queue", report["skipReasons"])

        archive = json.loads(Path(report["archivePath"]).read_text("utf-8"))
        self.assertEqual(
            {row["id"] for row in archive["tasks"]}, {"task-old"})
        self.assertEqual(
            {row["id"] for row in archive["dispatches"]},
            {"disp-old", "disp-newer-small"},
        )
        self.assertEqual(
            {row["id"] for row in archive["messages"]},
            {"msg-old", "msg-other", "msg-child"},
        )
        self.assertEqual(
            {row["id"] for row in archive["gates"]}, {"gate-old"})
        self.assertEqual(
            {row["id"] for row in archive["handoffs"]},
            {"handoff-old"},
        )
        self.assertEqual(
            {row["id"] for row in archive["queue"]}, {"qmsg-old"})

        before = (self.state / "orchestration.json").read_bytes()
        second = retention.archive_orchestration_state(
            self.state, policy=policy, now=self.now)
        self.assertFalse(second["changed"])
        self.assertEqual(second["archivedRuns"], 0)
        self.assertEqual(second["archivedTasks"], 0)
        self.assertEqual(second["archivedDispatches"], 0)
        self.assertEqual(second["archivedMessages"], 0)
        self.assertEqual(second["archivedQueue"], 0)
        self.assertEqual(second["bytesBefore"], len(before))
        self.assertEqual(second["bytesAfter"], len(before))
        self.assertIsNone(second["archivePath"])
        self.assertEqual(
            (self.state / "orchestration.json").read_bytes(), before)

    def test_cross_run_reference_is_kept_conservatively(self):
        old = self.make_run(
            "run-old", "done", "2026-01-01T00:00:00Z")
        new = self.make_run(
            "run-new", "running", "2026-01-02T00:00:00Z")
        data = {
            "version": 1,
            "runs": [old, new],
            "tasks": [
                self.make_task(
                    "task-old", "run-old", "2026-01-01T00:00:00Z"),
                self.make_task(
                    "task-new", "run-new", "2026-01-02T00:00:00Z",
                    continuationOfDispatchId="disp-old",
                    parentTaskId="task-missing"),
            ],
            "dispatches": [
                self.make_dispatch(
                    "disp-old", "run-old", "task-old",
                    "2026-01-01T00:00:00Z"),
            ],
            "messages": [],
            "gates": [],
            "handoffs": [],
            "coordinatorBindings": {},
        }
        self.write_state(data)
        report = retention.archive_orchestration_state(
            self.state,
            policy={"keepRuns": 1, "keepTasks": 10, "keepDispatches": 10},
            now=self.now,
        )
        self.assertEqual(report["archivedRuns"], 0)
        self.assertIn("reference_integrity", report["skipReasons"])
        self.assertIn("unresolved_reference", report["skipReasons"])
        live = self.read_state()
        self.assertEqual(
            {row["id"] for row in live["runs"]}, {"run-old", "run-new"})
        live_new = next(
            row for row in live["tasks"] if row["id"] == "task-new")
        self.assertEqual(
            live_new["continuationOfDispatchId"], "disp-old")
        self.assertEqual(live_new["parentTaskId"], "task-missing")
        self.assertTrue(any(
            row["id"] == "disp-old" for row in live["dispatches"]))

    def test_dry_run_permissions_atomic_replace_and_failure_safety(self):
        data = self.simple_state()
        self.write_state(data, mode=0o644)
        before_tree = self.snapshot_tree(self.state)

        policy = {
            "keepRuns": 1,
            "keepTasks": 50,
            "keepDispatches": 50,
            "keepMessages": 50,
            "keepQueue": 50,
        }
        dry = retention.archive_orchestration_state(
            self.state, policy=policy, dry_run=True, now=self.now)
        self.assertTrue(dry["dryRun"])
        self.assertTrue(dry["changed"])
        self.assertEqual(dry["archivedRuns"], 1)
        self.assertGreater(dry["bytesBefore"], dry["bytesAfter"])
        self.assertIsNone(dry["archivePath"])
        self.assertTrue(
            dry["plannedArchivePath"].startswith(
                str(self.state / "archive")))
        self.assertEqual(self.snapshot_tree(self.state), before_tree)

        calls = []
        real_replace = os.replace

        def recording_replace(source, destination):
            calls.append((str(source), str(destination)))
            real_replace(source, destination)

        with mock.patch.object(
                retention, "_atomic_replace",
                side_effect=recording_replace):
            report = retention.archive_orchestration_state(
                self.state, policy=policy, now=self.now)

        archive_path = Path(report["archivePath"])
        state_path = self.state / "orchestration.json"
        self.assertEqual(report["bytesAfter"], state_path.stat().st_size)
        self.assertEqual(_mode(state_path), 0o600)
        self.assertEqual(_mode(archive_path), 0o600)
        self.assertEqual(_mode(archive_path.parent), 0o700)
        self.assertEqual(
            [Path(destination).name for _, destination in calls],
            [archive_path.name, "orchestration.json"],
        )
        self.assertTrue(
            all(source.endswith(".tmp") for source, _ in calls))
        self.assertEqual(
            list(self.state.rglob("*.tmp")), [])
        self.assertEqual(
            list(archive_path.parent.glob("*.tmp")), [])

        # A failure while replacing the live file must leave it untouched and
        # clean up temporary files.
        self.write_state(self.simple_state(), mode=0o600)
        original = (self.state / "orchestration.json").read_bytes()

        def fail_main(source, destination):
            if Path(destination).name == "orchestration.json":
                raise OSError(errno.ENOSPC, "No space left on device")
            return real_replace(source, destination)

        with mock.patch.object(
                retention, "_atomic_replace", side_effect=fail_main):
            with self.assertRaises(OSError):
                retention.archive_orchestration_state(
                    self.state, policy=policy, now=self.now)
        self.assertEqual(
            (self.state / "orchestration.json").read_bytes(), original)
        self.assertEqual(list(self.state.rglob("*.tmp")), [])

    def test_compact_input_still_shrinks_after_archive(self):
        data = {
            "version": 1,
            "runs": [
                self.make_run(
                    "run-old", "done", "2026-01-01T00:00:00Z"),
                self.make_run(
                    "run-new", "running", "2026-01-02T00:00:00Z"),
            ],
            "tasks": [],
            "dispatches": [],
            "messages": [],
            "gates": [],
            "handoffs": [],
            "coordinatorBindings": {},
        }
        state_path = self.state / "orchestration.json"
        state_path.write_text(
            json.dumps(data, ensure_ascii=False, separators=(",", ":")),
            encoding="utf-8",
        )
        state_path.chmod(0o600)
        report = retention.archive_orchestration_state(
            self.state, policy={"keepRuns": 1}, now=self.now)
        self.assertTrue(report["changed"])
        self.assertEqual(report["archivedRuns"], 1)
        self.assertLess(report["bytesAfter"], report["bytesBefore"])
        self.assertEqual(
            state_path.stat().st_size, report["bytesAfter"])
        self.assertEqual(
            [row["id"] for row in json.loads(
                state_path.read_text("utf-8"))["runs"]],
            ["run-new"],
        )

    def test_corrupt_state_is_not_rewritten_and_apply_still_rotates_logs(self):
        raw = (
            b'{"runs": [{"id": "run-secret", "token": '
            b'"do-not-leak"}, BROKEN]}'
        )
        state_path = self.state / "orchestration.json"
        state_path.write_bytes(raw)
        state_path.chmod(0o600)

        with self.assertRaises(
                retention.CorruptOrchestrationError) as raised:
            retention.archive_orchestration_state(
                self.state, policy={"keepRuns": 1}, now=self.now)
        self.assertEqual(raised.exception.code, "corrupt_orchestration")
        self.assertIn("orchestration.json", str(raised.exception))
        self.assertIn("line", str(raised.exception))
        self.assertNotIn("do-not-leak", str(raised.exception))
        self.assertFalse((self.state / "archive").exists())
        self.assertEqual(state_path.read_bytes(), raw)

        log = self.logs / "bridge.log"
        log.write_bytes(b"x" * 200)
        log.chmod(0o600)
        report = retention.apply_retention(
            self.state,
            self.logs,
            policy={
                "keepRuns": 1,
                "logMaxBytes": 50,
                "logBackups": 2,
            },
            now=self.now,
        )
        self.assertFalse(report["ok"])
        self.assertTrue(report["errors"])
        self.assertEqual(
            report["errorDetails"][0]["code"], "corrupt_orchestration")
        self.assertEqual(state_path.read_bytes(), raw)
        self.assertTrue((self.logs / "bridge.log.1").is_file())
        self.assertEqual(report["logsRotated"], 1)

    def test_archive_contents_are_complete_and_second_run_is_noop(self):
        data = self.simple_state()
        self.write_state(data)
        policy = {
            "keepRuns": 1,
            "keepTasks": 100,
            "keepDispatches": 100,
            "keepMessages": 100,
            "keepQueue": 100,
        }
        first = retention.archive_orchestration_state(
            self.state, policy=policy, now=self.now)
        archive_path = Path(first["archivePath"])
        archive = json.loads(archive_path.read_text("utf-8"))

        self.assertEqual(archive["archivedAt"], self.now)
        self.assertEqual(archive["archiveVersion"], 1)
        self.assertEqual(archive["runs"][0]["id"], "run-old")
        self.assertEqual(
            archive["runs"][0]["messageQueue"][0]["id"], "qmsg-old")
        self.assertEqual(
            {row["id"] for row in archive["tasks"]}, {"task-old"})
        self.assertEqual(
            {row["id"] for row in archive["dispatches"]}, {"disp-old"})
        self.assertEqual(
            {row["id"] for row in archive["messages"]}, {"msg-old"})
        self.assertEqual(
            {row["id"] for row in archive["gates"]}, {"gate-old"})
        self.assertEqual(
            {row["id"] for row in archive["handoffs"]},
            {"handoff-old"},
        )
        self.assertEqual(
            {row["id"] for row in archive["queue"]}, {"qmsg-old"})
        self.assertEqual(
            archive["coordinatorBindings"],
            {"handle-old": "run-old"},
        )
        self.assertEqual(
            archive["runs"][0]["coordinatorEvents"][0]["messageId"],
            "qmsg-old",
        )
        self.assertEqual(first["archivedQueue"], 1)
        self.assertEqual(first["archivedBindings"], 1)
        self.assertEqual(first["keptRuns"], 1)

        live = self.read_state()
        self.assertEqual([row["id"] for row in live["runs"]], ["run-recent"])
        self.assertEqual(live["coordinatorBindings"], {})
        self.assertEqual(live["customMarker"], {"keep": True})
        self.assertEqual(live["next"], 7)
        self.assert_references_intact(live)

        main_before = (
            self.state / "orchestration.json").read_bytes()
        archive_before = sorted(
            path.name for path in archive_path.parent.iterdir())
        second = retention.archive_orchestration_state(
            self.state, policy=policy, now=self.now)
        self.assertFalse(second["changed"])
        self.assertEqual(second["archivedRuns"], 0)
        self.assertEqual(second["archivedTasks"], 0)
        self.assertEqual(second["archivedDispatches"], 0)
        self.assertEqual(second["archivedMessages"], 0)
        self.assertEqual(second["archivedGates"], 0)
        self.assertEqual(second["archivedHandoffs"], 0)
        self.assertEqual(second["archivedQueue"], 0)
        self.assertIsNone(second["archivePath"])
        self.assertEqual(
            (self.state / "orchestration.json").read_bytes(), main_before)
        self.assertEqual(
            sorted(path.name for path in archive_path.parent.iterdir()),
            archive_before,
        )

    def test_realistic_mixed_status_fixture_shrinks_and_preserves_shapes(self):
        runs = [
            self.make_run(
                "run-done-old", "done", "2025-12-01T00:00:00Z"),
            self.make_run(
                "run-failed-old", "failed", "2025-12-02T00:00:00Z"),
            self.make_run(
                "run-removed-old", "removed", "2025-12-03T00:00:00Z",
                removed=True, archived=True,
                removedAt="2025-12-03T01:00:00Z"),
            self.make_run(
                "run-running-old", "running", "2025-12-04T00:00:00Z"),
            self.make_run(
                "run-done-recent", "done", "2025-12-05T00:00:00Z"),
            self.make_run(
                "run-running-recent", "running",
                "2025-12-06T00:00:00Z"),
        ]
        data = {
            "version": 1,
            "runs": runs,
            "tasks": [],
            "dispatches": [],
            "messages": [],
            "gates": [],
            "handoffs": [],
            "coordinatorBindings": {},
            "next": 42,
            "customMarker": {"keep": True},
        }
        by_id = {run["id"]: run for run in runs}
        self.add_bundle(
            data, by_id["run-done-old"], "done-old",
            binding=True, body_repeat=120)
        self.add_bundle(
            data, by_id["run-failed-old"], "failed-old",
            task_status="failed", dispatch_status="failed",
            binding=True, body_repeat=120)
        self.add_bundle(
            data, by_id["run-removed-old"], "removed-old",
            binding=True, body_repeat=120)
        self.add_bundle(
            data, by_id["run-running-old"], "running-old",
            task_status="review", dispatch_status="running",
            gate_status="open", queue_status="queued",
            binding=True, body_repeat=10)
        self.add_bundle(
            data, by_id["run-done-recent"], "done-recent",
            body_repeat=10)
        self.add_bundle(
            data, by_id["run-running-recent"], "running-recent",
            task_status="dispatched", dispatch_status="running",
            queue_status="queued")
        for index in range(8):
            data["messages"].append(self.make_message(
                "msg-old-history-%d" % index,
                "run-running-old",
                "2025-12-04T%02d:10:00Z" % (index + 1),
                body="history " * 40,
            ))
        self.write_state(data)
        before_size = (self.state / "orchestration.json").stat().st_size

        policy = {
            "keepRuns": 2,
            "keepTasks": 10,
            "keepDispatches": 10,
            "keepMessages": 4,
            "keepQueue": 10,
        }
        report = retention.archive_orchestration_state(
            self.state, policy=policy, now=self.now)
        live = self.read_state()
        live_runs = {row["id"]: row for row in live["runs"]}

        self.assertEqual(
            set(live_runs),
            {"run-running-old", "run-done-recent", "run-running-recent"},
        )
        self.assertEqual(live_runs["run-running-old"]["status"], "running")
        self.assertEqual(live_runs["run-done-recent"]["status"], "done")
        self.assertEqual(
            live_runs["run-running-recent"]["status"], "running")
        self.assertEqual(report["archivedRuns"], 3)
        self.assertGreater(report["archivedTasks"], 0)
        self.assertGreater(report["archivedDispatches"], 0)
        self.assertGreater(report["archivedMessages"], 0)
        self.assertGreater(report["archivedGates"], 0)
        self.assertGreater(report["archivedHandoffs"], 0)
        self.assertGreater(report["archivedQueue"], 0)
        self.assertLess(report["bytesAfter"], report["bytesBefore"])
        self.assertLess(report["bytesAfter"], before_size)
        self.assert_references_intact(live)
        self.assertEqual(live["version"], 1)
        self.assertEqual(live["next"], 42)
        self.assertEqual(live["customMarker"], {"keep": True})
        for key in (
                "runs", "tasks", "dispatches", "messages", "gates",
                "handoffs", "coordinatorBindings"):
            self.assertIn(key, live)

        archive = json.loads(Path(report["archivePath"]).read_text("utf-8"))
        archive_statuses = {row["status"] for row in archive["runs"]}
        self.assertEqual(
            archive_statuses, {"done", "failed", "removed"})
        for key in (
                "runs", "tasks", "dispatches", "messages", "gates",
                "handoffs", "queue", "coordinatorBindings"):
            self.assertIn(key, archive)
        self.assert_references_intact(live)


class LogRetentionTest(RetentionTestBase):
    def test_rotate_log_file_bounds_backups_and_skips_non_regular(self):
        missing = self.logs / "missing.log"
        report = retention.rotate_log_file(missing, 10, backups=3)
        self.assertFalse(report["rotated"])
        self.assertEqual(report["reason"], "missing")
        self.assertFalse(missing.exists())

        log = self.logs / "bridge.log"
        log.write_bytes(b"")
        log.chmod(0o600)
        report = retention.rotate_log_file(log, 10, backups=3)
        self.assertFalse(report["rotated"])
        self.assertEqual(report["reason"], "empty")
        self.assertFalse((self.logs / "bridge.log.1").exists())

        log.write_bytes(b"small")
        os.chmod(str(log), 0o600)
        report = retention.rotate_log_file(log, 10, backups=3)
        self.assertFalse(report["rotated"])
        self.assertEqual(report["reason"], "below_limit")
        self.assertEqual(log.read_bytes(), b"small")
        self.assertEqual(_mode(log), 0o600)

        for index, content in enumerate((b"A" * 20, b"B" * 20,
                                         b"C" * 20, b"D" * 20)):
            log.write_bytes(content)
            os.chmod(str(log), 0o600)
            calls = []
            real_replace = os.replace

            def recording_replace(source, destination):
                calls.append((Path(source).name, Path(destination).name))
                real_replace(source, destination)

            with mock.patch.object(
                    retention, "_atomic_replace",
                    side_effect=recording_replace):
                report = retention.rotate_log_file(log, 10, backups=3)
            self.assertTrue(report["rotated"], index)
            self.assertFalse(log.exists())
            self.assertEqual(_mode(self.logs / "bridge.log.1"), 0o600)
            self.assertTrue(calls)
            self.assertEqual(calls[-1][1], "bridge.log.1")

        self.assertEqual(
            (self.logs / "bridge.log.1").read_bytes(), b"D" * 20)
        self.assertEqual(
            (self.logs / "bridge.log.2").read_bytes(), b"C" * 20)
        self.assertEqual(
            (self.logs / "bridge.log.3").read_bytes(), b"B" * 20)
        self.assertFalse((self.logs / "bridge.log.4").exists())

        target = self.tmp / "target.log"
        target.write_bytes(b"T" * 100)
        os.chmod(str(target), 0o600)
        link = self.logs / "linked.log"
        link.symlink_to(target)
        report = retention.rotate_log_file(link, 10, backups=3)
        self.assertFalse(report["rotated"])
        self.assertEqual(report["reason"], "symlink")
        self.assertTrue(link.is_symlink())
        self.assertEqual(target.read_bytes(), b"T" * 100)
        self.assertFalse((self.logs / "linked.log.1").exists())

        log.write_bytes(b"Z" * 50)
        report = retention.rotate_log_file(log, 10, backups=0)
        self.assertFalse(report["rotated"])
        self.assertEqual(report["reason"], "no_backups")
        self.assertEqual(log.read_bytes(), b"Z" * 50)

        folder = self.logs / "folder.log"
        folder.mkdir()
        report = retention.rotate_log_file(folder, 10, backups=3)
        self.assertFalse(report["rotated"])
        self.assertEqual(report["reason"], "not_regular")

    def test_prune_log_dir_skips_symlinks_directories_and_is_bounded(self):
        big_a = self.logs / "a.log"
        big_a.write_bytes(b"A" * 200)
        os.chmod(str(big_a), 0o600)
        small = self.logs / "b.log"
        small.write_bytes(b"small")
        empty = self.logs / "empty.log"
        empty.write_bytes(b"")
        self.logs.joinpath("notes.txt").write_bytes(b"N" * 200)
        directory = self.logs / "folder.log"
        directory.mkdir()
        outside = self.tmp / "outside.log"
        outside.write_bytes(b"O" * 200)
        link = self.logs / "link.log"
        link.symlink_to(outside)

        report = retention.prune_log_dir(
            self.logs, 100, backups=3, patterns=("*.log",))
        self.assertTrue(report["ok"])
        self.assertEqual(report["matched"], 5)
        self.assertEqual(report["processed"], 3)
        self.assertEqual(report["rotated"], 1)
        self.assertEqual(report["skippedSymlinks"], 1)
        self.assertEqual(report["skippedNonRegular"], 1)
        self.assertEqual(report["unchanged"], 2)
        self.assertTrue((self.logs / "a.log.1").is_file())
        self.assertFalse(big_a.exists())
        self.assertEqual(_mode(self.logs / "a.log.1"), 0o600)
        self.assertEqual(small.read_bytes(), b"small")
        self.assertEqual(empty.read_bytes(), b"")
        self.assertTrue(link.is_symlink())
        self.assertEqual(outside.read_bytes(), b"O" * 200)
        self.assertFalse((self.logs / "link.log.1").exists())
        self.assertTrue(directory.is_dir())
        self.assertFalse((self.logs / "notes.txt.1").exists())

        bounded = self.logs / "bounded"
        bounded.mkdir()
        for index in range(5):
            path = bounded / ("f%d.log" % index)
            path.write_bytes(b"X" * 100)
        with mock.patch.object(retention, "MAX_LOG_FILES", 2):
            report = retention.prune_log_dir(bounded, 10, backups=2)
        self.assertEqual(report["matched"], 5)
        self.assertEqual(report["considered"], 2)
        self.assertTrue(report["truncated"])
        self.assertEqual(report["unprocessed"], 3)
        self.assertEqual(report["rotated"], 2)
        self.assertTrue((bounded / "f0.log.1").exists())
        self.assertTrue((bounded / "f1.log.1").exists())
        self.assertTrue((bounded / "f2.log").exists())
        self.assertTrue((bounded / "f3.log").exists())
        self.assertTrue((bounded / "f4.log").exists())

        linked_dir = self.tmp / "logs-link"
        linked_dir.symlink_to(bounded, target_is_directory=True)
        report = retention.prune_log_dir(linked_dir, 10, backups=2)
        self.assertEqual(report["reason"], "symlink")
        self.assertEqual(report["rotated"], 0)
        self.assertTrue((bounded / "f2.log").exists())

    def test_apply_retention_combines_tasks_and_isolates_log_errors(self):
        self.write_state(self.simple_state())
        good = self.logs / "good.log"
        good.write_bytes(b"G" * 200)
        os.chmod(str(good), 0o600)
        bad = self.logs / "bad.log"
        bad.write_bytes(b"B" * 200)
        os.chmod(str(bad), 0o600)
        real_rotate = retention.rotate_log_file

        def partial_rotate(path, max_bytes, backups=3):
            if Path(path).name == "bad.log":
                raise retention.RetentionError(
                    "simulated failure", code="simulated")
            return real_rotate(path, max_bytes, backups)

        with mock.patch.object(
                retention, "rotate_log_file",
                side_effect=partial_rotate):
            report = retention.apply_retention(
                self.state,
                self.logs,
                policy={
                    "keepRuns": 1,
                    "keepTasks": 50,
                    "keepDispatches": 50,
                    "keepMessages": 50,
                    "keepQueue": 50,
                    "logMaxBytes": 50,
                    "logBackups": 2,
                },
                now=self.now,
            )

        self.assertFalse(report["ok"])
        self.assertEqual(len(report["errors"]), 1)
        self.assertIn("bad.log", report["errors"][0])
        self.assertTrue(report["state"]["ok"])
        self.assertEqual(report["archivedRuns"], 1)
        self.assertTrue(Path(report["archivePath"]).is_file())
        live = self.read_state()
        self.assertEqual([row["id"] for row in live["runs"]], ["run-recent"])
        self.assert_references_intact(live)
        self.assertTrue((self.logs / "good.log.1").is_file())
        self.assertEqual(bad.read_bytes(), b"B" * 200)
        self.assertFalse((self.logs / "bad.log.1").exists())
        self.assertEqual(report["logsRotated"], 1)
        self.assertLess(
            report["totalBytesAfter"], report["totalBytesBefore"])

    def test_apply_retention_dry_run_writes_nothing(self):
        self.write_state(self.simple_state())
        log = self.logs / "bridge.log"
        log.write_bytes(b"L" * 200)
        os.chmod(str(log), 0o600)
        state_before = self.snapshot_tree(self.state)
        logs_before = self.snapshot_tree(self.logs)

        report = retention.apply_retention(
            self.state,
            self.logs,
            policy={
                "keepRuns": 1,
                "keepTasks": 50,
                "keepDispatches": 50,
                "keepMessages": 50,
                "keepQueue": 50,
                "logMaxBytes": 50,
                "logBackups": 2,
            },
            now=self.now,
            dry_run=True,
        )
        self.assertTrue(report["ok"])
        self.assertTrue(report["dryRun"])
        self.assertEqual(report["archivedRuns"], 1)
        self.assertTrue(report["state"]["dryRun"])
        self.assertEqual(report["logsRotated"], 0)
        self.assertEqual(report["logsWouldRotate"], 1)
        self.assertLess(report["bytesAfter"], report["bytesBefore"])
        self.assertEqual(self.snapshot_tree(self.state), state_before)
        self.assertEqual(self.snapshot_tree(self.logs), logs_before)


if __name__ == "__main__":
    unittest.main()
