#!/usr/bin/env python3
"""Detect and invoke local coding agents without exposing a remote service.

The product's first real result should not require an API key when the user
already has Claude Code or Codex installed. This module only probes known
binaries with ``--version``; it never runs a prompt during detection and never
accepts a caller-supplied command.

The commands returned here are intentionally conservative:

* Claude Code runs with ``--restricted`` (file tools confined to the worktree,
  WebFetch disabled) and ``acceptEdits``; workers may run Bash inside the
  worktree to execute tests and report back to the bridge.
* Codex runs in a workspace-write sandbox; interactive approvals are rejected
  because ``codex exec`` is non-interactive.

The Code Workspace still creates an isolated git worktree and requires the
normal diff/test/review gate before commit.
"""
from __future__ import annotations

import os
import re
import shlex
import shutil
import subprocess
import sys
import time
from pathlib import Path

_CACHE_TTL = 20.0
_CACHE: dict = {"at": 0.0, "agents": []}

# Known installation locations used by the popular installers. The bridge may
# be launched from Finder or an app bundle with a minimal PATH, so a plain
# shutil.which() is not enough.
_COMMON_DIRS = [
    Path.home() / ".local" / "bin",
    Path.home() / ".claude" / "local",
    Path.home() / ".codex" / "bin",
    Path.home() / ".volta" / "bin",
    Path.home() / ".bun" / "bin",
    Path.home() / ".npm-global" / "bin",
    Path("/opt/homebrew/bin"),
    Path("/usr/local/bin"),
]

_CANDIDATES = [
    {
        "id": "claude",
        "name": "Claude Code",
        "bin": "claude",
        "command": '{path} -p "$AGENT_OFFICE_PROMPT" --restricted '
                   '--tools "Bash,Read,Edit,Write,Glob,Grep" '
                   '--allowedTools "Bash" '
                   "--permission-mode acceptEdits --permission-prompts none "
                   "--output-format text --no-session-persistence",
        # A coordinator only needs Bash to drive scripts/orchctl.py; restricted
        # mode drops code-running tools unless they are named explicitly.
        "coordinatorCommand": '{path} -p "$AGENT_OFFICE_PROMPT" --restricted '
                              '--tools "Bash" --allowedTools "Bash" '
                              "--permission-mode acceptEdits --permission-prompts none "
                              "--output-format stream-json --verbose --no-session-persistence",
    },
    {
        "id": "codex",
        "name": "Codex CLI",
        "bin": "codex",
        "command": '{path} exec --sandbox workspace-write '
                   "-c sandbox_workspace_write.network_access=true "
                   '"$AGENT_OFFICE_PROMPT"',
        # Coordinators must reach the local bridge over loopback from inside
        # Codex's sandbox, so workspace-write is paired with network access.
        "coordinatorCommand": '{path} exec --sandbox workspace-write '
                              "-c sandbox_workspace_write.network_access=true "
                              '"$AGENT_OFFICE_PROMPT"',
    },
]

PERMISSION_MODES = ("supervised", "auto-edits", "auto", "full")
DEFAULT_PERMISSION_MODE = "auto-edits"
MODEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$")
CLAUDE_EFFORTS = ("low", "medium", "high", "xhigh", "max")
CODEX_EFFORTS = ("minimal", "low", "medium", "high", "xhigh")
EFFORT_LEVELS = ("minimal", "low", "medium", "high", "xhigh", "max")
_CLAUDE_PERMISSION_MODES = {
    "supervised": "manual",
    "auto-edits": "acceptEdits",
    "auto": "auto",
    "full": "bypassPermissions",
}
_CODEX_SANDBOX_MODES = {
    "supervised": "workspace-write",
    "auto-edits": "workspace-write",
    "auto": "workspace-write",
    "full": "danger-full-access",
}


def _flag_value(tokens: list[str], flag: str) -> str:
    for index, token in enumerate(tokens):
        if token == flag and index + 1 < len(tokens):
            return tokens[index + 1]
        if token.startswith(flag + "="):
            return token[len(flag) + 1:]
    return ""


def _builtin_worker_kind(command: str) -> str:
    """Identify only the built-in Claude/Codex worker command shapes."""
    try:
        tokens = shlex.split(command, posix=True)
    except ValueError:
        return ""
    if not tokens or "$AGENT_OFFICE_PROMPT" not in tokens:
        return ""
    executable = os.path.basename(tokens[0].rstrip("/")).lower()
    if executable.endswith(".exe"):
        executable = executable[:-4]
    if executable == "claude":
        if "-p" not in tokens and "--print" not in tokens:
            return ""
        if not _flag_value(tokens, "--permission-mode"):
            return ""
        if _flag_value(tokens, "--output-format") == "stream-json":
            return ""
        return "claude"
    if executable == "codex":
        if len(tokens) < 2 or tokens[1] != "exec":
            return ""
        has_sandbox = any(
            token == "--sandbox" or token.startswith("--sandbox=")
            for token in tokens)
        has_bypass = "--dangerously-bypass-approvals-and-sandbox" in tokens
        return "codex" if has_sandbox or has_bypass else ""
    return ""


def _replace_flag_value(command: str, flag: str, value: str) -> str:
    pattern = re.compile(
        r"(" + re.escape(flag) + r"(?:\s+|=))(\"[^\"]*\"|'[^']*'|\S+)")

    def replace(match):
        raw = match.group(2)
        if len(raw) >= 2 and raw[0] in ("'", '"') and raw[-1] == raw[0]:
            return match.group(1) + raw[0] + value + raw[0]
        return match.group(1) + value

    return pattern.sub(replace, command, count=1)


def _ensure_flag_value(command: str, flag: str, value: str) -> str:
    pattern = re.compile(r"(" + re.escape(flag) + r"(?:\s+|=))(\S+)")
    if pattern.search(command):
        return _replace_flag_value(command, flag, value)
    return re.sub(
        r"(\bexec)(\s+)",
        lambda match: match.group(1) + match.group(2) +
        flag + " " + value + " ",
        command, count=1)


def _remove_flag(command: str, flag: str) -> str:
    return re.sub(
        r"\s+" + re.escape(flag) + r"(?=\s|$)", "", command, count=1)


def validate_model(value) -> str:
    """Return a shell-safe model name, or an empty string when omitted."""
    model = str(value or "").strip()
    if not model:
        return ""
    if not MODEL_RE.fullmatch(model):
        raise ValueError(
            "model must use letters, digits and ._:/@+- only (max 200 chars)")
    return model


def validate_effort(value) -> str:
    """Return a normalized effort level, or an empty string when omitted."""
    effort = str(value or "").strip().lower()
    if not effort:
        return ""
    if effort not in EFFORT_LEVELS:
        raise ValueError(
            "effort must be one of: " + ", ".join(EFFORT_LEVELS))
    return effort


def _set_worker_option(command: str, flag: str, value: str,
                       anchor: str) -> str:
    """Set one value-bearing option idempotently.

    Built-in commands are user-independent templates, so this function keeps
    shell expansion of ``$AGENT_OFFICE_PROMPT`` intact instead of round-tripping
    through shlex.join (which would escape the variable).
    """
    quoted = shlex.quote(value)
    existing = re.compile(
        r"(\s+)" + re.escape(flag) +
        r"(?:(?:\s+|=)(?:\"[^\"]*\"|'[^']*'|\S+))?")
    if existing.search(command):
        return existing.sub(
            lambda match: match.group(1) + flag + " " + quoted,
            command, count=1)
    return re.sub(
        anchor, lambda match: match.group(0) + flag + " " + quoted + " ",
        command, count=1)


def _remove_codex_effort(command: str) -> str:
    patterns = (
        r"\s+(?:-c|--config)\s+'model_reasoning_effort=\"[^\"]*\"'",
        r'\s+(?:-c|--config)\s+"model_reasoning_effort=[^"]*"',
        r"\s+(?:-c|--config)\s+model_reasoning_effort=\S+",
    )
    out = command
    for pattern in patterns:
        out = re.sub(pattern, "", out, count=1)
    return out


def apply_model_effort(command: str, model="", effort="", executor="cli") -> dict:
    """Apply model/effort to built-in Claude/Codex worker commands.

    Returns a structured record of what was actually applied and what was
    ignored. Custom commands and native executors never pretend a requested
    model/effort reached the agent.
    """
    raw = command if isinstance(command, str) else str(command or "")
    model = validate_model(model)
    effort = validate_effort(effort)
    out = {
        "command": raw,
        "supported": False,
        "model": model,
        "effort": effort,
        "modelApplied": False,
        "effortApplied": False,
        "ignored": {},
        "reason": "",
    }
    if not model and not effort:
        return out
    if str(executor or "cli").lower() == "native":
        out["ignored"] = {key: value for key, value in (
            ("model", model), ("effort", effort)) if value}
        out["reason"] = (
            "native executor reads provider configuration and does not accept "
            "per-run model/effort flags")
        return out
    kind = _builtin_worker_kind(raw)
    out["supported"] = bool(kind)
    if not kind:
        out["ignored"] = {key: value for key, value in (
            ("model", model), ("effort", effort)) if value}
        out["reason"] = (
            "agent command does not declare built-in Claude/Codex model/effort "
            "support; request ignored")
        return out

    first_token = r"^(?:\"[^\"]*\"|'[^']*'|\S+)(\s+)"
    if kind == "claude":
        if model:
            raw = _set_worker_option(raw, "--model", model, first_token)
            out["modelApplied"] = True
        if effort:
            if effort in CLAUDE_EFFORTS:
                raw = _set_worker_option(raw, "--effort", effort, first_token)
                out["effortApplied"] = True
            else:
                out["ignored"]["effort"] = effort
                out["reason"] = (
                    "Claude Code effort supports: " + ", ".join(CLAUDE_EFFORTS))
    elif kind == "codex":
        if model:
            anchor = (
                r"^(?:\"[^\"]*\"|'[^']*'|\S+)(\s+)exec(\s+)")
            raw = _set_worker_option(raw, "--model", model, anchor)
            out["modelApplied"] = True
        if effort:
            if effort in CODEX_EFFORTS:
                raw = _remove_codex_effort(raw)
                config = shlex.quote(
                    'model_reasoning_effort="%s"' % effort)
                raw = re.sub(
                    r"^(?:\"[^\"]*\"|'[^']*'|\S+)(\s+)exec(\s+)",
                    lambda match: match.group(0) + "-c " + config + " ",
                    raw, count=1)
                out["effortApplied"] = True
            else:
                out["ignored"]["effort"] = effort
                out["reason"] = (
                    "Codex effort supports: " + ", ".join(CODEX_EFFORTS))
    out["command"] = raw
    return out


def _apply_restricted(command: str, enabled: bool) -> str:
    command = _remove_flag(command, "--restricted")
    if not enabled:
        return command
    match = re.search(r"\s+--tools(?=\s|$)", command)
    if match:
        return (command[:match.start()] + " --restricted" +
                command[match.start():])
    match = re.search(
        r"\"\$AGENT_OFFICE_PROMPT\"|'\$AGENT_OFFICE_PROMPT'|"
        r"\$AGENT_OFFICE_PROMPT", command)
    if match:
        return command[:match.end()] + " --restricted" + command[match.end():]
    return command + " --restricted"


def permission_command(command: str, mode: str) -> str:
    """Rewrite a built-in worker command to the requested permission mode.

    Unknown commands and partial/custom templates are returned unchanged.
    Missing or invalid modes fall back to the conservative ``auto-edits``
    default, and repeated calls are idempotent.
    """
    raw = command if isinstance(command, str) else str(command or "")
    kind = _builtin_worker_kind(raw)
    if not kind:
        return raw
    effective = mode if isinstance(mode, str) and mode in PERMISSION_MODES \
        else DEFAULT_PERMISSION_MODE
    if kind == "claude":
        raw = _replace_flag_value(
            raw, "--permission-mode", _CLAUDE_PERMISSION_MODES[effective])
        return _apply_restricted(raw, effective != "full")
    if effective != "full":
        raw = _remove_flag(raw, "--dangerously-bypass-approvals-and-sandbox")
    return _ensure_flag_value(
        raw, "--sandbox", _CODEX_SANDBOX_MODES[effective])


def _path_dirs() -> list[str]:
    dirs: list[str] = []
    for item in os.environ.get("PATH", "").split(os.pathsep):
        if item and item not in dirs:
            dirs.append(item)
    for item in _COMMON_DIRS:
        text = str(item)
        if item.is_dir() and text not in dirs:
            dirs.append(text)
    # nvm installations are per-version; expose the newest one to child
    # processes so npm-installed agents can find their Node runtime.
    nvm = Path.home() / ".nvm" / "versions" / "node"
    if nvm.is_dir():
        versions = sorted((p for p in nvm.iterdir() if (p / "bin").is_dir()),
                          key=lambda p: p.name, reverse=True)
        if versions:
            text = str(versions[0] / "bin")
            if text not in dirs:
                dirs.append(text)
    return dirs


def path_env() -> str:
    """A PATH that also covers common GUI/app launch locations."""
    return os.pathsep.join(_path_dirs())


def _search_path(binary: str) -> str:
    path = path_env()
    found = shutil.which(binary, path=path)
    return os.path.abspath(found) if found else ""


def _version(path: str) -> tuple[bool, str, str]:
    """Return (runnable, version_or_empty, reason)."""
    env = os.environ.copy()
    env["PATH"] = os.pathsep.join(_path_dirs())
    try:
        proc = subprocess.run(
            [path, "--version"],
            capture_output=True, text=True, timeout=8, env=env,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        return False, "", str(exc)[:160]
    output = ((proc.stdout or "") + " " + (proc.stderr or "")).strip()
    first = output.splitlines()[0].strip() if output else ""
    if proc.returncode != 0:
        if "node" in output.lower() and "no such file" in output.lower():
            return False, "", "需要 Node.js；先安装 Node 或使用官方独立安装包"
        return False, "", (first or "启动失败")[:160]
    return True, first[:120], ""


def _command(template: str, path: str) -> str:
    return template.replace("{path}", shlex.quote(path))


def _detect_uncached() -> list[dict]:
    agents = []
    for item in _CANDIDATES:
        path = _search_path(item["bin"])
        if not path:
            continue
        runnable, version, reason = _version(path)
        agents.append({
            "id": item["id"],
            "name": item["name"],
            "path": path,
            "version": version,
            "available": runnable,
            "reason": reason,
            "command": _command(item["command"], path) if runnable else "",
            "coordinatorCommand": (
                _command(item["coordinatorCommand"], path)
                if runnable and item.get("coordinatorCommand") else ""),
        })
    return agents


def detect(force: bool = False) -> list[dict]:
    now = time.time()
    if not force and _CACHE["agents"] and now - _CACHE["at"] < _CACHE_TTL:
        return list(_CACHE["agents"])
    agents = _detect_uncached()
    _CACHE.update({"at": now, "agents": agents})
    return list(agents)


def pick_folder() -> dict:
    """Open the native macOS folder chooser. Returns a safe result dict.

    The endpoint is browser-only and this script is fixed; no caller input is
    interpolated. Cancellation is a normal result, not an error.
    """
    if sys.platform != "darwin":
        return {"supported": False, "reason": "native folder picker is macOS-only"}
    script = (
        'POSIX path of (choose folder with prompt '
        '"选择项目文件夹 · Agent Office")'
    )
    try:
        proc = subprocess.run(
            ["osascript", "-e", script],
            capture_output=True, text=True, timeout=180,
        )
    except FileNotFoundError:
        return {"supported": False, "reason": "osascript is not available"}
    except subprocess.TimeoutExpired:
        return {"supported": True, "cancelled": True}
    if proc.returncode != 0:
        output = ((proc.stderr or "") + " " + (proc.stdout or "")).lower()
        if "cancel" in output or "user canceled" in output or "-128" in output:
            return {"supported": True, "cancelled": True}
        return {"supported": True, "error": (proc.stderr or "folder picker failed")[:200]}
    path = (proc.stdout or "").strip()
    if not path:
        return {"supported": True, "cancelled": True}
    return {"supported": True, "path": path}


if __name__ == "__main__":
    import json
    print(json.dumps({"agents": detect(force=True)}, ensure_ascii=False, indent=2))
