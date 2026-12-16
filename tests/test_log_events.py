#!/usr/bin/env python3
"""Unit tests for the worker CLI log -> display event parser."""
import json
import tempfile
import unittest
from pathlib import Path

import log_events


def _jsonl(events):
    return "\n".join(
        json.dumps(event, ensure_ascii=False) for event in events
    )


def _codex_stream(events):
    items = [
        {"type": "thread.started", "thread_id": "codex-thread-1234"},
        {"type": "turn.started"},
    ]
    items.extend(events)
    items.append({"type": "turn.completed", "usage": {"input_tokens": 1}})
    return _jsonl(items)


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


    def test_claude_stream_json_becomes_tool_and_text_events(self):
        lines = [
            '{"type":"system","subtype":"init","model":"deepseek-flash","cwd":"/tmp/w"}',
            '[claude-code:unrecognized_model] {"model":"x"}',
            '{"type":"system","subtype":"thinking_tokens","estimated_tokens":3}',
            '{"type":"assistant","message":{"id":"m1","content":['
            '{"type":"thinking","thinking":"hidden"},'
            '{"type":"tool_use","id":"call-1","name":"Bash","input":{"command":"ls -la"}}]}}',
            '{"type":"user","message":{"content":['
            '{"type":"tool_result","tool_use_id":"call-1","content":"total 0","is_error":false}]}}',
            '{"type":"assistant","message":{"id":"m2","content":[{"type":"text","text":"正在检查。"}]}}',
            '{"type":"result","subtype":"success","result":"完成：ls -la 正常"}',
        ]
        parsed = log_events.parse_claude_stream("\n".join(lines))
        self.assertTrue(parsed["is_stream"])
        self.assertEqual(parsed["text"], "完成：ls -la 正常")
        kinds = [e["kind"] for e in parsed["events"]]
        self.assertEqual(kinds[0], "meta")
        self.assertIn("meta", kinds)
        tool = next(e for e in parsed["events"] if e["kind"] == "tool")
        self.assertEqual(tool["name"], "Bash")
        self.assertEqual(tool["command"], "ls -la")
        self.assertEqual(tool["output"], "total 0")
        self.assertEqual(tool["status"], "completed")
        texts = [e["text"] for e in parsed["events"] if e["kind"] == "text"]
        self.assertIn("正在检查。", texts)
        self.assertNotIn("hidden", " ".join(texts))
        # Generic worker parser also understands stream-json logs.
        generic = log_events.parse_agent_log_events("\n".join(lines))
        self.assertTrue(any(e["kind"] == "tool" and e["name"] == "Bash" for e in generic))
        # Plain coordinator log headers are stripped in coordinator text.
        plain = log_events.parse_coordinator_output(
            "== 2026-12-15T00:00:00Z · run_started · 1.0s ==\n[claude-code:x] y\n已完成。")
        self.assertFalse(plain["events"] == [])
        self.assertEqual(plain["text"], "已完成。")
        # Stream-json without a text/result line stays stream-shaped with
        # empty text so callers never wrap raw JSON as display text.
        partial = log_events.parse_coordinator_output("\n".join(lines[:5]))
        self.assertTrue(partial.get("is_stream"))
        self.assertEqual(partial["text"], "")


class CodexJsonlEventsTest(unittest.TestCase):
    def test_complete_codex_stream_becomes_tools_and_clean_final_text(self):
        final_text = "已完成：\n- 测试通过\nGOAL_MET"
        stream = _codex_stream([
            {
                "type": "item.started",
                "item": {
                    "id": "item-cmd-1",
                    "type": "command_execution",
                    "command": "python3 -m unittest",
                    "aggregated_output": "",
                    "exit_code": None,
                    "status": "in_progress",
                },
            },
            {
                "type": "item.completed",
                "item": {
                    "id": "item-cmd-1",
                    "type": "command_execution",
                    "command": "python3 -m unittest",
                    "aggregated_output": "OK\nRan 3 tests",
                    "exit_code": 0,
                    "status": "completed",
                },
            },
            {
                "type": "item.completed",
                "item": {
                    "id": "item-reasoning",
                    "type": "reasoning",
                    "text": "内部推理不应展示",
                },
            },
            {
                "type": "item.completed",
                "item": {
                    "id": "item-msg-1",
                    "type": "agent_message",
                    "text": "先检查测试。",
                    "phase": "commentary",
                },
            },
            {
                "type": "item.completed",
                "item": {
                    "id": "item-msg-2",
                    "type": "agent_message",
                    "text": final_text,
                    "phase": "final_answer",
                },
            },
        ])

        parsed = log_events.parse_codex_stream(stream)
        self.assertTrue(parsed["is_stream"])
        self.assertEqual(parsed["text"], final_text)
        self.assertNotIn("codex-thread-1234", parsed["text"])
        self.assertNotIn('"type":"thread.started"', parsed["text"])
        self.assertNotIn("内部推理不应展示", parsed["text"])

        tools = [e for e in parsed["events"] if e["kind"] == "tool"]
        self.assertEqual(len(tools), 1)
        self.assertEqual(tools[0]["id"], "item-cmd-1")
        self.assertEqual(tools[0]["name"], "Bash")
        self.assertEqual(tools[0]["command"], "python3 -m unittest")
        self.assertEqual(tools[0]["output"], "OK\nRan 3 tests")
        self.assertEqual(tools[0]["status"], "completed")
        texts = "\n".join(
            e["text"] for e in parsed["events"] if e["kind"] == "text"
        )
        self.assertIn("先检查测试。", texts)
        self.assertIn(final_text, texts)
        self.assertNotIn("内部推理不应展示", texts)

        coordinator = log_events.parse_coordinator_output(stream)
        self.assertTrue(coordinator["is_stream"])
        self.assertEqual(coordinator["text"], final_text)
        self.assertEqual(coordinator["events"], parsed["events"])

        worker = log_events.parse_agent_log_events(stream)
        self.assertTrue(any(e["kind"] == "tool" for e in worker))
        self.assertFalse(any(
            e.get("kind") == "text" and
            str(e.get("text") or "").lstrip().startswith("{")
            for e in worker
        ))

    def test_codex_final_message_selection_prefers_last_final_answer(self):
        cases = [
            (
                [
                    ("commentary", "草稿"),
                    ("final_answer", "第一版最终回复"),
                    ("commentary", "最终回复之后的过程说明"),
                    ("final_answer", "最终回复\n第二行"),
                ],
                "最终回复\n第二行",
            ),
            (
                [
                    ("commentary", "过程一"),
                    (None, "最后一条没有 final_answer"),
                ],
                "最后一条没有 final_answer",
            ),
            (
                [("commentary", "仅过程消息")],
                "仅过程消息",
            ),
        ]
        for messages, expected in cases:
            with self.subTest(expected=expected):
                events = []
                for index, (phase, text) in enumerate(messages):
                    item = {
                        "id": "msg-%d" % index,
                        "type": "agent_message",
                        "text": text,
                    }
                    if phase is not None:
                        item["phase"] = phase
                    events.append(
                        {"type": "item.completed", "item": item}
                    )
                parsed = log_events.parse_codex_stream(
                    _codex_stream(events)
                )
                self.assertTrue(parsed["is_stream"])
                self.assertEqual(parsed["text"], expected)

    def test_codex_tools_errors_todos_and_unknown_items_are_bounded(self):
        long_output = "行" * 9000
        stream = _codex_stream([
            {
                "type": "item.completed",
                "item": {
                    "id": "cmd-failed",
                    "type": "command_execution",
                    "command": "false",
                    "aggregated_output": long_output,
                    "exit_code": 1,
                    "status": "failed",
                },
            },
            {
                "type": "item.completed",
                "item": {
                    "id": "cmd-declined",
                    "type": "command_execution",
                    "command": "rm -rf build",
                    "aggregated_output": "",
                    "exit_code": None,
                    "status": "declined",
                },
            },
            {
                "type": "item.completed",
                "item": {
                    "id": "cmd-exit-code",
                    "type": "command_execution",
                    "command": "exit 2",
                    "aggregated_output": "failed",
                    "exit_code": 2,
                    "status": "completed",
                },
            },
            {
                "type": "item.completed",
                "item": {
                    "id": "edit-1",
                    "type": "file_change",
                    "changes": [
                        {"path": "src/app.py", "kind": "update"},
                        {"path": "docs/guide.md", "kind": "add"},
                    ],
                    "status": "completed",
                },
            },
            {
                "type": "item.completed",
                "item": {
                    "id": "mcp-1",
                    "type": "mcp_tool_call",
                    "server": "repo",
                    "tool": "search",
                    "arguments": {"query": "Goal"},
                    "result": {"hits": 2},
                    "status": "completed",
                },
            },
            {
                "type": "item.completed",
                "item": {
                    "id": "web-1",
                    "type": "web_search",
                    "query": "python jsonl",
                    "results": [{"title": "docs"}],
                },
            },
            {
                "type": "item.completed",
                "item": {
                    "id": "todo-1",
                    "type": "todo_list",
                    "items": [
                        {"text": "检查解析器", "completed": True},
                        {"text": "运行测试", "completed": False},
                    ],
                },
            },
            {
                "type": "item.completed",
                "item": {
                    "id": "err-1",
                    "type": "error",
                    "message": "权限不足\n请重试",
                },
            },
            {
                "type": "item.completed",
                "item": {
                    "id": "future-1",
                    "type": "future_item",
                    "text": "不应泄露的未知内容",
                },
            },
        ])

        parsed = log_events.parse_codex_stream(stream)
        self.assertTrue(parsed["is_stream"])
        self.assertEqual(parsed["text"], "")
        self.assertFalse(any(e["kind"] == "text" for e in parsed["events"]))

        tools = [e for e in parsed["events"] if e["kind"] == "tool"]
        by_id = {e["id"]: e for e in tools}
        self.assertEqual(by_id["cmd-failed"]["name"], "Bash")
        self.assertEqual(len(by_id["cmd-failed"]["output"]), 8000)
        self.assertEqual(by_id["cmd-failed"]["status"], "failed")
        self.assertEqual(by_id["cmd-declined"]["status"], "failed")
        self.assertEqual(by_id["cmd-exit-code"]["status"], "failed")
        self.assertEqual(by_id["edit-1"]["name"], "Edit")
        self.assertIn("src/app.py", by_id["edit-1"]["command"])
        self.assertIn("docs/guide.md", by_id["edit-1"]["command"])
        self.assertEqual(by_id["mcp-1"]["name"], "repo/search")
        self.assertIn('"query": "Goal"', by_id["mcp-1"]["command"])
        self.assertEqual(by_id["web-1"]["name"], "WebSearch")
        self.assertIn("python jsonl", by_id["web-1"]["command"])

        meta_lines = [
            line for e in parsed["events"] if e["kind"] == "meta"
            for line in e.get("lines", [])
        ]
        self.assertTrue(any("权限不足" in line for line in meta_lines))
        self.assertTrue(any("检查解析器" in line for line in meta_lines))
        self.assertNotIn(
            "不应泄露的未知内容",
            json.dumps(parsed["events"], ensure_ascii=False),
        )
        self.assertEqual(
            log_events.parse_agent_log_events(stream),
            parsed["events"],
        )

    def test_codex_malformed_ansi_oversized_and_many_events_are_safe(self):
        long_final = "首行\n" + ("长" * 250_000)
        huge_line = "{" + ("x" * 2_100_000) + "}"
        deep_line = (
            '{"type":"item.completed","item":' +
            ("[" * 1400) + ("]" * 1400) + "}"
        )
        lines = [
            "stderr: harmless warning",
            "\x1b[31m" + json.dumps({
                "type": "thread.started",
                "thread_id": "thread-ansi",
            }) + "\x1b[0m",
            '{"type":"turn.started"',
            deep_line,
            json.dumps({"type": "item.completed", "item": "not-a-dict"}),
            json.dumps({"type": "item.completed"}),
            json.dumps({
                "type": "item.completed",
                "item": {
                    "id": "cmd-1",
                    "type": "command_execution",
                    "command": "printf ok",
                    "aggregated_output": "OUT",
                    "exit_code": 0,
                    "status": "completed",
                },
            }),
            json.dumps({
                "type": "item.completed",
                "item": {"type": "file_change"},
            }),
            json.dumps({
                "type": "item.completed",
                "item": {
                    "id": "unknown",
                    "type": "future_item",
                    "text": "ignored",
                },
            }),
            huge_line,
            json.dumps({
                "type": "item.completed",
                "item": {
                    "id": "msg-long",
                    "type": "agent_message",
                    "text": long_final,
                    "phase": "final_answer",
                },
            }),
            json.dumps({"type": "turn.completed"}),
        ]
        raw = "\n".join(lines)
        parsed = log_events.parse_codex_stream(raw)
        self.assertTrue(parsed["is_stream"])
        self.assertEqual(len(parsed["text"]), 200_000)
        self.assertTrue(parsed["text"].startswith("首行\n"))
        self.assertEqual(
            log_events.parse_coordinator_output(raw)["text"],
            parsed["text"],
        )
        for event in parsed["events"]:
            if event["kind"] == "text":
                self.assertLessEqual(len(event["text"]), 8000)
            if event["kind"] == "tool":
                self.assertLessEqual(len(event.get("command") or ""), 800)
                self.assertLessEqual(len(event.get("output") or ""), 8000)
        tools = [e for e in parsed["events"] if e["kind"] == "tool"]
        self.assertEqual(tools[0]["command"], "printf ok")
        self.assertEqual(tools[0]["output"], "OUT")
        self.assertTrue(any(e["name"] == "Edit" for e in tools))

        many_items = []
        for index in range(150):
            many_items.append({
                "type": "item.completed",
                "item": {
                    "id": "cmd-%d" % index,
                    "type": "command_execution",
                    "command": "echo %d" % index,
                    "aggregated_output": "ok",
                    "exit_code": 0,
                    "status": "completed",
                },
            })
            many_items.append({
                "type": "item.completed",
                "item": {
                    "id": "msg-%d" % index,
                    "type": "agent_message",
                    "text": "过程 %d" % index,
                    "phase": "commentary",
                },
            })
        many_items.append({
            "type": "item.completed",
            "item": {
                "id": "final",
                "type": "agent_message",
                "text": "最终回复",
                "phase": "final_answer",
            },
        })
        capped = log_events.parse_codex_stream(
            _codex_stream(many_items)
        )
        self.assertTrue(capped["is_stream"])
        self.assertEqual(len(capped["events"]), 120)
        self.assertEqual(capped["text"], "最终回复")

    def test_codex_detection_rejects_non_codex_inputs(self):
        for raw in (
                None,
                "",
                "普通输出\n不是 JSONL",
                '{"foo":"bar"}\n{"type":"message","text":"hello"}',
                '["thread.started"]',
                '{"type":"thread.started"',
        ):
            with self.subTest(raw=raw):
                self.assertFalse(
                    log_events.parse_codex_stream(raw)["is_stream"]
                )

        claude = "\n".join([
            '{"type":"system","subtype":"init","model":"x"}',
            '{"type":"assistant","message":{"content":['
            '{"type":"text","text":"Claude 回复"}]}}',
            '{"type":"result","result":"Claude 完成"}',
        ])
        self.assertFalse(
            log_events.parse_codex_stream(claude)["is_stream"]
        )
        parsed_claude = log_events.parse_coordinator_output(claude)
        self.assertTrue(parsed_claude["is_stream"])
        self.assertEqual(parsed_claude["text"], "Claude 完成")

        minimal = _jsonl([
            {"type": "thread.started", "thread_id": "thread-empty"},
            {"type": "turn.started"},
            {"type": "turn.completed"},
        ])
        parsed = log_events.parse_codex_stream(minimal)
        self.assertTrue(parsed["is_stream"])
        self.assertEqual(parsed["events"], [])
        self.assertEqual(parsed["text"], "")
        self.assertEqual(
            log_events.parse_coordinator_output(minimal),
            {"events": [], "text": "", "is_stream": True},
        )
        self.assertEqual(log_events.parse_agent_log_events(minimal), [])

        plain = log_events.parse_coordinator_output(
            "== header ==\n普通文本仍然保留。"
        )
        self.assertFalse(plain["is_stream"])
        self.assertEqual(plain["text"], "普通文本仍然保留。")

    def test_codex_special_characters_remain_literal_data(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            marker = Path(tmpdir) / "must-not-exist"
            payload = "\n".join([
                "== 不是日志头 ==",
                "# Markdown 标题",
                "{{range .Items}}{{.Name}}{{end}}",
                "**粗体** <script>alert('x')</script>",
                "$(touch %s)" % marker,
                "```go",
                'fmt.Println("hello")',
                "```",
                "GOAL_MET",
            ])
            stream = _codex_stream([
                {
                    "type": "item.completed",
                    "item": {
                        "id": "cmd-special",
                        "type": "command_execution",
                        "command": "$(touch %s)" % marker,
                        "aggregated_output": "{{ .Values }}",
                        "status": "completed",
                        "exit_code": 0,
                    },
                },
                {
                    "type": "item.completed",
                    "item": {
                        "id": "msg-special",
                        "type": "agent_message",
                        "text": payload,
                        "phase": "final_answer",
                    },
                },
            ])
            parsed = log_events.parse_codex_stream(stream)
            self.assertEqual(parsed["text"], payload)
            self.assertEqual(
                log_events.parse_coordinator_output(stream)["text"],
                payload,
            )
            tool = next(
                e for e in parsed["events"] if e["kind"] == "tool"
            )
            self.assertEqual(tool["output"], "{{ .Values }}")
            self.assertFalse(marker.exists())


if __name__ == "__main__":
    unittest.main()
