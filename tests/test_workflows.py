#!/usr/bin/env python3
"""Durable workflow store and temporary real-bridge API tests."""
from __future__ import annotations

import http.client
import json
import os
import secrets
import shlex
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
BRIDGE = ROOT / "bridge.py"
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import workflows  # noqa: E402


DEFAULT_ORIGIN = "http://127.0.0.1:5173"
SENSITIVE_PREFIXES = (
    "ANTHROPIC_", "OPENAI_", "DEEPSEEK_", "GEMINI_", "GOOGLE_",
    "MOONSHOT_", "KIMI_", "DASHSCOPE_", "QWEN_", "DOUBAO_",
    "ARK_", "WORKBUDDY_", "OLLAMA_",
)


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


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


def run_for(store, run_id):
    with store.lock:
        run = store._find_run_locked(run_id)
        return copy_run(run) if run else None


def copy_run(run):
    return json.loads(json.dumps(run))


def wait_run(store, run_id, statuses, timeout=12.0):
    wanted = set(statuses)

    def ready():
        current = run_for(store, run_id)
        return current if current and current.get("status") in wanted else None

    return wait_until(
        ready,
        timeout=timeout,
        message="run %s status %s" % (run_id, sorted(wanted)),
    )


def sanitized_environment():
    env = {
        key: value for key, value in os.environ.items()
        if not key.startswith(SENSITIVE_PREFIXES) and
        key not in (
            "BRIDGE_TOKEN", "BRIDGE_STATE_DIR", "BRIDGE_STATE",
            "BRIDGE_PROVIDERS", "BRIDGE_TLS_CERT", "BRIDGE_TLS_KEY",
            "BRIDGE_ALLOW_REMOTE", "AGENT_OFFICE_BRIDGE_URL",
            "AGENT_OFFICE_SESSION_HOST_DIR",
            "AGENT_OFFICE_SESSION_HOST_NO_AUTOSTART",
            "AO_WORKFLOW_MAX_CONCURRENCY", "AO_WORKFLOWS_AUTOTICK",
            "AO_WORKFLOWS_TICK_INTERVAL", "AO_PR_WATCH_AUTOPOLL",
        ) and
        not key.startswith(("GIT_AUTHOR_", "GIT_COMMITTER_"))
    }
    return env


class WorkflowStoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-workflows-")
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
            "Path(sys.argv[1]).open('a', encoding='utf-8').write(sys.argv[2] + '\\n')\n"
            "print('appended:' + sys.argv[2])\n",
            encoding="utf-8",
        )
        self.flaky_script = self.workspace / "flaky.py"
        self.flaky_script.write_text(
            "import sys\n"
            "from pathlib import Path\n"
            "counter = Path(sys.argv[1])\n"
            "tries = int(counter.read_text('utf-8')) if counter.exists() else 0\n"
            "tries += 1\n"
            "counter.write_text(str(tries), 'utf-8')\n"
            "if tries < int(sys.argv[2]):\n"
            "    sys.stderr.write('not-ready-%d\\n' % tries)\n"
            "    sys.exit(3)\n"
            "print('ok-%d' % tries)\n",
            encoding="utf-8",
        )
        self.sleep_append_script = self.workspace / "sleep_append.py"
        self.sleep_append_script.write_text(
            "import sys, time\n"
            "from pathlib import Path\n"
            "time.sleep(float(sys.argv[1]))\n"
            "Path(sys.argv[2]).open('a', encoding='utf-8').write(sys.argv[3] + '\\n')\n"
            "print('done:' + sys.argv[3])\n",
            encoding="utf-8",
        )

    def tearDown(self):
        for store in reversed(self.stores):
            try:
                store.stop_background(timeout=2.0)
            except Exception:
                pass

    def make_store(self, max_concurrent_runs=4):
        store = workflows.WorkflowsStore(
            self.state, max_concurrent_runs=max_concurrent_runs)
        self.stores.append(store)
        return store

    def add_definition(self, store, name, steps, **extra):
        body = {
            "name": name,
            "description": name + " description",
            "workspace": str(self.workspace),
            "steps": steps,
        }
        body.update(extra)
        return store.create_definition(body)

    def code_step(self, step_id, argv, **extra):
        step = {
            "id": step_id,
            "type": "code",
            "argv": [sys.executable, "-B"] + list(argv),
        }
        step.update(extra)
        return step

    def test_validation_atomic_permissions_and_corrupt_backup(self):
        store = self.make_store()
        invalid_bodies = (
            {},
            {"name": "missing steps", "steps": []},
            {"name": "bad type", "steps": [{"type": "shell", "argv": ["true"]}]},
            {
                "name": "shell string",
                "steps": [{"id": "code", "type": "code", "command": "echo hi"}],
            },
            {
                "name": "escape cwd",
                "workspace": str(self.workspace),
                "steps": [{
                    "id": "code",
                    "type": "code",
                    "argv": ["true"],
                    "cwd": "../outside",
                }],
            },
            {
                "name": "missing workspace",
                "workspace": str(self.root / "does-not-exist"),
                "steps": [{"type": "ask", "question": "Q?"}],
            },
            {
                "name": "bad requiredReason",
                "steps": [{
                    "type": "ask",
                    "question": "Q?",
                    "requiredReason": "yes",
                }],
            },
            {
                "name": "empty prompt",
                "steps": [{"type": "agent", "prompt": "   "}],
            },
        )
        for body in invalid_bodies:
            with self.subTest(body=body):
                with self.assertRaises(workflows.WorkflowError) as ctx:
                    store.create_definition(body)
                self.assertGreaterEqual(ctx.exception.status, 400)
                self.assertLess(ctx.exception.status, 500)

        created = self.add_definition(
            store,
            "valid workflow",
            [{
                "id": "confirm",
                "type": "ask",
                "question": "继续？",
                "options": ["是", "否"],
                "requiredReason": True,
            }],
        )
        self.assertNotIn("webhookToken", created)
        self.assertTrue(created["webhookConfigured"])
        state_file = self.state / workflows.STATE_FILENAME
        self.assertEqual(stat.S_IMODE(state_file.stat().st_mode), 0o600)
        raw = json.loads(state_file.read_text(encoding="utf-8"))
        self.assertRegex(
            raw["definitions"][0]["webhookToken"], r"^[0-9a-f]{64}$")

        state_file.write_text("{not-json", encoding="utf-8")
        reloaded = self.make_store()
        self.assertEqual(reloaded.list_definitions(), [])
        backups = list(self.state.glob("workflows.json.corrupt-*"))
        self.assertEqual(len(backups), 1)
        self.assertEqual(stat.S_IMODE(backups[0].stat().st_mode), 0o600)

    def test_idempotent_start_executes_only_once(self):
        store = self.make_store()
        output = self.workspace / "idempotent.log"
        definition = self.add_definition(
            store,
            "idempotent",
            [self.code_step(
                "write",
                [
                    "-c",
                    "import sys,time; from pathlib import Path; "
                    "time.sleep(0.15); "
                    "Path(sys.argv[1]).open('a').write(sys.argv[2]+'\\n')",
                    str(output),
                    "{{payload.value}}",
                ],
            )],
        )
        first, created_one = store.start_workflow(
            definition["id"],
            {"payload": {"value": "once"}},
            idempotency_key="same-key",
        )
        second, created_two = store.start_workflow(
            definition["id"],
            {"payload": {"value": "duplicate"}},
            idempotency_key="same-key",
        )
        self.assertTrue(created_one)
        self.assertFalse(created_two)
        self.assertEqual(first["id"], second["id"])
        wait_run(store, first["id"], {"succeeded"})
        self.assertEqual(output.read_text("utf-8").splitlines(), ["once"])
        runs = store.list_runs(workflow_id=definition["id"])
        self.assertEqual(len(runs), 1)

    def test_agent_template_prompt_env_truncation_and_redaction(self):
        store = self.make_store()
        injected_marker = self.workspace / "agent-injected"
        fake_agent = self.workspace / "fake_agent.py"
        fake_agent.write_text(
            "import os\n"
            "prompt = os.environ.get('AGENT_OFFICE_PROMPT', '')\n"
            "print('PROMPT:' + prompt)\n"
            "print('padding ' * 80)\n",
            encoding="utf-8",
        )
        command = "%s -B %s \"$AGENT_OFFICE_PROMPT\"" % (
            shlex.quote(sys.executable),
            shlex.quote(str(fake_agent)),
        )
        marker_text = "$(touch %s)" % injected_marker
        definition = self.add_definition(
            store,
            "agent env template",
            [{
                "id": "agent",
                "type": "agent",
                "command": command,
                "prompt": "Handle {{payload.task}} with {{payload.apiKey}}",
                "maxOutputBytes": 160,
            }],
        )
        run, _created = store.start_workflow(
            definition["id"],
            {
                "payload": {
                    "task": marker_text,
                    "apiKey": "super-secret-agent-value",
                },
            },
        )
        finished = wait_run(store, run["id"], {"succeeded"})
        step = finished["stepStates"][0]
        self.assertIn("PROMPT:Handle", step["output"])
        self.assertIn(marker_text, step["output"])
        self.assertNotIn("super-secret-agent-value", step["output"])
        self.assertIn("[redacted]", step["output"])
        self.assertTrue(step["outputTruncated"])
        self.assertFalse(injected_marker.exists())

    def test_ask_blocks_resolution_requires_reason_and_continues(self):
        store = self.make_store()
        output = self.workspace / "answer.log"
        definition = self.add_definition(
            store,
            "human approval",
            [
                {
                    "id": "confirm",
                    "type": "ask",
                    "question": "Approve {{payload.name}}?",
                    "options": ["yes", "no"],
                    "requiredReason": True,
                },
                self.code_step(
                    "record",
                    [
                        str(self.append_script),
                        str(output),
                        "{{steps.confirm.answer}}",
                    ],
                ),
            ],
        )
        run, _created = store.start_workflow(
            definition["id"], {"payload": {"name": "demo"}})
        wait_run(store, run["id"], {"waiting_ask"})
        asks = store.list_asks()
        self.assertEqual(len(asks), 1)
        ask = asks[0]
        self.assertEqual(ask["question"], "Approve demo?")
        self.assertTrue(ask["requiredReason"])
        self.assertFalse(output.exists())

        with self.assertRaises(workflows.WorkflowError) as ctx:
            store.resolve_ask(
                run["id"], ask["stepId"], {"answer": "yes", "reason": ""})
        self.assertEqual(ctx.exception.code, "reason_required")
        self.assertEqual(run_for(store, run["id"])["status"], "waiting_ask")

        resolved, queued = store.resolve_ask(
            run["id"],
            ask["stepId"],
            {"answer": "yes", "reason": "reviewed locally"},
        )
        self.assertEqual(resolved["status"], "resolved")
        self.assertIn(queued["status"], {"queued", "running", "waiting_ask"})
        finished = wait_run(store, run["id"], {"succeeded"})
        self.assertEqual(finished["stepStates"][0]["output"], "yes")
        self.assertEqual(finished["stepStates"][0]["status"], "succeeded")
        self.assertEqual(output.read_text("utf-8").splitlines(), ["yes"])
        self.assertEqual(store.list_asks(status="pending"), [])
        resolved_again = store.list_asks(status="resolved")
        self.assertEqual(resolved_again[0]["reason"], "reviewed locally")

    def test_restart_recovers_checkpoint_and_preserves_waiting_ask(self):
        store = self.make_store()
        output = self.workspace / "recovery.log"
        definition = self.add_definition(
            store,
            "recovery",
            [
                self.code_step(
                    "one",
                    [str(self.append_script), str(output), "one"],
                ),
                self.code_step(
                    "two",
                    [
                        str(self.sleep_append_script),
                        "0.8",
                        str(output),
                        "two",
                    ],
                    maxRetries=1,
                ),
            ],
        )
        run, _created = store.start_workflow(definition["id"])
        wait_until(
            lambda: output.exists() and "one" in output.read_text("utf-8"),
            message="first checkpoint",
        )
        wait_until(
            lambda: (
                run_for(store, run["id"])["stepStates"][1]["status"] == "running"
            ),
            message="second step running",
        )
        store.stop_background()
        saved = run_for(store, run["id"])
        self.assertEqual(saved["stepStates"][0]["status"], "succeeded")
        self.assertEqual(saved["stepStates"][1]["status"], "running")
        self.assertEqual(saved["stepStates"][1]["attempts"], 1)

        recovered_store = self.make_store()
        recovered_store.recover_runs()
        finished = wait_run(recovered_store, run["id"], {"succeeded"})
        lines = output.read_text("utf-8").splitlines()
        self.assertEqual(lines.count("one"), 1)
        self.assertEqual(lines.count("two"), 1)
        self.assertEqual(finished["stepStates"][0]["attempts"], 1)
        self.assertEqual(finished["stepStates"][1]["attempts"], 2)
        self.assertEqual(finished["stepStates"][1]["recoveryCount"], 1)
        recovered_store.stop_background()

        ask_store = self.make_store()
        ask_definition = self.add_definition(
            ask_store,
            "persistent ask",
            [{
                "id": "ask-1",
                "type": "ask",
                "question": "Still there?",
                "options": ["yes"],
                "requiredReason": False,
            }],
        )
        ask_run, _ = ask_store.start_workflow(ask_definition["id"])
        wait_run(ask_store, ask_run["id"], {"waiting_ask"})
        ask_id = ask_store.list_asks()[0]["id"]
        restarted = self.make_store()
        restarted.recover_runs()
        preserved = run_for(restarted, ask_run["id"])
        self.assertEqual(preserved["status"], "waiting_ask")
        self.assertEqual(restarted.list_asks()[0]["id"], ask_id)
        restarted.resolve_ask(
            ask_run["id"], "ask-1", {"answer": "yes", "reason": ""})
        wait_run(restarted, ask_run["id"], {"succeeded"})

    def test_retry_cancel_and_timeout_states(self):
        store = self.make_store()
        counter = self.workspace / "counter.txt"
        retry_definition = self.add_definition(
            store,
            "retry",
            [self.code_step(
                "flaky",
                [str(self.flaky_script), str(counter), "2"],
                maxRetries=1,
            )],
        )
        retry_run, _ = store.start_workflow(retry_definition["id"])
        retried = wait_run(store, retry_run["id"], {"succeeded"})
        self.assertEqual(retried["stepStates"][0]["attempts"], 2)
        self.assertEqual(counter.read_text("utf-8"), "2")
        self.assertIn("ok-2", retried["stepStates"][0]["output"])

        timeout_definition = self.add_definition(
            store,
            "step timeout",
            [self.code_step(
                "slow",
                [str(self.sleep_append_script), "5", str(self.root / "never"), "x"],
                timeoutSeconds=0.12,
                maxRetries=0,
            )],
        )
        timeout_run, _ = store.start_workflow(timeout_definition["id"])
        timed_out = wait_run(store, timeout_run["id"], {"failed"}, timeout=8)
        self.assertIn("step_timeout", timed_out["error"])
        self.assertEqual(timed_out["stepStates"][0]["status"], "failed")

        cancel_definition = self.add_definition(
            store,
            "cancel",
            [self.code_step(
                "slow-cancel",
                [str(self.sleep_append_script), "5", str(self.root / "cancel"), "x"],
                timeoutSeconds=10,
            )],
        )
        cancel_run, _ = store.start_workflow(cancel_definition["id"])
        wait_run(store, cancel_run["id"], {"running"})
        cancelled = store.cancel_run(cancel_run["id"])
        self.assertEqual(cancelled["status"], "cancelled")
        self.assertTrue(cancelled["cancelRequested"])
        wait_until(
            lambda: cancel_run["id"] not in store._active_runs,
            timeout=5,
            message="cancelled worker cleanup",
        )

        ask_timeout_definition = self.add_definition(
            store,
            "ask timeout",
            [{
                "id": "wait-human",
                "type": "ask",
                "question": "Too late?",
                "options": ["yes"],
            }],
            timeoutSeconds=0.12,
        )
        ask_run, _ = store.start_workflow(ask_timeout_definition["id"])
        wait_run(store, ask_run["id"], {"waiting_ask"})
        deadline = time.monotonic() + 2.0
        while time.monotonic() < deadline:
            store.tick()
            if run_for(store, ask_run["id"])["status"] == "timed_out":
                break
            time.sleep(0.03)
        expired = run_for(store, ask_run["id"])
        self.assertEqual(expired["status"], "timed_out")
        self.assertEqual(store.list_asks(status="pending"), [])
        self.assertEqual(store.list_asks(status="expired")[0]["status"], "expired")

    def test_schedule_and_webhook_trigger_deduplication(self):
        store = self.make_store()
        schedule_output = self.workspace / "schedule.log"
        schedule_definition = self.add_definition(
            store,
            "scheduled",
            [self.code_step(
                "write",
                [str(self.append_script), str(schedule_output), "tick"],
            )],
            everySeconds=10,
        )
        with store.lock:
            stored = store._find_definition_locked(schedule_definition["id"])
            stored["scheduleNextAt"] = workflows._iso_from_timestamp(
                store.clock() - 25)
            store._save()
        store.tick()
        store.tick()
        failed_or_done = wait_until(
            lambda: next(
                (
                    row for row in store.list_runs(
                        workflow_id=schedule_definition["id"])
                    if row["status"] in {"succeeded", "failed"}
                ),
                None,
            ),
            message="scheduled run completion",
        )
        self.assertEqual(failed_or_done["status"], "succeeded")
        self.assertEqual(
            len(store.list_runs(workflow_id=schedule_definition["id"])), 1)
        self.assertEqual(
            schedule_output.read_text("utf-8").splitlines(), ["tick"])

        restarted = self.make_store()
        restarted.recover_runs()
        restarted.tick()
        time.sleep(0.08)
        self.assertEqual(
            len(restarted.list_runs(workflow_id=schedule_definition["id"])), 1)
        with restarted.lock:
            stored = restarted._find_definition_locked(
                schedule_definition["id"])
            stored["scheduleNextAt"] = workflows._iso_from_timestamp(
                restarted.clock() - 1)
            restarted._save()
        restarted.tick()
        wait_until(
            lambda: len(restarted.list_runs(
                workflow_id=schedule_definition["id"])) == 2,
            message="second scheduled run",
        )
        wait_until(
            lambda: len(schedule_output.read_text("utf-8").splitlines()) == 2,
            message="second scheduled execution",
        )

        # 第二个定时运行由 restarted 实例的后台线程执行；等它落盘稳定后统一用
        # restarted 写 webhook 定义，避免旧 store 实例的过期快照把新定义覆写掉。
        wait_until(
            lambda: len(restarted.list_runs(
                workflow_id=schedule_definition["id"])) == 2
            and all(
                row["status"] in {"succeeded", "failed"}
                for row in restarted.list_runs(
                    workflow_id=schedule_definition["id"])),
            message="scheduled runs settled before webhook",
        )
        time.sleep(0.05)
        webhook_output = self.workspace / "webhook.log"
        webhook_definition = self.add_definition(
            restarted,
            "webhook payload",
            [self.code_step(
                "write",
                [
                    str(self.append_script),
                    str(webhook_output),
                    "{{payload.message}}",
                ],
            )],
        )
        raw_state = json.loads(
            (self.state / workflows.STATE_FILENAME).read_text("utf-8"))
        stored_definition = next(
            row for row in raw_state["definitions"]
            if row["id"] == webhook_definition["id"])
        token = stored_definition["webhookToken"]
        webhook_body = {
            "payload": {
                "message": "hello",
                "apiKey": "super-secret-webhook-value",
            },
            "idempotencyKey": "event-1",
        }
        hook_run, created = restarted.trigger_webhook(token, webhook_body)
        duplicate, duplicated = restarted.trigger_webhook(token, webhook_body)
        self.assertTrue(created)
        self.assertFalse(duplicated)
        self.assertEqual(hook_run["id"], duplicate["id"])
        self.assertNotIn(
            "super-secret-webhook-value", json.dumps(hook_run))
        self.assertNotIn(token, json.dumps(hook_run))
        self.assertEqual(
            hook_run["payload"]["apiKey"], "[redacted]")
        wait_until(
            lambda: len(webhook_output.read_text("utf-8").splitlines()) == 1,
            message="webhook execution",
        )
        self.assertEqual(webhook_output.read_text("utf-8").splitlines(), ["hello"])
        with self.assertRaises(workflows.WorkflowError) as ctx:
            restarted.trigger_webhook("0" * 64, webhook_body)
        self.assertEqual(ctx.exception.status, 404)
        self.assertEqual(ctx.exception.code, "invalid_webhook")

    def test_global_and_workflow_concurrency_limits(self):
        global_state = self.root / "global-state"
        global_state.mkdir()
        global_store = workflows.WorkflowsStore(
            global_state, max_concurrent_runs=1)
        self.stores.append(global_store)
        global_out = self.workspace / "global.log"
        first = global_store.create_definition({
            "name": "global a",
            "workspace": str(self.workspace),
            "steps": [self.code_step(
                "slow",
                [str(self.sleep_append_script), "0.45", str(global_out), "a"],
            )],
        })
        second = global_store.create_definition({
            "name": "global b",
            "workspace": str(self.workspace),
            "steps": [self.code_step(
                "slow",
                [str(self.sleep_append_script), "0.15", str(global_out), "b"],
            )],
        })
        run_a, _ = global_store.start_workflow(first["id"])
        run_b, _ = global_store.start_workflow(second["id"])
        wait_run(global_store, run_a["id"], {"running"})
        self.assertEqual(
            run_for(global_store, run_b["id"])["status"], "queued")
        wait_run(global_store, run_a["id"], {"succeeded"})
        wait_run(global_store, run_b["id"], {"succeeded"})
        self.assertEqual(
            global_out.read_text("utf-8").splitlines(), ["a", "b"])

        workflow_state = self.root / "workflow-state"
        workflow_state.mkdir()
        workflow_store = workflows.WorkflowsStore(
            workflow_state, max_concurrent_runs=2)
        self.stores.append(workflow_store)
        workflow_out = self.workspace / "workflow-concurrency.log"
        limited = workflow_store.create_definition({
            "name": "limited workflow",
            "workspace": str(self.workspace),
            "maxConcurrency": 1,
            "steps": [self.code_step(
                "slow",
                [str(self.sleep_append_script), "0.45", str(workflow_out), "w"],
            )],
        })
        other = workflow_store.create_definition({
            "name": "other workflow",
            "workspace": str(self.workspace),
            "maxConcurrency": 1,
            "steps": [self.code_step(
                "slow",
                [str(self.sleep_append_script), "0.2", str(workflow_out), "o"],
            )],
        })
        w1, _ = workflow_store.start_workflow(limited["id"])
        w2, _ = workflow_store.start_workflow(limited["id"])
        o1, _ = workflow_store.start_workflow(other["id"])
        wait_run(workflow_store, w1["id"], {"running"})
        self.assertEqual(
            run_for(workflow_store, w2["id"])["status"], "queued")
        wait_run(workflow_store, o1["id"], {"running"})
        wait_run(workflow_store, w1["id"], {"succeeded"})
        wait_run(workflow_store, w2["id"], {"succeeded"})
        wait_run(workflow_store, o1["id"], {"succeeded"})

    def test_background_thread_stops_cleanly(self):
        store = self.make_store()
        thread = store.start_background(interval=0.05)
        self.assertIsNotNone(thread)
        self.assertTrue(thread.is_alive())
        store.stop_background(timeout=2.0)
        self.assertFalse(thread.is_alive())
        self.assertNotIn(
            "ao-workflows-tick",
            [item.name for item in threading.enumerate() if item.is_alive()],
        )


class BridgeHarness:
    """Temporary bridge with isolated state, HOME, port, and browser token."""

    def __init__(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-workflows-bridge-")
        self.root = Path(self.tmp.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.workspace = self.root / "workspace"
        self.workspace.mkdir()
        self.home = self.root / "home"
        self.home.mkdir()
        self.session = secrets.token_hex(32)
        token_path = self.state / "browser-session.token"
        token_path.write_text(self.session + "\n", encoding="utf-8")
        token_path.chmod(0o600)
        self.providers = self.state / "providers.json"
        self.providers.write_text("{}", encoding="utf-8")
        self.providers.chmod(0o600)
        self.port = free_port()
        self.log_path = self.root / "bridge.log"
        self.proc = None
        env = sanitized_environment()
        env.update({
            "HOME": str(self.home),
            "PYTHONDONTWRITEBYTECODE": "1",
            "BRIDGE_STATE_DIR": str(self.state),
            "BRIDGE_STATE": str(self.state / "bridge-state.json"),
            "BRIDGE_PROVIDERS": str(self.providers),
            "AGENT_OFFICE_BRIDGE_URL": "http://127.0.0.1:%d" % self.port,
            "AGENT_OFFICE_SESSION_HOST_DIR": str(self.state / "session-host"),
            "AO_SESSION_HOST_IDLE_EXIT": "1",
            "AO_PR_WATCH_AUTOPOLL": "0",
            "AO_WORKFLOWS_AUTOTICK": "1",
            "AO_WORKFLOWS_TICK_INTERVAL": "0.05",
        })
        self.env = env

    def start(self):
        with self.log_path.open("ab") as log_handle:
            self.proc = subprocess.Popen(
                [sys.executable, "-B", "-I", str(BRIDGE),
                 "--port", str(self.port)],
                cwd=str(self.root),
                env=self.env,
                stdout=log_handle,
                stderr=subprocess.STDOUT,
            )

        def healthy():
            status, _payload, _headers = self.request_full(
                "/health", session=False, origin=None, timeout=1.0)
            return status == 200

        try:
            wait_until(healthy, timeout=30.0, message="workflow bridge health")
        except Exception:
            self.stop()
            raise
        return self

    def stop(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=8)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=5)

    def close(self):
        self.stop()
        self.tmp.cleanup()

    def request_full(self, path, method="GET", body=None, session=True,
                     origin=DEFAULT_ORIGIN, headers=None, timeout=20,
                     raw_body=None):
        data = raw_body
        if data is None and body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        request_headers = {"Content-Type": "application/json"}
        if origin is not None:
            request_headers["Origin"] = origin
        if session is True:
            request_headers["X-Agent-Office-Session"] = self.session
        elif isinstance(session, str) and session:
            request_headers["X-Agent-Office-Session"] = session
        request_headers.update(headers or {})
        conn = http.client.HTTPConnection(
            "127.0.0.1", self.port, timeout=timeout)
        try:
            conn.request(method, path, body=data, headers=request_headers)
            response = conn.getresponse()
            raw = response.read()
            response_headers = {
                key.lower(): value for key, value in response.getheaders()
            }
            try:
                payload = json.loads(raw.decode("utf-8")) if raw else None
            except (ValueError, UnicodeDecodeError):
                payload = raw.decode("utf-8", errors="replace")
            return response.status, payload, response_headers
        finally:
            conn.close()

    def api(self, path, method="GET", body=None, **kwargs):
        status, payload, _headers = self.request_full(
            path, method=method, body=body, **kwargs)
        return status, payload

    def find_definition(self, workflow_id):
        raw = json.loads(
            (self.state / workflows.STATE_FILENAME).read_text("utf-8"))
        return next(
            row for row in raw["definitions"]
            if row["id"] == workflow_id)


class WorkflowBridgeAPITests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.harness = BridgeHarness().start()

    @classmethod
    def tearDownClass(cls):
        cls.harness.close()

    def assert_api_error(self, result, status, code):
        actual, payload = result
        self.assertEqual(actual, status, payload)
        self.assertIsInstance(payload, dict, payload)
        self.assertEqual(payload.get("code"), code, payload)
        self.assertTrue(payload.get("error"), payload)
        return payload

    def test_auth_cors_invalid_input_and_webhook_size_limit(self):
        h = self.harness
        expected_unauthorized = {
            "error": "browser session required",
            "code": "unauthorized",
        }
        for method, path, body in (
            ("GET", "/workflows", None),
            ("GET", "/workflows/runs", None),
            ("GET", "/workflows/asks", None),
            ("POST", "/workflows", {}),
            ("PATCH", "/workflows/wf-0123456789ab", {"name": "x"}),
            ("DELETE", "/workflows/wf-0123456789ab", None),
        ):
            status, payload = h.api(
                path, method=method, body=body, session=False, origin=None)
            self.assertEqual(status, 401, (method, path, payload))
            self.assertEqual(payload, expected_unauthorized)

        status, _payload, headers = h.request_full(
            "/workflows",
            method="OPTIONS",
            session=False,
            headers={
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers":
                    "Content-Type, X-Agent-Office-Session",
            },
        )
        self.assertEqual(status, 204)
        self.assertIn("PATCH", headers.get("access-control-allow-methods", ""))
        self.assertIn(
            "X-Agent-Office-Session",
            headers.get("access-control-allow-headers", ""),
        )

        self.assert_api_error(
            h.api("/workflows", "POST", {}), 400, "bad_name")
        self.assert_api_error(
            h.api(
                "/workflows",
                "POST",
                raw_body=b"{not-json",
            ),
            400,
            "bad_request",
        )
        self.assert_api_error(
            h.api("/workflows/wf-ffffffffffff/start", "POST", {}),
            404,
            "not_found",
        )
        self.assert_api_error(
            h.api("/workflows/webhook/not-a-token", "POST", {}),
            404,
            "invalid_webhook",
        )
        self.assert_api_error(
            h.api(
                "/workflows/webhook/" + ("0" * 64),
                "POST",
                raw_body=b"{bad",
                session=False,
                origin=None,
            ),
            400,
            "bad_request",
        )
        oversized = b"{" + (b" " * (workflows.WEBHOOK_BODY_LIMIT + 10)) + b"}"
        self.assert_api_error(
            h.api(
                "/workflows/webhook/" + ("0" * 64),
                "POST",
                raw_body=oversized,
                session=False,
                origin=None,
            ),
            413,
            "payload_too_large",
        )

    def test_crud_start_idempotency_ask_webhook_and_redaction(self):
        h = self.harness
        output = h.workspace / "api-output.log"
        default_body = {
            "name": "API workflow " + secrets.token_hex(3),
            "description": "modeled through the real temporary bridge",
            "workspace": str(h.workspace),
            "everySeconds": 3600,
            "steps": [
                {
                    "id": "approve",
                    "type": "ask",
                    "question": "Confirm {{payload.message}}",
                    "options": ["yes", "no"],
                    "requiredReason": True,
                },
                {
                    "id": "record",
                    "type": "code",
                    "argv": [
                        sys.executable,
                        "-B",
                        "-c",
                        (
                            "import sys; from pathlib import Path; "
                            "Path(sys.argv[1]).open('a', encoding='utf-8')"
                            ".write(sys.argv[2]+'\\n')"
                        ),
                        str(output),
                        "{{steps.approve.answer}}",
                    ],
                },
            ],
        }
        status, created = h.api("/workflows", "POST", default_body)
        self.assertEqual(status, 201, created)
        workflow_id = created["workflow"]["id"]
        serialized = json.dumps(created)
        self.assertNotIn("webhookToken", serialized)
        self.assertTrue(created["workflow"]["webhookConfigured"])
        stored = h.find_definition(workflow_id)
        webhook_token = stored["webhookToken"]
        self.assertNotIn(webhook_token, serialized)

        status, listed = h.api("/workflows")
        self.assertEqual(status, 200, listed)
        self.assertTrue(any(
            row["id"] == workflow_id for row in listed["workflows"]))

        status, patched = h.api(
            "/workflows/" + workflow_id,
            "PATCH",
            {"description": "patched description"},
        )
        self.assertEqual(status, 200, patched)
        self.assertEqual(
            patched["workflow"]["description"], "patched description")
        self.assertNotIn("webhookToken", json.dumps(patched))
        self.assert_api_error(
            h.api(
                "/workflows/" + workflow_id,
                "PATCH",
                {"steps": [{"type": "code", "command": "echo bad"}]},
            ),
            400,
            "bad_argv",
        )

        manual_body = {
            "idempotencyKey": "manual-1",
            "payload": {
                "message": "manual",
                "apiKey": "super-secret-manual-value",
            },
        }
        status, manual_one = h.api(
            "/workflows/%s/start" % workflow_id, "POST", manual_body)
        self.assertEqual(status, 201, manual_one)
        status, manual_two = h.api(
            "/workflows/%s/start" % workflow_id, "POST", manual_body)
        self.assertEqual(status, 201, manual_two)
        self.assertEqual(manual_two, manual_one)
        run_id = manual_one["run"]["id"]
        self.assertEqual(manual_two["run"]["id"], run_id)

        wait_until(
            lambda: h.api("/workflows/runs/" + run_id)[1]["run"]["status"]
            == "waiting_ask",
            message="manual run waiting ask",
        )
        status, run_payload = h.api("/workflows/runs/" + run_id)
        self.assertEqual(status, 200, run_payload)
        rendered_run = json.dumps(run_payload)
        self.assertNotIn("super-secret-manual-value", rendered_run)
        self.assertNotIn(webhook_token, rendered_run)
        self.assertEqual(
            run_payload["run"]["payload"]["apiKey"], "[redacted]")

        status, asks_payload = h.api("/workflows/asks")
        self.assertEqual(status, 200, asks_payload)
        ask = next(
            row for row in asks_payload["asks"] if row["runId"] == run_id)
        self.assertEqual(ask["question"], "Confirm manual")
        self.assert_api_error(
            h.api(
                "/workflows/runs/%s/ask/%s/resolve" % (
                    run_id, ask["stepId"]),
                "POST",
                {"answer": "yes", "reason": ""},
            ),
            400,
            "reason_required",
        )
        self.assert_api_error(
            h.api("/workflows/" + workflow_id, "DELETE"),
            409,
            "workflow_active",
        )
        status, resolved = h.api(
            "/workflows/runs/%s/ask/%s/resolve" % (
                run_id, ask["stepId"]),
            "POST",
            {"answer": "yes", "reason": "approved in test"},
        )
        self.assertEqual(status, 200, resolved)
        self.assertEqual(resolved["ask"]["status"], "resolved")
        wait_until(
            lambda: h.api("/workflows/runs/" + run_id)[1]["run"]["status"]
            == "succeeded",
            message="manual run succeeded",
        )
        self.assertEqual(output.read_text("utf-8").splitlines(), ["yes"])

        status, runs_payload = h.api(
            "/workflows/runs?workflowId=" + workflow_id)
        self.assertEqual(status, 200, runs_payload)
        self.assertTrue(any(
            row["id"] == run_id for row in runs_payload["runs"]))

        webhook_path = "/workflows/webhook/" + webhook_token
        hook_body = {
            "payload": {
                "message": "hook",
                "apiKey": "super-secret-webhook-value",
            },
            "idempotencyKey": "event-1",
        }
        status, hook_one = h.api(
            webhook_path, "POST", hook_body, session=False, origin=None)
        self.assertEqual(status, 202, hook_one)
        status, hook_two = h.api(
            webhook_path, "POST", hook_body, session=False, origin=None)
        self.assertEqual(status, 200, hook_two)
        self.assertTrue(hook_two.get("existing"))
        self.assertEqual(hook_one["run"]["id"], hook_two["run"]["id"])
        hook_run_id = hook_one["run"]["id"]
        hook_serialized = json.dumps(hook_one)
        self.assertNotIn("super-secret-webhook-value", hook_serialized)
        self.assertNotIn(webhook_token, hook_serialized)
        self.assertEqual(
            hook_one["run"]["payload"]["apiKey"], "[redacted]")
        wait_until(
            lambda: h.api("/workflows/runs/" + hook_run_id)[1]["run"]["status"]
            == "waiting_ask",
            message="webhook run waiting ask",
        )
        asks = h.api("/workflows/asks")[1]["asks"]
        hook_ask = next(
            row for row in asks if row["runId"] == hook_run_id)
        self.assertEqual(hook_ask["question"], "Confirm hook")
        status, _ = h.api(
            "/workflows/runs/%s/ask/%s/resolve" % (
                hook_run_id, hook_ask["stepId"]),
            "POST",
            {"answer": "yes", "reason": "webhook approved"},
        )
        self.assertEqual(status, 200)
        wait_until(
            lambda: h.api("/workflows/runs/" + hook_run_id)[1]["run"]["status"]
            == "succeeded",
            message="webhook run succeeded",
        )
        self.assertEqual(
            output.read_text("utf-8").splitlines(), ["yes", "yes"])
        self.assertNotIn(
            "super-secret-manual-value",
            json.dumps(h.api("/workflows/runs")[1]),
        )

        status, deleted = h.api("/workflows/" + workflow_id, "DELETE")
        self.assertEqual(status, 200, deleted)
        self.assertTrue(deleted.get("removed"))
        self.assert_api_error(
            h.api("/workflows/" + workflow_id, "DELETE"), 404, "not_found")
        status, history = h.api("/workflows/runs/" + run_id)
        self.assertEqual(status, 200, history)
        self.assertEqual(history["run"]["workflowId"], workflow_id)
        status_file = h.state / workflows.STATE_FILENAME
        self.assertEqual(stat.S_IMODE(status_file.stat().st_mode), 0o600)


if __name__ == "__main__":
    unittest.main()
