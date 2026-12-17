#!/usr/bin/env python3
"""Authenticated PR trigger, token rotation, and PR watch bridge tests."""
from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import stat
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import pr_watch  # noqa: E402
import workflows  # noqa: E402
from tests.test_workflows import BridgeHarness, wait_until  # noqa: E402


def sign(secret, raw):
    return "sha256=" + hmac.new(
        secret.encode("utf-8"), raw, hashlib.sha256).hexdigest()


class WorkflowPrTriggerUnitTests(unittest.TestCase):
    def test_pr_watch_observer_is_sanitized_idempotent_and_non_blocking(self):
        with tempfile.TemporaryDirectory(prefix="ao-workflow-pr-") as tmp:
            root = Path(tmp).resolve()
            state = root / "state"
            state.mkdir(mode=0o700)
            workspace = root / "workspace"
            workspace.mkdir()
            secret = "test-webhook-" + secrets.token_hex(12)
            secret_file = state / pr_watch.WEBHOOK_SECRET_FILENAME
            secret_file.write_text(secret + "\n", encoding="utf-8")
            secret_file.chmod(0o600)
            observed = []
            watch_store = pr_watch.PrWatchStore(
                state,
                webhook_observer=lambda event: observed.append(event),
            )
            workflow_store = workflows.WorkflowsStore(state)
            self.addCleanup(workflow_store.stop_background, 2.0)
            output = workspace / "pr.log"
            definition = workflow_store.create_definition({
                "name": "PR failure workflow",
                "workspace": str(workspace),
                "prTrigger": {
                    "enabled": True,
                    "events": ["check_run"],
                    "signals": ["failure"],
                    "repositories": ["acme/demo"],
                    "branches": ["main"],
                },
                "steps": [{
                    "id": "record",
                    "type": "code",
                    "argv": [
                        sys.executable, "-B", "-c",
                        (
                            "import sys; from pathlib import Path; "
                            "Path(sys.argv[1]).open('a', encoding='utf-8')"
                            ".write(sys.argv[2] + '\\n')"
                        ),
                        str(output),
                        "pr-{{payload.pr.number}}",
                    ],
                }],
            })
            payload = {
                "action": "completed",
                "repository": {"full_name": "acme/demo"},
                "check_run": {
                    "pull_requests": [{"number": 42}],
                    "head_branch": "main",
                    "conclusion": "FAILURE",
                    "output": {"text": "COMMENT-BODY-SENTINEL"},
                },
            }
            raw = json.dumps(payload).encode("utf-8")
            headers = {
                "X-GitHub-Event": "check_run",
                "X-GitHub-Delivery": "delivery-" + secrets.token_hex(6),
                "X-Hub-Signature-256": sign(secret, raw),
            }
            status, result = watch_store.ingest_webhook(raw, headers)
            self.assertEqual(status, 202)
            self.assertEqual(result["matched"], 0)
            self.assertEqual(len(observed), 1)
            event = observed[0]
            self.assertEqual(event["event"], "check_run")
            self.assertEqual(event["signal"], "failure")
            self.assertEqual(event["repo"], "acme/demo")
            self.assertEqual(event["prNumbers"], [42])
            self.assertEqual(event["branches"], ["main"])
            self.assertNotIn(
                "COMMENT-BODY-SENTINEL", json.dumps(event))

            first = workflow_store.trigger_pr_event(event)
            second = workflow_store.trigger_pr_event(event)
            self.assertEqual(first["matched"], 1)
            self.assertEqual(first["created"], 1)
            self.assertEqual(second["matched"], 1)
            self.assertEqual(second["created"], 0)
            self.assertEqual(second["existing"], 1)
            self.assertEqual(
                first["runs"][0]["run"]["id"],
                second["runs"][0]["run"]["id"],
            )
            self.assertEqual(
                first["runs"][0]["run"]["workflowId"], definition["id"])
            wait_until(
                lambda: output.exists() and
                output.read_text("utf-8").splitlines() == ["pr-42"],
                message="PR workflow execution",
            )
            runs = workflow_store.list_runs(workflow_id=definition["id"])
            self.assertEqual(len(runs), 1)
            self.assertEqual(runs[0]["trigger"]["type"], "pr")
            self.assertEqual(runs[0]["trigger"]["event"], "check_run")
            self.assertNotIn(
                "COMMENT-BODY-SENTINEL",
                (state / workflows.STATE_FILENAME).read_text("utf-8"),
            )

            mismatched = workflow_store.trigger_pr_event({
                "event": "pull_request",
                "action": "opened",
                "signal": "update",
                "repo": "other/repo",
                "prNumbers": [9],
                "branches": ["main"],
                "deliveryId": "delivery-mismatch",
            })
            self.assertEqual(mismatched["matched"], 0)

            failing_store = pr_watch.PrWatchStore(
                state,
                webhook_observer=lambda _event: (_ for _ in ()).throw(
                    RuntimeError("observer down")),
            )
            status, result = failing_store.ingest_webhook(raw, headers)
            self.assertEqual(status, 202)
            self.assertIn("event", result)


class WorkflowPrBridgeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.harness = BridgeHarness().start()

    @classmethod
    def tearDownClass(cls):
        cls.harness.close()

    def test_token_rotation_pr_callback_and_idempotency(self):
        h = self.harness
        output = h.workspace / ("pr-api-" + secrets.token_hex(3) + ".log")
        status, created = h.api("/workflows", "POST", {
            "name": "PR callback " + secrets.token_hex(2),
            "workspace": str(h.workspace),
            "prTrigger": {
                "enabled": True,
                "events": ["pull_request"],
                "actions": ["opened"],
                "signals": ["update"],
                "repositories": ["acme/demo"],
                "branches": ["feature/pr"],
            },
            "steps": [{
                "id": "record",
                "type": "code",
                "argv": [
                    sys.executable, "-B", "-c",
                    (
                        "import sys; from pathlib import Path; "
                        "Path(sys.argv[1]).open('a', encoding='utf-8')"
                        ".write(sys.argv[2] + '\\n')"
                    ),
                    str(output),
                    "{{payload.pr.number}}",
                ],
            }],
        })
        self.assertEqual(status, 201, created)
        workflow_id = created["workflow"]["id"]
        self.assertNotIn("webhookToken", json.dumps(created))
        self.assertTrue(created["workflow"]["prTrigger"]["enabled"])

        status, token_one = h.api(
            "/workflows/%s/webhook-token" % workflow_id)
        self.assertEqual(status, 200, token_one)
        old_token = token_one["webhook"]["token"]
        self.assertRegex(old_token, r"^[0-9a-f]{64}$")
        self.assertNotIn(
            old_token, json.dumps(h.api("/workflows")[1]))

        status, rotated = h.api(
            "/workflows/%s/webhook-token/rotate" % workflow_id,
            "POST",
            {},
        )
        self.assertEqual(status, 200, rotated)
        new_token = rotated["webhook"]["token"]
        self.assertRegex(new_token, r"^[0-9a-f]{64}$")
        self.assertNotEqual(old_token, new_token)
        self.assertEqual(
            h.api(
                "/workflows/webhook/" + old_token,
                "POST",
                {"payload": {"after": "rotation"}},
                session=False,
                origin=None,
            )[0],
            404,
        )
        status, _payload = h.api(
            "/workflows/webhook/" + new_token,
            "POST",
            {"payload": {"after": "rotation"}},
            session=False,
            origin=None,
        )
        self.assertEqual(status, 202)

        denied = h.api(
            "/workflows/pr-events",
            "POST",
            {"event": "pull_request"},
            session=False,
            origin=None,
        )
        self.assertEqual(denied[0], 401)

        event = {
            "event": "pull_request",
            "action": "opened",
            "signal": "update",
            "repo": "acme/demo",
            "prNumbers": [73],
            "branches": ["feature/pr"],
            "deliveryId": "delivery-api-" + secrets.token_hex(4),
        }
        status, first = h.api(
            "/workflows/pr-events", "POST", event)
        self.assertEqual(status, 202, first)
        self.assertEqual(first["created"], 1)
        status, second = h.api(
            "/workflows/pr-events", "POST", event)
        self.assertEqual(status, 200, second)
        self.assertTrue(second["existing"] == 1)
        self.assertEqual(second["created"], 0)
        self.assertEqual(
            first["runs"][0]["run"]["id"],
            second["runs"][0]["run"]["id"],
        )
        wait_until(
            lambda: output.exists() and
            "73" in output.read_text("utf-8").splitlines(),
            message="API PR workflow execution",
        )
        self.assertEqual(
            len(h.api(
                "/workflows/runs?workflowId=" + workflow_id)[1]["runs"]),
            2,
        )
        state_path = h.state / workflows.STATE_FILENAME
        self.assertEqual(stat.S_IMODE(state_path.stat().st_mode), 0o600)

        bad = h.api(
            "/workflows/pr-events",
            "POST",
            {"event": "unknown", "deliveryId": "x"},
        )
        self.assertEqual(bad[0], 400)
        self.assertEqual(bad[1]["code"], "bad_pr_event")


if __name__ == "__main__":
    unittest.main()
