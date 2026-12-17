#!/usr/bin/env python3
"""Conditional routing, parallel step groups, and recovery tests."""
from __future__ import annotations

import json
import sys
import tempfile
import time
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import workflows  # noqa: E402


def wait_until(predicate, timeout=12.0, interval=0.03, message="condition"):
    deadline = time.monotonic() + timeout
    last_error = None
    while time.monotonic() < deadline:
        try:
            value = predicate()
            if value:
                return value
        except Exception as exc:  # noqa: BLE001 - assertion diagnostic
            last_error = exc
        time.sleep(interval)
    if last_error is not None:
        raise AssertionError("%s: %r" % (message, last_error))
    raise AssertionError("timed out waiting for " + message)


class WorkflowBranchingTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-workflow-branch-")
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.workspace = self.root / "workspace"
        self.workspace.mkdir()
        self.stores = []
        self.append_script = self.workspace / "append.py"
        self.append_script.write_text(
            "import sys\n"
            "from pathlib import Path\n"
            "Path(sys.argv[1]).open('a', encoding='utf-8')"
            ".write(sys.argv[2] + '\\n')\n"
            "print(sys.argv[2])\n",
            encoding="utf-8",
        )
        self.sleep_script = self.workspace / "sleep_append.py"
        self.sleep_script.write_text(
            "import sys, time\n"
            "from pathlib import Path\n"
            "time.sleep(float(sys.argv[1]))\n"
            "Path(sys.argv[2]).open('a', encoding='utf-8')"
            ".write(sys.argv[3] + '\\n')\n"
            "print(sys.argv[3])\n",
            encoding="utf-8",
        )

    def tearDown(self):
        for store in reversed(self.stores):
            try:
                store.stop_background(timeout=2.0)
            except Exception:
                pass

    def make_store(self):
        store = workflows.WorkflowsStore(self.state, max_concurrent_runs=4)
        self.stores.append(store)
        return store

    def code(self, step_id, *args, **extra):
        step = {
            "id": step_id,
            "type": "code",
            "argv": [sys.executable, "-B", "-c", "print('ok')"],
        }
        if args:
            step["argv"] = [sys.executable, "-B", *args]
        step.update(extra)
        return step

    def append_step(self, step_id, output, value, **extra):
        return self.code(
            step_id, str(self.append_script), str(output), value, **extra)

    def create(self, store, name, steps, **extra):
        body = {
            "name": name,
            "workspace": str(self.workspace),
            "steps": steps,
        }
        body.update(extra)
        return store.create_definition(body)

    def run_record(self, store, run_id):
        with store.lock:
            return json.loads(json.dumps(store._find_run_locked(run_id)))

    def wait_run(self, store, run_id, statuses, timeout=12.0):
        wanted = set(statuses)

        def ready():
            row = self.run_record(store, run_id)
            return row if row and row.get("status") in wanted else None

        return wait_until(ready, timeout=timeout, message="run status")

    def test_when_skip_next_jump_and_on_failure_routes(self):
        store = self.make_store()
        output = self.workspace / "branch.log"
        definition = self.create(
            store,
            "branching",
            [
                self.code(
                    "probe",
                    "-c",
                    "import sys; print(sys.argv[1])",
                    "{{payload.env}}",
                ),
                self.append_step(
                    "prod",
                    output,
                    "prod",
                    when={
                        "path": "steps.probe.output",
                        "operator": "equals",
                        "value": "prod",
                    },
                ),
                self.append_step(
                    "fallback",
                    output,
                    "fallback",
                    when={
                        "path": "steps.probe.output",
                        "operator": "notEquals",
                        "value": "prod",
                    },
                ),
                self.append_step("done", output, "done"),
            ],
        )
        prod_run, _ = store.start_workflow(
            definition["id"], {"payload": {"env": "prod"}})
        finished = self.wait_run(store, prod_run["id"], {"succeeded"})
        self.assertEqual(
            output.read_text("utf-8").splitlines(),
            ["prod", "done"],
        )
        states = {row["stepId"]: row for row in finished["stepStates"]}
        self.assertEqual(states["prod"]["status"], "succeeded")
        self.assertEqual(states["fallback"]["status"], "skipped")
        self.assertEqual(states["fallback"]["skipReason"], "when_false")

        output2 = self.workspace / "branch2.log"
        loop = self.create(
            store,
            "next jump",
            [
                self.append_step("start", output2, "start"),
                self.append_step("shortcut", output2, "shortcut", next="finish"),
                self.append_step("middle", output2, "middle"),
                self.append_step("finish", output2, "finish"),
            ],
        )
        jump_run, _ = store.start_workflow(loop["id"])
        jumped = self.wait_run(store, jump_run["id"], {"succeeded"})
        self.assertEqual(
            output2.read_text("utf-8").splitlines(),
            ["start", "shortcut", "finish"],
        )
        states = {row["stepId"]: row for row in jumped["stepStates"]}
        self.assertEqual(states["middle"]["status"], "skipped")
        self.assertEqual(states["middle"]["skipReason"], "branch_not_taken")

        output3 = self.workspace / "failure-route.log"
        failure_path = self.create(
            store,
            "failure route",
            [
                self.code(
                    "fail",
                    "-c",
                    "import sys; sys.exit(4)",
                    onFailure="recover",
                ),
                self.append_step("never", output3, "never"),
                self.append_step("recover", output3, "recovered"),
            ],
        )
        failed_run, _ = store.start_workflow(failure_path["id"])
        recovered = self.wait_run(store, failed_run["id"], {"succeeded"})
        self.assertTrue(recovered["partialFailure"])
        self.assertEqual(
            output3.read_text("utf-8").splitlines(), ["recovered"])
        states = {row["stepId"]: row for row in recovered["stepStates"]}
        self.assertEqual(states["fail"]["status"], "failed")
        self.assertEqual(states["never"]["status"], "skipped")
        self.assertEqual(states["recover"]["status"], "succeeded")

        hard_failure = self.create(
            store,
            "hard failure",
            [self.code("boom", "-c", "import sys; sys.exit(7)")],
        )
        hard_run, _ = store.start_workflow(hard_failure["id"])
        failed = self.wait_run(store, hard_run["id"], {"failed"})
        self.assertIn("exit_nonzero", failed["error"])

    def test_when_operators_read_payload_and_previous_results(self):
        run = {
            "payload": {
                "env": "prod",
                "tags": ["release", "critical"],
                "retries": 3,
            },
            "stepStates": [{
                "stepId": "probe",
                "status": "succeeded",
                "output": "ready",
                "exitCode": 0,
            }],
        }
        cases = (
            ("payload.env", "equals", "prod", True),
            ("payload.env", "notEquals", "dev", True),
            ("payload.tags", "contains", "critical", True),
            ("payload.tags", "notContains", "missing", True),
            ("payload.env", "exists", None, True),
            ("payload.none", "exists", None, False),
            ("payload.env", "truthy", None, True),
            ("payload.none", "falsy", None, True),
            ("payload.env", "in", ["dev", "prod"], True),
            ("payload.retries", "gt", 2, True),
            ("payload.retries", "lt", 3, False),
            ("steps.probe.output", "contains", "ready", True),
            ("steps.probe.status", "equals", "succeeded", True),
            ("steps.probe.exitCode", "equals", 0, True),
            ("payload.missing", "notEquals", "x", False),
        )
        for path, operator, value, expected in cases:
            with self.subTest(path=path, operator=operator):
                condition = {"path": path, "operator": operator}
                if operator not in ("exists", "truthy", "falsy"):
                    condition["value"] = value
                self.assertEqual(
                    workflows._evaluate_when({"when": condition}, run),
                    expected,
                )

    def test_invalid_cycles_and_parallel_shapes_are_rejected(self):
        store = self.make_store()
        cases = (
            {
                "name": "missing target",
                "workspace": str(self.workspace),
                "steps": [self.code("a", next="missing")],
            },
            {
                "name": "cycle",
                "workspace": str(self.workspace),
                "steps": [
                    self.code("a", next="b"),
                    self.code("b", onFailure="a"),
                ],
            },
            {
                "name": "ask child",
                "workspace": str(self.workspace),
                "steps": [{
                    "id": "group",
                    "type": "parallel",
                    "steps": [{"id": "ask", "type": "ask", "question": "Q?"}],
                }],
            },
            {
                "name": "nested parallel",
                "workspace": str(self.workspace),
                "steps": [{
                    "id": "group",
                    "type": "parallel",
                    "steps": [{
                        "id": "nested",
                        "type": "parallel",
                        "steps": [self.code("leaf")],
                    }],
                }],
            },
            {
                "name": "future when",
                "workspace": str(self.workspace),
                "steps": [
                    self.code("a", when={
                        "path": "steps.b.output",
                        "operator": "truthy",
                    }),
                    self.code("b"),
                ],
            },
        )
        for body in cases:
            with self.subTest(name=body["name"]):
                with self.assertRaises(workflows.WorkflowError) as ctx:
                    store.create_definition(body)
                self.assertGreaterEqual(ctx.exception.status, 400)
                self.assertLess(ctx.exception.status, 500)

    def test_parallel_collect_partial_failure_fail_fast_and_timeout(self):
        store = self.make_store()
        ok_output = self.workspace / "parallel-ok.log"
        slow_marker = self.workspace / "parallel-cancelled.log"
        collect_definition = self.create(
            store,
            "parallel collect",
            [
                {
                    "id": "fanout",
                    "type": "parallel",
                    "maxConcurrency": 2,
                    "failureMode": "collect",
                    "steps": [
                        self.append_step("one", ok_output, "one"),
                        self.sleep_script_step(
                            "two", 0.1, ok_output, "two", fail=True),
                        self.sleep_script_step(
                            "three", 0.25, slow_marker, "three"),
                    ],
                    "onFailure": "recover",
                },
                self.append_step("recover", ok_output, "recovered"),
            ],
        )
        run, _ = store.start_workflow(collect_definition["id"])
        finished = self.wait_run(store, run["id"], {"succeeded"})
        group = finished["stepStates"][0]
        self.assertEqual(group["status"], "failed")
        self.assertEqual(group["result"]["failureMode"], "collect")
        self.assertGreaterEqual(group["total"] if "total" in group else 0, 0)
        self.assertEqual(group["result"]["succeeded"], 2)
        self.assertEqual(group["result"]["failed"], 1)
        child_states = {
            row["stepId"]: row for row in group["children"]
        }
        self.assertEqual(child_states["one"]["status"], "succeeded")
        self.assertEqual(child_states["two"]["status"], "failed")
        self.assertEqual(child_states["three"]["status"], "succeeded")
        self.assertTrue(finished["partialFailure"])
        self.assertIn("recovered", ok_output.read_text("utf-8").splitlines())

        fail_fast_output = self.workspace / "failfast.log"
        fail_fast = self.create(
            store,
            "fail fast",
            [{
                "id": "fanout",
                "type": "parallel",
                "maxConcurrency": 2,
                "failureMode": "failFast",
                "steps": [
                    self.code(
                        "bad",
                        "-c",
                        "import time,sys; time.sleep(0.05); sys.exit(3)",
                    ),
                    self.sleep_script_step(
                        "slow", 5.0, fail_fast_output, "slow"),
                ],
            }],
        )
        started = time.monotonic()
        ff_run, _ = store.start_workflow(fail_fast["id"])
        failed = self.wait_run(store, ff_run["id"], {"failed"}, timeout=5.0)
        self.assertLess(time.monotonic() - started, 2.5)
        self.assertEqual(failed["stepStates"][0]["status"], "failed")
        self.assertFalse(fail_fast_output.exists())

        timeout_output = self.workspace / "parallel-timeout.log"
        timeout = self.create(
            store,
            "parallel timeout",
            [{
                "id": "fanout",
                "type": "parallel",
                "timeoutSeconds": 0.15,
                "maxConcurrency": 2,
                "steps": [
                    self.sleep_script_step(
                        "slow-a", 5.0, timeout_output, "a"),
                    self.sleep_script_step(
                        "slow-b", 5.0, timeout_output, "b"),
                ],
            }],
        )
        started = time.monotonic()
        timeout_run, _ = store.start_workflow(timeout["id"])
        timed_out = self.wait_run(
            store, timeout_run["id"], {"failed"}, timeout=5.0)
        self.assertLess(time.monotonic() - started, 2.5)
        self.assertEqual(timed_out["stepStates"][0]["status"], "failed")
        self.assertFalse(timeout_output.exists())

    def sleep_script_step(
        self, step_id, delay, output, value, fail=False, **extra
    ):
        if fail:
            argv = [
                sys.executable, "-B", "-c",
                (
                    "import sys,time\n"
                    "from pathlib import Path\n"
                    "time.sleep(float(sys.argv[1]))\n"
                    "Path(sys.argv[2]).open('a', encoding='utf-8')"
                    ".write(sys.argv[3] + '\\n')\n"
                    "sys.exit(3)\n"
                ),
                str(delay), str(output), value,
            ]
            step = {"id": step_id, "type": "code", "argv": argv}
        else:
            step = self.code(
                step_id, str(self.sleep_script), str(delay),
                str(output), value)
        step.update(extra)
        return step

    def test_parallel_checkpoint_recovery_and_cancel_cascade(self):
        store = self.make_store()
        output = self.workspace / "recover-parallel.log"
        definition = self.create(
            store,
            "parallel recovery",
            [{
                "id": "fanout",
                "type": "parallel",
                "maxConcurrency": 2,
                "steps": [
                    self.append_step("fast", output, "fast"),
                    self.sleep_script_step(
                        "slow", 0.8, output, "slow", maxRetries=1),
                ],
            }],
        )
        run, _ = store.start_workflow(definition["id"])
        wait_until(
            lambda: (
                self.run_record(store, run["id"])["stepStates"][0]["children"][0]
                ["status"] == "succeeded" and
                self.run_record(store, run["id"])["stepStates"][0]["children"][1]
                ["status"] == "running"
            ),
            message="parallel child checkpoint",
        )
        store.stop_background()
        saved = self.run_record(store, run["id"])
        fast_before = saved["stepStates"][0]["children"][0]["attempts"]
        self.assertEqual(
            saved["stepStates"][0]["children"][0]["status"], "succeeded")

        recovered = self.make_store()
        recovered.recover_runs()
        finished = self.wait_run(recovered, run["id"], {"succeeded"})
        self.assertEqual(
            finished["stepStates"][0]["children"][0]["attempts"],
            fast_before,
        )
        lines = output.read_text("utf-8").splitlines()
        self.assertEqual(lines.count("fast"), 1)
        self.assertEqual(lines.count("slow"), 1)

        marker = self.workspace / "cancel-parallel.log"
        cancel_def = self.create(
            recovered,
            "parallel cancel",
            [{
                "id": "fanout",
                "type": "parallel",
                "maxConcurrency": 2,
                "steps": [
                    self.sleep_script_step("a", 5.0, marker, "a"),
                    self.sleep_script_step("b", 5.0, marker, "b"),
                ],
            }],
        )
        cancel_run, _ = recovered.start_workflow(cancel_def["id"])
        wait_until(
            lambda: all(
                child["status"] == "running"
                for child in self.run_record(
                    recovered, cancel_run["id"])["stepStates"][0]["children"]
            ),
            message="parallel children running",
        )
        cancelled = recovered.cancel_run(cancel_run["id"])
        self.assertEqual(cancelled["status"], "cancelled")
        wait_until(
            lambda: cancel_run["id"] not in recovered._active_runs,
            timeout=5.0,
            message="parallel cancel cleanup",
        )
        self.assertFalse(marker.exists())

    def test_parallel_group_honors_max_concurrency_one(self):
        store = self.make_store()
        marker_script = self.workspace / "window.py"
        marker_script.write_text(
            "import sys, time\n"
            "from pathlib import Path\n"
            "Path(sys.argv[1]).write_text(str(time.time()), 'utf-8')\n"
            "time.sleep(float(sys.argv[2]))\n"
            "Path(sys.argv[3]).write_text(str(time.time()), 'utf-8')\n",
            encoding="utf-8",
        )
        starts = [self.workspace / "start-a", self.workspace / "start-b"]
        ends = [self.workspace / "end-a", self.workspace / "end-b"]
        definition = self.create(
            store,
            "bounded parallel",
            [{
                "id": "serialized",
                "type": "parallel",
                "maxConcurrency": 1,
                "steps": [
                    {
                        "id": "a",
                        "type": "code",
                        "argv": [
                            sys.executable, "-B", str(marker_script),
                            str(starts[0]), "0.2", str(ends[0]),
                        ],
                    },
                    {
                        "id": "b",
                        "type": "code",
                        "argv": [
                            sys.executable, "-B", str(marker_script),
                            str(starts[1]), "0.2", str(ends[1]),
                        ],
                    },
                ],
            }],
        )
        run, _ = store.start_workflow(definition["id"])
        finished = self.wait_run(store, run["id"], {"succeeded"})
        self.assertEqual(finished["stepStates"][0]["status"], "succeeded")
        first_end = float(ends[0].read_text("utf-8"))
        second_start = float(starts[1].read_text("utf-8"))
        self.assertGreaterEqual(second_start, first_end - 0.02)


if __name__ == "__main__":
    unittest.main()
