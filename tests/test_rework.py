#!/usr/bin/env python3
"""Tests for reviewer verdicts, bounded auto-rework and PR-watch dedupe."""
from __future__ import annotations

import copy
import json
import re
import stat
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import rework  # noqa: E402

VERDICT_ID_RE = re.compile(r"^verdict-[0-9a-f]{12}$")


class FakeWorkspaceError(Exception):
    def __init__(self, message, code="not_found", status=404):
        super().__init__(message)
        self.code = code
        self.status = status


class FakeWorkspaces:
    """Minimal CodeWorkspaceStore double with a growing continuedBy chain."""

    def __init__(self, runs=None, diffs=None, continue_error=None,
                 get_run_error=None):
        self.runs = copy.deepcopy(runs or {})
        self.diffs = dict(diffs or {})
        self.continue_error = continue_error
        self.get_run_error = get_run_error
        self.continue_calls = []
        self.diff_calls = []
        self.seq = 0

    def get_run(self, run_id):
        if isinstance(self.get_run_error, dict):
            if run_id in self.get_run_error:
                raise self.get_run_error[run_id]
        elif self.get_run_error is not None:
            raise self.get_run_error
        if run_id not in self.runs:
            raise FakeWorkspaceError("run not found", "not_found", 404)
        return copy.deepcopy(self.runs[run_id])

    def get_diff(self, run_id, scope="turn"):
        self.diff_calls.append((run_id, scope))
        if (run_id, scope) in self.diffs:
            value = self.diffs[(run_id, scope)]
        else:
            value = self.diffs.get(scope, "")
        if isinstance(value, Exception):
            raise value
        return {"ok": True, "diff": value, "stats": {}, "truncated": False}

    def continue_run(self, run_id, body=None):
        body = dict(body or {})
        self.continue_calls.append((run_id, body))
        if self.continue_error is not None:
            raise self.continue_error
        if run_id not in self.runs:
            raise FakeWorkspaceError("run not found", "not_found", 404)
        self.seq += 1
        new_id = "run-new-%d" % self.seq
        parent = self.runs[run_id]
        new_run = {
            "id": new_id,
            "prompt": parent.get("prompt", ""),
            "parentRunId": run_id,
            "continuedBy": "",
            "worktree": parent.get("worktree", ""),
            "branch": parent.get("branch", ""),
            "feedback": body.get("feedback", ""),
        }
        self.runs[new_id] = new_run
        parent["continuedBy"] = new_id
        return {"run": copy.deepcopy(new_run), "parentId": run_id}


class FakeProvider:
    def __init__(self, *responses):
        self.responses = list(responses)
        self.calls = []

    def __call__(self, provider_id, prompt, **kwargs):
        self.calls.append(dict(kwargs, providerId=provider_id, prompt=prompt))
        if not self.responses:
            raise AssertionError("no fake provider response queued")
        item = self.responses.pop(0)
        if isinstance(item, Exception):
            raise item
        return item


class Clock:
    def __init__(self):
        self.value = 0

    def __call__(self):
        self.value += 1
        return "2026-12-23T00:00:%02dZ" % self.value


def chain_runs():
    return {
        "run-root": {
            "id": "run-root", "prompt": "实现功能 A", "parentRunId": "",
            "continuedBy": "run-child", "worktree": "/tmp/wt-a",
            "branch": "ao/a", "testOutput": "root-test", "reviewComments": [],
        },
        "run-child": {
            "id": "run-child", "prompt": "实现功能 A（续）",
            "parentRunId": "run-root", "continuedBy": "run-grand",
            "worktree": "/tmp/wt-a", "branch": "ao/a",
            "testOutput": "child-test", "reviewComments": [],
        },
        "run-grand": {
            "id": "run-grand", "prompt": "任务说明：修复登录流程",
            "parentRunId": "run-child", "continuedBy": "",
            "worktree": "/tmp/wt-a", "branch": "ao/a",
            "testOutput": "Ran 3 tests\nFAILED (failures=1)\n" + "x" * 20,
            "reviewComments": [
                {"file": "src/a.py", "line": 3, "body": "请补充空输入测试"},
            ],
        },
    }


def review_text(verdict="request_changes", summary="缺少边界测试",
                findings=None, fenced=True):
    payload = {
        "verdict": verdict,
        "summary": summary,
        "findings": [] if findings is None else findings,
    }
    raw = json.dumps(payload, ensure_ascii=False)
    return ("```json\n" + raw + "\n```") if fenced else raw


def provider_response(text, tokens_in=10, tokens_out=5,
                      model="reviewer-model"):
    result = {"text": text, "tokensIn": tokens_in, "tokensOut": tokens_out}
    if model is not None:
        result["model"] = model
    return result


class ReworkChainTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-rework-")
        self.state = Path(self.tmp.name) / "state"
        self.state.mkdir(mode=0o700)

    def tearDown(self):
        self.tmp.cleanup()

    def manager(self, workspaces=None, provider=None, provider_ids=None,
                clock=None):
        if provider_ids is not None and not callable(provider_ids):
            ids = list(provider_ids)
            provider_ids = lambda: list(ids)  # noqa: E731
        return rework.ReworkManager(
            self.state,
            code_workspaces=workspaces,
            provider_chat_fn=provider,
            provider_ids_fn=provider_ids,
            now=clock,
        )

    def test_chain_resolves_root_and_tail(self):
        ws = FakeWorkspaces(chain_runs())
        mgr = self.manager(ws)
        for start in ("run-root", "run-child", "run-grand"):
            root_id, tail, all_runs = mgr._chain(start)
            self.assertEqual(root_id, "run-root")
            self.assertEqual(tail["id"], "run-grand")
            self.assertEqual(
                [row["id"] for row in all_runs],
                ["run-root", "run-child", "run-grand"])

    def test_chain_cycle_and_hop_limit(self):
        runs = {
            "a": {"id": "a", "parentRunId": "b"},
            "b": {"id": "b", "parentRunId": "a", "continuedBy": "c"},
            "c": {"id": "c", "parentRunId": "b", "continuedBy": "a"},
        }
        ws = FakeWorkspaces(runs)
        mgr = self.manager(ws)
        root_id, tail, all_runs = mgr._chain("a")
        ids = [row["id"] for row in all_runs]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertEqual(set(ids), {"a", "b", "c"})
        self.assertIn(tail["id"], {"a", "b", "c"})
        self.assertEqual(root_id, "b")

        long_runs = {}
        for index in range(30):
            rid = "r%02d" % index
            long_runs[rid] = {
                "id": rid,
                "parentRunId": ("r%02d" % (index - 1)) if index else "",
                "continuedBy": ("r%02d" % (index + 1)) if index < 29 else "",
            }
        ws_long = FakeWorkspaces(long_runs)
        mgr_long = self.manager(ws_long)
        _root, tail, all_runs = mgr_long._chain("r29")
        self.assertEqual(tail["id"], "r29")
        self.assertLessEqual(len(all_runs), rework.MAX_CHAIN_HOPS + 1)

    def test_chain_unknown_run_is_404(self):
        ws = FakeWorkspaces(chain_runs())
        mgr = self.manager(ws)
        with self.assertRaises(rework.ReworkError) as ctx:
            mgr._chain("run-missing")
        self.assertEqual(ctx.exception.code, "not_found")
        self.assertEqual(ctx.exception.status, 404)

        class NoneWorkspaces:
            def get_run(self, run_id):
                return None

        mgr_none = self.manager(NoneWorkspaces())
        with self.assertRaises(rework.ReworkError) as ctx:
            mgr_none._chain("anything")
        self.assertEqual(ctx.exception.code, "not_found")
        self.assertEqual(ctx.exception.status, 404)

        with self.assertRaises(rework.ReworkError) as ctx:
            mgr._chain("")
        self.assertEqual(ctx.exception.status, 404)

    def test_delivery_summary_defaults_without_record(self):
        ws = FakeWorkspaces(chain_runs())
        mgr = self.manager(ws)
        summary = mgr.delivery_summary("run-grand")
        self.assertEqual(summary, {
            "attempts": 0, "max": 3, "maxAttempts": 3,
            "budgetTokens": 200000, "spentTokens": 0,
            "history": [], "verdicts": [], "escalated": False,
            "escalatedAt": "",
        })
        # Unknown runs never raise from the read helper.
        self.assertEqual(mgr.delivery_summary("missing")["attempts"], 0)
        self.assertEqual(mgr.escalations(), [])


class ReworkReviewTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-rework-")
        self.state = Path(self.tmp.name) / "state"
        self.state.mkdir(mode=0o700)

    def tearDown(self):
        self.tmp.cleanup()

    def manager(self, workspaces=None, provider=None, provider_ids=None,
                clock=None):
        if provider_ids is not None and not callable(provider_ids):
            ids = list(provider_ids)
            provider_ids = lambda: list(ids)  # noqa: E731
        return rework.ReworkManager(
            self.state,
            code_workspaces=workspaces,
            provider_chat_fn=provider,
            provider_ids_fn=provider_ids,
            now=clock,
        )

    def test_review_success_request_changes_and_approve(self):
        ws = FakeWorkspaces(chain_runs(), diffs={"branch": "+ print('hi')\n"})
        clock = Clock()
        provider = FakeProvider(
            provider_response(review_text(
                "request_changes", "缺少边界测试",
                [
                    {"severity": "major", "file": "src/a.py", "line": "12",
                     "body": "请补充空输入测试"},
                    {"severity": "bogus", "file": "x", "line": 1,
                     "body": "应跳过"},
                    "not-a-dict",
                    {"severity": "MINOR", "file": "src/b.py", "line": -2,
                     "body": " 调整命名 "},
                ]), tokens_in=120, tokens_out=30, model="rev-1"),
            provider_response(
                review_text("approve", "可以合并", [], fenced=False),
                tokens_in=10, tokens_out=5, model=None),
        )
        mgr = self.manager(ws, provider, ["p1", "p2"], clock)
        result = mgr.review("run-grand", {"providerId": "p1",
                                          "model": "req-model"})
        self.assertTrue(result["ok"])
        verdict = result["verdict"]
        self.assertRegex(verdict["id"], VERDICT_ID_RE)
        self.assertEqual(verdict["verdict"], "request_changes")
        self.assertEqual(verdict["summary"], "缺少边界测试")
        self.assertEqual(verdict["findings"], [
            {"severity": "major", "file": "src/a.py", "line": 12,
             "body": "请补充空输入测试"},
            {"severity": "minor", "file": "src/b.py", "line": 0,
             "body": "调整命名"},
        ])
        self.assertEqual(verdict["provider"], "p1")
        self.assertEqual(verdict["model"], "rev-1")
        self.assertEqual(verdict["tokensIn"], 120)
        self.assertEqual(verdict["tokensOut"], 30)
        self.assertEqual(verdict["createdAt"], "2026-12-23T00:00:01Z")
        rework_summary = result["rework"]
        self.assertEqual(rework_summary["attempts"], 0)
        self.assertEqual(rework_summary["max"], 3)
        self.assertEqual(rework_summary["maxAttempts"], 3)
        self.assertEqual(rework_summary["budgetTokens"], 200000)
        self.assertEqual(rework_summary["spentTokens"], 150)
        self.assertEqual(len(rework_summary["verdicts"]), 1)
        self.assertEqual(rework_summary["verdicts"][0]["id"], verdict["id"])
        self.assertFalse(rework_summary["escalated"])

        call = provider.calls[0]
        self.assertEqual(call["providerId"], "p1")
        self.assertEqual(call["system"], rework.REVIEWER_SYSTEM)
        self.assertEqual(call["max_tokens"], 1200)
        self.assertEqual(call["max_prompt"], max(4000, len(call["prompt"])))
        self.assertEqual(call["max_system"], len(rework.REVIEWER_SYSTEM))
        self.assertEqual(call["settings"], {"model": "req-model"})
        prompt = call["prompt"]
        self.assertIn("任务说明:\n任务说明：修复登录流程", prompt)
        self.assertIn("改动 diff（最多 40000 字符）:\n+ print('hi')", prompt)
        self.assertIn("测试输出尾部:\nRan 3 tests\nFAILED (failures=1)", prompt)
        self.assertIn("行内批注:\nsrc/a.py:3 请补充空输入测试", prompt)
        self.assertTrue(prompt.index("任务说明:") < prompt.index("改动 diff"))

        second = mgr.review("run-child", {})
        # Empty providerId picks the first configured provider.
        self.assertEqual(provider.calls[1]["providerId"], "p1")
        self.assertEqual(second["verdict"]["verdict"], "approve")
        self.assertEqual(second["verdict"]["findings"], [])
        self.assertEqual(second["verdict"]["model"], "")
        self.assertEqual(second["rework"]["spentTokens"], 165)
        self.assertEqual(len(second["rework"]["verdicts"]), 2)
        self.assertEqual(
            [v["verdict"] for v in second["rework"]["verdicts"]],
            ["request_changes", "approve"])

        state_file = self.state / "rework.json"
        self.assertEqual(stat.S_IMODE(state_file.stat().st_mode), 0o600)
        stored = json.loads(state_file.read_text(encoding="utf-8"))
        self.assertEqual(stored["version"], 1)
        chain = stored["chains"]["run-root"]
        self.assertEqual(chain["spentTokens"], 165)
        self.assertEqual(len(chain["verdicts"]), 2)

    def test_review_uses_turn_and_uncommitted_diff_fallbacks(self):
        ws = FakeWorkspaces(chain_runs(), diffs={
            ("run-grand", "branch"): Exception("no branch"),
            ("run-grand", "turn"): "",
            ("run-grand", "uncommitted"): "+ fallback-diff\n",
        })
        provider = FakeProvider(provider_response(
            review_text("comment", "有建议", [])))
        mgr = self.manager(ws, provider, ["p1"])
        mgr.review("run-grand", {})
        self.assertEqual(
            [scope for _rid, scope in ws.diff_calls],
            ["branch", "turn", "uncommitted"])
        self.assertIn("+ fallback-diff", provider.calls[0]["prompt"])

        ws2 = FakeWorkspaces(chain_runs(), diffs={
            "branch": "", "turn": "+ turn-diff\n", "uncommitted": "u"})
        provider2 = FakeProvider(provider_response(
            review_text("approve", "ok", [])))
        mgr2 = self.manager(ws2, provider2, ["p1"])
        mgr2.review("run-grand", {})
        self.assertIn("+ turn-diff", provider2.calls[0]["prompt"])

    def test_review_prompt_truncates_sections_and_handles_empty_note(self):
        runs = chain_runs()
        runs["run-grand"]["prompt"] = "P" * 9000
        runs["run-grand"]["testOutput"] = "T" * 4000 + "TAIL-END"
        runs["run-grand"]["reviewComments"] = [
            {"file": "src/x.py", "line": 1, "body": "B" * 200}
            for _ in range(20)
        ]
        ws = FakeWorkspaces(runs, diffs={"branch": "D" * 50000})
        provider = FakeProvider(provider_response(
            review_text("approve", "ok", [])))
        mgr = self.manager(ws, provider, ["p1"])
        mgr.review("run-grand", {})
        prompt = provider.calls[0]["prompt"]
        self.assertNotIn("P" * 8001, prompt)
        self.assertNotIn("D" * 40001, prompt)
        self.assertIn("TAIL-END", prompt)
        self.assertNotIn("T" * 3001, prompt)
        self.assertLess(prompt.index("TAIL-END") - prompt.index("测试输出尾部:"),
                        3100)
        comments_section = prompt.split("行内批注:\n", 1)[1]
        self.assertEqual(len(comments_section), 3000)

        runs_empty = chain_runs()
        runs_empty["run-grand"]["testOutput"] = ""
        runs_empty["run-grand"]["reviewComments"] = []
        provider_empty = FakeProvider(provider_response(
            review_text("comment", "空", [])))
        mgr_empty = self.manager(
            FakeWorkspaces(runs_empty), provider_empty, ["p1"])
        mgr_empty.review("run-grand", {})
        empty_prompt = provider_empty.calls[0]["prompt"]
        self.assertIn("测试输出尾部:\n无", empty_prompt)
        self.assertIn("行内批注:\n无", empty_prompt)

    def test_review_model_settings_typeerror_fallback(self):
        ws = FakeWorkspaces(chain_runs())
        calls = []

        def legacy_provider(provider_id, prompt, system="", max_tokens=512,
                            max_prompt=4000, max_system=2000):
            calls.append({"providerId": provider_id, "prompt": prompt,
                          "system": system, "max_tokens": max_tokens})
            return provider_response(review_text("approve", "ok", []),
                                     model=None)

        mgr = self.manager(ws, legacy_provider, ["p1"])
        result = mgr.review("run-grand", {"providerId": "p1",
                                          "model": "legacy-model"})
        self.assertEqual(result["verdict"]["model"], "legacy-model")
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0]["providerId"], "p1")
        self.assertNotIn("settings", calls[0])

    def test_review_provider_not_configured(self):
        ws = FakeWorkspaces(chain_runs())
        provider = FakeProvider(provider_response(
            review_text("approve", "ok", [])))

        cases = [
            (self.manager(ws, None, ["p1"]), {}),
            (self.manager(ws, provider, ["p1"]), {"providerId": "p2"}),
            (self.manager(ws, provider, []), {}),
            (self.manager(ws, provider, lambda: ["p1", "p2"]),
             {"providerId": "other"}),
            (self.manager(ws, provider, None), {}),
        ]
        for mgr, body in cases:
            with self.subTest(body=body):
                with self.assertRaises(rework.ReworkError) as ctx:
                    mgr.review("run-grand", body)
                self.assertEqual(ctx.exception.code, "provider_not_configured")
                self.assertEqual(ctx.exception.status, 409)
                self.assertIn("Provider", str(ctx.exception))
        self.assertEqual(provider.calls, [])

    def test_review_failures_return_502_and_do_not_mutate_chain(self):
        ws = FakeWorkspaces(chain_runs())
        bad_payloads = [
            "not json at all",
            "```json\n{\"verdict\": \"ship_it\", \"summary\": \"x\"}\n```",
            "{\"verdict\": \"approve\"}",
            "{\"verdict\": \"approve\", \"summary\": 123}",
            "{\"verdict\": \"approve\", \"summary\": \"ok\", \"findings\": {}}",
            "{\"verdict\": \"approve\", \"summary\": \"ok\", \"findings\": []",
            "",
        ]
        provider = FakeProvider(
            RuntimeError("provider boom"),
            {"text": 42, "tokensIn": 1, "tokensOut": 1},
            "not-a-dict",
            *[provider_response(text) for text in bad_payloads],
        )
        mgr = self.manager(ws, provider, ["p1"])
        with self.assertRaises(rework.ReworkError) as ctx:
            mgr.review("run-grand", {})
        self.assertEqual(ctx.exception.code, "review_failed")
        self.assertEqual(ctx.exception.status, 502)
        self.assertIn("AI 审阅失败", str(ctx.exception))
        self.assertIn("provider boom", str(ctx.exception))
        for _ in range(len(bad_payloads) + 2):
            with self.assertRaises(rework.ReworkError) as ctx:
                mgr.review("run-grand", {})
            self.assertEqual(ctx.exception.code, "review_failed")
            self.assertEqual(ctx.exception.status, 502)
            self.assertIn("AI 审阅失败", str(ctx.exception))
        summary = mgr.delivery_summary("run-grand")
        self.assertEqual(summary["spentTokens"], 0)
        self.assertEqual(summary["verdicts"], [])
        self.assertFalse((self.state / "rework.json").exists())

    def test_review_unknown_run_is_404(self):
        provider = FakeProvider()
        mgr = self.manager(FakeWorkspaces(chain_runs()), provider, ["p1"])
        with self.assertRaises(rework.ReworkError) as ctx:
            mgr.review("run-missing", {})
        self.assertEqual(ctx.exception.code, "not_found")
        self.assertEqual(ctx.exception.status, 404)

    def test_reviewer_system_prompt_contract(self):
        text = rework.REVIEWER_SYSTEM
        for token in ("JSON", "verdict", "approve", "request_changes",
                      "comment", "summary", "findings", "severity", "info",
                      "minor", "major", "critical", "20"):
            self.assertIn(token, text)


class ReworkRequestTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-rework-")
        self.state = Path(self.tmp.name) / "state"
        self.state.mkdir(mode=0o700)

    def tearDown(self):
        self.tmp.cleanup()

    def manager(self, workspaces, provider=None, provider_ids=None, clock=None):
        if provider_ids is not None and not callable(provider_ids):
            ids = list(provider_ids)
            provider_ids = lambda: list(ids)  # noqa: E731
        return rework.ReworkManager(
            self.state,
            code_workspaces=workspaces,
            provider_chat_fn=provider,
            provider_ids_fn=provider_ids,
            now=clock,
        )

    def seed_verdict(self, mgr, ws, findings=None, summary="缺少边界测试"):
        provider = FakeProvider(provider_response(review_text(
            "request_changes", summary, findings or [
                {"severity": "major", "file": "src/a.py", "line": 3,
                 "body": "请补充空输入测试"},
                {"severity": "minor", "file": "src/b.py", "line": 7,
                 "body": "调整命名"},
            ])))
        mgr.provider_chat_fn = provider
        result = mgr.review("run-grand", {})
        return result["verdict"]

    def test_rework_feedback_priority_and_verdict_feedback(self):
        ws = FakeWorkspaces(chain_runs())
        clock = Clock()
        mgr = self.manager(ws, None, ["p1"], clock)
        verdict = self.seed_verdict(mgr, ws)
        result = mgr.request_rework("run-grand", {
            "feedback": "请修复登录",
            "verdictId": "verdict-does-not-matter",
            "source": "manual",
            "fingerprint": "fp-manual",
        })
        self.assertEqual(ws.continue_calls[0],
                         ("run-grand", {"feedback": "请修复登录"}))
        self.assertTrue(result["ok"])
        self.assertEqual(result["attempt"], 1)
        new_id = result["codeRunId"]
        self.assertEqual(new_id, "run-new-1")
        rework_summary = result["rework"]
        self.assertEqual(rework_summary["attempts"], 1)
        self.assertEqual(rework_summary["max"], 3)
        self.assertEqual(rework_summary["history"][-1], {
            "fingerprint": "fp-manual", "at": "2026-12-23T00:00:02Z",
            "reason": "manual", "verdictId": "",
            "fromCodeRunId": "run-grand", "newCodeRunId": "run-new-1",
            "tokensIn": 0, "tokensOut": 0, "error": "",
        })
        self.assertEqual(rework_summary["history"][-1]["verdictId"], "")
        self.assertEqual(len(rework_summary["verdicts"]), 1)

        # Next rework continues from the newly created tail run.
        mgr.request_rework("run-grand", {"verdictId": verdict["id"]})
        self.assertEqual(
            ws.continue_calls[1],
            ("run-new-1", {
                "feedback": "缺少边界测试\n"
                            "- [major] src/a.py:3 请补充空输入测试\n"
                            "- [minor] src/b.py:7 调整命名",
            }))
        self.assertEqual(mgr.delivery_summary("run-grand")["attempts"], 2)

        mgr.request_rework("run-new-1", {})
        self.assertEqual(
            ws.continue_calls[2],
            ("run-new-2", {"feedback": "请根据审阅意见修改并重试。"}))

    def test_rework_unknown_verdict_is_404(self):
        ws = FakeWorkspaces(chain_runs())
        mgr = self.manager(ws, None, ["p1"], Clock())
        with self.assertRaises(rework.ReworkError) as ctx:
            mgr.request_rework("run-grand", {"verdictId": "verdict-missing"})
        self.assertEqual(ctx.exception.code, "verdict_not_found")
        self.assertEqual(ctx.exception.status, 404)
        self.assertEqual(ws.continue_calls, [])
        self.assertEqual(mgr.delivery_summary("run-grand")["attempts"], 0)

    def test_rework_start_failure_records_history_without_counting(self):
        ws = FakeWorkspaces(chain_runs(),
                            continue_error=RuntimeError("agent start boom"))
        clock = Clock()
        mgr = self.manager(ws, None, ["p1"], clock)
        with self.assertRaises(rework.ReworkError) as ctx:
            mgr.request_rework("run-grand", {
                "verdictId": "verdict-x", "feedback": "修一下",
                "fingerprint": "fp-err",
            })
        self.assertEqual(ctx.exception.code, "rework_start_failed")
        self.assertEqual(ctx.exception.status, 502)
        self.assertIn("agent start boom", str(ctx.exception))
        summary = mgr.delivery_summary("run-grand")
        self.assertEqual(summary["attempts"], 0)
        self.assertEqual(len(summary["history"]), 1)
        row = summary["history"][0]
        self.assertEqual(row["fingerprint"], "fp-err")
        self.assertEqual(row["fromCodeRunId"], "run-grand")
        self.assertEqual(row["newCodeRunId"], "")
        self.assertEqual(row["verdictId"], "verdict-x")
        self.assertEqual(row["tokensIn"], 0)
        self.assertEqual(row["tokensOut"], 0)
        self.assertEqual(row["error"], "agent start boom")
        self.assertEqual(row["reason"], "manual")
        self.assertFalse(summary["escalated"])

        ws.continue_error = None
        result = mgr.request_rework("run-grand", {"feedback": "再试一次"})
        self.assertEqual(result["attempt"], 1)
        summary = mgr.delivery_summary("run-grand")
        self.assertEqual(summary["attempts"], 1)
        self.assertEqual(len(summary["history"]), 2)
        self.assertEqual(summary["history"][1]["newCodeRunId"], "run-new-1")
        self.assertEqual(summary["history"][1]["error"], "")

    def test_rework_limit_escalates_and_persists(self):
        ws = FakeWorkspaces(chain_runs())
        clock = Clock()
        mgr = self.manager(ws, None, ["p1"], clock)
        for index in range(3):
            result = mgr.request_rework("run-grand",
                                        {"feedback": "第 %d 次" % (index + 1)})
            self.assertEqual(result["attempt"], index + 1)
        self.assertEqual(len(ws.continue_calls), 3)
        self.assertEqual(ws.continue_calls[2][0], "run-new-2")
        with self.assertRaises(rework.ReworkError) as ctx:
            mgr.request_rework("run-grand", {"feedback": "第 4 次"})
        self.assertEqual(ctx.exception.code, "rework_limit_reached")
        self.assertEqual(ctx.exception.status, 409)
        self.assertEqual(len(ws.continue_calls), 3)
        summary = mgr.delivery_summary("run-grand")
        self.assertEqual(summary["attempts"], 3)
        self.assertTrue(summary["escalated"])
        self.assertEqual(summary["escalatedAt"], "2026-12-23T00:00:04Z")
        escalations = mgr.escalations()
        self.assertEqual(len(escalations), 1)
        self.assertEqual(escalations[0], {
            "chainId": "run-root",
            "codeRunId": "run-new-3",
            "attempts": 3,
            "maxAttempts": 3,
            "budgetTokens": 200000,
            "spentTokens": 0,
            "reason": "rework_limit_reached",
            "escalatedAt": "2026-12-23T00:00:04Z",
        })

        reloaded = rework.ReworkManager(self.state, code_workspaces=ws)
        self.assertTrue(reloaded.delivery_summary("run-new-3")["escalated"])
        self.assertEqual(reloaded.escalations()[0]["reason"],
                         "rework_limit_reached")
        stored = json.loads((self.state / "rework.json").read_text("utf-8"))
        self.assertTrue(stored["chains"]["run-root"]["escalated"])

    def test_rework_budget_exhausted_escalates(self):
        ws = FakeWorkspaces(chain_runs())
        clock = Clock()
        provider = FakeProvider(provider_response(
            review_text("request_changes", "需修改", []),
            tokens_in=150000, tokens_out=50000))
        mgr = self.manager(ws, provider, ["p1"], clock)
        review_result = mgr.review("run-grand", {})
        self.assertEqual(review_result["rework"]["spentTokens"], 200000)
        with self.assertRaises(rework.ReworkError) as ctx:
            mgr.request_rework("run-grand", {"feedback": "修复"})
        self.assertEqual(ctx.exception.code, "rework_budget_exhausted")
        self.assertEqual(ctx.exception.status, 409)
        self.assertEqual(ws.continue_calls, [])
        summary = mgr.delivery_summary("run-grand")
        self.assertEqual(summary["attempts"], 0)
        self.assertTrue(summary["escalated"])
        self.assertEqual(summary["spentTokens"], 200000)
        escalations = mgr.escalations()
        self.assertEqual(len(escalations), 1)
        self.assertEqual(escalations[0]["reason"], "rework_budget_exhausted")
        self.assertEqual(escalations[0]["spentTokens"], 200000)
        self.assertEqual(escalations[0]["budgetTokens"], 200000)
        self.assertEqual(escalations[0]["codeRunId"], "run-grand")

        reloaded = rework.ReworkManager(self.state, code_workspaces=ws)
        self.assertEqual(reloaded.escalations()[0]["reason"],
                         "rework_budget_exhausted")

    def test_rework_unknown_run_and_verdict_only_from_chain(self):
        ws = FakeWorkspaces(chain_runs())
        mgr = self.manager(ws, None, ["p1"], Clock())
        with self.assertRaises(rework.ReworkError) as ctx:
            mgr.request_rework("run-missing", {})
        self.assertEqual(ctx.exception.code, "not_found")
        self.assertEqual(ctx.exception.status, 404)


class ReworkPrActionTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-rework-")
        self.state = Path(self.tmp.name) / "state"
        self.state.mkdir(mode=0o700)

    def tearDown(self):
        self.tmp.cleanup()

    def manager(self, workspaces, provider=None, provider_ids=None, clock=None):
        if provider_ids is not None and not callable(provider_ids):
            ids = list(provider_ids)
            provider_ids = lambda: list(ids)  # noqa: E731
        return rework.ReworkManager(
            self.state,
            code_workspaces=workspaces,
            provider_chat_fn=provider,
            provider_ids_fn=provider_ids,
            now=clock,
        )

    def failed_observed(self):
        return {
            "checks": {"total": 3, "passing": 1, "failing": 2},
            "failingChecks": [{"name": "unit-tests"},
                              {"name": "lint"}],
            "mergeable": "CONFLICTING",
            "reviewDecision": "CHANGES_REQUESTED",
            "commentsCount": 3,
        }

    def test_pr_action_skips_untriggered_and_missing_fields(self):
        ws = FakeWorkspaces(chain_runs())
        mgr = self.manager(ws, None, ["p1"], Clock())
        watch = {"codeRunId": "run-grand"}
        action = {"triggered": True, "fingerprint": "fp-1"}
        mgr.handle_pr_action(watch, self.failed_observed(),
                             {"triggered": False, "fingerprint": "fp-0"})
        mgr.handle_pr_action({"codeRunId": ""}, self.failed_observed(), action)
        mgr.handle_pr_action(None, self.failed_observed(), action)
        mgr.handle_pr_action(watch, self.failed_observed(),
                             {"triggered": True, "fingerprint": ""})
        mgr.handle_pr_action(watch, self.failed_observed(),
                             {"triggered": True})
        mgr.handle_pr_action(watch, self.failed_observed(), None)
        self.assertEqual(ws.continue_calls, [])
        self.assertEqual(mgr.delivery_summary("run-grand")["attempts"], 0)
        self.assertEqual(mgr.data["fingerprints"], {})

    def test_pr_action_triggers_once_and_dedupes_fingerprint(self):
        ws = FakeWorkspaces(chain_runs())
        clock = Clock()
        mgr = self.manager(ws, None, ["p1"], clock)
        watch = {"codeRunId": "run-grand"}
        action = {"triggered": True, "fingerprint": "fp-1",
                  "reason": "notified"}
        mgr.handle_pr_action(watch, self.failed_observed(), action)
        self.assertEqual(len(ws.continue_calls), 1)
        tail_id, body = ws.continue_calls[0]
        self.assertEqual(tail_id, "run-grand")
        self.assertTrue(body["feedback"].startswith("PR 看护触发返工："))
        for token in ("失败检查（2）", "unit-tests", "lint", "合并冲突",
                      "审阅要求修改", "新增评论 3 条"):
            self.assertIn(token, body["feedback"])
        summary = mgr.delivery_summary("run-grand")
        self.assertEqual(summary["attempts"], 1)
        history = summary["history"][0]
        self.assertEqual(history["fingerprint"], "fp-1")
        self.assertEqual(history["reason"], "pr_watch")
        self.assertEqual(mgr.data["fingerprints"]["fp-1"],
                         "2026-12-23T00:00:02Z")

        mgr.handle_pr_action(watch, self.failed_observed(), action)
        self.assertEqual(len(ws.continue_calls), 1)
        self.assertEqual(mgr.delivery_summary("run-grand")["attempts"], 1)

        # Chain history alone also dedupes after the fingerprint map is lost.
        mgr.data["fingerprints"].pop("fp-1")
        mgr.handle_pr_action(watch, self.failed_observed(), action)
        self.assertEqual(len(ws.continue_calls), 1)

        # A different fingerprint is allowed to trigger again.
        mgr.handle_pr_action(watch, self.failed_observed(),
                             {"triggered": True, "fingerprint": "fp-2"})
        self.assertEqual(len(ws.continue_calls), 2)
        self.assertEqual(ws.continue_calls[1][0], "run-new-1")
        self.assertEqual(mgr.delivery_summary("run-grand")["attempts"], 2)

    def test_pr_action_summary_fallbacks(self):
        ws = FakeWorkspaces(chain_runs())
        mgr = self.manager(ws, None, ["p1"], Clock())
        watch = {"codeRunId": "run-grand"}
        mgr.handle_pr_action(
            watch, {}, {"triggered": True, "fingerprint": "fp-reason",
                        "reason": "notified"})
        self.assertEqual(ws.continue_calls[0][1]["feedback"],
                         "PR 看护触发返工：notified")

        # Comments compared against commentsSeen when no explicit count.
        mgr.handle_pr_action(
            {"codeRunId": "run-grand", "commentsSeen": 3},
            {"commentsCount": 5},
            {"triggered": True, "fingerprint": "fp-seen"})
        self.assertIn("新增评论 2 条", ws.continue_calls[1][1]["feedback"])
        mgr.handle_pr_action(
            {"codeRunId": "run-grand", "commentsSeen": 5},
            {"commentsCount": 5},
            {"triggered": True, "fingerprint": "fp-no-new",
             "reason": "notified"})
        self.assertEqual(ws.continue_calls[2][1]["feedback"],
                         "PR 看护触发返工：notified")

    def test_pr_action_summary_length_and_explicit_new_comments(self):
        ws = FakeWorkspaces(chain_runs())
        mgr = self.manager(ws, None, ["p1"], Clock())
        watch = {"codeRunId": "run-grand"}
        observed = {
            "failingChecks": [{"name": "n%02d" % i + "x" * 100}
                              for i in range(20)],
            "newComments": 2,
        }
        mgr.handle_pr_action(
            watch, observed, {"triggered": True, "fingerprint": "fp-long"})
        feedback = ws.continue_calls[0][1]["feedback"]
        self.assertTrue(feedback.startswith("PR 看护触发返工："))
        self.assertIn("失败检查（20）", feedback)
        self.assertLessEqual(len(feedback), 20 + 800)

        mgr.handle_pr_action(
            watch, {"failingChecks": [{"name": "unit"}], "newComments": 2},
            {"triggered": True, "fingerprint": "fp-new"})
        self.assertIn("新增评论 2 条", ws.continue_calls[1][1]["feedback"])

    def test_pr_action_stops_at_limit(self):
        ws = FakeWorkspaces(chain_runs())
        clock = Clock()
        mgr = self.manager(ws, None, ["p1"], clock)
        watch = {"codeRunId": "run-grand"}
        observed = self.failed_observed()
        for index in range(3):
            mgr.handle_pr_action(
                watch, observed,
                {"triggered": True, "fingerprint": "fp-%d" % (index + 1)})
        self.assertEqual(len(ws.continue_calls), 3)
        self.assertEqual(mgr.delivery_summary("run-grand")["attempts"], 3)

        mgr.handle_pr_action(
            watch, observed, {"triggered": True, "fingerprint": "fp-4"})
        self.assertEqual(len(ws.continue_calls), 3)
        summary = mgr.delivery_summary("run-grand")
        self.assertEqual(summary["attempts"], 3)
        self.assertTrue(summary["escalated"])
        self.assertIn("fp-4", mgr.data["fingerprints"])
        escalations = mgr.escalations()
        self.assertEqual(len(escalations), 1)
        self.assertEqual(escalations[0]["reason"], "rework_limit_reached")

        # Repeated action after escalation still skips continue_run.
        mgr.handle_pr_action(
            watch, observed, {"triggered": True, "fingerprint": "fp-4"})
        mgr.handle_pr_action(
            watch, observed, {"triggered": True, "fingerprint": "fp-5"})
        self.assertEqual(len(ws.continue_calls), 3)

    def test_pr_action_failure_does_not_record_fingerprint_or_raise(self):
        ws = FakeWorkspaces(chain_runs(),
                            continue_error=RuntimeError("continue boom"))
        mgr = self.manager(ws, None, ["p1"], Clock())
        watch = {"codeRunId": "run-grand"}
        action = {"triggered": True, "fingerprint": "fp-fail"}
        mgr.handle_pr_action(watch, self.failed_observed(), action)
        self.assertEqual(len(ws.continue_calls), 1)
        self.assertNotIn("fp-fail", mgr.data["fingerprints"])
        stored = json.loads((self.state / "rework.json").read_text("utf-8"))
        self.assertEqual(stored["fingerprints"], {})
        summary = mgr.delivery_summary("run-grand")
        self.assertEqual(summary["attempts"], 0)
        self.assertEqual(len(summary["history"]), 1)
        self.assertEqual(summary["history"][0]["fingerprint"], "fp-fail")
        self.assertIn("continue boom", summary["history"][0]["error"])
        self.assertFalse(summary["escalated"])

    def test_pr_action_swallows_unexpected_errors(self):
        class BrokenWorkspaces:
            def get_run(self, run_id):
                raise RuntimeError("store exploded")

        mgr = self.manager(BrokenWorkspaces(), None, ["p1"], Clock())
        mgr.handle_pr_action(
            {"codeRunId": "run-grand"}, self.failed_observed(),
            {"triggered": True, "fingerprint": "fp-x"})
        mgr.handle_pr_action(None, None, None)
        mgr.handle_pr_action("bad", 123, ["bad"])
        self.assertEqual(mgr.escalations(), [])
        self.assertEqual(mgr.data["fingerprints"], {})


class ReworkStorageTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-rework-")
        self.state = Path(self.tmp.name) / "state"
        self.state.mkdir(mode=0o700)

    def tearDown(self):
        self.tmp.cleanup()

    def test_corrupt_json_is_quarantined_and_treated_as_empty(self):
        ws = FakeWorkspaces(chain_runs())
        mgr = rework.ReworkManager(self.state, code_workspaces=ws,
                                   now=Clock())
        mgr.request_rework("run-grand", {"feedback": "修复"})
        state_file = self.state / "rework.json"
        self.assertTrue(state_file.exists())
        state_file.write_text("{not valid json", encoding="utf-8")

        reloaded = rework.ReworkManager(self.state, code_workspaces=ws)
        backups = list(self.state.glob("rework.json.corrupt-*"))
        self.assertEqual(len(backups), 1)
        self.assertEqual(stat.S_IMODE(backups[0].stat().st_mode), 0o600)
        self.assertFalse(state_file.exists())
        summary = reloaded.delivery_summary("run-grand")
        self.assertEqual(summary["attempts"], 0)
        self.assertEqual(summary["history"], [])
        self.assertEqual(reloaded.escalations(), [])

        # The manager can write a fresh state file afterwards.
        reloaded.request_rework("run-grand", {"feedback": "新一轮"})
        self.assertEqual(
            stat.S_IMODE(state_file.stat().st_mode), 0o600)
        stored = json.loads(state_file.read_text(encoding="utf-8"))
        self.assertEqual(stored["version"], 1)
        self.assertEqual(stored["chains"]["run-root"]["attempts"], 1)

    def test_corrupt_non_object_json_is_backed_up_without_collision(self):
        state_file = self.state / "rework.json"
        state_file.write_text("[]", encoding="utf-8")
        rework.ReworkManager(self.state)
        state_file.write_text("not-json-again", encoding="utf-8")
        rework.ReworkManager(self.state)
        backups = list(self.state.glob("rework.json.corrupt-*"))
        self.assertEqual(len(backups), 2)
        for backup in backups:
            self.assertEqual(stat.S_IMODE(backup.stat().st_mode), 0o600)

    def test_state_file_permissions_and_reload_of_fingerprints(self):
        ws = FakeWorkspaces(chain_runs())
        mgr = rework.ReworkManager(self.state, code_workspaces=ws,
                                   now=Clock())
        mgr.handle_pr_action(
            {"codeRunId": "run-grand"}, {"failingChecks": [{"name": "ci"}]},
            {"triggered": True, "fingerprint": "fp-persist"})
        state_file = self.state / "rework.json"
        self.assertEqual(stat.S_IMODE(state_file.stat().st_mode), 0o600)
        reloaded = rework.ReworkManager(self.state, code_workspaces=ws,
                                        now=Clock())
        self.assertIn("fp-persist", reloaded.data["fingerprints"])
        self.assertEqual(reloaded.delivery_summary("run-grand")["attempts"], 1)
        calls_before = len(ws.continue_calls)
        reloaded.handle_pr_action(
            {"codeRunId": "run-grand"}, {"failingChecks": [{"name": "ci"}]},
            {"triggered": True, "fingerprint": "fp-persist"})
        self.assertEqual(len(ws.continue_calls), calls_before)


if __name__ == "__main__":
    unittest.main()
