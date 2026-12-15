#!/usr/bin/env python3
"""Unit tests for the worker CLI log -> display event parser."""
import unittest

import log_events


CODEX_LOG = """Reading additional input from stdin...
WARNING: This thread is configured to ask a human for approval.
- To review requests yourself, run this turn from the TUI.
OpenAI Codex v0.177.4
--------
workdir: /tmp/work
model: deepseek-flash
provider: custom
approval: on-request
sandbox: workspace-write
--------
user
你是 Agent Office 的 worker。
很长的任务规格不应该出现在事件流里。
hook: SessionStart
hook: SessionStart Completed
codex
我先检查仓库状态。
exec
/bin/zsh -c 'git status --short' in /tmp/work
 succeeded in 12ms:
 M app.py
codex
现在修改文件并运行测试。
apply_patch
*** Begin Patch
*** Update File: app.py
*** End Patch
codex
exec
/bin/zsh -c 'python3 -m unittest'
 succeeded in 1.2s:
....
Ran 4 tests
OK
codex
已完成并验证。
"""


class LogEventsTest(unittest.TestCase):
    def test_codex_log_becomes_text_and_tool_events(self):
        events = log_events.parse_agent_log_events(CODEX_LOG)
        kinds = [e["kind"] for e in events]
        self.assertEqual(kinds[0], "meta")
        tools = [e for e in events if e["kind"] == "tool"]
        self.assertGreaterEqual(len(tools), 3)
        self.assertEqual(tools[0]["name"], "Bash")
        self.assertIn("git status", tools[0]["command"])
        self.assertIn("M app.py", tools[0]["output"])
        self.assertEqual(tools[0].get("duration"), "12ms")
        self.assertEqual(tools[1]["name"], "Edit")
        self.assertIn("Update File", tools[1]["output"])
        self.assertIn("Ran 4 tests", tools[2]["output"])
        texts = "\n".join(e["text"] for e in events if e["kind"] == "text")
        self.assertIn("我先检查仓库状态", texts)
        self.assertIn("已完成并验证", texts)
        self.assertNotIn("很长的任务规格", texts)
        self.assertNotIn("git status --short' in /tmp/work", texts)

    def test_plain_or_unknown_log_falls_back_to_text(self):
        events = log_events.parse_agent_log_events("hello world\nsecond line\n")
        self.assertEqual(events, [{"kind": "text", "text": "hello world\nsecond line"}])
        self.assertEqual(log_events.parse_agent_log_events(""), [])
        claude = "[claude-code:unrecognized_model] {\"model\":\"x\"}\n已完成任务。\n"
        events = log_events.parse_agent_log_events(claude)
        self.assertEqual([e["kind"] for e in events], ["text"])
        self.assertIn("已完成任务", events[0]["text"])
        self.assertNotIn("unrecognized_model", events[0]["text"])


if __name__ == "__main__":
    unittest.main()
