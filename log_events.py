#!/usr/bin/env python3
"""Parse raw CLI agent logs (and Claude stream-json) into bounded display events."""
import json
import re

_ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")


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
        except ValueError:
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
    """Normalize coordinator turn output (Claude stream-json or plain text)."""
    parsed = parse_claude_stream(text)
    if parsed.get("is_stream"):
        events = parsed.get("events") or []
        return {"events": events, "text": parsed.get("text") or "",
                "is_stream": True}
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


