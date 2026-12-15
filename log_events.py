#!/usr/bin/env python3
"""Parse raw CLI agent logs into bounded display events (stdlib only)."""
import re

_ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")


def parse_agent_log_events(text):
    """Best-effort turn of a raw CLI agent log (Codex/Claude) into display
    events: prose text and tool blocks with command/output. Bounded and
    safe for unknown formats (falls back to one text event)."""
    raw = _ANSI_RE.sub("", str(text or "")).replace("\r\n", "\n").replace("\r", "\n")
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


