#!/usr/bin/env python3
"""Parse raw CLI agent logs (and Claude stream-json) into bounded display events."""
import json
import re

_ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")
_CODEX_MAX_INPUT_CHARS = 4_000_000
_CODEX_MAX_LINE_CHARS = 2_000_000
_CODEX_MAX_LINES = 50_000
_CODEX_MAX_EVENTS = 120
_CODEX_MAX_FINAL_TEXT = 200_000
_CODEX_MAX_EVENT_TEXT = 8_000
_CODEX_MAX_TOOL_COMMAND = 800
_CODEX_MAX_TOOL_OUTPUT = 8_000
_CODEX_STREAM_EVENT_TYPES = frozenset({
    "thread.started",
    "turn.started",
    "turn.completed",
    "turn.failed",
    "turn.aborted",
    "item.started",
    "item.updated",
    "item.completed",
})
_CODEX_DIRECT_ITEM_TYPES = frozenset({
    "agent_message",
    "command_execution",
    "file_change",
    "mcp_tool_call",
    "web_search",
    "todo_list",
    "local_shell_call",
    "function_call",
    "custom_tool_call",
    "dynamic_tool_call",
    "image_view",
})
_CODEX_TOOL_ITEM_TYPES = frozenset({
    "command_execution",
    "file_change",
    "mcp_tool_call",
    "web_search",
    "local_shell_call",
    "function_call",
    "custom_tool_call",
    "dynamic_tool_call",
    "image_view",
})


def _tool_result_text(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for block in content:
            if isinstance(block, dict):
                if block.get("type") == "text":
                    parts.append(str(block.get("text") or ""))
                elif "text" in block:
                    parts.append(str(block.get("text") or ""))
            elif isinstance(block, str):
                parts.append(block)
        return "\n".join(p for p in parts if p)
    if content is None:
        return ""
    return str(content)


def _bounded_text(value, limit, depth=0):
    """将任意 JSON 值安全转成有界展示文本，保留字符串中的换行。"""
    if value is None or limit <= 0 or depth > 6:
        return ""
    if isinstance(value, str):
        return value[:limit]
    if isinstance(value, (int, float, bool)):
        return str(value)[:limit]
    if isinstance(value, list):
        parts = []
        used = 0
        for entry in value[:200]:
            if isinstance(entry, dict):
                candidate = entry.get("text")
                if candidate is None:
                    candidate = entry.get("content")
                if candidate is None:
                    candidate = entry.get("value")
            else:
                candidate = entry
            if candidate is None:
                continue
            part = _bounded_text(
                candidate, max(0, limit - used), depth + 1
            )
            if not part:
                continue
            parts.append(part)
            used += len(part) + 1
            if used >= limit:
                break
        return "\n".join(parts)[:limit]
    if isinstance(value, dict):
        try:
            dumped = json.dumps(value, ensure_ascii=False, default=str)
        except Exception:
            return ""
        return dumped[:limit]
    try:
        return str(value)[:limit]
    except Exception:
        return ""


def _codex_error_text(source, depth=0):
    if not isinstance(source, dict) or depth > 4:
        return ""
    for key in ("message", "error", "detail"):
        value = source.get(key)
        if isinstance(value, str) and value:
            return value[:_CODEX_MAX_EVENT_TEXT]
        if isinstance(value, dict):
            nested = _codex_error_text(value, depth + 1)
            if nested:
                return nested
        if isinstance(value, list):
            nested = _bounded_text(
                value, _CODEX_MAX_EVENT_TEXT, depth + 1
            )
            if nested:
                return nested
    return ""


def _codex_agent_text(item):
    raw = item.get("text")
    if isinstance(raw, str) and raw:
        return raw[:_CODEX_MAX_FINAL_TEXT]
    if raw is not None and not isinstance(raw, str):
        converted = _bounded_text(raw, _CODEX_MAX_FINAL_TEXT)
        if converted:
            return converted
    return _bounded_text(item.get("content"), _CODEX_MAX_FINAL_TEXT)


def _codex_status(item, event_type):
    raw_status = item.get("status")
    normalized = ""
    if isinstance(raw_status, str):
        normalized = raw_status.strip().lower()
        if normalized in ("in_progress", "pending", "running"):
            return "running"
    exit_code = item.get("exit_code")
    if (isinstance(exit_code, int) and not isinstance(exit_code, bool) and
            exit_code != 0):
        return "failed"
    if normalized in (
            "failed", "error", "declined", "cancelled",
            "canceled", "aborted"):
        return "failed"
    if normalized in ("completed", "complete", "done", "succeeded"):
        return "completed"
    return "completed" if event_type == "item.completed" else "running"


def _codex_file_change_command(item):
    entries = []
    changes = item.get("changes")
    if isinstance(changes, list):
        for change in changes[:50]:
            if not isinstance(change, dict):
                continue
            path = change.get("path")
            if path is None:
                path = change.get("file_path")
            if path is None:
                path = change.get("file")
            if path is None:
                continue
            path_text = _bounded_text(path, 500)
            kind_text = _bounded_text(change.get("kind"), 40)
            if not path_text:
                continue
            entries.append(
                "%s (%s)" % (path_text, kind_text)
                if kind_text else path_text
            )
    elif isinstance(changes, dict):
        for index, (path, kind) in enumerate(changes.items()):
            if index >= 50:
                break
            path_text = _bounded_text(path, 500)
            kind_text = _bounded_text(kind, 40)
            if not path_text:
                continue
            entries.append(
                "%s (%s)" % (path_text, kind_text)
                if kind_text else path_text
            )
    if not entries:
        path = item.get("path")
        if path is None:
            path = item.get("file_path")
        if path is not None:
            path_text = _bounded_text(path, 500)
            if path_text:
                entries.append(path_text)
    return "\n".join(entries)[:_CODEX_MAX_TOOL_COMMAND]


def _codex_todo_lines(item):
    entries = item.get("items")
    if not isinstance(entries, list):
        entries = item.get("todos")
    if not isinstance(entries, list):
        return []
    lines = []
    for entry in entries[:8]:
        if isinstance(entry, dict):
            label = _bounded_text(
                entry.get("text") or entry.get("content") or
                entry.get("title") or entry.get("step"),
                500,
            )
            completed = entry.get("completed")
            if completed is None:
                completed = entry.get("done")
            if isinstance(completed, bool):
                label = ("[x] " if completed else "[ ] ") + label
        else:
            label = _bounded_text(entry, 500)
        if label.strip():
            lines.append(label)
    return lines


def _codex_tool_name(item, item_type):
    if item_type in ("command_execution", "local_shell_call"):
        return "Bash"
    if item_type == "file_change":
        return "Edit"
    if item_type == "mcp_tool_call":
        server = _bounded_text(item.get("server"), 80).strip()
        tool = _bounded_text(
            item.get("tool") or item.get("name") or "tool", 120
        ).strip()
        return (server + "/" + tool) if server else (tool or "MCP")
    if item_type == "web_search":
        return "WebSearch"
    if item_type == "image_view":
        return "ViewImage"
    name = _bounded_text(item.get("name"), 80).strip()
    return name or item_type or "Tool"


def _codex_tool_event(item, item_type, event_type, fallback_id):
    name = _codex_tool_name(item, item_type)
    command = ""
    output = ""
    if item_type == "command_execution":
        command = _bounded_text(
            item.get("command"), _CODEX_MAX_TOOL_COMMAND
        )
        output = _bounded_text(
            item.get("aggregated_output"), _CODEX_MAX_TOOL_OUTPUT
        )
        if not output:
            output = _bounded_text(
                item.get("output"), _CODEX_MAX_TOOL_OUTPUT
            )
    elif item_type == "file_change":
        command = _codex_file_change_command(item)
        output = _bounded_text(
            item.get("output") or item.get("error"),
            _CODEX_MAX_TOOL_OUTPUT,
        )
    elif item_type == "mcp_tool_call":
        arguments = item.get("arguments")
        if arguments is None:
            arguments = item.get("input")
        command = _bounded_text(arguments, _CODEX_MAX_TOOL_COMMAND)
        result = item.get("result")
        if result is None:
            result = item.get("output")
        if result is None:
            result = item.get("error")
        output = _bounded_text(result, _CODEX_MAX_TOOL_OUTPUT)
    elif item_type == "web_search":
        query = item.get("query")
        if query is None:
            query = item.get("queries")
        if query is None:
            query = item.get("action")
        command = _bounded_text(query, _CODEX_MAX_TOOL_COMMAND)
        result = item.get("results")
        if result is None:
            result = item.get("result")
        if result is None:
            result = item.get("output")
        output = _bounded_text(result, _CODEX_MAX_TOOL_OUTPUT)
    else:
        for key in (
                "command", "arguments", "input", "action", "query"):
            if item.get(key) is not None:
                command = _bounded_text(
                    item.get(key), _CODEX_MAX_TOOL_COMMAND
                )
                break
        for key in (
                "aggregated_output", "output", "result", "error"):
            if item.get(key) is not None:
                output = _bounded_text(
                    item.get(key), _CODEX_MAX_TOOL_OUTPUT
                )
                break
    if not output:
        output = _codex_error_text(item)[:_CODEX_MAX_TOOL_OUTPUT]
    raw_id = item.get("id")
    tool_id = _bounded_text(raw_id, 200).strip() if raw_id else ""
    if not tool_id:
        tool_id = "codex-tool-%d" % fallback_id
    return {
        "kind": "tool",
        "id": tool_id,
        "name": name,
        "command": command,
        "output": output,
        "status": _codex_status(item, event_type),
    }


def parse_codex_stream(text):
    """解析 Codex CLI `exec --json` 输出的 JSONL 事件流。

    返回与 Claude 解析对齐的 {"events", "text", "is_stream"}。仅顶层出现
    Codex 事件类型时才视为事件流；非 JSON 行、畸形行和未知 item 会被安全
    忽略。最终文本只取 agent_message，不拼接日志、线程 ID 或内部推理。
    """
    try:
        if isinstance(text, bytes):
            raw = text.decode("utf-8", "replace")
        else:
            raw = str(text or "")
    except Exception:
        return {"events": [], "text": "", "is_stream": False}
    if len(raw) > _CODEX_MAX_INPUT_CHARS:
        raw = raw[:_CODEX_MAX_INPUT_CHARS]
    raw = _ANSI_RE.sub("", raw)
    raw = raw.replace("\r\n", "\n").replace("\r", "\n")

    events = []
    tool_by_id = {}
    saw_codex = False
    last_agent_text = None
    last_final_answer = None
    tool_sequence = 0

    def append_event(event):
        if len(events) < _CODEX_MAX_EVENTS:
            events.append(event)

    def append_error_meta(message):
        prefix = "error: "
        message = _bounded_text(
            message, _CODEX_MAX_EVENT_TEXT - len(prefix)
        ).strip()
        if message:
            append_event({"kind": "meta", "lines": [prefix + message]})

    def handle_item(item, event_type):
        nonlocal last_agent_text, last_final_answer, tool_sequence
        item_type = item.get("type")
        if not isinstance(item_type, str) or not item_type.strip():
            return
        item_type = item_type.strip()
        if item_type == "agent_message":
            message = _codex_agent_text(item)
            last_agent_text = message
            phase = item.get("phase")
            if (isinstance(phase, str) and
                    phase.strip().lower() == "final_answer"):
                last_final_answer = message
            if not message.strip():
                return
            event_text = message[:_CODEX_MAX_EVENT_TEXT]
            if not (events and events[-1].get("kind") == "text" and
                    events[-1].get("text") == event_text):
                append_event({"kind": "text", "text": event_text})
            return
        if item_type == "reasoning":
            # 内部推理不进入展示文本，也不作为最终回复兜底。
            return
        if item_type == "error":
            append_error_meta(_codex_error_text(item))
            return
        if item_type == "todo_list":
            lines = _codex_todo_lines(item)
            if lines:
                append_event({"kind": "meta", "lines": lines})
            return
        if item_type not in _CODEX_TOOL_ITEM_TYPES:
            return
        tool_sequence += 1
        event = _codex_tool_event(
            item, item_type, event_type, tool_sequence
        )
        existing = tool_by_id.get(event["id"])
        if existing is not None:
            if event.get("name"):
                existing["name"] = event["name"]
            if event.get("command"):
                existing["command"] = event["command"]
            if event.get("output"):
                existing["output"] = event["output"]
            if (event.get("status") != "running" or
                    existing.get("status") == "running"):
                existing["status"] = event.get("status") or "completed"
            return
        if len(events) < _CODEX_MAX_EVENTS:
            events.append(event)
            tool_by_id[event["id"]] = event

    seen_lines = 0
    for line in raw.split("\n"):
        seen_lines += 1
        if seen_lines > _CODEX_MAX_LINES:
            break
        if not line or len(line) > _CODEX_MAX_LINE_CHARS:
            continue
        stripped = line.strip()
        if not stripped.startswith("{"):
            continue
        try:
            obj = json.loads(stripped)
        except (TypeError, ValueError, OverflowError, RecursionError):
            continue
        if not isinstance(obj, dict):
            continue
        kind = obj.get("type")
        if not isinstance(kind, str) or not kind.strip():
            continue
        kind = kind.strip()
        if kind in _CODEX_STREAM_EVENT_TYPES:
            saw_codex = True
        if kind in ("item.started", "item.updated", "item.completed"):
            item = obj.get("item")
            if isinstance(item, dict):
                handle_item(item, kind)
            continue
        if kind in _CODEX_DIRECT_ITEM_TYPES:
            saw_codex = True
            handle_item(obj, "item.completed")
            continue
        if kind in ("turn.failed", "error"):
            append_error_meta(_codex_error_text(obj))
            continue

    if not saw_codex:
        return {"events": [], "text": "", "is_stream": False}
    if last_final_answer is not None:
        final_text = last_final_answer
    else:
        final_text = last_agent_text or ""
    return {
        "events": events[:_CODEX_MAX_EVENTS],
        "text": final_text[:_CODEX_MAX_FINAL_TEXT],
        "is_stream": True,
    }


def parse_claude_stream(text):
    """Parse Claude Code `--output-format stream-json --verbose` output.

    Returns {"events": [...], "text": final_text, "is_stream": bool}. Non-JSON
    lines (banners/warnings) are ignored; assistant tool_use blocks become
    tool events paired with tool_result output by id.
    """
    raw = _ANSI_RE.sub("", str(text or "")).replace("\r\n", "\n").replace("\r", "\n")
    events = []
    tool_by_id = {}
    texts = []
    final_text = ""
    meta = []
    saw_json = False
    for line in raw.split("\n"):
        stripped = line.strip()
        if not stripped.startswith("{"):
            continue
        try:
            obj = json.loads(stripped)
        except (TypeError, ValueError, OverflowError, RecursionError):
            continue
        if not isinstance(obj, dict) or "type" not in obj:
            continue
        kind = obj.get("type")
        if kind == "system":
            saw_json = True
            sub = obj.get("subtype")
            if sub == "init":
                if obj.get("model"):
                    meta.append("model: " + str(obj.get("model")))
                if obj.get("cwd"):
                    meta.append("cwd: " + str(obj.get("cwd")))
            continue
        if kind == "assistant":
            saw_json = True
            msg = obj.get("message") or {}
            content = msg.get("content") or []
            if isinstance(content, str):
                content = [{"type": "text", "text": content}]
            for block in content:
                if not isinstance(block, dict):
                    continue
                btype = block.get("type")
                if btype == "tool_use":
                    tid = str(block.get("id") or ("tool-%d" % len(events)))
                    if tid in tool_by_id:
                        continue
                    inp = block.get("input") or {}
                    if isinstance(inp, dict):
                        cmd = inp.get("command") or inp.get("file_path") or ""
                        if not cmd:
                            cmd = json.dumps(inp, ensure_ascii=False)[:300]
                    else:
                        cmd = str(inp)
                    ev = {
                        "kind": "tool", "id": tid,
                        "name": str(block.get("name") or "Tool"),
                        "command": str(cmd)[:800], "output": "",
                        "status": "running",
                    }
                    tool_by_id[tid] = ev
                    events.append(ev)
                elif btype == "text":
                    chunk = str(block.get("text") or "").strip()
                    if chunk:
                        texts.append(chunk)
                        if not (events and events[-1].get("kind") == "text" and
                                events[-1].get("text") == chunk[:8000]):
                            events.append({"kind": "text", "text": chunk[:8000]})
            continue
        if kind == "user":
            msg = obj.get("message") or {}
            content = msg.get("content")
            if isinstance(content, list):
                for block in content:
                    if isinstance(block, dict) and block.get("type") == "tool_result":
                        saw_json = True
                        tid = str(block.get("tool_use_id") or "")
                        ev = tool_by_id.get(tid)
                        out = _tool_result_text(block.get("content"))[:8000]
                        if ev:
                            ev["output"] = out
                            ev["status"] = "failed" if block.get("is_error") else "completed"
            continue
        if kind == "result":
            saw_json = True
            final_text = str(obj.get("result") or "").strip()
            if obj.get("is_error") and not final_text:
                final_text = str(obj.get("subtype") or "error")
            continue
    if not saw_json:
        return {"events": [], "text": "", "is_stream": False}
    for ev in events:
        if ev.get("kind") == "tool" and ev.get("status") == "running":
            ev["status"] = "completed"
    final = final_text or "\n\n".join(texts)
    if not events and final:
        events.append({"kind": "text", "text": final[:8000]})
    if meta:
        events.insert(0, {"kind": "meta", "lines": meta[:4]})
    return {"events": events[:120], "text": final, "is_stream": True}


def parse_coordinator_output(text):
    """规范化协调者输出（Claude stream-json、Codex JSONL 或纯文本）。"""
    parsed = parse_claude_stream(text)
    if parsed.get("is_stream"):
        events = parsed.get("events") or []
        return {"events": events, "text": parsed.get("text") or "",
                "is_stream": True}
    codex = parse_codex_stream(text)
    if codex.get("is_stream"):
        return {"events": codex.get("events") or [],
                "text": codex.get("text") or "", "is_stream": True}
    raw = _ANSI_RE.sub("", str(text or "")).replace("\r\n", "\n").replace("\r", "\n")
    lines = [
        line for line in raw.split("\n")
        if not line.strip().startswith(("== ", "[claude-code:"))
    ]
    cleaned = "\n".join(lines).strip()
    if not cleaned:
        return {"events": [], "text": "", "is_stream": False}
    return {"events": [{"kind": "text", "text": cleaned[:12000]}],
            "text": cleaned, "is_stream": False}


def parse_agent_log_events(text):
    """Best-effort turn of a raw CLI agent log (Codex/Claude) into display
    events: prose text and tool blocks with command/output. Bounded and
    safe for unknown formats (falls back to one text event)."""
    raw = _ANSI_RE.sub("", str(text or "")).replace("\r\n", "\n").replace("\r", "\n")
    stream = parse_claude_stream(raw)
    if stream.get("is_stream") and stream.get("events"):
        return stream["events"]
    codex = parse_codex_stream(raw)
    if codex.get("is_stream"):
        return codex.get("events") or []
    lines = raw.split("\n")
    events = []
    meta = []
    text_buf = []
    tool = None
    saw_user = False
    skip_prompt = False
    await_cmd = False

    def flush_text():
        nonlocal text_buf
        chunk = "\n".join(text_buf).strip()
        text_buf = []
        if chunk:
            events.append({"kind": "text", "text": chunk[:8000]})

    def flush_tool():
        nonlocal tool, await_cmd
        if tool is not None:
            tool["output"] = "\n".join(tool.get("output") or []).strip()[:8000]
            events.append(tool)
        tool = None
        await_cmd = False

    skip_prefix = (
        "Reading additional input", "WARNING: This thread", "- To ",
        "OpenAI Codex", "hook:", "tokens used", "reasoning effort:",
        "reasoning summaries:", "session id:", "workdir:", "model:",
        "provider:", "approval:", "sandbox:", "--------", "[claude-code:",
    )
    for line in lines:
        stripped = line.strip()
        if stripped == "user" and not saw_user:
            saw_user = True
            skip_prompt = True
            flush_text()
            continue
        if skip_prompt:
            if (stripped.startswith("hook:") or stripped == "codex" or
                    stripped.startswith("[") or stripped in ("exec", "apply_patch", "bash")):
                skip_prompt = False
            else:
                continue
        if not stripped:
            if await_cmd:
                continue
            if tool is not None:
                tool["output"].append("")
            elif text_buf:
                text_buf.append("")
            continue
        if stripped.startswith(("workdir:", "model:", "provider:", "sandbox:")):
            meta.append(stripped)
            continue
        if stripped.startswith(skip_prefix):
            continue
        if stripped in ("codex",):
            flush_tool()
            continue
        if stripped in ("exec", "bash") and tool is None:
            flush_text()
            tool = {"kind": "tool", "name": "Bash", "command": "", "output": []}
            await_cmd = True
            continue
        if stripped.startswith("exec ") and tool is None:
            flush_text()
            tool = {"kind": "tool", "name": "Bash", "command": stripped[5:][:800], "output": []}
            continue
        if stripped == "apply_patch" and tool is None:
            flush_text()
            tool = {"kind": "tool", "name": "Edit", "command": "apply_patch", "output": []}
            continue
        if await_cmd and tool is not None:
            tool["command"] = stripped[:800]
            await_cmd = False
            continue
        if await_cmd:
            continue
        if tool is not None:
            if stripped.startswith("succeeded in "):
                head, _, rest = stripped.partition(":")
                tool["duration"] = head.replace("succeeded in ", "").strip()
                if rest.strip():
                    tool["output"].append(rest.strip())
                continue
            tool["output"].append(line)
        else:
            text_buf.append(line)
    flush_tool()
    flush_text()
    if not events:
        fallback = "\n".join(
            l for l in lines if l.strip() and not l.strip().startswith(skip_prefix)
        ).strip()
        if fallback:
            events.append({"kind": "text", "text": fallback[:8000]})
    if meta:
        events.insert(0, {"kind": "meta", "lines": meta[:6]})
    return events[:80]


