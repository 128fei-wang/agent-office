#!/usr/bin/env python3
"""Regression tests for queued-worker delivery races (HTTP send vs tick)."""
import shutil
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

try:  # package import (`-m unittest tests.test_x`)
    from . import _bootstrap  # noqa: F401
except ImportError:  # top-level module import (`discover -s tests`, direct run)
    import _bootstrap  # noqa: F401

import bridge  # noqa: E402
import orchestration  # noqa: E402


class QueueDeliveryRaceTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ao-queue-race-"))
        self.store = orchestration.OrchestrationStore(
            self.tmp / "orchestration.json")
        self._old_orch = bridge.ORCHESTRATION
        self._old_cw = bridge.CODE_WORKSPACES
        self._old_deliver = bridge._deliver_worker_queue_once
        bridge.ORCHESTRATION = self.store
        bridge.CODE_WORKSPACES = None

    def tearDown(self):
        bridge.ORCHESTRATION = self._old_orch
        bridge.CODE_WORKSPACES = self._old_cw
        bridge._deliver_worker_queue_once = self._old_deliver
        shutil.rmtree(self.tmp, ignore_errors=True)

    def make_run(self):
        run = self.store.create_run({
            "objective": "queue delivery race", "workspaceId": "ws-1",
            "agentCmd": "printf worker", "agentName": "shell",
            "concurrency": 1, "permissionMode": "supervised",
        })
        return run

    def make_terminal_dispatch(self, run_id, title):
        task = self.store.add_task(run_id, {"title": title, "spec": "run"})
        dispatch = self.store.create_dispatch(task["id"])
        self.store.settle_dispatch(dispatch["id"], "completed", {
            "id": "cr-%s" % dispatch["id"], "diff": "x", "claim": {},
        })
        return task, dispatch

    def make_followup_dispatch(self, run_id):
        task = self.store.add_task(run_id, {
            "title": "Follow-up: Write note", "spec": "append a second line",
        })
        dispatch = self.store.create_dispatch(task["id"])
        return task, dispatch

    def enqueue(self, run_id, dispatch_id, request_id=""):
        return self.store.enqueue_message(run_id, {
            "target": dispatch_id, "dispatchId": dispatch_id,
            "text": "append a second line", "mode": "immediate",
            "createdBy": "coordinator", "source": "coordinator",
            "requestId": request_id,
        })

    def test_lost_race_to_background_delivery_returns_followup_success(self):
        run = self.make_run()
        _, old_dispatch = self.make_terminal_dispatch(run["id"], "Write note")
        follow_task, follow_dispatch = self.make_followup_dispatch(run["id"])
        message = self.enqueue(run["id"], old_dispatch["id"])
        delivered = {}

        def tick_won(*args, **kwargs):
            delivered["row"] = self.store.complete_queue_delivery(
                run["id"], message["id"], action="followup",
                delivered_to_dispatch_id=follow_dispatch["id"],
                keep_open=True)
            return None

        bridge._deliver_worker_queue_once = tick_won
        code, payload = bridge._deliver_enqueued_message(
            run["id"], self.store._run(run["id"]), message,
            base_url="http://127.0.0.1:1")
        self.assertEqual(code, 201, payload)
        self.assertEqual(payload.get("action"), "followup")
        self.assertEqual(payload.get("status"), "delivered")
        self.assertEqual(payload["dispatch"]["id"], follow_dispatch["id"])
        self.assertEqual(payload["task"]["id"], follow_task["id"])
        self.assertEqual(delivered["row"]["status"], "delivered")

    def test_delivering_race_waits_for_winner_then_returns_success(self):
        run = self.make_run()
        _, old_dispatch = self.make_terminal_dispatch(run["id"], "Write note")
        follow_task, follow_dispatch = self.make_followup_dispatch(run["id"])
        message = self.enqueue(run["id"], old_dispatch["id"])
        delivering = self.store.begin_queue_delivery(run["id"], message["id"])
        self.assertEqual(delivering["status"], "delivering")

        def finish_later():
            time.sleep(0.08)
            self.store.complete_queue_delivery(
                run["id"], message["id"], action="followup",
                delivered_to_dispatch_id=follow_dispatch["id"],
                keep_open=True)

        thread = threading.Thread(target=finish_later)
        thread.start()
        try:
            def lost_race(*args, **kwargs):
                return {
                    "error": "message is being delivered and cannot be delivered",
                    "code": "message_delivering", "status": 409,
                    "message": self.store.get_queue_message(
                        run["id"], message["id"]),
                }

            bridge._deliver_worker_queue_once = lost_race
            code, payload = bridge._deliver_enqueued_message(
                run["id"], self.store._run(run["id"]),
                delivering, base_url="http://127.0.0.1:1")
        finally:
            thread.join(timeout=5)
        self.assertEqual(code, 201, payload)
        self.assertEqual(payload.get("action"), "followup")
        self.assertEqual(payload["dispatch"]["id"], follow_dispatch["id"])
        self.assertEqual(payload["task"]["id"], follow_task["id"])

    def test_replayed_send_returns_delivered_followup_payload(self):
        run = self.make_run()
        _, old_dispatch = self.make_terminal_dispatch(run["id"], "Write note")
        follow_task, follow_dispatch = self.make_followup_dispatch(run["id"])
        message = self.enqueue(
            run["id"], old_dispatch["id"], request_id="req-replay")
        self.store.complete_queue_delivery(
            run["id"], message["id"], action="followup",
            delivered_to_dispatch_id=follow_dispatch["id"], keep_open=True)
        code, payload = bridge._send_orchestration_message(run["id"], {
            "target": old_dispatch["id"],
            "dispatchId": old_dispatch["id"],
            "text": "append a second line",
            "mode": "immediate",
            "createdBy": "coordinator",
            "requestId": "req-replay",
        }, created_by="coordinator")
        self.assertEqual(code, 200, payload)
        self.assertTrue(payload.get("replayed"))
        self.assertEqual(payload.get("action"), "followup")
        self.assertEqual(payload["dispatch"]["id"], follow_dispatch["id"])
        self.assertEqual(payload["task"]["id"], follow_task["id"])
        self.assertEqual(
            len(self.store.list_queue(run["id"])), 1,
            "replay must not enqueue a second message")


if __name__ == "__main__":
    unittest.main()
