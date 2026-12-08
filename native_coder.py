#!/usr/bin/env python3
"""A small, local coding-agent loop for Code Workspace.

It is intentionally not a second orchestration platform: ``runner.py`` still
owns the worktree, evidence, test gates and receipts. This process only turns a
prompt into file edits through an OpenAI-compatible model endpoint when the
operator does not have a coding-agent CLI installed.

The model is asked for one JSON action per turn. Supported actions are
``list_files``, ``read_file``, ``search``, ``write_file``, ``run_tests`` and
``finish``. Paths are relative to the worktree and are rejected if they escape
it. The process never pushes, commits or merges.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

DEFAULT_BASE = "https://integrate.api.nvidia.com/v1"
DEFAULT_MODEL = "minimaxai/minimax-m3.1-flash"
SKIP_DIRS = {".git", "node_modules", "vendor", "__pycache__", ".venv", "venv",
             "dist", "build", ".next", "target", ".cache"}
MAX_FILE = 200_000
MAX_READ = 60_000
MAX_OUTPUT = 24_000

PROVIDERS = {
    "nvidia": {"base": DEFAULT_BASE, "model": DEFAULT_MODEL,
               "env": ("NVIDIA_API_KEY", "NVIDIA_NIM_API_KEY", "NVAPI_KEY")},
    "deepseek": {"base": "https://api.deepseek.com/v1", "model": "deepseek-chat",
                 "env": ("DEEPSEEK_API_KEY",)},
    "openai": {"base": "https://api.openai.com/v1", "model": "gpt-4o-mini",
               "env": ("OPENAI_API_KEY",)},
    "kimi": {"base": "https://api.moonshot.cn/v1", "model": "moonshot-v1-8k",
             "env": ("MOONSHOT_API_KEY", "KIMI_API_KEY")},
    "qwen": {"base": "https://dashscope.aliyuncs.com/compatible-mode/v1",
             "model": "qwen-plus", "env": ("DASHSCOPE_API_KEY", "QWEN_API_KEY")},
    "doubao": {"base": "https://ark.cn-beijing.volces.com/api/v3",
               "model": "", "env": ("ARK_API_KEY", "DOUBAO_API_KEY")},
    "ollama": {"base": "http://127.0.0.1:11434/v1", "model": "qwen2.5-coder",
               "env": ()},
    "workbuddy": {"base": "http://127.0.0.1:10108/v1", "model": "", "env": ()},
}


class NativeError(RuntimeError):
    pass


def provider_config(provider_id):
    state = Path(os.environ.get("BRIDGE_STATE_DIR") or
                 (Path.home() / ".agent-office")).expanduser()
    path = Path(os.environ.get("BRIDGE_PROVIDERS") or (state / "providers.json"))
    try:
        data = json.loads(path.read_text("utf-8"))
    except (OSError, ValueError):
        raise NativeError("provider config is missing: " + str(path))
    row = data.get(provider_id)
    if not isinstance(row, dict):
        raise NativeError("provider is not configured: " + provider_id)
    known = PROVIDERS.get(provider_id, {})
    base = str(row.get("baseUrl") or known.get("base") or "").rstrip("/")
    model = str(row.get("model") or known.get("model") or "")
    key = str(row.get("apiKey") or "")
    if not key:
        for env_name in known.get("env", ()):
            if os.environ.get(env_name):
                key = os.environ[env_name]
                break
    if not base or not model:
        raise NativeError("provider needs baseUrl and model: " + provider_id)
    if provider_id in ("anthropic", "gemini"):
        raise NativeError("native mode currently requires an OpenAI-compatible provider")
    return {"id": provider_id, "base": base, "model": model, "key": key}


def call_model(config, messages, timeout=180):
    body = json.dumps({
        "model": config["model"],
        "messages": messages,
        "temperature": 0.15,
        "max_tokens": 4096,
    }).encode("utf-8")
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    if config.get("key"):
        headers["Authorization"] = "Bearer " + config["key"]
    req = urllib.request.Request(config["base"] + "/chat/completions",
                                 data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            data = json.load(res)
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", "replace")[:500]
        raise NativeError("model HTTP %s: %s" % (exc.code, raw))
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise NativeError("model request failed: " + str(exc)[:300])
    try:
        return str(data["choices"][0]["message"]["content"] or "")
    except (KeyError, IndexError, TypeError):
        raise NativeError("model returned no assistant content")


def extract_action(text):
    text = str(text or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.I)
        text = re.sub(r"\s*```$", "", text)
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        raise NativeError("model did not return a JSON action")
    try:
        value = json.loads(text[start:end + 1])
    except ValueError as exc:
        raise NativeError("invalid JSON action: " + str(exc)[:160])
    if not isinstance(value, dict) or not value.get("action"):
        raise NativeError("action object is missing action")
    return value


def safe_path(root, raw):
    value = str(raw or "").strip().replace("\\", "/")
    if not value or value.startswith("/") or value.startswith("../") or "/../" in value:
        raise NativeError("path must stay inside the worktree")
    path = (root / value).resolve()
    try:
        rel = path.relative_to(root)
    except ValueError:
        raise NativeError("path escapes the worktree")
    if ".git" in rel.parts:
        raise NativeError("the .git directory is not editable")
    return path


def list_files(root, raw="."):
    base = safe_path(root, raw)
    if not base.exists() or not base.is_dir():
        return "not a directory: " + str(raw)[:120]
    rows = []
    for path in sorted(base.rglob("*")):
        if len(rows) >= 400:
            rows.append("... truncated")
            break
        if any(part in SKIP_DIRS for part in path.parts):
            continue
        rel = path.relative_to(root)
        rows.append(str(rel) + ("/" if path.is_dir() else ""))
    return "\n".join(rows) or "(empty)"


def read_file(root, raw):
    path = safe_path(root, raw)
    if not path.is_file():
        return "file not found: " + str(raw)[:120]
    if path.stat().st_size > MAX_FILE:
        return "file too large to read"
    return path.read_text("utf-8", "replace")[:MAX_READ]


def search_files(root, raw):
    needle = str(raw or "").strip()
    if len(needle) < 2:
        return "search term is too short"
    hits = []
    for path in sorted(root.rglob("*")):
        if len(hits) >= 80:
            break
        if not path.is_file() or any(part in SKIP_DIRS for part in path.parts):
            continue
        try:
            text = path.read_text("utf-8", "replace")
        except OSError:
            continue
        if needle.lower() in text.lower():
            rel = str(path.relative_to(root))
            for number, line in enumerate(text.splitlines(), 1):
                if needle.lower() in line.lower():
                    hits.append("%s:%d: %s" % (rel, number, line.strip()[:180]))
                    break
    return "\n".join(hits) or "no matches"


def write_file(root, raw, content):
    path = safe_path(root, raw)
    text = str(content or "")
    if len(text.encode("utf-8")) > MAX_FILE:
        raise NativeError("file content is too large")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, "utf-8")
    return "wrote %s (%d chars)" % (raw, len(text))


def run_tests(root, command):
    if not command:
        return "no test command was configured"
    allowed = ("python3 -m unittest", "python -m unittest", "python3 -m pytest",
               "python -m pytest", "pytest", "unittest", "npm test",
               "npm run test", "node --test", "make test")
    if not any(command.lstrip().startswith(item) for item in allowed):
        return "test command is not in the runner allowlist"
    try:
        proc = subprocess.run(command, cwd=str(root), shell=True,
                              capture_output=True, text=True, timeout=180)
    except subprocess.TimeoutExpired:
        return "tests timed out"
    out = (proc.stdout or "") + (proc.stderr or "")
    return ("exit %d\n" % proc.returncode) + out[-MAX_OUTPUT:]


def system_prompt():
    return (
        "You are a coding agent working inside one isolated Git worktree. "
        "Reply with exactly ONE JSON object per turn and no markdown. "
        "Actions: "
        '{"action":"list_files","path":"."}, '
        '{"action":"read_file","path":"relative/file"}, '
        '{"action":"search","query":"text"}, '
        '{"action":"write_file","path":"relative/file","content":"full file content"}, '
        '{"action":"run_tests"}, '
        '{"action":"finish","summary":"what changed"}. '
        "Use tools to inspect before editing. Keep changes minimal and complete. "
        "Never use absolute paths, never leave the worktree, never commit or push. "
        "When the task is done, call finish. If a tool fails, correct it and continue."
    )


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--provider", default="nvidia")
    parser.add_argument("--max-turns", type=int, default=12)
    parser.add_argument("--timeout", type=float, default=180)
    args = parser.parse_args(argv)
    prompt = os.environ.get("AGENT_OFFICE_PROMPT", "").strip()
    test_command = os.environ.get("AGENT_OFFICE_TEST_COMMAND", "").strip()
    root = Path.cwd().resolve()
    if not prompt:
        print("native_coder: AGENT_OFFICE_PROMPT is empty", file=sys.stderr)
        return 2
    try:
        config = provider_config(args.provider)
    except NativeError as exc:
        print("native_coder: " + str(exc), file=sys.stderr)
        return 2
    print("[native] provider=%s model=%s worktree=%s" %
          (config["id"], config["model"], root), flush=True)
    messages = [
        {"role": "system", "content": system_prompt()},
        {"role": "user", "content":
         "Task:\n" + prompt[:12000] +
         "\n\nStart by listing or reading the files you need. Worktree: " + str(root)},
    ]
    turns = 0
    changed = []
    while turns < max(1, min(30, args.max_turns)):
        turns += 1
        reply = ""
        try:
            reply = call_model(config, messages, timeout=args.timeout)
            action = extract_action(reply)
            name = str(action.get("action") or "").strip()
            if name == "list_files":
                observation = list_files(root, action.get("path") or ".")
            elif name == "read_file":
                observation = read_file(root, action.get("path") or "")
            elif name == "search":
                observation = search_files(root, action.get("query") or "")
            elif name == "write_file":
                observation = write_file(root, action.get("path") or "",
                                         action.get("content") or "")
                changed.append(str(action.get("path") or "")[:160])
            elif name == "run_tests":
                observation = run_tests(root, test_command)
            elif name == "finish":
                summary = str(action.get("summary") or "finished")[:2000]
                print("[native] finish: " + summary, flush=True)
                print("[native] changed files: " + (", ".join(changed) or "(none)"),
                      flush=True)
                return 0
            else:
                observation = "unknown action: " + name
        except NativeError as exc:
            observation = "ERROR: " + str(exc)
        print("[native] " + observation[:2000], flush=True)
        messages.append({"role": "assistant", "content": reply[:8000]})
        messages.append({"role": "user", "content":
                         "Observation:\n" + str(observation)[:20000] +
                         "\n\nContinue with one JSON action."})
    print("[native] turn limit reached; changed files: " +
          (", ".join(changed) or "(none)"), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
