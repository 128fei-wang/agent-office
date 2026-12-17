#!/usr/bin/env python3
"""PR 看护 Webhook、secret 与复检策略测试。"""
from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import stat
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import pr_watch  # noqa: E402
from tests.test_pr_watch import (  # noqa: E402
    BridgeHarness,
    failing_ci_payload,
    healthy_payload,
    wait_until,
)


def webhook_signature(secret, raw_body):
    digest = hmac.new(
        secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    return "sha256=" + digest


def raw_webhook(event, payload):
    return json.dumps(payload, ensure_ascii=False).encode("utf-8")


def post_webhook(harness, path, event, payload, secret="", token="",
                 signature=None, extra_headers=None, session=False):
    raw = raw_webhook(event, payload)
    headers = {"Content-Type": "application/json"}
    if secret:
        headers["X-Hub-Signature-256"] = (
            signature if signature is not None
            else webhook_signature(secret, raw))
    if token:
        headers["X-Agent-Office-Webhook-Token"] = token
    if event:
        headers["X-GitHub-Event"] = event
    headers.update(extra_headers or {})
    return harness.request_full(
        path,
        method="POST",
        raw_body=raw,
        session=session,
        origin=None,
        headers=headers,
        timeout=20,
    )


STATUS_FAILING = {
    "state": "OPEN",
    "mergeable": "MERGEABLE",
    "mergeStateStatus": "CLEAN",
    "reviewDecision": "REVIEW_REQUIRED",
    "statusCheckRollup": [{
        "__typename": "CheckRun",
        "name": "unit",
        "status": "COMPLETED",
        "conclusion": "FAILURE",
    }],
    "comments": [],
    "reviews": [],
    "headRefName": "feature/policy",
}
STATUS_HEALTHY = {
    "state": "OPEN",
    "mergeable": "MERGEABLE",
    "mergeStateStatus": "CLEAN",
    "reviewDecision": "APPROVED",
    "statusCheckRollup": [{
        "__typename": "CheckRun",
        "name": "unit",
        "status": "COMPLETED",
        "conclusion": "SUCCESS",
    }],
    "comments": [],
    "reviews": [],
    "headRefName": "feature/policy",
}


class FakeOrchestration:
    def __init__(self):
        self.lock = threading.RLock()
        self.data = {"dispatches": []}
        self.messages = []

    def _run(self, run_id, include_removed=True):
        return {
            "id": run_id,
            "mode": "coordinator",
            "coordinatorCmd": "true",
            "status": "idle",
            "auto": True,
            "removed": False,
        }

    def enqueue_message(self, run_id, body):
        row = dict(body)
        row["id"] = "qmsg-%d" % (len(self.messages) + 1)
        self.messages.append(row)
        return row


class FakeClock:
    def __init__(self, value=1_800_000_000.0):
        self.value = float(value)

    def __call__(self):
        return self.value

    def advance(self, seconds):
        self.value += float(seconds)


class FakeRunner:
    def __init__(self, payload=None, returncode=0, stderr=""):
        self.payload = payload
        self.returncode = returncode
        self.stderr = stderr
        self.calls = []

    def __call__(self, command, env, timeout):
        self.calls.append({
            "command": list(command),
            "envKeys": sorted(env.keys()),
            "timeout": timeout,
        })
        stdout = (
            json.dumps(self.payload, ensure_ascii=False)
            if self.payload is not None else "")
        return SimpleNamespace(
            returncode=self.returncode,
            stdout=stdout,
            stderr=self.stderr,
        )


class PrWatchWebhookBridgeTest(unittest.TestCase):
    def test_01_auth_ping_oversize_tokens_and_watch_secrets(self):
        global_secret = "ao-webhook-global-" + secrets.token_hex(12)
        watch_secret = "ao-webhook-watch-" + secrets.token_hex(12)
        h = BridgeHarness(extra_env={
            "AO_PR_WATCH_AUTOPOLL": "0",
            "AO_PR_WATCH_WEBHOOK_SECRET": global_secret,
            "AO_PR_WATCH_RECHECK_INTERVAL": "30",
        }).start()
        try:
            run = h.create_run()["id"]
            pr_url = "https://github.com/acme/demo/pull/701"
            h.set_gh(pr_url, {"payload": healthy_payload()})
            watch = h.create_watch(run, pr_url)

            status, payload, _headers = post_webhook(
                h, "/pr-watches/webhook", "ping", {"zen": "sentinel-zen"})
            self.assertEqual(status, 401, payload)
            self.assertEqual(payload["code"], "webhook_unauthorized")

            status, payload, _headers = post_webhook(
                h, "/pr-watches/webhook", "ping", {"zen": "sentinel-zen"},
                signature="sha256=" + ("0" * 64))
            self.assertEqual(status, 401, payload)

            huge = b'{"pad":"' + (b"x" * pr_watch.MAX_WEBHOOK_BODY_BYTES) + b'"}'
            status, payload, _headers = h.request_full(
                "/pr-watches/webhook",
                method="POST",
                raw_body=huge,
                session=False,
                origin=None,
                headers={
                    "Content-Type": "application/json",
                    "X-GitHub-Event": "ping",
                },
                timeout=20,
            )
            self.assertEqual(status, 413, payload)
            self.assertEqual(payload["code"], "webhook_body_too_large")

            status, payload, _headers = post_webhook(
                h, "/pr-watches/webhook", "ping",
                {"zen": "sentinel-zen"}, secret=global_secret)
            self.assertEqual(status, 200, payload)
            self.assertEqual(payload, {
                "ok": True,
                "event": "ping",
                "pong": True,
                "matched": 0,
                "queued": 0,
            })
            self.assertNotIn("sentinel-zen", json.dumps(payload))

            event_payload = {
                "action": "completed",
                "repository": {"full_name": "acme/demo"},
                "check_run": {
                    "pull_requests": [{"number": 701}],
                    "status": "COMPLETED",
                    "conclusion": "SUCCESS",
                    "output": {"title": "payload-sentinel"},
                },
            }
            status, payload, _headers = post_webhook(
                h, "/pr-watches/webhook", "check_run", event_payload,
                token=global_secret)
            self.assertEqual(status, 202, payload)
            self.assertEqual(payload["matched"], 1)
            self.assertEqual(payload["queued"], 1)
            self.assertNotIn("payload-sentinel", json.dumps(payload))
            wait_until(
                lambda: h.api(
                    "/pr-watches/" + watch["id"])[1]["watch"]["polls"] >= 1,
                timeout=12,
                message="token-authenticated webhook check",
            )

            status, stored = h.api(
                "/pr-watches/%s/webhook-secret" % watch["id"],
                "POST", {"secret": watch_secret})
            self.assertEqual(status, 200, stored)
            self.assertNotIn(watch_secret, json.dumps(stored, ensure_ascii=False))
            self.assertTrue(stored["webhook"]["hasWatchSecret"])
            self.assertEqual(
                stored["webhook"]["endpoint"],
                "/pr-watches/webhook/" + watch["id"])
            secrets_path = h.state / "pr-watch-webhook-secrets.json"
            self.assertEqual(
                stat.S_IMODE(secrets_path.stat().st_mode), 0o600)
            self.assertIn(watch_secret, secrets_path.read_text("utf-8"))
            self.assertNotIn(watch_secret, h.state_text())
            self.assertNotIn(watch_secret, h.log_text())

            status, payload, _headers = post_webhook(
                h, "/pr-watches/webhook/" + watch["id"], "check_run",
                event_payload, signature="sha256=" + ("f" * 64))
            self.assertEqual(status, 401, payload)
            status, payload, _headers = post_webhook(
                h, "/pr-watches/webhook/" + watch["id"], "check_run",
                event_payload, secret=watch_secret)
            self.assertEqual(status, 202, payload)
            self.assertEqual(payload["matched"], 1)

            status, payload = h.api(
                "/pr-watches/%s/webhook-secret" % watch["id"], "DELETE")
            self.assertEqual(status, 200, payload)
            self.assertFalse(payload["webhook"]["hasWatchSecret"])
            self.assertTrue(payload["webhook"]["hasGlobalSecret"])
            self.assertEqual(
                stat.S_IMODE((h.state / "pr-watches.json").stat().st_mode),
                0o600)
        finally:
            h.close()

    def test_02_event_mapping_dedupe_recovery_and_privacy(self):
        global_secret = "ao-webhook-events-" + secrets.token_hex(12)
        h = BridgeHarness(extra_env={
            "AO_PR_WATCH_AUTOPOLL": "0",
            "AO_PR_WATCH_WEBHOOK_SECRET": global_secret,
            "AO_PR_WATCH_RECHECK_INTERVAL": "30",
        }).start()
        try:
            self.fake_secret = "sk-webhook-secret-" + secrets.token_hex(8)
            self.comment_body = "COMMENT-BODY-SENTINEL-" + secrets.token_hex(6)
            self.review_body = "REVIEW-BODY-SENTINEL-" + secrets.token_hex(6)
            coordinator_cmd, coordinator_log = h.make_coordinator_script(
                "webhook")
            run = h.create_active_run(coordinator_cmd)
            pr_url = "https://github.com/acme/demo/pull/702"
            h.set_gh(pr_url, {
                "payload": failing_ci_payload(
                    comments=[{"body": self.comment_body}],
                    reviews=[{"body": self.review_body}]),
            })
            watch = h.create_watch(run["id"], pr_url)

            def check_payload(number, fail=True):
                return {
                    "action": "completed",
                    "repository": {"full_name": "acme/demo"},
                    "check_run": {
                        "pull_requests": [{"number": number}],
                        "status": "COMPLETED",
                        "conclusion": "FAILURE" if fail else "SUCCESS",
                        "output": {
                            "title": self.comment_body,
                            "summary": self.review_body,
                            "text": self.fake_secret,
                        },
                    },
                }

            status, payload, _headers = post_webhook(
                h, "/pr-watches/webhook", "check_run",
                check_payload(702, True), secret=global_secret)
            self.assertEqual(status, 202, payload)
            self.assertEqual(payload["signal"], "failure")
            self.assertNotIn(self.comment_body, json.dumps(payload))
            rows = h.wait_watch_messages(run["id"], watch["id"], 1)
            self.assertEqual(len(rows), 1)
            self.assertIn(pr_url, rows[0]["text"])
            fetched = h.api("/pr-watches/" + watch["id"])[1]["watch"]
            self.assertEqual(fetched["lastWebhookEvent"], "check_run")
            self.assertEqual(fetched["lastWebhookAction"], "completed")
            self.assertEqual(fetched["lastWebhookSignal"], "failure")
            self.assertEqual(fetched["lastActionInfo"]["reason"], "notified")
            first_polls = fetched["polls"]
            first_fp = fetched["lastActionFingerprint"]

            status, payload, _headers = post_webhook(
                h, "/pr-watches/webhook", "check_run",
                check_payload(702, True), secret=global_secret)
            self.assertEqual(status, 202, payload)
            wait_until(
                lambda: h.api(
                    "/pr-watches/" + watch["id"])[1]["watch"]["polls"] >
                first_polls,
                timeout=12,
                message="duplicate webhook check",
            )
            fetched = h.api("/pr-watches/" + watch["id"])[1]["watch"]
            self.assertEqual(fetched["lastActionInfo"]["reason"], "duplicate")
            self.assertEqual(
                len(h.watch_messages(run["id"], watch["id"])), 1)
            self.assertEqual(fetched["lastActionFingerprint"], first_fp)

            pull_request_event = {
                "action": "synchronize",
                "repository": {"full_name": "acme/demo"},
                "pull_request": {
                    "number": 702,
                    "head": {"ref": "feature/pr-watch"},
                },
            }
            status, payload, _headers = post_webhook(
                h, "/pr-watches/webhook", "pull_request",
                pull_request_event, secret=global_secret)
            self.assertEqual(status, 202, payload)
            self.assertEqual(payload["signal"], "recovery")
            rows = h.wait_watch_messages(run["id"], watch["id"], 2)
            self.assertEqual(len(rows), 2)
            fetched = h.api("/pr-watches/" + watch["id"])[1]["watch"]
            self.assertEqual(fetched["lastWebhookEvent"], "pull_request")
            self.assertEqual(fetched["lastWebhookAction"], "synchronize")
            self.assertEqual(fetched["lastWebhookSignal"], "recovery")

            h.set_gh(pr_url, {"payload": healthy_payload()})
            status, payload, _headers = post_webhook(
                h, "/pr-watches/webhook", "pull_request",
                pull_request_event, secret=global_secret)
            self.assertEqual(status, 202, payload)
            wait_until(
                lambda: h.api(
                    "/pr-watches/" + watch["id"])[1]["watch"]["lastActionInfo"]["reason"]
                == "no_action",
                timeout=12,
                message="recovery check",
            )
            fetched = h.api("/pr-watches/" + watch["id"])[1]["watch"]
            self.assertEqual(fetched["lastActionFingerprint"], "")
            self.assertEqual(fetched["actionBackoffLevel"], 0)

            prior_polls = fetched["polls"]
            status, payload, _headers = post_webhook(
                h, "/pr-watches/webhook", "issue_comment",
                {
                    "action": "created",
                    "repository": {"full_name": "acme/demo"},
                    "issue": {
                        "number": 702,
                        "pull_request": {"url": "https://api.github.com/x"},
                        "body": self.comment_body,
                    },
                    "comment": {
                        "body": self.comment_body + " " + self.fake_secret,
                    },
                },
                secret=global_secret)
            self.assertEqual(status, 202, payload)
            wait_until(
                lambda: h.api(
                    "/pr-watches/" + watch["id"])[1]["watch"]["polls"] >
                prior_polls,
                timeout=12,
                message="issue_comment webhook check",
            )
            fetched = h.api("/pr-watches/" + watch["id"])[1]["watch"]
            self.assertEqual(fetched["lastWebhookEvent"], "issue_comment")

            h.set_gh(pr_url, {
                "payload": failing_ci_payload(
                    changes_requested=True,
                    comments=[{"body": self.comment_body}],
                    reviews=[{"body": self.review_body}]),
            })
            status, payload, _headers = post_webhook(
                h, "/pr-watches/webhook", "pull_request_review",
                {
                    "action": "submitted",
                    "repository": {"full_name": "acme/demo"},
                    "pull_request": {
                        "number": 702,
                        "head": {"ref": "feature/pr-watch"},
                    },
                    "review": {
                        "state": "CHANGES_REQUESTED",
                        "body": self.review_body + " " + self.fake_secret,
                    },
                },
                secret=global_secret)
            self.assertEqual(status, 202, payload)
            self.assertEqual(payload["signal"], "failure")
            rows = h.wait_watch_messages(run["id"], watch["id"], 3)
            self.assertEqual(len(rows), 3)
            fetched = h.api("/pr-watches/" + watch["id"])[1]["watch"]
            self.assertEqual(
                fetched["lastWebhookEvent"], "pull_request_review")

            prior_polls = fetched["polls"]
            status, payload = h.api(
                "/pr-watches/%s/toggle" % watch["id"], "POST",
                {"enabled": False})
            self.assertEqual(status, 200, payload)
            status, payload, _headers = post_webhook(
                h, "/pr-watches/webhook", "check_run",
                check_payload(702, True), secret=global_secret)
            self.assertEqual(status, 202, payload)
            self.assertEqual(payload["queued"], 0)
            fetched = h.api("/pr-watches/" + watch["id"])[1]["watch"]
            self.assertEqual(fetched["lastWebhookStatus"], "watch_paused")
            self.assertEqual(fetched["polls"], prior_polls)

            combined = "\n".join((
                h.state_text(),
                h.orchestration_text(),
                h.log_text(),
                json.dumps(payload, ensure_ascii=False),
            ))
            for forbidden in (
                    self.comment_body, self.review_body, self.fake_secret):
                self.assertNotIn(forbidden, combined)
        finally:
            h.close()

    def test_03_recheck_policy_backoff_periodic_and_recovery(self):
        secret = "ao-policy-watch-" + secrets.token_hex(12)
        clock = FakeClock()
        orchestration = FakeOrchestration()
        with tempfile.TemporaryDirectory(prefix="ao-pr-policy-") as tmp:
            store = pr_watch.PrWatchStore(
                tmp,
                orchestration=orchestration,
                clock=clock,
                default_interval=30,
            )
            watch, _existing = store.create_watch({
                "runId": "run-policy",
                "prUrl": "https://github.com/acme/demo/pull/703",
                "recheckPolicy": {
                    "failureImmediate": True,
                    "periodicSeconds": 30,
                    "recoveryReset": True,
                    "backoffSeconds": 5,
                    "backoffMultiplier": 2,
                    "maxBackoffSeconds": 20,
                },
            })
            watch_id = watch["id"]
            failing_runner = FakeRunner(STATUS_FAILING)
            healthy_runner = FakeRunner(STATUS_HEALTHY)

            first = store.run_check(watch_id, runner=failing_runner)
            self.assertTrue(first["check"]["action"]["triggered"])
            self.assertEqual(
                first["watch"]["nextCheckAt"],
                pr_watch._iso_from_timestamp(clock.value + 5))
            self.assertEqual(first["watch"]["actionBackoffLevel"], 1)

            clock.advance(4)
            self.assertEqual(
                store.process_due_checks(runner=failing_runner), [])
            self.assertEqual(
                store.get_watch(watch_id)["polls"], 1)

            clock.advance(1)
            due = store.process_due_checks(runner=failing_runner)
            self.assertEqual(len(due), 1)
            self.assertEqual(
                due[0]["check"]["action"]["reason"], "duplicate")
            self.assertEqual(
                due[0]["watch"]["nextCheckAt"],
                pr_watch._iso_from_timestamp(clock.value + 10))
            self.assertEqual(due[0]["watch"]["actionBackoffLevel"], 2)

            clock.advance(10)
            due = store.process_due_checks(runner=failing_runner)
            self.assertEqual(due[0]["watch"]["actionBackoffLevel"], 3)
            self.assertEqual(
                due[0]["watch"]["nextCheckAt"],
                pr_watch._iso_from_timestamp(clock.value + 20))

            clock.advance(20)
            due = store.process_due_checks(runner=failing_runner)
            self.assertEqual(due[0]["watch"]["actionBackoffLevel"], 4)
            self.assertEqual(
                due[0]["watch"]["nextCheckAt"],
                pr_watch._iso_from_timestamp(clock.value + 20))

            clock.advance(20)
            reduced = store.process_due_checks(runner=healthy_runner)
            self.assertEqual(
                reduced[0]["check"]["action"]["reason"], "no_action")
            self.assertEqual(reduced[0]["watch"]["actionBackoffLevel"], 0)
            self.assertEqual(
                reduced[0]["watch"]["lastActionFingerprint"], "")
            self.assertEqual(
                reduced[0]["watch"]["nextCheckAt"],
                pr_watch._iso_from_timestamp(clock.value + 30))

            clock.advance(30)
            periodic = store.process_due_checks(runner=failing_runner)
            self.assertEqual(len(periodic), 1)
            self.assertTrue(periodic[0]["check"]["action"]["triggered"])
            self.assertEqual(
                periodic[0]["watch"]["nextCheckAt"],
                pr_watch._iso_from_timestamp(clock.value + 5))

            gh_failure = FakeRunner(
                returncode=1,
                stderr="token=" + secret + " ghp_abcdefgh123456")
            clock.advance(5)
            failed = store.run_check(watch_id, runner=gh_failure)
            self.assertFalse(failed["check"]["ok"])
            self.assertEqual(failed["watch"]["consecutiveFailures"], 1)
            self.assertNotIn(secret, json.dumps(failed, ensure_ascii=False))
            self.assertIn("[redacted]", failed["watch"]["lastError"])
            self.assertEqual(
                failed["watch"]["nextCheckAt"],
                pr_watch._iso_from_timestamp(clock.value + 5))

            clock.advance(5)
            failed_again = store.run_check(watch_id, runner=gh_failure)
            self.assertEqual(
                failed_again["watch"]["consecutiveFailures"], 2)
            self.assertEqual(
                failed_again["watch"]["nextCheckAt"],
                pr_watch._iso_from_timestamp(clock.value + 10))

            clock.advance(10)
            recovered = store.run_check(watch_id, runner=healthy_runner)
            self.assertTrue(recovered["check"]["ok"])
            self.assertEqual(
                recovered["watch"]["consecutiveFailures"], 0)
            self.assertEqual(
                recovered["watch"]["nextCheckAt"],
                pr_watch._iso_from_timestamp(clock.value + 30))

            stored = store.set_webhook_secret(
                watch_id, {"secret": secret})
            self.assertTrue(stored["webhook"]["hasWatchSecret"])
            secrets_path = Path(tmp) / pr_watch.WEBHOOK_SECRETS_FILENAME
            self.assertEqual(
                stat.S_IMODE(secrets_path.stat().st_mode), 0o600)
            original_queue = store._queue_webhook_check
            queued_ids = []
            store._queue_webhook_check = (
                lambda queued_id: queued_ids.append(queued_id) or True)
            try:
                payload = {
                    "action": "completed",
                    "repository": {"full_name": "acme/demo"},
                    "check_run": {
                        "pull_requests": [{"number": 703}],
                        "status": "COMPLETED",
                        "conclusion": "FAILURE",
                        "output": {"text": "COMMENT-BODY-SENTINEL"},
                    },
                }
                raw = json.dumps(payload).encode("utf-8")
                headers = {
                    "X-GitHub-Event": "check_run",
                    "X-Hub-Signature-256": webhook_signature(secret, raw),
                }
                future = pr_watch._iso_from_timestamp(clock.value + 30)
                with store.lock:
                    store._find_watch_locked(watch_id)["nextCheckAt"] = future
                store.update_recheck_policy(
                    watch_id, {"failureImmediate": False})
                status, result = store.ingest_webhook(
                    raw, headers, watch_id=watch_id)
                self.assertEqual(status, 202)
                self.assertEqual(result["queued"], 0)
                self.assertEqual(queued_ids, [])
                after = store.get_watch(watch_id)
                self.assertEqual(after["nextCheckAt"], future)
                self.assertEqual(
                    after["lastWebhookStatus"], "scheduled")
                self.assertNotIn(
                    "COMMENT-BODY-SENTINEL",
                    (Path(tmp) / "pr-watches.json").read_text("utf-8"))

                store.update_recheck_policy(
                    watch_id, {"failureImmediate": True})
                status, result = store.ingest_webhook(
                    raw, headers, watch_id=watch_id)
                self.assertEqual(status, 202)
                self.assertEqual(result["queued"], 1)
                self.assertEqual(queued_ids, [watch_id])
                after = store.get_watch(watch_id)
                self.assertEqual(
                    after["nextCheckAt"],
                    pr_watch._iso_from_timestamp(clock.value))
                self.assertEqual(after["lastWebhookStatus"], "queued")

                store.update_recheck_policy(
                    watch_id,
                    {
                        "periodicSeconds": 0,
                        "failureImmediate": True,
                    },
                )
                paused_periodic = store.run_check(
                    watch_id, runner=healthy_runner)
                self.assertEqual(
                    paused_periodic["watch"]["nextCheckAt"], "")
                clock.advance(120)
                self.assertEqual(
                    store.process_due_checks(runner=failing_runner), [])
            finally:
                store._queue_webhook_check = original_queue
                store.stop_autopoll()

            global_dir = Path(tmp) / "global-secret"
            global_dir.mkdir()
            secret_file = global_dir / pr_watch.WEBHOOK_SECRET_FILENAME
            secret_file.write_text("file-global-" + secret + "\n", "utf-8")
            secret_file.chmod(0o644)
            global_store = pr_watch.PrWatchStore(global_dir)
            self.assertEqual(
                global_store._global_webhook_secret(),
                "file-global-" + secret)
            self.assertEqual(stat.S_IMODE(secret_file.stat().st_mode), 0o600)


if __name__ == "__main__":
    unittest.main()
