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

import json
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
CLAUDE_EFFORTS = ("low", "medium", "high", "xhigh", "max")
CODEX_EFFORTS = ("minimal", "low", "medium", "high", "xhigh")
EFFORT_LEVELS = ("minimal", "low", "medium", "high", "xhigh", "max")
PROVIDER_AGENT_ALIASES = {
    "claude": "claude",
    "anthropic": "claude",
    "codex": "codex",
    "openai": "codex",
    "gemini": "gemini",
    "opencode": "opencode",
    "aider": "aider",
    "goose": "goose",
    "cursor-agent": "cursor-agent",
    "cursor": "cursor-agent",
}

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
        "supportsModel": True,
        "modelFlag": "--model",
        "efforts": CLAUDE_EFFORTS,
        "effortFlag": "--effort",
        "permissionModes": ("supervised", "auto-edits", "auto", "full"),
        # stream-json keeps the agent log structured so the bridge can surface
        # live tool/text activity while the Worker is still running.
        "command": '{path} -p "$AGENT_OFFICE_PROMPT" --restricted '
                   '--tools "Bash,Read,Edit,Write,Glob,Grep" '
                   '--allowedTools "Bash" '
                   "--permission-mode acceptEdits --permission-prompts none "
                   "--output-format stream-json --verbose --no-session-persistence",
        # A coordinator only needs Bash to drive scripts/orchctl.py; restricted
        # mode drops code-running tools unless they are named explicitly.
        "coordinatorCommand": '{path} -p "$AGENT_OFFICE_PROMPT" --restricted '
                              '--tools "Bash" --allowedTools "Bash" '
                              "--permission-mode acceptEdits --permission-prompts none "
                              "--output-format stream-json --verbose",
    },
    {
        "id": "codex",
        "name": "Codex CLI",
        "bin": "codex",
        "supportsModel": True,
        "modelFlag": "--model",
        "efforts": CODEX_EFFORTS,
        "effortFlag": '-c model_reasoning_effort',
        "permissionModes": ("supervised", "auto-edits", "auto", "full"),
        "command": '{path} exec --sandbox workspace-write '
                   "-c sandbox_workspace_write.network_access=true "
                   '"$AGENT_OFFICE_PROMPT"',
        # Coordinators must reach the local bridge over loopback from inside
        # Codex's sandbox, so workspace-write is paired with network access.
        # JSONL output exposes the persistent thread id for coordinator resume.
        "coordinatorCommand": '{path} exec --json --sandbox workspace-write '
                              "-c sandbox_workspace_write.network_access=true "
                              '"$AGENT_OFFICE_PROMPT"',
    },
    {
        "id": "gemini",
        "name": "Gemini CLI",
        "bin": "gemini",
        "supportsModel": True,
        "modelFlag": "--model",
        "efforts": (),
        "permissionModes": ("auto-edits",),
        "command": '{path} --prompt "$AGENT_OFFICE_PROMPT" '
                   '--sandbox --approval-mode auto_edit',
    },
    {
        "id": "opencode",
        "name": "OpenCode",
        "bin": "opencode",
        "supportsModel": True,
        "modelFlag": "--model",
        "efforts": (),
        "permissionModes": ("auto-edits",),
        "command": '{path} run "$AGENT_OFFICE_PROMPT"',
    },
    {
        "id": "aider",
        "name": "Aider",
        "bin": "aider",
        "supportsModel": True,
        "modelFlag": "--model",
        "efforts": (),
        "permissionModes": ("auto-edits",),
        "command": '{path} --message "$AGENT_OFFICE_PROMPT" '
                   '--yes-always --no-auto-commits',
    },
    {
        "id": "goose",
        "name": "Goose",
        "bin": "goose",
        "supportsModel": True,
        "modelFlag": "--model",
        "efforts": (),
        "permissionModes": ("auto-edits",),
        "command": '{path} run -t "$AGENT_OFFICE_PROMPT"',
    },
    {
        "id": "cursor-agent",
        "name": "Cursor Agent",
        "bin": "cursor-agent",
        "supportsModel": True,
        "modelFlag": "--model",
        "efforts": (),
        "permissionModes": ("auto-edits",),
        "command": '{path} -p "$AGENT_OFFICE_PROMPT" --force',
    },
]

PERMISSION_MODES = ("supervised", "auto-edits", "auto", "full")
DEFAULT_PERMISSION_MODE = "auto-edits"
MODEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$")
_PERMISSION_MODES_BY_KIND = {
    item["id"]: tuple(item.get("permissionModes") or ())
    for item in _CANDIDATES
}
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


def _builtin_agent_kind(command: str, allow_coordinator: bool = False) -> str:
    """Identify a built-in local-agent command shape.

    Worker and coordinator commands both use Claude's ``stream-json`` output
    mode; a permission mode is required unless the caller explicitly allows a
    coordinator-style command.  Custom commands still never match.
    """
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
            stream_json = _flag_value(tokens, "--output-format") == "stream-json"
            if not (allow_coordinator and stream_json):
                return ""
        # The Bash-only coordinator template stays coordinator-only.
        if (not allow_coordinator and
                _flag_value(tokens, "--tools").strip() == "Bash"):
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
    if executable == "gemini":
        return "gemini" if ("-p" in tokens or "--prompt" in tokens) else ""
    if executable == "opencode":
        return "opencode" if len(tokens) > 1 and tokens[1] == "run" else ""
    if executable == "aider":
        return "aider" if ("-m" in tokens or "--message" in tokens) else ""
    if executable == "goose":
        return "goose" if len(tokens) > 1 and tokens[1] == "run" else ""
    if executable in ("cursor-agent", "cursor"):
        return "cursor-agent" if ("-p" in tokens or "--print" in tokens) else ""
    return ""


def _builtin_worker_kind(command: str) -> str:
    """Identify only the built-in Claude/Codex worker command shapes."""
    return _builtin_agent_kind(command, allow_coordinator=False)


def agent_kind(command: str, allow_coordinator: bool = False) -> str:
    """Return the built-in local-Agent id for a command template, or empty."""
    return _builtin_agent_kind(
        command if isinstance(command, str) else str(command or ""),
        allow_coordinator=bool(allow_coordinator))


def _candidate_for_kind(kind: str) -> dict:
    return next((item for item in _CANDIDATES if item.get("id") == kind), {})


def provider_agent_id(provider_id: str) -> str:
    """Map a provider id/alias to a local Agent command template, if any."""
    provider = str(provider_id or "").strip().lower()
    if provider in PROVIDER_AGENT_ALIASES:
        return PROVIDER_AGENT_ALIASES[provider]
    if provider in {item.get("id") for item in _CANDIDATES}:
        return provider
    return ""


def provider_capabilities(provider_id: str) -> dict:
    """Expose local command capabilities for a provider/alias."""
    kind = provider_agent_id(provider_id)
    item = _candidate_for_kind(kind)
    return {
        "providerId": str(provider_id or "").strip().lower(),
        "agent": kind,
        "known": bool(item),
        "supportsModel": bool(item.get("supportsModel", True)) if item else False,
        "modelFlag": item.get("modelFlag") or "",
        "efforts": list(item.get("efforts") or []),
        "effortFlag": item.get("effortFlag") or "",
        "permissionModes": list(item.get("permissionModes") or []),
    }


def is_known_provider(provider_id: str) -> bool:
    return bool(provider_agent_id(provider_id))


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


def apply_model_effort(command: str, model="", effort="", executor="cli",
                       allow_coordinator=False) -> dict:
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
    kind = _builtin_agent_kind(raw, allow_coordinator=allow_coordinator)
    out["supported"] = bool(kind)
    if not kind:
        out["ignored"] = {key: value for key, value in (
            ("model", model), ("effort", effort)) if value}
        out["reason"] = (
            "agent command does not declare a built-in model/effort template; "
            "request ignored")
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
    else:
        if model:
            if kind in ("opencode", "goose"):
                subcommand = "run"
                anchor = (
                    r"^(?:\"[^\"]*\"|'[^']*'|\S+)(\s+)" +
                    re.escape(subcommand) + r"(\s+)")
            else:
                anchor = r"^(?:\"[^\"]*\"|'[^']*'|\S+)(\s+)"
            raw = _set_worker_option(raw, "--model", model, anchor)
            out["modelApplied"] = True
        if effort:
            out["ignored"]["effort"] = effort
            out["reason"] = (
                kind + " does not declare an effort flag; effort was ignored")
    out["command"] = raw
    return out


def _resolved_target_executable(command: str, target_kind: str) -> str:
    """Resolve the target binary, preferring a sibling of the current CLI."""
    target = _candidate_for_kind(target_kind)
    target_bin = str(target.get("bin") or target_kind)
    tokens = []
    try:
        tokens = shlex.split(command, posix=True)
    except ValueError:
        tokens = []
    if tokens:
        current = tokens[0]
        if os.path.sep in current:
            return str(Path(current).expanduser().parent / target_bin)
    found = _search_path(target_bin)
    return found or target_bin


def command_for_provider(provider_id: str, model="", effort="",
                         permission_mode="", role="worker",
                         executable="") -> dict:
    """Build a built-in command template for a provider and runtime options."""
    kind = provider_agent_id(provider_id)
    item = _candidate_for_kind(kind)
    if not item:
        raise ValueError(
            "provider '%s' has no built-in local agent command" %
            str(provider_id or ""))
    role_name = str(role or "worker").lower()
    template_key = ("coordinatorCommand"
                    if role_name == "coordinator" and
                    item.get("coordinatorCommand") else "command")
    binary = str(executable or "").strip() or (
        _search_path(item.get("bin") or "") or
        str(item.get("bin") or kind))
    command = _command(item.get(template_key) or "", binary)
    if role_name != "coordinator" and permission_mode:
        command = permission_command(command, permission_mode)
    applied = apply_model_effort(
        command, model=model, effort=effort,
        allow_coordinator=(role_name == "coordinator"))
    applied["supported"] = True
    applied.update({
        "providerId": str(provider_id or "").strip().lower(),
        "providerApplied": True,
        "providerSwitched": False,
        "previousAgentKind": "",
        "agentKind": kind,
        "selectionDelivery": (
            "command+env"
            if applied.get("modelApplied") or applied.get("effortApplied")
            else "command"),
    })
    return applied


def configure_agent_command(command: str, provider_id="", model="", effort="",
                            permission_mode="auto-edits", executor="cli",
                            role="worker", strict=False,
                            provider_switch=False) -> dict:
    """Apply provider/model/effort selection to a worker or coordinator command.

    Built-in Claude/Codex-like commands are rewritten to the requested
    provider template. Custom commands keep their command text and receive
    the selection through environment variables in Code Workspace. When
    ``strict`` is true (explicit provider/model switch), combinations that
    cannot be honored are rejected instead of silently ignored.
    """
    raw = command if isinstance(command, str) else str(command or "")
    provider = str(provider_id or "").strip().lower()
    model = validate_model(model)
    effort = validate_effort(effort)
    role_name = str(role or "worker").lower()
    executor_name = str(executor or "cli").lower()
    target_kind = provider_agent_id(provider)
    current_kind = agent_kind(raw, allow_coordinator=(
        role_name == "coordinator"))
    out = {
        "command": raw,
        "supported": False,
        "providerId": provider,
        "providerApplied": False,
        "providerSwitched": False,
        "previousAgentKind": current_kind,
        "agentKind": current_kind,
        "model": model,
        "effort": effort,
        "modelApplied": False,
        "effortApplied": False,
        "ignored": {},
        "reason": "",
        "selectionDelivery": "command" if current_kind else "env",
    }
    if executor_name == "native":
        out["providerApplied"] = bool(provider)
        out["selectionDelivery"] = "native"
        out["ignored"] = {
            key: value for key, value in (
                ("model", model), ("effort", effort)) if value}
        out["reason"] = (
            "native executor uses provider/model settings directly; "
            "CLI model/effort flags are not applicable")
        if strict and out["ignored"]:
            raise ValueError(
                "native executor does not accept CLI model/effort flags")
        return out

    if current_kind:
        out["supported"] = True
        if target_kind and target_kind != current_kind:
            executable = _resolved_target_executable(raw, target_kind)
            built = command_for_provider(
                provider, model=model, effort=effort,
                permission_mode=permission_mode, role=role_name,
                executable=executable)
            built["providerSwitched"] = True
            built["previousAgentKind"] = current_kind
            if strict:
                ignored = built.get("ignored") or {}
                if model and not built.get("modelApplied"):
                    raise ValueError(
                        "model '%s' is not supported by provider '%s'" %
                        (model, provider))
                if effort and not built.get("effortApplied"):
                    raise ValueError(
                        "effort '%s' is not supported by provider '%s'%s" % (
                            effort, provider,
                            ("; " + str(built.get("reason") or ""))
                            if built.get("reason") else ""))
                if ignored:
                    raise ValueError(
                        "unsupported provider/model combination: " +
                        ", ".join(sorted(ignored)))
            return built
        if provider_switch and strict and not target_kind:
            raise ValueError(
                "provider '%s' has no built-in local agent command; "
                "supply an explicit agentCmd for cross-provider switching" %
                provider)
        rewritten = raw
        if role_name != "coordinator" and permission_mode:
            rewritten = permission_command(rewritten, permission_mode)
        applied = apply_model_effort(
            rewritten, model=model, effort=effort,
            allow_coordinator=(role_name == "coordinator"))
        out.update(applied)
        out["providerApplied"] = bool(target_kind == current_kind)
        out["agentKind"] = current_kind
        out["previousAgentKind"] = current_kind
        out["selectionDelivery"] = (
            "command+env"
            if applied.get("modelApplied") or applied.get("effortApplied")
            else "command")
        if strict:
            ignored = out.get("ignored") or {}
            if model and not out.get("modelApplied"):
                raise ValueError(
                    "model '%s' is not supported by provider '%s'" %
                    (model, provider))
            if effort and not out.get("effortApplied"):
                raise ValueError(
                    "effort '%s' is not supported by provider '%s'%s" % (
                        effort, provider,
                        ("; " + str(out.get("reason") or ""))
                        if out.get("reason") else ""))
            if ignored:
                raise ValueError(
                    "unsupported provider/model combination: " +
                    ", ".join(sorted(ignored)))
        if not out["providerApplied"] and provider:
            prefix = str(out.get("reason") or "").strip()
            if prefix and not prefix.endswith(";"):
                prefix += "; "
            out["reason"] = (
                prefix +
                "provider '%s' is not a built-in command provider; "
                "selection is exposed through environment" % provider)
        return out

    # Custom command: never rewrite it, but make the requested provider/model
    # available through the environment and surface the limitation.
    if strict and provider_switch:
        raise ValueError(
            "provider '%s' cannot be switched on a custom agent command; "
            "supply a built-in Claude/Codex command or update agentCmd" %
            provider)
    out["ignored"] = {
        key: value for key, value in (
            ("model", model), ("effort", effort)) if value}
    out["reason"] = (
        "agent command does not declare a built-in model/effort template; "
        "requested flags were ignored because provider/model selection is "
        "exposed through environment")
    out["selectionDelivery"] = "env"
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
    default, and repeated calls are idempotent. Callers that enforce the
    advertised capability contract should check :func:`permission_support`
    before rewriting so a known agent is never recorded with an unsupported
    mode while its command keeps another policy.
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
    if kind != "codex":
        return raw
    if effective != "full":
        raw = _remove_flag(raw, "--dangerously-bypass-approvals-and-sandbox")
    return _ensure_flag_value(
        raw, "--sandbox", _CODEX_SANDBOX_MODES[effective])


def permission_support(command: str, mode: str) -> dict:
    """Report whether a built-in worker command supports a permission mode.

    Custom and partial commands remain unknown so existing caller-supplied
    commands keep their compatibility path. Known built-in agents are checked
    against the same ``permissionModes`` capability list exposed by detection.
    """
    raw = command if isinstance(command, str) else str(command or "")
    kind = _builtin_worker_kind(raw)
    requested = (
        mode if isinstance(mode, str) and mode in PERMISSION_MODES
        else DEFAULT_PERMISSION_MODE)
    declared = list(_PERMISSION_MODES_BY_KIND.get(kind) or ())
    return {
        "agent": kind,
        "known": bool(kind),
        "supported": bool(kind and requested in declared),
        "mode": requested,
        "permissionModes": declared,
    }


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
    # Standalone Node distributions under ~/.local (e.g. node-v24.../bin) ship
    # pnpm next to node; GUI/minimal-PATH launches still need them for repo
    # setup hooks such as `pnpm --dir web install`.
    local_root = Path.home() / ".local"
    if local_root.is_dir():
        node_bins = sorted(
            (child / "bin" for child in local_root.glob("node-*")
             if (child / "bin").is_dir()),
            key=lambda path: path.parent.name, reverse=True)
        for path in node_bins:
            text = str(path)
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


def _capabilities(item: dict) -> dict:
    model_supported = bool(item.get("supportsModel", True))
    efforts = list(item.get("efforts") or [])
    return {
        "model": {
            "supported": model_supported,
            "flag": item.get("modelFlag") or
                    ("--model" if model_supported else ""),
            "mode": "any" if model_supported else "none",
            "values": [],
        },
        "effort": {
            "supported": bool(efforts),
            "flag": item.get("effortFlag") or
                    ("--effort" if efforts else ""),
            "values": efforts,
        },
        "permissionModes": list(item.get("permissionModes") or ()),
    }


def _entry(item: dict, path: str, runnable: bool, version: str,
           reason: str) -> dict:
    efforts = list(item.get("efforts") or [])
    model_supported = bool(item.get("supportsModel", True))
    return {
        "id": item["id"],
        "name": item["name"],
        "bin": item["bin"],
        "found": bool(path),
        "path": path,
        "executable": bool(path),
        "version": version,
        "versionOk": bool(runnable),
        "available": bool(runnable),
        "reason": reason,
        "command": _command(item["command"], path) if runnable else "",
        "coordinatorCommand": (
            _command(item["coordinatorCommand"], path)
            if runnable and item.get("coordinatorCommand") else ""),
        "supportsModel": model_supported,
        "supportsEffort": bool(efforts),
        "supportedEfforts": efforts,
        "capabilities": _capabilities(item),
    }


def _missing_entry(item: dict) -> dict:
    return _entry(
        item, "", False, "", (
            "not installed: command '%s' was not found in PATH" %
            item["bin"]))


def _detect_uncached() -> list[dict]:
    agents = []
    for item in _CANDIDATES:
        path = _search_path(item["bin"])
        if not path:
            continue
        runnable, version, reason = _version(path)
        agents.append(_entry(item, path, runnable, version, reason))
    return agents


_READINESS_TTL = 15.0
_READINESS_CACHE: dict = {}
_LOGIN_INFO = {
    "claude": {
        "supported": True, "commandLabel": "登录 Claude Code",
        "command": "claude auth login",
    },
    "codex": {
        "supported": True, "commandLabel": "登录 Codex CLI",
        "command": "codex login",
    },
}
_INSTALL_INFO = {
    "claude": {
        "kind": "official-handoff",
        "command": "curl -fsSL https://claude.ai/install.sh | bash",
        "sourceUrl": "https://docs.anthropic.com/en/docs/claude-code/setup",
    },
    "codex": {
        "kind": "official-handoff",
        "command": "npm install -g @openai/codex",
        "sourceUrl": "https://github.com/openai/codex",
    },
}


def _probe_login(agent_id: str, path: str, provider_ready: bool = False) -> dict:
    """Read-only login status probe. Never runs a prompt or reads secrets."""
    if provider_ready:
        return {"state": "ready", "reason": "", "available": True}
    if agent_id not in ("claude", "codex"):
        return {"state": "ready", "reason": "", "available": None}
    args = ["auth", "status"] if agent_id == "claude" else ["login", "status"]
    env = os.environ.copy()
    env["PATH"] = path_env()
    try:
        proc = subprocess.run(
            [path, *args], stdin=subprocess.DEVNULL,
            capture_output=True, text=True, timeout=4, env=env,
        )
    except (OSError, subprocess.TimeoutExpired):
        return {"state": "unknown", "reason": "", "available": None}
    output = ((proc.stdout or "") + "\n" + (proc.stderr or "")).strip()
    if agent_id == "claude":
        try:
            start = output.find("{")
            end = output.rfind("}")
            if start >= 0 and end > start:
                data = json.loads(output[start:end + 1])
                if isinstance(data, dict):
                    if data.get("loggedIn") is True:
                        return {"state": "ready", "reason": "", "available": True}
                    if data.get("loggedIn") is False:
                        return {
                            "state": "needs_login",
                            "reason": "尚未登录 Claude Code，请先运行 claude auth login",
                            "available": False,
                        }
        except Exception:
            pass
        lowered = output.lower()
        if "not logged in" in lowered or "please log in" in lowered:
            return {
                "state": "needs_login",
                "reason": "尚未登录 Claude Code，请先运行 claude auth login",
                "available": False,
            }
        return {"state": "unknown", "reason": "", "available": None}
    lowered = output.lower()
    if proc.returncode == 0 and "not logged in" not in lowered:
        return {"state": "ready", "reason": "", "available": True}
    if "not logged in" in lowered or "login required" in lowered:
        return {
            "state": "needs_login",
            "reason": "尚未登录 Codex CLI，请先运行 codex login",
            "available": False,
        }
    return {"state": "unknown", "reason": "", "available": None}


def readiness(entry: dict, force: bool = False,
              provider_ready: bool = False) -> dict:
    """Return UI-facing readiness fields for one detected agent entry."""
    agent_id = str(entry.get("id") or "").lower()
    path = str(entry.get("path") or "")
    key = (agent_id, path, bool(provider_ready))
    now = time.time()
    cached = _READINESS_CACHE.get(key)
    if not force and cached and now - cached.get("at", 0) < _READINESS_TTL:
        return dict(cached["value"])
    login = dict(_LOGIN_INFO.get(agent_id) or {
        "supported": False, "commandLabel": "", "command": ""})
    install = _INSTALL_INFO.get(agent_id)
    found = bool(entry.get("found") and entry.get("executable") and path)
    result = {
        "state": "unknown", "reason": str(entry.get("reason") or ""),
        "login": login, "install": install,
    }
    if not found:
        result.update({
            "state": "not_installed",
            "available": False,
            "reason": ("未检测到 %s（%s）。请先安装后点击刷新检测。" % (
                entry.get("name") or agent_id, entry.get("bin") or agent_id)),
        })
    elif not entry.get("available") or not entry.get("versionOk", True):
        result.update({
            "state": "version_unusable",
            "available": False,
            "reason": str(entry.get("reason") or "Agent CLI 无法正常运行，请检查安装与依赖。"),
        })
    else:
        probe = (
            {"state": "ready", "reason": "", "available": True}
            if provider_ready else
            _probe_login(agent_id, path, provider_ready=False))
        result["state"] = probe["state"]
        if probe["state"] == "needs_login":
            result["available"] = False
            result["reason"] = probe["reason"]
        elif probe["state"] == "ready":
            result["available"] = True
            result["reason"] = ""
        else:
            # Inconclusive probe: keep the binary usable and mark state unknown.
            result["available"] = True
    _READINESS_CACHE[key] = {"at": now, "value": dict(result)}
    return result


def detect(force: bool = False, include_missing: bool = False) -> list[dict]:
    now = time.time()
    if not force and _CACHE["at"] and now - _CACHE["at"] < _CACHE_TTL:
        found = list(_CACHE["agents"])
    else:
        found = _detect_uncached()
        _CACHE.update({"at": now, "agents": list(found)})
    if not include_missing:
        return list(found)
    by_id = {row.get("id"): row for row in found}
    return [
        by_id.get(item["id"]) or _missing_entry(item)
        for item in _CANDIDATES
    ]


def summary(force: bool = False) -> dict:
    """Return runnable agents plus known-but-missing probes."""
    agents = detect(force=force)
    by_id = {row.get("id"): row for row in agents}
    missing = [
        _missing_entry(item) for item in _CANDIDATES
        if item["id"] not in by_id
    ]
    return {
        "agents": agents,
        "missing": missing,
        "knownCount": len(_CANDIDATES),
        "availableCount": sum(1 for row in agents if row.get("available")),
    }


def probe_agent(agent_id: str, force: bool = False) -> dict:
    """Probe one known agent and return an explicit missing/unavailable result."""
    wanted = str(agent_id or "").strip().lower()
    aliases = {
        "cursor": "cursor-agent",
    }
    wanted = aliases.get(wanted, wanted)
    item = next(
        (row for row in _CANDIDATES
         if row["id"].lower() == wanted or row["bin"].lower() == wanted),
        None)
    if not item:
        return {
            "id": wanted,
            "name": wanted,
            "found": False,
            "executable": False,
            "available": False,
            "version": "",
            "path": "",
            "command": "",
            "coordinatorCommand": "",
            "supportsModel": False,
            "supportsEffort": False,
            "supportedEfforts": [],
            "capabilities": {
                "model": {"supported": False, "flag": "", "mode": "none",
                          "values": []},
                "effort": {"supported": False, "flag": "", "values": []},
                "permissionModes": [],
            },
            "reason": "unknown local agent: " + str(agent_id or "")[:80],
        }
    detected = next(
        (row for row in detect(force=force) if row.get("id") == item["id"]),
        None)
    return dict(detected) if detected else _missing_entry(item)


_AGENT_ADAPTERS = {
    "claude": {
        "structured": True, "streamFormat": "stream-json", "resume": True,
        "fallback": "cli",
    },
    "codex": {
        "structured": True, "streamFormat": "jsonl", "resume": True,
        "fallback": "cli",
    },
    "gemini": {
        "structured": False, "streamFormat": "text", "resume": False,
        "fallback": "cli",
    },
    "opencode": {
        "structured": False, "streamFormat": "text", "resume": False,
        "fallback": "cli",
    },
    "aider": {
        "structured": False, "streamFormat": "text", "resume": False,
        "fallback": "cli",
    },
    "goose": {
        "structured": False, "streamFormat": "text", "resume": False,
        "fallback": "cli",
    },
    "cursor-agent": {
        "structured": False, "streamFormat": "text", "resume": False,
        "fallback": "cli",
    },
}


def catalog(force: bool = False) -> dict:
    """Stable capability catalog for known local Agents (S6-5).

    Includes detected agents, known-but-missing candidates and per-agent
    adapter metadata (structured resume support vs terminal fallback), model
    flag, supported effort values, permission modes and unavailable reasons.
    Read-only and safe to call from the browser.
    """
    data = summary(force=force)
    found = {row.get("id"): row for row in data.get("agents") or []}
    missing = {row.get("id"): row for row in data.get("missing") or []}
    rows = []
    for item in _CANDIDATES:
        source = found.get(item["id"]) or missing.get(item["id"])
        entry = dict(source) if source else _missing_entry(item)
        adapter = dict(_AGENT_ADAPTERS.get(item["id"], {
            "structured": False, "streamFormat": "text", "resume": False,
            "fallback": "cli",
        }))
        adapter["terminalFallback"] = True
        entry["adapter"] = adapter
        entry["available"] = bool(entry.get("available"))
        rows.append(entry)
    return {
        "agents": rows,
        "knownCount": len(rows),
        "availableCount": sum(1 for row in rows if row.get("available")),
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }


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


def _cli(argv=None) -> int:
    import argparse
    import json
    parser = argparse.ArgumentParser(
        description="Probe installed local coding agents")
    parser.add_argument("--agent", default="",
                        help="probe one agent id; exits 2 if missing/unavailable")
    parser.add_argument("--all", action="store_true",
                        help="include known agents that are not installed")
    parser.add_argument("--refresh", action="store_true",
                        help="ignore the short detection cache")
    args = parser.parse_args(argv)
    if args.agent:
        result = probe_agent(args.agent, force=True)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0 if result.get("available") else 2
    if args.all:
        payload = {"agents": detect(
            force=args.refresh, include_missing=True)}
    else:
        payload = summary(force=args.refresh)
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(_cli())
