"""Tests for session context estimation, quick-ask packs and portable handoffs."""
import http.client
import json
import os
import secrets
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BRIDGE = ROOT / "bridge.py"
sys.path.insert(0, str(ROOT))

import agent_chat  # noqa: E402
import handoff  # noqa: E402
import session_context  # noqa: E402

DEFAULT_ORIGIN = "http://127.0.0.1:5173"
SESSION_ID = "ags-abcdef012345"


def make_session(**overrides):
    record = {
        "id": SESSION_ID,
        "workspaceId": "ws-test",
        "workspaceName": "测试工作区",
        "workspacePath": "/tmp/ws",
        "title": "测试主会话",
        "agentKind": "claude",
        "agentName": "Claude Code",
        "model": "claude-sonnet-test",
        "effort": "",
        "permissionMode": "supervised",
        "status": "idle",
        "agentSessionId": "",
        "lastSeq": 0,
        "queuedCount": 0,
        "lastError": "",
        "providerId": "",
        "ownerAlive": False,
        "archivedAt": "",
        "createdAt": "2026-12-21T00:00:00Z",
        "updatedAt": "2026-12-21T00:00:00Z",
    }
    record.update(overrides)
    return record


def ev(seq, kind, **fields):
    row = {"seq": seq, "ts": "2026-12-21T00:00:%02dZ" % (seq % 60), "type": kind}
    row.update(fields)
    return row


class FakeHandler:
    def __init__(self, body=None, browser=True):
        self.browser = browser
        self._body = {} if body is None else body
        self.sent = []

    def read_json(self):
        if isinstance(self._body, Exception):
            raise self._body
        return self._body

    def send_json(self, payload, status=200):
        self.sent.append((status, payload))


def call_http(method, path, body=None, browser=True):
    handler = FakeHandler(body, browser=browser)
    agent_chat.handle_http(handler, method, path)
    return handler.sent[-1]


class SessionContextUnitTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-session-context-")
        self.root = Path(self.tmp.name)
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.sessions_dir = self.state / "agent-sessions"
        self.sessions_dir.mkdir(mode=0o700)
        self.session_id = SESSION_ID
        self.session_dir = self.sessions_dir / self.session_id
        self.session_dir.mkdir(mode=0o700)
        self.session = make_session(id=self.session_id)
        self.events = [
            ev(1, "user_message", text="请检查进度"),
            ev(2, "assistant_text", text="正在检查"),
            ev(3, "turn_complete", subtype="success", isError=False,
               resultText="完成", durationMs=12, costUsd=0.002,
               usage={"input_tokens": 80, "cache_read_input_tokens": 20,
                      "output_tokens": 5}),
        ]
        self.write_session_files()
        self.provider_calls = []
        self.provider_error = None
        self.provider_response = {
            "text": "现状：正在进行。\n卡点：无明显卡点。\n下一步：继续测试。\n依据：最近消息。",
            "model": "claude-sonnet-test",
            "tokensIn": 88,
            "tokensOut": 44,
        }
        self.provider_settings = {
            "anthropic": {"configured": True, "model": "claude-sonnet-test"},
            "openai": {"configured": True, "model": "gpt-test"},
        }

        def fake_provider_chat(provider_id, prompt, system="", max_tokens=512,
                               settings=None, max_prompt=4000, max_system=2000):
            self.provider_calls.append({
                "provider_id": provider_id,
                "prompt": prompt,
                "system": system,
                "max_tokens": max_tokens,
                "settings": settings,
                "max_prompt": max_prompt,
                "max_system": max_system,
            })
            if self.provider_error is not None:
                raise self.provider_error
            result = dict(self.provider_response)
            result.setdefault("provider", provider_id)
            return result

        self.fake_provider_chat = fake_provider_chat
        self.configure()

    def tearDown(self):
        self.tmp.cleanup()

    def configure(self, **overrides):
        options = {
            "state_dir": self.state,
            "root": ROOT,
            "provider_settings_getter": lambda pid: self.provider_settings.get(pid),
            "provider_chat": self.fake_provider_chat,
        }
        options.update(overrides)
        agent_chat.configure(**options)

    def write_session_files(self, session=None, events=None):
        record = self.session if session is None else session
        rows = self.events if events is None else events
        (self.session_dir / "session.json").write_text(
            json.dumps(record, ensure_ascii=False), encoding="utf-8")
        lines = [json.dumps(row, ensure_ascii=False) + "\n" for row in rows]
        (self.session_dir / "events.jsonl").write_text(
            "".join(lines), encoding="utf-8")

    # 1) context estimation -------------------------------------------------
    def test_estimate_context_deterministic_cjk_and_usage_ratio(self):
        events = [
            ev(1, "user_message", text="请修复登录问题"),
            ev(2, "assistant_text", text="hello world"),
            ev(3, "tool_use", toolUseId="t1", name="Bash",
               input={"command": "echo 你好"}),
            ev(4, "tool_result", toolUseId="t1", content="命令完成 ✅"),
            ev(5, "error", message="出错了", code="test_error"),
            ev(6, "status", status="idle"),
        ]
        expected = (
            handoff.estimate_tokens("请修复登录问题") +
            handoff.estimate_tokens("hello world") +
            handoff.estimate_tokens(json.dumps(
                {"command": "echo 你好"}, ensure_ascii=False, sort_keys=True)) +
            handoff.estimate_tokens("命令完成 ✅") +
            handoff.estimate_tokens("出错了")
        )
        first = session_context.estimate_context(events)
        second = session_context.estimate_context(events)
        self.assertEqual(first, second)
        self.assertEqual(first["source"], "estimate")
        self.assertEqual(first["estimatedTokens"], expected)
        self.assertEqual(first["budgetTokens"], 16000)
        self.assertEqual(first["usageRatio"], round(expected / 16000.0, 4))
        self.assertEqual(first["eventCount"], 6)
        self.assertEqual(first["scannedEvents"], 6)
        self.assertIsNone(first["lastTurn"])
        # CJK characters weigh one token each, ASCII one quarter.
        self.assertEqual(handoff.estimate_tokens("你好"), 2)
        self.assertEqual(handoff.estimate_tokens("abcd"), 1)

        with_usage = events + [
            ev(7, "turn_complete", subtype="success", isError=False,
               usage={"input_tokens": 100, "cache_read_input_tokens": 50,
                      "output_tokens": 7},
               costUsd=0.0123, durationMs=321),
        ]
        provider = session_context.estimate_context(with_usage)
        self.assertEqual(provider["source"], "provider")
        self.assertEqual(provider["estimatedTokens"], 150)
        self.assertEqual(provider["usageRatio"], round(150 / 16000.0, 4))
        self.assertEqual(provider["lastTurn"], {
            "usage": {"input_tokens": 100, "cache_read_input_tokens": 50,
                      "output_tokens": 7},
            "costUsd": 0.0123,
            "durationMs": 321,
        })

        # prompt_tokens variant (OpenAI style) and latest turn wins.
        prompt_events = events + [
            ev(7, "turn_complete", usage={"input_tokens": 10, "output_tokens": 1}),
            ev(8, "turn_complete",
               usage={"prompt_tokens": 220, "completion_tokens": 9}),
        ]
        latest = session_context.estimate_context(prompt_events)
        self.assertEqual(latest["source"], "provider")
        self.assertEqual(latest["estimatedTokens"], 220)
        self.assertEqual(latest["lastTurn"]["usage"]["prompt_tokens"], 220)

    def test_estimate_context_scans_latest_2000_events(self):
        events = [ev(1, "turn_complete", usage={"input_tokens": 999})]
        events.extend(ev(seq, "user_message", text="a") for seq in range(2, 2002))
        context = session_context.estimate_context(events)
        self.assertEqual(context["eventCount"], 2001)
        self.assertEqual(context["scannedEvents"], 2000)
        self.assertEqual(context["source"], "estimate")
        self.assertEqual(context["estimatedTokens"], 2000)
        self.assertIsNone(context["lastTurn"])

    # 1b) context settings --------------------------------------------------
    def test_context_settings_defaults_load_save_and_permissions(self):
        defaults = session_context.context_settings_defaults()
        self.assertEqual(defaults, {
            "budgetTokens": 16000,
            "warnRatio": 0.7,
            "criticalRatio": 0.9,
            "handoffBudgetTokens": 16000,
        })
        self.assertEqual(session_context.DEFAULT_WARN_RATIO, 0.7)
        self.assertEqual(session_context.DEFAULT_CRITICAL_RATIO, 0.9)
        self.assertEqual(
            session_context.CONTEXT_SETTINGS_FILENAME,
            "agent-context-settings.json")
        settings_path = self.state / session_context.CONTEXT_SETTINGS_FILENAME
        self.assertEqual(
            session_context.load_context_settings(self.state), defaults)

        saved = session_context.save_context_settings(
            self.state, {"budgetTokens": 32000})
        self.assertEqual(saved, dict(defaults, budgetTokens=32000))
        self.assertEqual(session_context.load_context_settings(self.state), saved)
        self.assertTrue(settings_path.is_file())
        self.assertEqual(os.stat(str(settings_path)).st_mode & 0o777, 0o600)
        raw = json.loads(settings_path.read_text(encoding="utf-8"))
        self.assertEqual(raw["version"], 1)
        self.assertEqual(raw["budgetTokens"], 32000)
        self.assertEqual(raw["warnRatio"], 0.7)
        self.assertEqual(raw["criticalRatio"], 0.9)
        self.assertEqual(raw["handoffBudgetTokens"], 16000)

        # Partial patch keeps other persisted values; unknown keys ignored.
        saved = session_context.save_context_settings(self.state, {
            "warnRatio": 0.5,
            "criticalRatio": 0.75,
            "handoffBudgetTokens": 8000,
            "unknownKey": "ignored",
        })
        self.assertEqual(saved, {
            "budgetTokens": 32000,
            "warnRatio": 0.5,
            "criticalRatio": 0.75,
            "handoffBudgetTokens": 8000,
        })
        self.assertEqual(session_context.load_context_settings(self.state), saved)
        self.assertEqual(
            session_context.save_context_settings(self.state, {"foo": 1}), saved)
        self.assertEqual(
            session_context.load_context_settings(self.state), saved)
        self.assertEqual(os.stat(str(settings_path)).st_mode & 0o777, 0o600)

        # Boundary values are accepted.
        saved = session_context.save_context_settings(self.state, {
            "budgetTokens": 1024,
            "handoffBudgetTokens": 200000,
            "warnRatio": 0.1,
            "criticalRatio": 0.15,
        })
        self.assertEqual(saved, {
            "budgetTokens": 1024,
            "warnRatio": 0.1,
            "criticalRatio": 0.15,
            "handoffBudgetTokens": 200000,
        })
        saved = session_context.save_context_settings(self.state, {
            "budgetTokens": 2000000,
            "handoffBudgetTokens": 1024,
            "warnRatio": 0.95,
            "criticalRatio": 1.0,
        })
        self.assertEqual(saved, {
            "budgetTokens": 2000000,
            "warnRatio": 0.95,
            "criticalRatio": 1.0,
            "handoffBudgetTokens": 1024,
        })

    def test_context_settings_invalid_values_and_cross_validation(self):
        settings_path = self.state / session_context.CONTEXT_SETTINGS_FILENAME
        invalid_cases = [
            ("budgetTokens", 0),
            ("budgetTokens", 1023),
            ("budgetTokens", 2000001),
            ("budgetTokens", "1"),
            ("budgetTokens", True),
            ("budgetTokens", 16000.5),
            ("budgetTokens", None),
            ("handoffBudgetTokens", 1023),
            ("handoffBudgetTokens", 200001),
            ("handoffBudgetTokens", "16000"),
            ("handoffBudgetTokens", False),
            ("warnRatio", 0.05),
            ("warnRatio", 0.96),
            ("warnRatio", "x"),
            ("warnRatio", True),
            ("warnRatio", float("nan")),
            ("criticalRatio", 0.1),
            ("criticalRatio", 1.01),
            ("criticalRatio", "x"),
            ("criticalRatio", False),
            ("criticalRatio", float("inf")),
        ]
        for field, value in invalid_cases:
            with self.assertRaises(session_context.SessionContextError) as ctx:
                session_context.save_context_settings(
                    self.state, {field: value})
            self.assertEqual(ctx.exception.code, "invalid_settings", field)
            self.assertEqual(ctx.exception.status, 400, field)
            self.assertIn(field, str(ctx.exception))
        self.assertFalse(settings_path.exists())

        # Patching only one ratio still validates against the merged pair.
        for patch in (
            {"warnRatio": 0.9},
            {"warnRatio": 0.95},
            {"criticalRatio": 0.6},
            {"criticalRatio": 0.7},
            {"warnRatio": 0.8, "criticalRatio": 0.8},
        ):
            with self.assertRaises(session_context.SessionContextError) as ctx:
                session_context.save_context_settings(self.state, patch)
            self.assertEqual(ctx.exception.code, "invalid_settings", patch)
            self.assertEqual(ctx.exception.status, 400, patch)
            self.assertIn("criticalRatio", str(ctx.exception))
            self.assertIn("warnRatio", str(ctx.exception))
        self.assertFalse(settings_path.exists())

        for bad_patch in (["budgetTokens", 16000], "budgetTokens", None, 5):
            with self.assertRaises(session_context.SessionContextError) as ctx:
                session_context.save_context_settings(self.state, bad_patch)
            self.assertEqual(ctx.exception.code, "invalid_settings")
            self.assertEqual(ctx.exception.status, 400)
        self.assertFalse(settings_path.exists())

        # A successful save followed by a failed patch leaves the file intact.
        saved = session_context.save_context_settings(
            self.state, {"budgetTokens": 24000})
        before = settings_path.read_bytes()
        with self.assertRaises(session_context.SessionContextError):
            session_context.save_context_settings(
                self.state, {"budgetTokens": 500})
        self.assertEqual(settings_path.read_bytes(), before)
        self.assertEqual(
            session_context.load_context_settings(self.state), saved)

    def test_context_settings_load_fallback_corruption_and_correction(self):
        defaults = session_context.context_settings_defaults()
        settings_path = self.state / session_context.CONTEXT_SETTINGS_FILENAME
        settings_path.write_text("{broken json", encoding="utf-8")
        self.assertEqual(
            session_context.load_context_settings(self.state), defaults)
        settings_path.write_text("[]", encoding="utf-8")
        self.assertEqual(
            session_context.load_context_settings(self.state), defaults)
        settings_path.write_text("\"text\"", encoding="utf-8")
        self.assertEqual(
            session_context.load_context_settings(self.state), defaults)

        # Invalid fields fall back individually; criticalRatio <= warnRatio is
        # corrected to min(1.0, warnRatio + 0.05).
        settings_path.write_text(json.dumps({
            "version": 1,
            "budgetTokens": 500,
            "handoffBudgetTokens": "bad",
            "warnRatio": 0.8,
            "criticalRatio": 0.5,
        }), encoding="utf-8")
        loaded = session_context.load_context_settings(self.state)
        self.assertEqual(loaded["budgetTokens"], 16000)
        self.assertEqual(loaded["handoffBudgetTokens"], 16000)
        self.assertEqual(loaded["warnRatio"], 0.8)
        self.assertAlmostEqual(loaded["criticalRatio"], 0.85)

        settings_path.write_text(json.dumps({
            "version": 1,
            "budgetTokens": 64000,
            "handoffBudgetTokens": 32000,
            "warnRatio": 0.4,
            "criticalRatio": 0.6,
            "extraKey": "ignored",
        }), encoding="utf-8")
        self.assertEqual(session_context.load_context_settings(self.state), {
            "budgetTokens": 64000,
            "warnRatio": 0.4,
            "criticalRatio": 0.6,
            "handoffBudgetTokens": 32000,
        })

        settings_path.write_text(json.dumps({
            "warnRatio": 0.95,
            "criticalRatio": 0.5,
        }), encoding="utf-8")
        loaded = session_context.load_context_settings(self.state)
        self.assertEqual(loaded["warnRatio"], 0.95)
        self.assertEqual(loaded["criticalRatio"], 1.0)

        # Invalid warnRatio falls back to default before cross-correction.
        settings_path.write_text(json.dumps({
            "warnRatio": 5,
            "criticalRatio": 0.5,
        }), encoding="utf-8")
        loaded = session_context.load_context_settings(self.state)
        self.assertEqual(loaded["warnRatio"], 0.7)
        self.assertAlmostEqual(loaded["criticalRatio"], 0.75)

        # Missing state_dir / missing file both yield defaults.
        self.assertEqual(
            session_context.load_context_settings(None), defaults)
        self.assertEqual(
            session_context.load_context_settings(self.root / "missing"),
            defaults)

    def test_usage_output_tokens_and_estimate_context_levels_ledger(self):
        self.assertEqual(
            session_context.usage_output_tokens({"output_tokens": 5}), 5)
        self.assertEqual(
            session_context.usage_output_tokens({"completion_tokens": 7}), 7)
        self.assertEqual(
            session_context.usage_output_tokens(
                {"output_tokens": 0, "completion_tokens": 7}), 7)
        self.assertEqual(
            session_context.usage_output_tokens(
                {"output_tokens": 3, "completion_tokens": 7}), 3)
        for bad in (None, {}, "x", [], {"output_tokens": -4},
                    {"output_tokens": True}, {"completion_tokens": "bad"}):
            self.assertEqual(session_context.usage_output_tokens(bad), 0)

        empty = session_context.estimate_context([])
        self.assertEqual(empty["estimatedTokens"], 0)
        self.assertEqual(empty["budgetTokens"], 16000)
        self.assertEqual(empty["usageRatio"], 0.0)
        self.assertEqual(empty["source"], "estimate")
        self.assertIsNone(empty["lastTurn"])
        self.assertEqual(empty["eventCount"], 0)
        self.assertEqual(empty["scannedEvents"], 0)
        self.assertEqual(empty["warnRatio"], 0.7)
        self.assertEqual(empty["criticalRatio"], 0.9)
        self.assertEqual(empty["level"], "ok")
        self.assertEqual(empty["recommendedAction"], "none")
        self.assertEqual(empty["ledger"], {
            "turns": 0,
            "inputTokens": 0,
            "outputTokens": 0,
            "totalTokens": 0,
            "costUsd": 0.0,
            "peakInputTokens": 0,
            "avgInputTokens": 0.0,
            "lastInputTokens": 0,
            "history": [],
        })

        def ctx(tokens, **kwargs):
            rows = [ev(1, "turn_complete", usage={"input_tokens": tokens})]
            return session_context.estimate_context(rows, **kwargs)

        # Default 16000 budget: exact warn/critical boundaries.
        self.assertEqual(ctx(11199)["level"], "ok")
        self.assertEqual(ctx(11200)["level"], "warn")
        self.assertEqual(ctx(11200)["recommendedAction"], "consider_handoff")
        self.assertEqual(ctx(14399)["level"], "warn")
        self.assertEqual(ctx(14400)["level"], "critical")
        self.assertEqual(ctx(14400)["recommendedAction"], "handoff_now")
        self.assertEqual(ctx(16000)["usageRatio"], 1.0)
        self.assertEqual(ctx(16000)["level"], "critical")

        # Custom budget and ratios take effect (unrounded ratio comparison).
        custom = ctx(700, budget_tokens=1000)
        self.assertEqual(custom["budgetTokens"], 1000)
        self.assertEqual(custom["usageRatio"], 0.7)
        self.assertEqual(custom["level"], "warn")
        self.assertEqual(ctx(699, budget_tokens=1000)["level"], "ok")
        self.assertEqual(ctx(900, budget_tokens=1000)["level"], "critical")
        self.assertEqual(ctx(899, budget_tokens=1000)["level"], "warn")

        custom = ctx(500, budget_tokens=1000,
                     warn_ratio=0.5, critical_ratio=0.6)
        self.assertEqual(custom["warnRatio"], 0.5)
        self.assertEqual(custom["criticalRatio"], 0.6)
        self.assertEqual(custom["level"], "warn")
        self.assertEqual(custom["recommendedAction"], "consider_handoff")
        self.assertEqual(
            ctx(499, budget_tokens=1000, warn_ratio=0.5,
                critical_ratio=0.6)["level"], "ok")
        self.assertEqual(
            ctx(600, budget_tokens=1000, warn_ratio=0.5,
                critical_ratio=0.6)["level"], "critical")

        # Ledger aggregates usage turns only and keeps the last 12 by seq.
        turns = []
        seq = 2
        for i in range(15):
            if i % 2:
                usage = {
                    "input_tokens": 100 + i * 10,
                    "completion_tokens": 5 + i,
                }
            else:
                usage = {
                    "prompt_tokens": 100 + i * 10,
                    "cache_read_input_tokens": 2,
                    "output_tokens": 5 + i,
                }
            fields = {"usage": usage}
            if i != 3:
                fields["costUsd"] = 0.01
                fields["durationMs"] = 100 + i
            turns.append(ev(seq, "turn_complete", **fields))
            seq += 1
            if i == 5:
                # turn_complete without usage is ignored by the ledger.
                turns.append(ev(seq, "turn_complete", costUsd=99.0))
                seq += 1
            if i == 7:
                turns.append(ev(seq, "turn_complete", usage="bad"))
                seq += 1
        events = [ev(1, "user_message", text="hello")] + turns
        context = session_context.estimate_context(events, budget_tokens=16000)
        expected_in = [
            session_context.usage_input_tokens(turn["usage"])
            for turn in turns if isinstance(turn.get("usage"), dict)]
        expected_out = [
            session_context.usage_output_tokens(turn["usage"])
            for turn in turns if isinstance(turn.get("usage"), dict)]
        ledger = context["ledger"]
        self.assertEqual(ledger["turns"], 15)
        self.assertEqual(ledger["inputTokens"], sum(expected_in))
        self.assertEqual(ledger["outputTokens"], sum(expected_out))
        self.assertEqual(
            ledger["totalTokens"], sum(expected_in) + sum(expected_out))
        self.assertAlmostEqual(ledger["costUsd"], 0.14)
        self.assertEqual(ledger["peakInputTokens"], max(expected_in))
        self.assertEqual(ledger["lastInputTokens"], expected_in[-1])
        self.assertEqual(
            ledger["avgInputTokens"],
            round(sum(expected_in) / 15.0, 1))
        history = ledger["history"]
        self.assertEqual(len(history), 12)
        self.assertEqual(
            [row["seq"] for row in history],
            sorted(row["seq"] for row in history))
        self.assertGreater(history[0]["seq"], history[-1]["seq"] - 1000)
        # The first history entry is turn index 3 (missing cost/duration).
        self.assertEqual(history[0]["seq"], turns[3]["seq"])
        self.assertIsNone(history[0]["costUsd"])
        self.assertIsNone(history[0]["durationMs"])
        for row in history:
            self.assertEqual(
                row["totalTokens"], row["inputTokens"] + row["outputTokens"])
        self.assertEqual(history[-1]["seq"], turns[-1]["seq"])
        self.assertEqual(history[-1]["costUsd"], 0.01)
        self.assertEqual(
            history[-1]["durationMs"],
            turns[-1]["durationMs"])
        self.assertEqual(history[-1]["inputTokens"], expected_in[-1])
        self.assertEqual(history[-1]["outputTokens"], expected_out[-1])

    # 2) status pack budget -------------------------------------------------
    def test_status_pack_budget_hard_truncation_and_question_preserved(self):
        session = make_session(
            id=self.session_id, title="预算测试会话",
            pendingPermissions=[{"toolName": "Bash"}],
            lastError="最近一次错误")
        events = [
            ev(1, "user_message", text="OLDEST_MARKER " + "旧" * 1200),
            ev(2, "assistant_text", text="OLD_ASSIST " + "答" * 1200),
            ev(3, "tool_use", toolUseId="t1", name="Read",
               input={"file_path": "old.py"}),
            ev(4, "tool_result", toolUseId="t1", content="OLD_RESULT " + "果" * 600),
            ev(5, "error", message="OLD_ERROR", code="old"),
            ev(30, "assistant_text", text="NEWEST_MARKER " + "新" * 1100),
        ]
        pack = session_context.build_status_pack(session, events, budget=1024)
        self.assertLessEqual(pack["estimatedTokens"], 1024)
        self.assertLessEqual(handoff.estimate_tokens(pack["text"]), 1024)
        self.assertEqual(pack["estimatedTokens"], handoff.estimate_tokens(pack["text"]))
        self.assertIn("NEWEST_MARKER", pack["text"])
        self.assertNotIn("OLDEST_MARKER", pack["text"])
        self.assertIn("id: " + self.session_id, pack["text"])
        self.assertIn("title: 预算测试会话", pack["text"])
        self.assertIn("Bash", pack["text"])
        self.assertIn("最近一次错误", pack["text"])

        # Question is never trimmed even when it exceeds the pack budget.
        self.write_session_files(session, events)
        question = "QUESTION_START " + "问" * 1700 + " QUESTION_END"
        status, payload = call_http(
            "POST", "/agent-sessions/%s/quick-ask" % self.session_id,
            {"question": question, "budgetTokens": 1024})
        self.assertEqual(status, 200, payload)
        self.assertEqual(len(self.provider_calls), 1)
        call = self.provider_calls[0]
        self.assertIn(question, call["prompt"])
        self.assertTrue(call["prompt"].endswith(question))
        self.assertIn("NEWEST_MARKER", call["prompt"])
        self.assertNotIn("OLDEST_MARKER", call["prompt"])
        self.assertLessEqual(payload["pack"]["estimatedTokens"], 1024)
        self.assertGreaterEqual(call["max_prompt"], len(call["prompt"]))
        for marker in ("现状", "卡点", "下一步", "依据"):
            self.assertIn(marker, call["system"])
            self.assertIn(marker, payload["answer"])
        self.assertEqual(call["max_tokens"], 400)
        self.assertEqual(call["max_system"], 2000)
        self.assertEqual(payload["pack"]["eventCount"], 6)

    def test_status_pack_caps_and_bounds(self):
        events = []
        seq = 1
        for i in range(10):
            events.append(ev(seq, "user_message", text="MSG_%02d " % i + "文" * 20))
            seq += 1
        for i in range(10):
            events.append(ev(seq, "tool_use", toolUseId="t%d" % i, name="Tool%d" % i,
                             input={"index": i, "pad": "x" * 400}))
            seq += 1
        for i in range(6):
            events.append(ev(seq, "tool_result", toolUseId="t%d" % i,
                             content="RESULT_%02d " % i + "y" * 600))
            seq += 1
        events.append(ev(seq, "error", message="FIRST_ERROR"))
        seq += 1
        events.append(ev(seq, "error", message="LAST_ERROR"))
        session = make_session(id=self.session_id)
        pack = session_context.build_status_pack(session, events, budget=8000)
        text = pack["text"]
        self.assertLessEqual(pack["estimatedTokens"], 8000)
        # Latest 6 messages only, chronological order.
        for i in range(4):
            self.assertNotIn("MSG_%02d" % i, text)
        for i in range(4, 10):
            self.assertIn("MSG_%02d" % i, text)
        self.assertLess(text.index("MSG_04"), text.index("MSG_09"))
        # Latest 8 tool uses only.
        self.assertNotIn("Tool0：", text)
        self.assertNotIn("Tool1：", text)
        for i in range(2, 10):
            self.assertIn("Tool%d：" % i, text)
        # Latest 4 tool results only.
        for i in range(2):
            self.assertNotIn("RESULT_%02d" % i, text)
        for i in range(2, 6):
            self.assertIn("RESULT_%02d" % i, text)
        # Last error only.
        self.assertIn("LAST_ERROR", text)
        self.assertNotIn("FIRST_ERROR", text)
        # Tool input is clipped to 300 chars, tool result to 400 chars.
        self.assertNotIn("x" * 301, text)
        self.assertNotIn("y" * 401, text)

    # 3) handoff ------------------------------------------------------------
    def test_handoff_sections_original_preserved_and_counts(self):
        events = [
            ev(1, "user_message", text="ORIGINAL_REQUEST_MARKER 首轮请求"),
            ev(2, "assistant_text", text="第一轮回答"),
            ev(3, "tool_use", toolUseId="t1", name="Bash",
               input={"command": "echo hi"}),
            ev(4, "tool_result", toolUseId="t1", content="TOOL_RESULT_OK"),
            ev(5, "user_message", text="第二个问题"),
            ev(6, "assistant_text", text="第二轮回答"),
            ev(7, "error", message="最后一次错误"),
        ]
        result = session_context.build_handoff(make_session(), events, budget=16000)
        text = result["text"]
        for heading in ("## 原请求", "## 最近轮次", "## 关键工具结果"):
            self.assertIn(heading, text)
        self.assertIn("## 原请求\nORIGINAL_REQUEST_MARKER 首轮请求", text)
        self.assertIn("第二个问题", text)
        self.assertIn("第二轮回答", text)
        self.assertIn("TOOL_RESULT_OK", text)
        self.assertIn("Bash", text)
        self.assertLessEqual(result["estimatedTokens"], 16000)
        self.assertEqual(result["estimatedTokens"], handoff.estimate_tokens(text))
        self.assertEqual(result["budgetTokens"], 16000)
        self.assertEqual(result["included"], {
            "userMessages": 2, "assistantMessages": 2, "toolResults": 1})
        self.assertEqual(result["omitted"], {
            "userMessages": 0, "assistantMessages": 0, "toolResults": 0})
        self.assertEqual(result["sourceSeq"], {"from": 1, "to": 6})

    def test_handoff_over_budget_omitted_counts_and_source_seq(self):
        events = [
            ev(1, "user_message", text="ORIGINAL_KEEP 简短原请求"),
            ev(2, "assistant_text", text="OLD_ASST " + "旧" * 1500),
            ev(3, "user_message", text="LONG_USER " + "长" * 1500),
        ]
        seq = 4
        for i in range(5):
            events.append(ev(seq, "assistant_text", text="A%d " % i + "答" * 140))
            seq += 1
        events.append(ev(seq, "tool_use", toolUseId="t1", name="Read",
                         input={"file_path": "a.py"}))
        seq += 1
        events.append(ev(seq, "tool_result", toolUseId="t1",
                         content="TOOL_RESULT_MARKER " + "果" * 500))
        result = session_context.build_handoff(make_session(), events, budget=1024)
        text = result["text"]
        self.assertLessEqual(result["estimatedTokens"], 1024)
        self.assertEqual(result["estimatedTokens"], handoff.estimate_tokens(text))
        self.assertIn("ORIGINAL_KEEP 简短原请求", text)
        self.assertIn("A4 ", text)
        self.assertNotIn("OLD_ASST", text)
        self.assertNotIn("LONG_USER", text)
        self.assertNotIn("TOOL_RESULT_MARKER", text)
        self.assertEqual(result["included"], {
            "userMessages": 1, "assistantMessages": 5, "toolResults": 0})
        self.assertEqual(result["omitted"], {
            "userMessages": 1, "assistantMessages": 1, "toolResults": 1})
        self.assertEqual(result["sourceSeq"], {"from": 1, "to": 8})

    def test_handoff_truncates_oversized_original_with_note(self):
        events = [
            ev(1, "user_message",
               text="HUGE_ORIGINAL_START " + "原" * 3000 + " HUGE_ORIGINAL_END"),
        ]
        result = session_context.build_handoff(make_session(), events, budget=1024)
        text = result["text"]
        self.assertLessEqual(result["estimatedTokens"], 1024)
        self.assertIn("## 原请求", text)
        self.assertIn("HUGE_ORIGINAL_START", text)
        self.assertIn("截断", text)
        self.assertIn("## 最近轮次", text)
        self.assertIn("## 关键工具结果", text)
        self.assertEqual(result["included"]["userMessages"], 1)
        self.assertEqual(result["omitted"]["userMessages"], 0)
        self.assertEqual(result["sourceSeq"], {"from": 1, "to": 1})

    def test_handoff_empty_events_and_budget_validation(self):
        empty = session_context.build_handoff(make_session(), [], budget=16000)
        for heading in ("## 原请求", "## 最近轮次", "## 关键工具结果"):
            self.assertIn(heading, empty["text"])
        self.assertEqual(empty["included"], {
            "userMessages": 0, "assistantMessages": 0, "toolResults": 0})
        self.assertEqual(empty["omitted"], {
            "userMessages": 0, "assistantMessages": 0, "toolResults": 0})
        self.assertEqual(empty["sourceSeq"], {"from": 0, "to": 0})
        self.assertGreaterEqual(empty["estimatedTokens"], 0)

        for bad in (1023, 64001, 0, -5, True, "16000", 16000.5):
            with self.assertRaises(session_context.SessionContextError) as ctx:
                session_context.build_handoff(make_session(), [], budget=bad)
            self.assertEqual(ctx.exception.code, "bad_handoff_budget")
            self.assertEqual(ctx.exception.status, 400)

        for value in (1024, 64000):
            ok = session_context.build_handoff(make_session(), [], budget=value)
            self.assertEqual(ok["budgetTokens"], value)

        for bad in (1023, 64001, "16000", True, 16000.5):
            status, payload = call_http(
                "POST", "/agent-sessions/%s/handoff" % self.session_id,
                {"budgetTokens": bad})
            self.assertEqual(status, 400, payload)
            self.assertEqual(payload["code"], "bad_handoff_budget")
            self.assertIn("error", payload)
        status, payload = call_http(
            "POST", "/agent-sessions/%s/handoff" % self.session_id, {})
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["handoff"]["budgetTokens"], 16000)

    # 4) quick-ask read-only ------------------------------------------------
    def test_quick_ask_does_not_write_session_or_events(self):
        def snapshot():
            out = {}
            for path in sorted(self.session_dir.iterdir()):
                stat = path.stat()
                out[path.name] = (
                    stat.st_mtime_ns, stat.st_size, path.read_bytes())
            return out

        before = snapshot()
        original_owner_request = agent_chat._owner_request

        def forbidden_owner_request(*args, **kwargs):
            raise AssertionError("quick-ask must not contact the owner")

        agent_chat._owner_request = forbidden_owner_request
        try:
            status, payload = call_http(
                "POST", "/agent-sessions/%s/quick-ask" % self.session_id,
                {"question": "现在进展如何？"})
        finally:
            agent_chat._owner_request = original_owner_request
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["ok"])
        self.assertIn("现状", payload["answer"])
        self.assertEqual(payload["provider"], "anthropic")
        self.assertEqual(payload["model"], "claude-sonnet-test")
        self.assertEqual(payload["tokensIn"], 88)
        self.assertEqual(payload["tokensOut"], 44)
        self.assertIsInstance(payload["durationMs"], int)
        self.assertEqual(payload["pack"]["eventCount"], 3)
        self.assertLessEqual(payload["pack"]["estimatedTokens"], 4000)
        after = snapshot()
        self.assertEqual(before, after)
        self.assertEqual(sorted(before), ["events.jsonl", "session.json"])
        self.assertEqual(len(self.provider_calls), 1)

    # 5) quick-ask provider resolution and errors ---------------------------
    def test_quick_ask_validation_and_provider_resolution(self):
        path = "/agent-sessions/%s/quick-ask" % self.session_id
        for body in (
            {}, {"question": ""}, {"question": "   "},
            {"question": 123}, {"question": "x" * 2001},
            {"question": "ok", "budgetTokens": 1023},
            {"question": "ok", "budgetTokens": 8001},
            {"question": "ok", "budgetTokens": "4000"},
            {"question": "ok", "budgetTokens": True},
        ):
            status, payload = call_http("POST", path, body)
            self.assertEqual(status, 400, (body, payload))
            self.assertEqual(payload["code"], "bad_request")
        self.assertEqual(self.provider_calls, [])

        # body.model override is passed through to provider settings.
        status, payload = call_http(
            "POST", path, {"question": "用哪个模型？", "model": "claude-haiku-test"})
        self.assertEqual(status, 200, payload)
        self.assertEqual(self.provider_calls[-1]["settings"]["model"],
                         "claude-haiku-test")

        # Resolution: session.providerId before agentKind mapping.
        self.session["providerId"] = "openai"
        self.write_session_files()
        status, payload = call_http("POST", path, {"question": "会话 provider"})
        self.assertEqual(status, 200, payload)
        self.assertEqual(self.provider_calls[-1]["provider_id"], "openai")
        self.assertEqual(payload["provider"], "openai")

        # body.providerId overrides session.providerId.
        self.provider_settings["gemini"] = {"configured": True, "model": "gemini-test"}
        status, payload = call_http(
            "POST", path, {"question": "请求 provider", "providerId": "gemini"})
        self.assertEqual(status, 200, payload)
        self.assertEqual(self.provider_calls[-1]["provider_id"], "gemini")
        self.assertEqual(payload["provider"], "gemini")

        # Unconfigured body provider falls through to the session provider.
        self.provider_settings["kimi"] = {"configured": False}
        status, payload = call_http(
            "POST", path, {"question": "回退", "providerId": "kimi"})
        self.assertEqual(status, 200, payload)
        self.assertEqual(self.provider_calls[-1]["provider_id"], "openai")

        # agentKind mapping when no session provider is recorded.
        self.session["providerId"] = ""
        self.session["agentKind"] = "codex"
        self.write_session_files()
        status, payload = call_http("POST", path, {"question": "Codex 映射"})
        self.assertEqual(status, 200, payload)
        self.assertEqual(self.provider_calls[-1]["provider_id"], "openai")

        # First configured provider from the catalog when nothing else matches.
        self.session["agentKind"] = "claude"
        self.session["providerId"] = ""
        self.write_session_files()
        self.provider_settings = {
            "anthropic": {"configured": False},
            "openai": {"configured": False},
            "kimi": {"configured": True, "model": "kimi-test"},
        }
        status, payload = call_http("POST", path, {"question": "第一个可用"})
        self.assertEqual(status, 200, payload)
        self.assertEqual(self.provider_calls[-1]["provider_id"], "kimi")

    def test_quick_ask_no_provider_and_provider_failure(self):
        path = "/agent-sessions/%s/quick-ask" % self.session_id
        self.provider_settings = {}
        status, payload = call_http("POST", path, {"question": "没有 provider"})
        self.assertEqual(status, 409, payload)
        self.assertEqual(payload["code"], "provider_not_configured")
        self.assertEqual(
            payload["error"], "尚未配置可用的 Provider，请先在设置中配置 API Key")

        self.provider_settings = {"anthropic": {"configured": False}}
        status, payload = call_http("POST", path, {"question": "未配置"})
        self.assertEqual(status, 409, payload)
        self.assertEqual(payload["code"], "provider_not_configured")

        self.provider_settings = {"anthropic": {"configured": True}}
        self.provider_error = RuntimeError("upstream timeout 超时")
        status, payload = call_http("POST", path, {"question": "会失败"})
        self.assertEqual(status, 502, payload)
        self.assertEqual(payload["code"], "quick_ask_failed")
        self.assertTrue(payload["error"].startswith("快问快答失败："))
        self.assertIn("upstream timeout", payload["error"])

        self.provider_error = None
        self.provider_response = {"text": ""}
        status, payload = call_http("POST", path, {"question": "空回答"})
        self.assertEqual(status, 502, payload)
        self.assertEqual(payload["code"], "quick_ask_failed")

    # 6) HTTP routes --------------------------------------------------------
    def test_http_routes_auth_unknown_session_and_payloads(self):
        status, payload = call_http(
            "GET", "/agent-sessions/%s/context" % self.session_id, browser=False)
        self.assertEqual(status, 401)
        self.assertEqual(payload["code"], "unauthorized")

        for sid in ("ags-deadbeef0000", "not-a-session"):
            for method, suffix, body in (
                ("GET", "context", None),
                ("POST", "quick-ask", {"question": "hi"}),
                ("POST", "handoff", {"budgetTokens": 16000}),
            ):
                status, payload = call_http(
                    method, "/agent-sessions/%s/%s" % (sid, suffix), body)
                self.assertEqual(status, 404, (sid, suffix, payload))
                self.assertEqual(payload["code"], "session_not_found")

        status, payload = call_http(
            "GET", "/agent-sessions/%s/context" % self.session_id)
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["ok"])
        context = payload["context"]
        self.assertEqual(context["estimatedTokens"], 100)
        self.assertEqual(context["source"], "provider")
        self.assertEqual(context["budgetTokens"], 16000)
        self.assertEqual(context["usageRatio"], round(100 / 16000.0, 4))
        self.assertEqual(context["eventCount"], 3)
        self.assertEqual(context["scannedEvents"], 3)
        self.assertEqual(context["lastTurn"]["costUsd"], 0.002)
        self.assertEqual(context["lastTurn"]["durationMs"], 12)
        self.assertEqual(context["lastTurn"]["usage"]["input_tokens"], 80)

        status, payload = call_http(
            "POST", "/agent-sessions/%s/handoff" % self.session_id,
            {"budgetTokens": 16000})
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["ok"])
        self.assertIn("## 原请求", payload["handoff"]["text"])
        self.assertIn("请检查进度", payload["handoff"]["text"])

        status, payload = call_http(
            "POST", "/agent-sessions/%s/handoff" % self.session_id,
            body=ValueError("broken json"))
        self.assertEqual(status, 400)
        self.assertEqual(payload["code"], "bad_request")


def free_port():
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()
    return port


class SessionContextBridgeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-session-context-bridge-")
        self.root = Path(self.tmp.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.home = self.root / "home"
        self.home.mkdir()
        self.bin = self.root / "bin"
        self.bin.mkdir()
        self.session_id = "ags-0123456789ab"
        self.session_dir = self.state / "agent-sessions" / self.session_id
        self.session_dir.mkdir(parents=True, mode=0o700)
        self.session = make_session(id=self.session_id, title="桥接上下文会话", lastSeq=5)
        self.events = [
            ev(1, "user_message", text="桥接首个请求：检查登录"),
            ev(2, "assistant_text", text="正在检查登录流程"),
            ev(3, "tool_use", toolUseId="t1", name="Read",
               input={"file_path": "README.md"}),
            ev(4, "tool_result", toolUseId="t1", content="文件内容 OK"),
            ev(5, "turn_complete", subtype="success", isError=False,
               resultText="完成", durationMs=12, costUsd=0.002,
               usage={"input_tokens": 80, "cache_read_input_tokens": 20,
                      "output_tokens": 5}),
        ]
        (self.session_dir / "session.json").write_text(
            json.dumps(self.session, ensure_ascii=False), encoding="utf-8")
        (self.session_dir / "events.jsonl").write_text(
            "".join(json.dumps(row, ensure_ascii=False) + "\n"
                    for row in self.events),
            encoding="utf-8")
        self.session_token = secrets.token_hex(32)
        token_path = self.state / "browser-session.token"
        token_path.write_text(self.session_token + "\n", encoding="utf-8")
        token_path.chmod(0o600)
        self.providers = self.state / "providers.json"
        self.providers.write_text("{}", encoding="utf-8")
        self.providers.chmod(0o600)
        self.port = free_port()
        self.proc = None
        self.log = self.root / "bridge.log"
        self.start_bridge()

    def env(self):
        return {
            "HOME": str(self.home),
            "PYTHONDONTWRITEBYTECODE": "1",
            "BRIDGE_STATE_DIR": str(self.state),
            "BRIDGE_STATE": str(self.state / "bridge-state.json"),
            "BRIDGE_PROVIDERS": str(self.providers),
            "AGENT_OFFICE_BRIDGE_URL": "http://127.0.0.1:%d" % self.port,
            "AO_PR_WATCH_AUTOPOLL": "0",
            "PATH": str(self.bin) + ":" + os.path.dirname(sys.executable) +
                    ":/usr/bin:/bin",
        }

    def start_bridge(self):
        with self.log.open("ab") as handle:
            self.proc = subprocess.Popen(
                [sys.executable, "-B", "-I", str(BRIDGE), "--port", str(self.port)],
                cwd=str(self.root), env=self.env(),
                stdout=handle, stderr=subprocess.STDOUT)
        deadline = time.time() + 30
        while time.time() < deadline:
            try:
                status, _ = self.request("/health", session=False, origin=None)
                if status == 200:
                    return
            except Exception:
                pass
            time.sleep(0.05)
        self.fail("bridge did not start rc=%r: %s" % (
            self.proc.poll() if self.proc else None,
            self.log.read_text(encoding="utf-8", errors="replace")[-1800:]))

    def stop_bridge(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=6)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=4)
        self.proc = None

    def tearDown(self):
        self.stop_bridge()
        time.sleep(0.2)
        self.tmp.cleanup()

    def request(self, path, method="GET", body=None, session=True,
                origin=DEFAULT_ORIGIN):
        data = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {"Content-Type": "application/json"}
        if session:
            headers["X-Agent-Office-Session"] = self.session_token
        if origin:
            headers["Origin"] = origin
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        try:
            conn.request(method, path, body=data, headers=headers)
            resp = conn.getresponse()
            raw = resp.read().decode("utf-8", "replace")
            payload = json.loads(raw) if raw else None
            return resp.status, payload
        finally:
            conn.close()

    def test_bridge_http_context_and_handoff(self):
        session_bytes = (self.session_dir / "session.json").read_bytes()
        events_bytes = (self.session_dir / "events.jsonl").read_bytes()

        status, payload = self.request(
            "/agent-sessions/%s/context" % self.session_id, session=False)
        self.assertEqual(status, 401)
        self.assertEqual(payload["code"], "unauthorized")

        status, payload = self.request(
            "/agent-sessions/%s/context" % self.session_id)
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["ok"])
        context = payload["context"]
        self.assertEqual(context["estimatedTokens"], 100)
        self.assertEqual(context["source"], "provider")
        self.assertEqual(context["budgetTokens"], 16000)
        self.assertEqual(context["usageRatio"], round(100 / 16000.0, 4))
        self.assertEqual(context["eventCount"], 5)
        self.assertEqual(context["scannedEvents"], 5)
        self.assertEqual(context["lastTurn"]["usage"]["input_tokens"], 80)
        self.assertEqual(context["lastTurn"]["costUsd"], 0.002)
        self.assertEqual(context["lastTurn"]["durationMs"], 12)

        status, payload = self.request(
            "/agent-sessions/%s/handoff" % self.session_id, method="POST",
            body={"budgetTokens": 16000})
        self.assertEqual(status, 200, payload)
        handoff_payload = payload["handoff"]
        for heading in ("## 原请求", "## 最近轮次", "## 关键工具结果"):
            self.assertIn(heading, handoff_payload["text"])
        self.assertIn("桥接首个请求：检查登录", handoff_payload["text"])
        self.assertIn("文件内容 OK", handoff_payload["text"])
        self.assertEqual(handoff_payload["included"], {
            "userMessages": 1, "assistantMessages": 1, "toolResults": 1})
        self.assertEqual(handoff_payload["omitted"], {
            "userMessages": 0, "assistantMessages": 0, "toolResults": 0})
        self.assertEqual(handoff_payload["sourceSeq"], {"from": 1, "to": 4})
        self.assertLessEqual(handoff_payload["estimatedTokens"], 16000)

        status, payload = self.request(
            "/agent-sessions/%s/handoff" % self.session_id, method="POST",
            body={"budgetTokens": 512})
        self.assertEqual(status, 400, payload)
        self.assertEqual(payload["code"], "bad_handoff_budget")

        # Context budget settings are forwarded through the bridge and feed
        # both context estimation and default handoff budgets.
        status, payload = self.request("/agent-sessions/context/settings")
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["settings"]["budgetTokens"], 16000)
        self.assertEqual(payload["settings"]["warnRatio"], 0.7)
        self.assertEqual(payload["settings"]["criticalRatio"], 0.9)
        self.assertEqual(payload["settings"]["handoffBudgetTokens"], 16000)

        status, payload = self.request(
            "/agent-sessions/context/settings", method="POST",
            body={"budgetTokens": 1024, "handoffBudgetTokens": 2048})
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["settings"]["budgetTokens"], 1024)
        self.assertEqual(payload["settings"]["handoffBudgetTokens"], 2048)

        status, payload = self.request(
            "/agent-sessions/%s/context" % self.session_id)
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["context"]["budgetTokens"], 1024)
        self.assertEqual(payload["context"]["level"], "ok")

        status, payload = self.request(
            "/agent-sessions/%s/handoff" % self.session_id, method="POST",
            body={})
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["handoff"]["budgetTokens"], 2048)

        status, payload = self.request(
            "/agent-sessions/context/settings", method="POST",
            body={"budgetTokens": 0})
        self.assertEqual(status, 400, payload)
        self.assertEqual(payload["code"], "invalid_settings")

        for method, suffix, body in (
            ("GET", "context", None),
            ("POST", "handoff", {"budgetTokens": 16000}),
        ):
            status, payload = self.request(
                "/agent-sessions/ags-deadbeef0000/%s" % suffix,
                method=method, body=body)
            self.assertEqual(status, 404, payload)
            self.assertEqual(payload["code"], "session_not_found")

        # Read endpoints never rewrite the session record or event log.
        self.assertEqual(
            (self.session_dir / "session.json").read_bytes(), session_bytes)
        self.assertEqual(
            (self.session_dir / "events.jsonl").read_bytes(), events_bytes)


if __name__ == "__main__":
    unittest.main()
