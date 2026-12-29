#!/usr/bin/env python3
"""Unit tests for bounded state and log retention."""
import datetime
import errno
import json
import os
import shutil
import sqlite3
import stat
import tarfile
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


class LogArchiveTest(RetentionTestBase):
    @property
    def now_epoch(self):
        return datetime.datetime(
            2026, 12, 18, 12, 0,
            tzinfo=datetime.timezone.utc).timestamp()

    def write_log(self, name, content, epoch):
        path = self.logs / name
        path.write_bytes(content)
        os.chmod(str(path), 0o600)
        os.utime(str(path), (epoch, epoch))
        return path

    def test_archive_keeps_newest_and_verifies_contents(self):
        now = self.now_epoch
        old = self.write_log("old.log", b"O" * 30, now - 300)
        mid = self.write_log("mid.log", b"M" * 40, now - 200)
        new = self.write_log("new.log", b"N" * 50, now - 100)
        archive_dir = self.tmp / "archive"
        report = retention.archive_old_logs(
            self.logs, archive_dir, keep_files=1, archive_days=0,
            now=self.now)
        self.assertTrue(report["ok"], report["errors"])
        self.assertEqual(report["matched"], 3)
        self.assertEqual(report["kept"], 1)
        self.assertEqual(report["archived"], 2)
        self.assertEqual(report["archivedBytes"], 70)
        self.assertEqual(report["wouldArchive"], 0)
        self.assertEqual(report["wouldArchiveBytes"], 0)
        self.assertFalse(old.exists())
        self.assertFalse(mid.exists())
        self.assertEqual(new.read_bytes(), b"N" * 50)
        archive_path = Path(report["archivePath"])
        self.assertEqual(
            archive_path, archive_dir / "logs-20261218T120000Z.tar.gz")
        self.assertEqual(report["plannedArchivePath"], str(archive_path))
        self.assertTrue(archive_path.is_file())
        self.assertEqual(_mode(archive_path), 0o600)
        self.assertEqual(_mode(archive_dir), 0o700)
        self.assertEqual(report["archiveBytes"], archive_path.stat().st_size)
        with tarfile.open(str(archive_path), "r:gz") as archive:
            members = {
                member.name: archive.extractfile(member).read()
                for member in archive.getmembers()
            }
        self.assertEqual(
            members, {"old.log": b"O" * 30, "mid.log": b"M" * 40})
        entries = {item["name"]: item for item in report["files"]}
        self.assertEqual(entries["old.log"]["action"], "archived")
        self.assertTrue(entries["old.log"]["removed"])
        self.assertEqual(entries["old.log"]["bytes"], 30)
        self.assertEqual(entries["mid.log"]["action"], "archived")
        self.assertTrue(entries["mid.log"]["removed"])
        self.assertEqual(entries["new.log"]["action"], "kept")
        self.assertFalse(entries["new.log"]["removed"])

        again = self.write_log("again.log", b"A" * 20, now - 400)
        second = retention.archive_old_logs(
            self.logs, archive_dir, keep_files=1, archive_days=0,
            now=self.now)
        self.assertTrue(second["ok"], second["errors"])
        self.assertEqual(
            Path(second["archivePath"]),
            archive_dir / "logs-20261218T120000Z-1.tar.gz")
        self.assertFalse(again.exists())

    def test_archive_tie_breaks_by_name_ascending(self):
        now = self.now_epoch
        first = self.write_log("a.log", b"A" * 10, now - 100)
        second = self.write_log("b.log", b"B" * 20, now - 100)
        report = retention.archive_old_logs(
            self.logs, self.tmp / "archive", keep_files=1, archive_days=0,
            now=self.now)
        self.assertTrue(report["ok"], report["errors"])
        archived = [
            item["name"] for item in report["files"]
            if item["action"] == "archived"
        ]
        self.assertEqual(archived, ["b.log"])
        self.assertTrue(first.exists())
        self.assertFalse(second.exists())

    def test_policy_defaults_aliases_and_validation(self):
        self.assertEqual(retention.DEFAULT_LOG_KEEP_FILES, 120)
        self.assertEqual(retention.DEFAULT_LOG_ARCHIVE_DAYS, 14)
        self.assertEqual(retention.DEFAULT_POLICY["logKeepFiles"], 120)
        self.assertEqual(retention.DEFAULT_POLICY["logArchiveDays"], 14)
        self.assertEqual(retention.DEFAULT_POLICY["evidenceKeepDays"], 14)
        self.assertEqual(retention.DEFAULT_EVIDENCE_KEEP_DAYS, 14)
        self.assertEqual(retention.MAX_EVIDENCE_KEEP_DAYS, 3650)
        normalized = retention._normalize_policy({
            "log_keep_files": 30, "log_archive_days": 7,
        })
        self.assertEqual(normalized["logKeepFiles"], 30)
        self.assertEqual(normalized["logArchiveDays"], 7)
        policy_json = retention._policy_json(normalized)
        self.assertEqual(policy_json["logKeepFiles"], 30)
        self.assertEqual(policy_json["logArchiveDays"], 7)
        aliased = retention._normalize_policy({
            "logArchiveKeep": 5, "logMaxAgeDays": 2,
        })
        self.assertEqual(aliased["logKeepFiles"], 5)
        self.assertEqual(aliased["logArchiveDays"], 2)
        zero = retention._normalize_policy({
            "logKeepFiles": 0, "logArchiveDays": 0,
        })
        self.assertEqual(zero["logKeepFiles"], 0)
        self.assertEqual(zero["logArchiveDays"], 0)
        evidence = retention._normalize_policy({"evidence_keep_days": 7})
        self.assertEqual(evidence["evidenceKeepDays"], 7)
        self.assertEqual(
            retention._normalize_policy(
                {"evidenceKeepDays": 99999})["evidenceKeepDays"], 3650)
        for bad in (
                {"logKeepFiles": -1}, {"logArchiveDays": -1},
                {"logKeepFiles": True}, {"logArchiveDays": "14"},
                {"evidenceKeepDays": 0}, {"evidenceKeepDays": -1},
                {"evidenceKeepDays": True}, {"evidenceKeepDays": "7"}):
            with self.assertRaises(retention.RetentionError):
                retention._normalize_policy(bad)

    def test_archive_days_archives_old_even_inside_keep_window(self):
        now = self.now_epoch
        cutoff = now - 14 * 86400
        old = self.write_log("old.log", b"O" * 15, cutoff - 1)
        edge = self.write_log("edge.log", b"E" * 10, cutoff)
        recent = self.write_log("recent.log", b"R" * 20, now - 60)
        fresh = self.write_log("fresh.log", b"F" * 25, now - 10)
        report = retention.archive_old_logs(
            self.logs, self.tmp / "archive", keep_files=10,
            archive_days=14, now=self.now)
        self.assertTrue(report["ok"], report["errors"])
        self.assertEqual(report["matched"], 4)
        self.assertEqual(report["kept"], 3)
        self.assertEqual(report["archived"], 1)
        self.assertEqual(report["archivedBytes"], 15)
        self.assertFalse(old.exists())
        for path in (edge, recent, fresh):
            self.assertTrue(path.exists())
        archived = [
            item["name"] for item in report["files"]
            if item["action"] == "archived"
        ]
        self.assertEqual(archived, ["old.log"])

    def test_archive_includes_numeric_rotation_backups(self):
        now = self.now_epoch
        keep = self.write_log("keep.log", b"K" * 10, now - 50)
        keep_backup = self.write_log("keep.log.1", b"k" * 12, now - 100)
        old = self.write_log("old.log", b"O" * 14, now - 200)
        old_one = self.write_log("old.log.1", b"1" * 16, now - 300)
        old_two = self.write_log("old.log.2", b"2" * 18, now - 400)
        archive_dir = self.tmp / "archive"
        report = retention.archive_old_logs(
            self.logs, archive_dir, keep_files=2, archive_days=0,
            now=self.now)
        self.assertTrue(report["ok"], report["errors"])
        self.assertEqual(report["matched"], 5)
        self.assertEqual(report["kept"], 2)
        self.assertEqual(report["archived"], 3)
        self.assertEqual(report["archivedBytes"], 14 + 16 + 18)
        self.assertTrue(keep.exists())
        self.assertEqual(keep.read_bytes(), b"K" * 10)
        self.assertTrue(keep_backup.exists())
        self.assertEqual(keep_backup.read_bytes(), b"k" * 12)
        self.assertFalse(old.exists())
        self.assertFalse(old_one.exists())
        self.assertFalse(old_two.exists())
        archive_path = Path(report["archivePath"])
        self.assertTrue(archive_path.is_file())
        with tarfile.open(str(archive_path), "r:gz") as archive:
            members = {
                member.name: archive.extractfile(member).read()
                for member in archive.getmembers()
            }
        self.assertEqual(members, {
            "old.log": b"O" * 14,
            "old.log.1": b"1" * 16,
            "old.log.2": b"2" * 18,
        })
        entries = {item["name"]: item for item in report["files"]}
        self.assertEqual(entries["old.log.1"]["action"], "archived")
        self.assertTrue(entries["old.log.1"]["removed"])
        self.assertEqual(entries["old.log.1"]["bytes"], 16)
        self.assertEqual(entries["old.log.2"]["action"], "archived")
        self.assertTrue(entries["old.log.2"]["removed"])
        self.assertEqual(entries["old.log.2"]["bytes"], 18)
        self.assertEqual(entries["keep.log.1"]["action"], "kept")
        self.assertFalse(entries["keep.log.1"]["removed"])

    def test_archive_days_archives_old_rotation_backup_inside_keep_window(self):
        now = self.now_epoch
        cutoff = now - 14 * 86400
        base = self.write_log("base.log", b"B" * 11, now - 10)
        old_backup = self.write_log("old.log.1", b"O" * 17, cutoff - 1)
        older = self.write_log("older.log", b"Z" * 9, cutoff - 100)
        archive_dir = self.tmp / "archive"
        report = retention.archive_old_logs(
            self.logs, archive_dir, keep_files=2, archive_days=14,
            now=self.now)
        self.assertTrue(report["ok"], report["errors"])
        self.assertEqual(report["matched"], 3)
        self.assertEqual(report["kept"], 1)
        self.assertEqual(report["archived"], 2)
        self.assertEqual(report["archivedBytes"], 17 + 9)
        self.assertTrue(base.exists())
        self.assertFalse(old_backup.exists())
        self.assertFalse(older.exists())
        with tarfile.open(str(report["archivePath"]), "r:gz") as archive:
            members = {
                member.name: archive.extractfile(member).read()
                for member in archive.getmembers()
            }
        self.assertEqual(members, {
            "old.log.1": b"O" * 17,
            "older.log": b"Z" * 9,
        })
        archived = [
            item["name"] for item in report["files"]
            if item["action"] == "archived"
        ]
        self.assertEqual(archived, ["old.log.1", "older.log"])

    def test_archive_skips_non_numeric_suffixes_and_rotation_symlinks(self):
        now = self.now_epoch
        cases = (
            ("a.log.tmp", b"tmp"),
            ("a.log.bak", b"bak"),
            ("a.log.0", b"zero"),
            ("a.log.1.gz", b"gzip"),
        )
        paths = [
            self.write_log(name, payload, now - 1000)
            for name, payload in cases
        ]
        outside = self.tmp / "outside.log.1"
        outside.write_bytes(b"X" * 21)
        os.utime(str(outside), (now - 1100, now - 1100))
        link = self.logs / "link.log.1"
        link.symlink_to(outside)
        archive_dir = self.tmp / "archive"
        report = retention.archive_old_logs(
            self.logs, archive_dir, keep_files=1, archive_days=0,
            now=self.now)
        self.assertTrue(report["ok"], report["errors"])
        self.assertEqual(report["matched"], 0)
        self.assertEqual(report["kept"], 0)
        self.assertEqual(report["archived"], 0)
        self.assertEqual(report["skippedSymlinks"], 1)
        self.assertFalse(archive_dir.exists())
        for path, (name, payload) in zip(paths, cases):
            self.assertTrue(path.exists(), name)
            self.assertEqual(path.read_bytes(), payload)
        self.assertTrue(link.is_symlink())
        self.assertEqual(outside.read_bytes(), b"X" * 21)
        for name in (
                "a.log.tmp", "a.log.bak", "a.log.0", "a.log.1.gz",
                "a.log.", "a.log.-1", "notes.txt.1", "a.log.\u00b2"):
            self.assertFalse(
                retention._log_archive_name_matches(name, ("*.log",)), name)
        for name in (
                "a.log", "a.log.1", "a.log.2", "a.log.10", "a.b.log.3",
                "a.log.01"):
            self.assertTrue(
                retention._log_archive_name_matches(name, ("*.log",)), name)
        self.assertTrue(retention._log_archive_name_matches(
            "notes.txt.2", ("*.txt",)))
        self.assertFalse(retention._log_archive_name_matches(
            "notes.txt.2", ("*.log",)))

    def test_archive_dry_run_reports_without_writing(self):
        now = self.now_epoch
        self.write_log("old.log", b"O" * 30, now - 300)
        self.write_log("mid.log", b"M" * 40, now - 200)
        self.write_log("new.log", b"N" * 50, now - 100)
        archive_dir = self.tmp / "archive"
        logs_before = self.snapshot_tree(self.logs)
        report = retention.archive_old_logs(
            self.logs, archive_dir, keep_files=1, archive_days=0,
            now=self.now, dry_run=True)
        self.assertTrue(report["ok"], report["errors"])
        self.assertTrue(report["dryRun"])
        self.assertEqual(report["wouldArchive"], 2)
        self.assertEqual(report["wouldArchiveBytes"], 70)
        self.assertEqual(report["archived"], 0)
        self.assertEqual(report["archivedBytes"], 0)
        self.assertEqual(report["archivePath"], "")
        self.assertEqual(
            report["plannedArchivePath"],
            str(archive_dir / "logs-20261218T120000Z.tar.gz"))
        self.assertFalse(archive_dir.exists())
        self.assertEqual(self.snapshot_tree(self.logs), logs_before)
        actions = [item["action"] for item in report["files"]]
        self.assertEqual(actions.count("would_archive"), 2)
        self.assertEqual(actions.count("kept"), 1)
        self.assertTrue(all(not item["removed"] for item in report["files"]))
        empty = retention.archive_old_logs(
            self.logs, archive_dir, keep_files=10, archive_days=0,
            now=self.now, dry_run=True)
        self.assertEqual(empty["wouldArchive"], 0)
        self.assertEqual(empty["plannedArchivePath"], "")
        self.assertEqual(empty["archivePath"], "")

    def test_archive_skips_symlinks_directories_and_non_matching(self):
        now = self.now_epoch
        old = self.write_log("old.log", b"O" * 30, now - 300)
        new = self.write_log("new.log", b"N" * 20, now - 100)
        outside = self.tmp / "outside.log"
        outside.write_bytes(b"X" * 30)
        os.utime(str(outside), (now - 500, now - 500))
        link = self.logs / "link.log"
        link.symlink_to(outside)
        folder = self.logs / "folder.log"
        folder.mkdir()
        notes = self.logs / "notes.txt"
        notes.write_bytes(b"notes")
        # ``new.log.1`` is a numeric rotation backup and therefore a valid
        # archive candidate; use a genuinely non-matching suffix here.
        non_matching = self.logs / "new.log.tmp"
        non_matching.write_bytes(b"R" * 30)
        os.utime(str(non_matching), (now - 600, now - 600))
        report = retention.archive_old_logs(
            self.logs, self.tmp / "archive", keep_files=1, archive_days=0,
            now=self.now)
        self.assertTrue(report["ok"], report["errors"])
        self.assertEqual(report["matched"], 2)
        self.assertEqual(report["archived"], 1)
        self.assertEqual(report["kept"], 1)
        self.assertEqual(report["skippedSymlinks"], 1)
        self.assertEqual(report["skippedNonRegular"], 1)
        self.assertFalse(old.exists())
        self.assertTrue(new.exists())
        self.assertTrue(link.is_symlink())
        self.assertEqual(outside.read_bytes(), b"X" * 30)
        self.assertTrue(folder.is_dir())
        self.assertEqual(notes.read_bytes(), b"notes")
        self.assertEqual(non_matching.read_bytes(), b"R" * 30)

    def test_archive_zero_keep_and_zero_days_is_noop(self):
        now = self.now_epoch
        first = self.write_log("a.log", b"A" * 10, now - 1000000)
        second = self.write_log("b.log", b"B" * 20, now - 100)
        archive_dir = self.tmp / "archive"
        report = retention.archive_old_logs(
            self.logs, archive_dir, keep_files=0, archive_days=0,
            now=self.now)
        self.assertTrue(report["ok"], report["errors"])
        self.assertEqual(report["matched"], 2)
        self.assertEqual(report["kept"], 2)
        self.assertEqual(report["archived"], 0)
        self.assertEqual(report["wouldArchive"], 0)
        self.assertEqual(report["archivePath"], "")
        self.assertFalse(archive_dir.exists())
        self.assertTrue(first.exists())
        self.assertTrue(second.exists())
        self.assertTrue(all(
            item["action"] == "kept" for item in report["files"]))

    def test_archive_zero_keep_files_disables_count_rule(self):
        now = self.now_epoch
        old = self.write_log("old.log", b"O" * 10, now - 15 * 86400)
        fresh = self.write_log("fresh.log", b"F" * 10, now - 10)
        report = retention.archive_old_logs(
            self.logs, self.tmp / "archive", keep_files=0, archive_days=14,
            now=self.now)
        self.assertTrue(report["ok"], report["errors"])
        self.assertEqual(report["archived"], 1)
        self.assertFalse(old.exists())
        self.assertTrue(fresh.exists())

    def test_archive_write_failure_keeps_all_originals_and_cleans_tmp(self):
        now = self.now_epoch
        old = self.write_log("old.log", b"O" * 30, now - 300)
        new = self.write_log("new.log", b"N" * 20, now - 100)
        archive_dir = self.tmp / "archive"
        with mock.patch.object(
                retention, "_write_log_archive",
                side_effect=OSError("disk full")):
            report = retention.archive_old_logs(
                self.logs, archive_dir, keep_files=1, archive_days=0,
                now=self.now)
        self.assertFalse(report["ok"])
        self.assertEqual(report["archived"], 0)
        self.assertEqual(report["archivedBytes"], 0)
        self.assertEqual(report["archivePath"], "")
        self.assertTrue(report["errors"])
        self.assertEqual(report["errorDetails"][0]["stage"], "log_archive")
        self.assertEqual(
            report["errorDetails"][0]["code"], "log_archive_failed")
        self.assertTrue(old.exists())
        self.assertTrue(new.exists())
        self.assertEqual(old.read_bytes(), b"O" * 30)
        leftovers = list(archive_dir.iterdir()) if archive_dir.exists() else []
        self.assertEqual(leftovers, [])
        self.assertTrue(all(
            item["action"] == "kept" for item in report["files"]))

    def test_archive_verify_failure_keeps_all_originals(self):
        now = self.now_epoch
        old = self.write_log("old.log", b"O" * 30, now - 300)
        new = self.write_log("new.log", b"N" * 20, now - 100)
        archive_dir = self.tmp / "archive"
        real_getmembers = retention.tarfile.TarFile.getmembers

        def mismatched_members(self):
            members = real_getmembers(self)
            for member in members:
                member.size = int(member.size) + 7
            return members

        with mock.patch.object(
                retention.tarfile.TarFile, "getmembers", mismatched_members):
            report = retention.archive_old_logs(
                self.logs, archive_dir, keep_files=1, archive_days=0,
                now=self.now)
        self.assertFalse(report["ok"])
        self.assertEqual(report["archived"], 0)
        self.assertEqual(report["archivePath"], "")
        self.assertTrue(report["errors"])
        self.assertTrue(any(
            detail.get("stage") == "log_archive" and
            detail.get("code") == "log_archive_verify_failed"
            for detail in report["errorDetails"]))
        self.assertTrue(old.exists())
        self.assertTrue(new.exists())
        self.assertEqual(old.read_bytes(), b"O" * 30)
        self.assertEqual(new.read_bytes(), b"N" * 20)
        self.assertEqual(list(archive_dir.iterdir()), [])
        self.assertTrue(all(
            item["action"] == "kept" for item in report["files"]))

    def test_archive_single_unlink_failure_continues_and_reports(self):
        now = self.now_epoch
        first = self.write_log("first.log", b"1" * 30, now - 300)
        second = self.write_log("second.log", b"2" * 40, now - 200)
        new = self.write_log("new.log", b"N" * 50, now - 100)
        archive_dir = self.tmp / "archive"
        real_unlink = os.unlink

        def flaky_unlink(path, *args, **kwargs):
            if Path(path).name == "first.log":
                raise PermissionError("denied")
            return real_unlink(path, *args, **kwargs)

        with mock.patch("os.unlink", side_effect=flaky_unlink):
            report = retention.archive_old_logs(
                self.logs, archive_dir, keep_files=1, archive_days=0,
                now=self.now)
        self.assertFalse(report["ok"])
        self.assertEqual(report["archived"], 2)
        self.assertEqual(report["archivedBytes"], 70)
        archive_path = Path(report["archivePath"])
        self.assertTrue(archive_path.is_file())
        self.assertTrue(first.exists())
        self.assertFalse(second.exists())
        self.assertTrue(new.exists())
        entries = {item["name"]: item for item in report["files"]}
        self.assertEqual(entries["first.log"]["action"], "archived")
        self.assertFalse(entries["first.log"]["removed"])
        self.assertEqual(entries["second.log"]["action"], "archived")
        self.assertTrue(entries["second.log"]["removed"])
        self.assertEqual(entries["new.log"]["action"], "kept")
        self.assertTrue(any("first.log" in str(e) for e in report["errors"]))
        self.assertTrue(any(
            detail.get("code") == "log_archive_unlink_failed"
            for detail in report["errorDetails"]))

    def test_apply_retention_archives_old_logs_with_state_and_rotation(self):
        self.write_state(self.simple_state())
        now = self.now_epoch
        big = self.write_log("big.log", b"B" * 200, now - 10)
        old1 = self.write_log("old1.log", b"1" * 50, now - 300)
        old2 = self.write_log("old2.log", b"2" * 60, now - 200)
        new = self.write_log("new.log", b"N" * 70, now - 100)
        report = retention.apply_retention(
            self.state,
            self.logs,
            policy={
                "keepRuns": 1,
                "keepTasks": 50,
                "keepDispatches": 50,
                "keepMessages": 50,
                "keepQueue": 50,
                "logMaxBytes": 100,
                "logBackups": 2,
                # The rotated ``big.log.1`` is a numeric rotation backup and
                # now occupies one slot of the keep window.
                "logKeepFiles": 2,
                "logArchiveDays": 0,
            },
            now=self.now,
        )
        self.assertTrue(report["ok"], report["errors"])
        self.assertEqual(report["archivedRuns"], 1)
        self.assertEqual(report["logsRotated"], 1)
        self.assertFalse(big.exists())
        self.assertTrue((self.logs / "big.log.1").is_file())
        self.assertFalse(old1.exists())
        self.assertFalse(old2.exists())
        self.assertTrue(new.exists())
        self.assertEqual(report["logsArchived"], 2)
        self.assertEqual(report["logsWouldArchive"], 0)
        self.assertEqual(report["logsArchivedBytes"], 110)
        self.assertEqual(report["logsWouldArchiveBytes"], 0)
        archive_path = Path(report["logArchivePath"])
        self.assertTrue(archive_path.is_file())
        self.assertEqual(report["logArchiveBytes"], archive_path.stat().st_size)
        self.assertEqual(archive_path.parent, self.state / "archive")
        self.assertTrue(archive_path.name.startswith("logs-"))
        self.assertTrue(archive_path.name.endswith(".tar.gz"))
        self.assertEqual(_mode(archive_path), 0o600)
        with tarfile.open(str(archive_path), "r:gz") as archive:
            members = {
                member.name: archive.extractfile(member).read()
                for member in archive.getmembers()
            }
        self.assertEqual(
            members, {"old1.log": b"1" * 50, "old2.log": b"2" * 60})
        per_log = report["logs"][0]["archive"]
        self.assertEqual(per_log["archived"], 2)
        self.assertEqual(per_log["archivePath"], str(archive_path))
        self.assertEqual(per_log["keepFiles"], 2)
        self.assertEqual(per_log["archiveDays"], 0)
        per_log_entries = {
            item["name"]: item for item in per_log["files"]
        }
        self.assertEqual(per_log_entries["big.log.1"]["action"], "kept")
        self.assertEqual(per_log_entries["new.log"]["action"], "kept")
        self.assertEqual(
            report["totalBytesBefore"],
            int(report["state"]["bytesBefore"]) + 380 + 110)
        self.assertEqual(
            report["totalBytesAfter"],
            int(report["state"]["bytesAfter"]) + 180 +
            archive_path.stat().st_size)
        self.assertLess(report["totalBytesAfter"], report["totalBytesBefore"])
        self.assertTrue(Path(report["archivePath"]).is_file())

    def test_apply_retention_dry_run_reports_log_archive_without_writing(self):
        self.write_state(self.simple_state())
        now = self.now_epoch
        self.write_log("old1.log", b"1" * 50, now - 300)
        self.write_log("old2.log", b"2" * 60, now - 200)
        self.write_log("new.log", b"N" * 70, now - 100)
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
                "logMaxBytes": 1000,
                "logBackups": 2,
                "logKeepFiles": 1,
                "logArchiveDays": 0,
            },
            now=self.now,
            dry_run=True,
        )
        self.assertTrue(report["ok"], report["errors"])
        self.assertTrue(report["dryRun"])
        self.assertEqual(report["logsArchived"], 0)
        self.assertEqual(report["logsWouldArchive"], 2)
        self.assertEqual(report["logsArchivedBytes"], 0)
        self.assertEqual(report["logsWouldArchiveBytes"], 110)
        self.assertEqual(report["logArchivePath"], "")
        self.assertEqual(report["logArchiveBytes"], 0)
        planned = Path(report["logs"][0]["archive"]["plannedArchivePath"])
        self.assertEqual(
            planned,
            self.state / "archive" / "logs-20261218T120000Z.tar.gz")
        self.assertFalse(planned.exists())
        self.assertFalse((self.state / "archive").exists())
        self.assertEqual(
            report["totalBytesBefore"],
            int(report["state"]["bytesBefore"]) + 180 + 110)
        self.assertEqual(
            report["totalBytesAfter"],
            int(report["state"]["bytesAfter"]) + 180)
        self.assertEqual(self.snapshot_tree(self.state), state_before)
        self.assertEqual(self.snapshot_tree(self.logs), logs_before)

    def test_apply_retention_isolates_log_archive_failures(self):
        self.write_state(self.simple_state())
        now = self.now_epoch
        big = self.write_log("big.log", b"B" * 200, now - 10)
        old = self.write_log("old.log", b"O" * 30, now - 300)
        new = self.write_log("new.log", b"N" * 20, now - 100)
        with mock.patch.object(
                retention, "archive_old_logs",
                side_effect=retention.RetentionError(
                    "simulated archive boom", code="simulated_archive")):
            report = retention.apply_retention(
                self.state,
                self.logs,
                policy={
                    "keepRuns": 1,
                    "keepTasks": 50,
                    "keepDispatches": 50,
                    "keepMessages": 50,
                    "keepQueue": 50,
                    "logMaxBytes": 100,
                    "logBackups": 2,
                    "logKeepFiles": 1,
                    "logArchiveDays": 0,
                },
                now=self.now,
            )
        self.assertFalse(report["ok"])
        self.assertEqual(report["archivedRuns"], 1)
        self.assertTrue((self.logs / "big.log.1").is_file())
        self.assertFalse(big.exists())
        self.assertTrue(old.exists())
        self.assertTrue(new.exists())
        self.assertEqual(report["logsArchived"], 0)
        self.assertEqual(report["logArchivePath"], "")
        self.assertTrue(any(
            "simulated archive boom" in str(e) for e in report["errors"]))
        self.assertTrue(any(
            detail.get("stage") == "log_archive" and
            detail.get("code") == "simulated_archive"
            for detail in report["errorDetails"]))
        per_log = report["logs"][0]
        self.assertFalse(per_log["archive"]["ok"])
        self.assertFalse(per_log["ok"])
        self.assertTrue(per_log["errors"])

    def test_apply_retention_propagates_archive_report_errors(self):
        self.write_state(self.simple_state())
        failed = {
            "ok": False,
            "logDir": str(self.logs),
            "archiveDir": str(self.state / "archive"),
            "dryRun": False,
            "keepFiles": 1,
            "archiveDays": 0,
            "matched": 2,
            "kept": 2,
            "archived": 0,
            "archivedBytes": 0,
            "wouldArchive": 0,
            "wouldArchiveBytes": 0,
            "archivePath": "",
            "plannedArchivePath": "",
            "archiveBytes": 0,
            "files": [],
            "errors": ["archive verify failed"],
            "errorDetails": [{
                "stage": "log_archive",
                "code": "log_archive_verify_failed",
                "message": "archive verify failed",
            }],
        }
        with mock.patch.object(
                retention, "archive_old_logs", return_value=failed):
            report = retention.apply_retention(
                self.state,
                self.logs,
                policy={
                    "keepRuns": 1,
                    "keepTasks": 50,
                    "keepDispatches": 50,
                    "keepMessages": 50,
                    "keepQueue": 50,
                    "logKeepFiles": 1,
                    "logArchiveDays": 0,
                },
                now=self.now,
            )
        self.assertFalse(report["ok"])
        self.assertIn("archive verify failed", report["errors"])
        self.assertTrue(any(
            detail.get("code") == "log_archive_verify_failed"
            for detail in report["errorDetails"]))
        self.assertEqual(report["logsArchived"], 0)
        self.assertFalse(report["logs"][0]["ok"])


class RetentionEvidenceIntegrationTest(RetentionTestBase):
    def create_evidence_db(self):
        path = self.state / "agent-office.db"
        connection = sqlite3.connect(str(path))
        connection.execute(
            "CREATE TABLE runs (id TEXT PRIMARY KEY, status TEXT NOT NULL)")
        connection.execute(
            "CREATE TABLE run_evidence ("
            "id TEXT PRIMARY KEY, run_id TEXT NOT NULL, kind TEXT NOT NULL, "
            "content TEXT, binary BLOB, collected_by TEXT, "
            "created_at TEXT NOT NULL)")
        connection.executemany(
            "INSERT INTO runs (id, status) VALUES (?, ?)",
            [("run-done", "done"), ("run-wait", "waiting_approval")])
        connection.executemany(
            "INSERT INTO run_evidence "
            "(id, run_id, kind, content, binary, collected_by, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            [
                ("ev-old-1", "run-done", "diff", "a" * 30, None,
                 "bridge", "2026-12-01T00:00:00Z"),
                ("ev-old-2", "run-missing", "diff", "b" * 50, None,
                 "bridge", "2026-12-02T00:00:00Z"),
                ("ev-wait", "run-wait", "diff", "c" * 70, None,
                 "bridge", "2026-12-03T00:00:00Z"),
            ])
        connection.commit()
        connection.close()
        path.chmod(0o600)
        return path

    def write_minimal_state(self):
        return self.write_state({
            "version": 1,
            "runs": [], "tasks": [], "dispatches": [], "messages": [],
            "gates": [], "handoffs": [], "coordinatorBindings": {},
        })

    def test_apply_retention_includes_evidence_in_governance_report(self):
        self.write_minimal_state()
        self.create_evidence_db()

        dry = retention.apply_retention(
            self.state, self.logs,
            policy={"evidenceKeepDays": 14},
            now=self.now, dry_run=True)
        self.assertTrue(dry["ok"], dry["errors"])
        governance = dry["governance"]
        self.assertIn("evidence", governance)
        self.assertEqual(governance["evidence"], {
            "candidates": 2,
            "wouldDelete": 2,
            "deleted": 0,
            "bytes": 80,
            "errors": [],
        })
        self.assertEqual(dry["governanceFreedBytes"], 0)
        self.assertEqual(dry["governanceWouldFreeBytes"], 80)

        applied = retention.apply_retention(
            self.state, self.logs,
            policy={"evidenceKeepDays": 14},
            now=self.now, dry_run=False)
        self.assertTrue(applied["ok"], applied["errors"])
        governance = applied["governance"]
        self.assertEqual(governance["evidence"]["deleted"], 2)
        self.assertEqual(governance["evidence"]["wouldDelete"], 0)
        self.assertEqual(governance["evidence"]["bytes"], 80)
        self.assertEqual(governance["evidence"]["errors"], [])
        self.assertEqual(applied["governanceWouldFreeBytes"], 80)
        db_reclaimed = max(
            0, governance["databases"]["bytesBefore"] -
            governance["databases"]["bytesAfter"])
        self.assertEqual(
            applied["governanceFreedBytes"], 80 + db_reclaimed)
        connection = sqlite3.connect(str(self.state / "agent-office.db"))
        try:
            remaining = [
                row[0] for row in connection.execute(
                    "SELECT id FROM run_evidence ORDER BY id")
            ]
        finally:
            connection.close()
        self.assertEqual(remaining, ["ev-wait"])

    def test_empty_governance_report_includes_evidence(self):
        for dry_run in (True, False):
            report = retention._empty_governance_report(dry_run)
            self.assertIs(report["dryRun"], dry_run)
            self.assertEqual(report["evidence"], {
                "candidates": 0,
                "wouldDelete": 0,
                "deleted": 0,
                "bytes": 0,
                "errors": [],
            })
        with mock.patch.object(
                retention.data_governance, "apply_governance",
                side_effect=RuntimeError("boom")):
            report = retention.apply_retention(
                self.state, self.logs, now=self.now, dry_run=True)
        self.assertFalse(report["ok"])
        self.assertEqual(report["governance"]["evidence"], {
            "candidates": 0,
            "wouldDelete": 0,
            "deleted": 0,
            "bytes": 0,
            "errors": [],
        })


class ApprovalArchiveTest(RetentionTestBase):
    OLD = "2026-12-01T00:00:00Z"
    FRESH = "2026-12-16T00:00:00Z"

    @property
    def now_epoch(self):
        return datetime.datetime(
            2026, 12, 18, 12, 0,
            tzinfo=datetime.timezone.utc).timestamp()

    def create_runs_db(self, rows):
        path = self.state / "agent-office.db"
        connection = sqlite3.connect(str(path))
        connection.execute(
            "CREATE TABLE runs (id TEXT PRIMARY KEY, status TEXT NOT NULL, "
            "worktree_path TEXT, started_at TEXT)")
        connection.executemany(
            "INSERT INTO runs (id, status, worktree_path, started_at) "
            "VALUES (?, ?, ?, ?)", rows)
        connection.commit()
        connection.close()
        path.chmod(0o600)
        return path

    def add_run(self, run_id, status, worktree_path, started_at):
        connection = sqlite3.connect(str(self.state / "agent-office.db"))
        try:
            connection.execute(
                "INSERT INTO runs (id, status, worktree_path, started_at) "
                "VALUES (?, ?, ?, ?)",
                (run_id, status, worktree_path, started_at))
            connection.commit()
        finally:
            connection.close()

    def write_log(self, name, content, epoch=None):
        path = self.logs / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
        path.chmod(0o600)
        if epoch is not None:
            os.utime(str(path), (epoch, epoch))
        return path

    def write_worktree_file(self, relative, content):
        path = self.state / "code" / "worktrees" / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
        path.chmod(0o600)
        return path

    def test_policy_defaults_aliases_and_validation(self):
        self.assertEqual(retention.DEFAULT_APPROVAL_LOG_ARCHIVE_DAYS, 7)
        self.assertEqual(
            retention.DEFAULT_APPROVAL_WORKTREE_ARCHIVE_DAYS, 14)
        self.assertEqual(retention.MAX_APPROVAL_ARCHIVE_DAYS, 365)
        self.assertEqual(
            retention.DEFAULT_POLICY["approvalLogArchiveDays"], 7)
        self.assertEqual(
            retention.DEFAULT_POLICY["approvalWorktreeArchiveDays"], 14)
        normalized = retention._normalize_policy({
            "approval_log_archive_days": 0,
            "approval_worktree_archive_days": 30,
        })
        self.assertEqual(normalized["approvalLogArchiveDays"], 0)
        self.assertEqual(normalized["approvalWorktreeArchiveDays"], 30)
        clamped = retention._normalize_policy({
            "approvalLogArchiveDays": 9999,
            "approvalWorktreeArchiveDays": 366,
        })
        self.assertEqual(clamped["approvalLogArchiveDays"], 365)
        self.assertEqual(clamped["approvalWorktreeArchiveDays"], 365)
        self.assertEqual(
            retention._policy_json(normalized)["approvalLogArchiveDays"], 0)
        for bad in (
                {"approvalLogArchiveDays": -1},
                {"approvalLogArchiveDays": True},
                {"approvalLogArchiveDays": "7"},
                {"approvalWorktreeArchiveDays": -1},
                {"approvalWorktreeArchiveDays": True},
                {"approvalWorktreeArchiveDays": "14"}):
            with self.assertRaises(retention.RetentionError):
                retention._normalize_policy(bad)

    def test_approval_logs_candidates_dry_run_and_archive(self):
        self.create_runs_db([
            ("run-old", "waiting_approval", "/tmp/wt/cr-x", self.OLD),
            ("run-fresh", "waiting_approval", "/tmp/wt/cr-new", self.FRESH),
            ("run-done", "done", "/tmp/wt/cr-done", self.OLD),
            ("run-running", "running", "/tmp/wt/cr-run", self.OLD),
            ("run-empty", "waiting_approval", "", self.OLD),
        ])
        agent = self.write_log("cr-x-agent.log", b"A" * 30)
        plain = self.write_log("cr-x.log", b"B" * 20)
        fresh = self.write_log("cr-new-agent.log", b"N" * 10)
        done = self.write_log("cr-done.log", b"D" * 10)
        running = self.write_log("cr-run.log", b"R" * 10)
        other = self.write_log("other.log", b"O" * 10)
        crx_only = self.write_log("cr-x0.log", b"Z" * 7)
        target = self.write_log("target.log", b"T" * 9)
        link = self.logs / "cr-x-link.log"
        os.symlink(str(target), str(link))
        directory = self.logs / "cr-x-dir.log"
        directory.mkdir()

        dry = retention.archive_approval_logs(
            self.state, self.logs, 7, now=self.now, dry_run=True)
        self.assertEqual(
            dry["candidates"], ["cr-x-agent.log", "cr-x.log"])
        self.assertEqual(dry["wouldArchive"], 2)
        self.assertEqual(dry["archived"], 0)
        self.assertEqual(dry["bytes"], 50)
        self.assertEqual(dry["archivePath"], "")
        self.assertEqual(dry["archiveBytes"], 0)
        self.assertEqual(dry["errors"], [])
        self.assertFalse((self.state / "archive").exists())
        for path in (agent, plain, fresh, done, running, other, crx_only,
                     target):
            self.assertTrue(path.exists())

        report = retention.archive_approval_logs(
            self.state, self.logs, 7, now=self.now)
        self.assertEqual(report["candidates"], ["cr-x-agent.log", "cr-x.log"])
        self.assertEqual(report["wouldArchive"], 0)
        self.assertEqual(report["archived"], 2)
        self.assertEqual(report["bytes"], 50)
        self.assertEqual(report["errors"], [])
        self.assertEqual(
            report["archivePath"],
            "archive/logs-20261218T120000Z.tar.gz")
        archive_path = self.state / report["archivePath"]
        self.assertTrue(archive_path.is_file())
        self.assertEqual(report["archiveBytes"], archive_path.stat().st_size)
        self.assertEqual(_mode(archive_path), 0o600)
        self.assertEqual(_mode(self.state / "archive"), 0o700)
        with tarfile.open(str(archive_path), "r:gz") as archive:
            members = {
                member.name: archive.extractfile(member).read()
                for member in archive.getmembers()
            }
        self.assertEqual(members, {
            "cr-x-agent.log": b"A" * 30,
            "cr-x.log": b"B" * 20,
        })
        self.assertFalse(agent.exists())
        self.assertFalse(plain.exists())
        for path in (fresh, done, running, other, crx_only, target):
            self.assertTrue(path.exists())
        self.assertTrue(link.is_symlink())
        self.assertTrue(directory.is_dir())

    def test_approval_logs_zero_days_disabled_and_missing_db(self):
        self.create_runs_db([
            ("run-old", "waiting_approval", "/tmp/wt/cr-x", self.OLD),
        ])
        log = self.write_log("cr-x-agent.log", b"A" * 30)
        disabled = retention.archive_approval_logs(
            self.state, self.logs, 0, now=self.now)
        self.assertEqual(disabled["candidates"], [])
        self.assertEqual(disabled["wouldArchive"], 0)
        self.assertEqual(disabled["archived"], 0)
        self.assertEqual(disabled["bytes"], 0)
        self.assertEqual(disabled["errors"], [])
        self.assertFalse((self.state / "archive").exists())
        self.assertTrue(log.exists())

        # Missing table, missing columns and missing database stay empty.
        (self.state / "agent-office.db").unlink()
        missing = retention.archive_approval_logs(
            self.state, self.logs, 7, now=self.now)
        self.assertEqual(missing["candidates"], [])
        self.assertEqual(missing["errors"], [])
        connection = sqlite3.connect(str(self.state / "agent-office.db"))
        connection.execute(
            "CREATE TABLE runs (id TEXT PRIMARY KEY, status TEXT)")
        connection.commit()
        connection.close()
        minimal = retention.archive_approval_logs(
            self.state, self.logs, 7, now=self.now)
        self.assertEqual(minimal["candidates"], [])
        self.assertEqual(minimal["errors"], [])
        self.assertEqual(
            retention.archive_approval_worktrees(
                self.state, 14, now=self.now)["candidates"],
            [])

        broken_path = self.state / "agent-office.db"
        broken_path.write_bytes(b"not a sqlite database")
        broken = retention.archive_approval_logs(
            self.state, self.logs, 7, now=self.now)
        self.assertEqual(broken["candidates"], [])
        self.assertTrue(broken["errors"])
        self.assertFalse((self.state / "archive").exists())
        self.assertTrue(log.exists())

    def test_approval_logs_verify_failure_keeps_originals(self):
        self.create_runs_db([
            ("run-old", "waiting_approval", "/tmp/wt/cr-x", self.OLD),
        ])
        log = self.write_log("cr-x-agent.log", b"A" * 30)
        with mock.patch.object(
                retention, "_verify_log_archive",
                side_effect=retention.RetentionError(
                    "simulated verify boom",
                    code="log_archive_verify_failed")):
            report = retention.archive_approval_logs(
                self.state, self.logs, 7, now=self.now)
        self.assertEqual(report["archived"], 0)
        self.assertEqual(report["archivePath"], "")
        self.assertEqual(report["archiveBytes"], 0)
        self.assertTrue(any(
            "simulated verify boom" in str(item)
            for item in report["errors"]))
        self.assertTrue(log.exists())
        archive_dir = self.state / "archive"
        self.assertTrue(
            not archive_dir.exists() or list(archive_dir.iterdir()) == [])

    def test_approval_worktrees_archive_exclusions_and_dry_run(self):
        worktrees = self.state / "code" / "worktrees"
        outside = self.tmp / "outside-wt"
        other_sub = self.state / "code" / "other" / "cr-other"
        for directory in (outside, other_sub):
            directory.mkdir(parents=True, exist_ok=True)
            (directory / "keep.txt").write_bytes(b"K" * 4)
        cr_old = worktrees / "cr-old"
        self.write_worktree_file("cr-old/a.txt", b"A" * 10)
        self.write_worktree_file("cr-old/sub/b.txt", b"B" * 20)
        self.write_worktree_file(
            "cr-old/normal/sub2/deep.txt", b"E" * 5)
        self.write_worktree_file(
            "cr-old/web/node_modules/x", b"X" * 30)
        self.write_worktree_file("cr-old/node_modules/y", b"Y" * 40)
        self.write_worktree_file("cr-old/.git/config", b"G" * 50)
        self.write_worktree_file("cr-old/sub/.git", b"H" * 60)
        self.write_worktree_file("cr-old/dist/a.js", b"D" * 70)
        self.write_worktree_file("cr-old/__pycache__/x.pyc", b"P" * 80)
        self.write_worktree_file("cr-old/.vite/cache", b"V" * 15)
        self.write_worktree_file(
            "cr-old/sub/node_modules/n.txt", b"Q" * 25)
        secret = self.tmp / "secret.txt"
        secret.write_bytes(b"S" * 12)
        os.symlink(str(secret), str(cr_old / "link.txt"))
        outside_dir = self.tmp / "outside-dir"
        outside_dir.mkdir()
        (outside_dir / "o.txt").write_bytes(b"O" * 6)
        os.symlink(str(outside_dir), str(cr_old / "linked-dir"))
        self.write_worktree_file("cr-new/n.txt", b"N" * 10)
        self.write_worktree_file("cr-done/d.txt", b"D" * 10)
        os.symlink(str(outside), str(worktrees / "cr-link"))

        self.create_runs_db([
            ("run-old", "waiting_approval", str(cr_old), self.OLD),
            ("run-fresh", "waiting_approval",
             str(worktrees / "cr-new"), self.FRESH),
            ("run-done", "done", str(worktrees / "cr-done"), self.OLD),
            ("run-outside", "waiting_approval", str(outside), self.OLD),
            ("run-other", "waiting_approval", str(other_sub), self.OLD),
            ("run-missing", "waiting_approval",
             str(worktrees / "cr-missing"), self.OLD),
            ("run-link", "waiting_approval",
             str(worktrees / "cr-link"), self.OLD),
        ])
        expected_total = 10 + 20 + 5 + 30 + 40 + 50 + 60 + 70 + 80 + 15 + 25
        expected_members = {
            "worktrees/cr-old/a.txt": b"A" * 10,
            "worktrees/cr-old/sub/b.txt": b"B" * 20,
            "worktrees/cr-old/normal/sub2/deep.txt": b"E" * 5,
        }

        dry = retention.archive_approval_worktrees(
            self.state, 14, now=self.now, dry_run=True)
        self.assertEqual(dry["candidates"], ["cr-old"])
        self.assertEqual(dry["wouldArchive"], 1)
        self.assertEqual(dry["archived"], 0)
        self.assertEqual(dry["bytes"], expected_total)
        self.assertEqual(dry["archivePath"], "")
        self.assertEqual(dry["archiveBytes"], 0)
        self.assertEqual(dry["errors"], [])
        self.assertFalse((self.state / "archive").exists())
        self.assertTrue(cr_old.is_dir())
        self.assertTrue((cr_old / "a.txt").is_file())

        report = retention.archive_approval_worktrees(
            self.state, 14, now=self.now)
        self.assertEqual(report["candidates"], ["cr-old"])
        self.assertEqual(report["wouldArchive"], 0)
        self.assertEqual(report["archived"], 1)
        self.assertEqual(report["bytes"], expected_total)
        self.assertEqual(report["errors"], [])
        self.assertEqual(
            report["archivePath"],
            "archive/worktrees-20261218T120000Z.tar.gz")
        archive_path = self.state / report["archivePath"]
        self.assertTrue(archive_path.is_file())
        self.assertEqual(report["archiveBytes"], archive_path.stat().st_size)
        self.assertEqual(_mode(archive_path), 0o600)
        with tarfile.open(str(archive_path), "r:gz") as archive:
            members = {
                member.name: archive.extractfile(member).read()
                for member in archive.getmembers()
            }
        self.assertEqual(members, expected_members)
        self.assertFalse(
            any("node_modules" in name or ".git" in name or
                "dist" in name or "__pycache__" in name or
                ".vite" in name or "link" in name
                for name in members))
        self.assertFalse(cr_old.exists())
        self.assertTrue(secret.exists())
        self.assertTrue((outside / "keep.txt").exists())
        self.assertTrue(other_sub.is_dir())
        self.assertTrue((worktrees / "cr-new" / "n.txt").is_file())
        self.assertTrue((worktrees / "cr-done" / "d.txt").is_file())
        self.assertTrue((worktrees / "cr-link").is_symlink())

    def test_approval_worktrees_zero_days_and_collision(self):
        worktrees = self.state / "code" / "worktrees"
        self.write_worktree_file("cr-old1/a.txt", b"A" * 10)
        self.create_runs_db([
            ("run-old1", "waiting_approval",
             str(worktrees / "cr-old1"), self.OLD),
        ])
        disabled = retention.archive_approval_worktrees(
            self.state, 0, now=self.now)
        self.assertEqual(disabled["candidates"], [])
        self.assertEqual(disabled["wouldArchive"], 0)
        self.assertEqual(disabled["archived"], 0)
        self.assertEqual(disabled["bytes"], 0)
        self.assertEqual(disabled["errors"], [])
        self.assertFalse((self.state / "archive").exists())
        self.assertTrue((worktrees / "cr-old1" / "a.txt").is_file())

        first = retention.archive_approval_worktrees(
            self.state, 14, now=self.now)
        self.assertEqual(first["candidates"], ["cr-old1"])
        self.assertEqual(first["archived"], 1)
        self.assertEqual(
            first["archivePath"],
            "archive/worktrees-20261218T120000Z.tar.gz")
        self.assertFalse((worktrees / "cr-old1").exists())

        self.write_worktree_file("cr-old2/b.txt", b"B" * 20)
        self.add_run("run-old2", "waiting_approval",
                     str(worktrees / "cr-old2"), self.OLD)
        second = retention.archive_approval_worktrees(
            self.state, 14, now=self.now)
        self.assertEqual(second["candidates"], ["cr-old2"])
        self.assertEqual(second["archived"], 1)
        self.assertEqual(
            second["archivePath"],
            "archive/worktrees-20261218T120000Z-2.tar.gz")
        first_path = self.state / first["archivePath"]
        second_path = self.state / second["archivePath"]
        self.assertTrue(first_path.is_file())
        self.assertTrue(second_path.is_file())
        with tarfile.open(str(first_path), "r:gz") as archive:
            first_members = {
                member.name: archive.extractfile(member).read()
                for member in archive.getmembers()
            }
        with tarfile.open(str(second_path), "r:gz") as archive:
            second_members = {
                member.name: archive.extractfile(member).read()
                for member in archive.getmembers()
            }
        self.assertEqual(first_members, {
            "worktrees/cr-old1/a.txt": b"A" * 10})
        self.assertEqual(second_members, {
            "worktrees/cr-old2/b.txt": b"B" * 20})

    def test_approval_worktrees_verify_failure_keeps_directory(self):
        worktrees = self.state / "code" / "worktrees"
        self.write_worktree_file("cr-old/a.txt", b"A" * 10)
        self.create_runs_db([
            ("run-old", "waiting_approval",
             str(worktrees / "cr-old"), self.OLD),
        ])
        with mock.patch.object(
                retention, "_verify_worktree_archive",
                side_effect=retention.RetentionError(
                    "worktree verify boom",
                    code="approval_worktree_verify_failed")):
            report = retention.archive_approval_worktrees(
                self.state, 14, now=self.now)
        self.assertEqual(report["archived"], 0)
        self.assertEqual(report["archivePath"], "")
        self.assertEqual(report["archiveBytes"], 0)
        self.assertTrue(any(
            "worktree verify boom" in str(item)
            for item in report["errors"]))
        self.assertTrue((worktrees / "cr-old" / "a.txt").is_file())
        archive_dir = self.state / "archive"
        self.assertTrue(
            not archive_dir.exists() or list(archive_dir.iterdir()) == [])

    def test_apply_retention_categories_and_approval_integration(self):
        self.write_state({
            "version": 1,
            "runs": [
                self.make_run(
                    "run-old", "done", "2026-01-01T00:00:00Z"),
                self.make_run(
                    "run-recent", "running", "2026-12-01T00:00:00Z"),
            ],
            "tasks": [], "dispatches": [], "messages": [], "gates": [],
            "handoffs": [], "coordinatorBindings": {}, "next": 1,
        })
        worktree = self.state / "code" / "worktrees" / "cr-old"
        log = self.write_log("cr-old-agent.log", b"A" * 30)
        self.write_worktree_file("cr-old/a.txt", b"A" * 10)
        self.write_worktree_file("cr-old/web/node_modules/x", b"X" * 40)
        self.create_runs_db([
            ("run-old", "waiting_approval", str(worktree), self.OLD),
        ])
        archive_dir = self.state / "archive"
        archive_dir.mkdir(mode=0o700, exist_ok=True)
        old_archive = archive_dir / "release-old.tar.gz"
        old_archive.write_bytes(b"o" * 30)
        os.utime(str(old_archive), (self.now_epoch - 40 * 86400,
                                    self.now_epoch - 40 * 86400))
        new_archive = archive_dir / "release-new.tar.gz"
        new_archive.write_bytes(b"n" * 20)
        os.utime(str(new_archive), (self.now_epoch - 20 * 86400,
                                    self.now_epoch - 20 * 86400))
        policy = {
            "keepRuns": 1,
            "logMaxBytes": 100000,
            "logBackups": 2,
            "logKeepFiles": 100,
            "logArchiveDays": 0,
            "archiveKeepCount": 1,
            "archiveMaxAgeDays": 10,
            "approvalLogArchiveDays": 7,
            "approvalWorktreeArchiveDays": 14,
        }

        databases_only = retention.apply_retention(
            self.state, self.logs, policy=policy, now=self.now,
            categories=["databases"])
        self.assertTrue(databases_only["ok"], databases_only["errors"])
        self.assertIn("approval", databases_only)
        self.assertEqual(
            databases_only["approval"]["logs"]["candidates"], [])
        self.assertEqual(
            databases_only["approval"]["worktrees"]["candidates"], [])
        self.assertTrue(log.exists())
        self.assertTrue(worktree.is_dir())
        self.assertTrue(old_archive.exists())
        self.assertEqual(
            databases_only["governance"]["categories"], ["databases"])

        approval_only = retention.apply_retention(
            self.state, self.logs, policy=policy, now=self.now,
            categories=["approval"])
        self.assertTrue(approval_only["ok"], approval_only["errors"])
        self.assertEqual(
            approval_only["approval"]["logs"]["archived"], 1)
        self.assertEqual(
            approval_only["approval"]["logs"]["archivePath"],
            "archive/logs-20261218T120000Z.tar.gz")
        self.assertEqual(
            approval_only["approval"]["worktrees"]["archived"], 1)
        self.assertEqual(
            approval_only["approval"]["worktrees"]["archivePath"],
            "archive/worktrees-20261218T120000Z.tar.gz")
        self.assertEqual(approval_only["approval"]["worktrees"]["bytes"], 50)
        self.assertFalse(log.exists())
        self.assertFalse(worktree.exists())
        self.assertTrue(old_archive.exists())
        self.assertTrue(new_archive.exists())
        self.assertEqual(approval_only["governance"]["categories"], [])
        self.assertEqual(
            approval_only["governance"]["archives"]["candidates"], [])
        self.assertEqual(
            approval_only["governance"]["backups"]["candidates"], [])

    def test_apply_retention_default_categories_and_zero_days(self):
        self.write_state({
            "version": 1,
            "runs": [],
            "tasks": [], "dispatches": [], "messages": [], "gates": [],
            "handoffs": [], "coordinatorBindings": {}, "next": 1,
        })
        worktree = self.state / "code" / "worktrees" / "cr-old"
        log = self.write_log("cr-old-agent.log", b"A" * 30)
        self.write_worktree_file("cr-old/a.txt", b"A" * 10)
        self.create_runs_db([
            ("run-old", "waiting_approval", str(worktree), self.OLD),
        ])
        for categories in (None, []):
            dry = retention.apply_retention(
                self.state, self.logs, now=self.now,
                dry_run=True, categories=categories)
            self.assertTrue(dry["ok"], dry["errors"])
            self.assertEqual(
                dry["approval"]["logs"]["wouldArchive"], 1)
            self.assertEqual(
                dry["approval"]["logs"]["bytes"], 30)
            self.assertEqual(
                dry["approval"]["worktrees"]["wouldArchive"], 1)
            self.assertEqual(
                dry["approval"]["worktrees"]["bytes"], 10)
        self.assertFalse((self.state / "archive").exists())
        self.assertTrue(log.exists())
        self.assertTrue(worktree.is_dir())

        disabled = retention.apply_retention(
            self.state, self.logs, now=self.now,
            policy={
                "approvalLogArchiveDays": 0,
                "approvalWorktreeArchiveDays": 0,
            })
        self.assertTrue(disabled["ok"], disabled["errors"])
        self.assertEqual(
            disabled["approval"]["logs"]["candidates"], [])
        self.assertEqual(
            disabled["approval"]["worktrees"]["candidates"], [])
        self.assertFalse((self.state / "archive").exists())
        self.assertTrue(log.exists())
        self.assertTrue(worktree.is_dir())

    def test_apply_retention_approval_exception_is_isolated(self):
        self.write_state({
            "version": 1,
            "runs": [
                self.make_run(
                    "run-old", "done", "2026-01-01T00:00:00Z"),
                self.make_run(
                    "run-recent", "running", "2026-12-01T00:00:00Z"),
            ],
            "tasks": [], "dispatches": [], "messages": [], "gates": [],
            "handoffs": [], "coordinatorBindings": {}, "next": 1,
        })
        with mock.patch.object(
                retention, "archive_approval_logs",
                side_effect=RuntimeError("approval boom")):
            report = retention.apply_retention(
                self.state, self.logs,
                policy={"keepRuns": 1}, now=self.now)
        self.assertFalse(report["ok"])
        self.assertIn("approval boom", " ".join(report["errors"]))
        self.assertTrue(any(
            detail.get("stage") == "approval"
            for detail in report["errorDetails"]))
        self.assertEqual(report["archivedRuns"], 1)
        self.assertTrue(any(
            "approval boom" in str(item)
            for item in report["approval"]["logs"]["errors"]))


if __name__ == "__main__":
    unittest.main()
