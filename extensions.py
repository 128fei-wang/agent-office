#!/usr/bin/env python3
"""Local extension catalog and MCP server registry (S6-3).

Read-only inventory of installed Claude skills/plugins, versioned built-in
Agent Office skill guides, and a local MCP server configuration registry with
global/workspace override resolution. Standard library only (Python 3.9).

Secrets (HTTP headers / stdio env values) are stored only in the ``0600``
``mcp-servers.json`` file and are always masked in public API responses.
"""

from __future__ import annotations

import datetime
import json
import os
import re
import secrets
import tempfile
import threading
from pathlib import Path
from urllib.parse import urlparse

import plugins as _plugins

VERSION = 1
MAX_SERVERS = 100
MAX_NAME = 80
MAX_DESCRIPTION = 500
MAX_URL = 2000
MAX_COMMAND = 500
MAX_ARGS = 50
MAX_ARG = 1000
MAX_SECRET_ITEMS = 40
MAX_SECRET_VALUE = 4000
MASK = "***"

_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._ -]{0,79}$")
_ENV_KEY_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,79}$")
_HEADER_KEY_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9-]{0,79}$")
_ID_RE = re.compile(r"^mcp-[0-9a-f]{12}$")

BUILTIN_SKILLS = [
    {
        "id": "agent-office-orchestration",
        "name": "Agent Office 编排指南",
        "version": "1.0.0",
        "description": "用 orchctl 派发 Worker、处理 Gate、审阅结果并安全停止/释放。",
        "content": (
            "# Agent Office 编排指南 v1.0.0\n\n"
            "- 所有协调者写操作通过 `python3 scripts/orchctl.py` 或需要浏览器会话的 HTTP API 完成。\n"
            "- 每个任务在独立 worktree 中执行；Worker 只改自己 worktree，不 commit/push。\n"
            "- 派发前先 `agent-list` / `workspace-list` / `run-show`；派发后等待 Worker 完成或 Gate。\n"
            "- 决策门用 `gate-list` / `gate-resolve`；不要自动批准 push 或合并。\n"
            "- 失败先看结构化阶段（`failedStage`）；连续启动失败会熔断，不要盲目重试。\n"
            "- 停止使用 `stop` 并核对 `stopProof.confirmed`；未证明停止时返回 `stop_unknown`。\n"
            "- 所有变更命令可带 `--request-id` 幂等重放。\n"
            "- 完成后拒绝伪造证据：如实汇报改动文件、测试命令与结果、未完成项。\n"
        ),
    },
    {
        "id": "agent-office-workbench",
        "name": "工作台文件与终端",
        "version": "1.0.0",
        "description": "在 React 工作台内检查工作树文件、使用会话宿主终端与检查点。",
        "content": (
            "# 工作台文件与终端 v1.0.0\n\n"
            "- 编辑器与终端入口：Header 更多菜单「编辑器与终端…」、Inspector「工作台」或命令面板。\n"
            "- 终端 PTY 由 `session_host` 托管；bridge 重启后可重连并回放有界滚动缓冲。\n"
            "- 文件保存只允许 code run worktree 内的文本文件；拒绝路径穿越、符号链接逃逸与二进制。\n"
            "- 需要回滚时先在 Inspector「检查点」创建快照；恢复前会自动保存 safety 检查点。\n"
            "- 停止终端或 Worker 后核对停止证明，不要声称未经验证的停止。\n"
        ),
    },
    {
        "id": "agent-office-data-safety",
        "name": "数据验证与安全边界",
        "version": "1.0.0",
        "description": "只读验证本机 state、脱敏密钥、遵守临时 state 测试规则。",
        "content": (
            "# 数据验证与安全边界 v1.0.0\n\n"
            "- 运行 `python3 scripts/verify-data.py --state-dir ~/.agent-office --json` 只读检查真实 state。\n"
            "- 测试一律使用临时 `BRIDGE_STATE_DIR`、临时端口与临时仓库；不要写入真实 state。\n"
            "- 令牌/密钥只从权限 `0600` 的配置文件或环境变量读取，日志与响应必须脱敏。\n"
            "- 公开 API 不返回 coordinator/worker token、webhook secret 或 MCP 环境值。\n"
            "- 不删除用户文件/分支，不执行未授权的重构或 push/merge。\n"
        ),
    },
]


class ExtensionError(RuntimeError):
    def __init__(self, message, code="bad_request", status=400):
        super().__init__(str(message))
        self.code = code
        self.status = int(status)


def _now_iso():
    return datetime.datetime.now(datetime.timezone.utc).strftime(
        "%Y-%m-%dT%H:%M:%SZ")


def _text(value, limit, field):
    if value is None:
        return ""
    if not isinstance(value, str):
        raise ExtensionError(field + " must be a string", "bad_input", 400)
    text = value.strip()
    if len(text) > limit:
        raise ExtensionError(
            field + " exceeds %d characters" % limit, "bad_input", 400)
    return text


def _secret_map(value, key_re, field, previous=None):
    if value is None:
        return {}
    if not isinstance(value, dict):
        raise ExtensionError(field + " must be an object", "bad_input", 400)
    if len(value) > MAX_SECRET_ITEMS:
        raise ExtensionError(field + " has too many entries",
                             "bad_input", 400)
    out = {}
    previous = previous if isinstance(previous, dict) else {}
    for key, raw in value.items():
        if not isinstance(key, str) or not key_re.match(key):
            raise ExtensionError(field + " has an invalid key",
                                 "bad_input", 400)
        if not isinstance(raw, str):
            raise ExtensionError(field + " values must be strings",
                                 "bad_input", 400)
        if len(raw) > MAX_SECRET_VALUE:
            raise ExtensionError(field + " value is too long",
                                 "bad_input", 400)
        if raw == MASK:
            if key in previous:
                out[key] = previous[key]
                continue
            raise ExtensionError(
                field + " cannot use the masked placeholder for a new key",
                "bad_input", 400)
        out[key] = raw
    return out


def _validate_url(value):
    url = _text(value, MAX_URL, "url")
    if not url:
        raise ExtensionError("url is required for http servers",
                             "bad_input", 400)
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ExtensionError("url must be an http(s) URL", "bad_input", 400)
    if parsed.username or parsed.password:
        raise ExtensionError("url must not contain credentials",
                             "bad_input", 400)
    if any(ch.isspace() for ch in url):
        raise ExtensionError("url must not contain whitespace",
                             "bad_input", 400)
    return url


def _validate_server_fields(body, previous=None, partial=False):
    body = body if isinstance(body, dict) else {}
    previous = previous if isinstance(previous, dict) else {}
    out = {}

    if not partial or "name" in body:
        name = _text(body.get("name"), MAX_NAME, "name")
        if not name:
            raise ExtensionError("name is required", "bad_name", 400)
        if not _NAME_RE.match(name):
            raise ExtensionError(
                "name may only contain letters, digits, '.', '_', '-' and spaces",
                "bad_name", 400)
        out["name"] = name

    if not partial or "description" in body:
        out["description"] = _text(
            body.get("description"), MAX_DESCRIPTION, "description")

    if not partial or "scope" in body:
        scope = str(body.get("scope") or "global").strip().lower()
        if scope not in ("global", "workspace"):
            raise ExtensionError("scope must be global or workspace",
                                 "bad_scope", 400)
        out["scope"] = scope
    scope = out.get("scope", previous.get("scope") or "global")
    if not partial or "workspaceId" in body or "scope" in body:
        workspace_id = _text(body.get("workspaceId"), 120, "workspaceId")
        if scope == "workspace" and not workspace_id:
            if previous.get("scope") == "workspace":
                workspace_id = str(previous.get("workspaceId") or "")
            else:
                raise ExtensionError(
                    "workspaceId is required for workspace-scoped servers",
                    "bad_workspace", 400)
        out["workspaceId"] = workspace_id if scope == "workspace" else ""

    if not partial or "transport" in body:
        transport = str(body.get("transport") or "http").strip().lower()
        if transport not in ("http", "stdio"):
            raise ExtensionError("transport must be http or stdio",
                                 "bad_transport", 400)
        out["transport"] = transport
    transport = out.get("transport", previous.get("transport") or "http")

    if not partial or "enabled" in body:
        out["enabled"] = bool(body.get("enabled", True))

    if transport == "http":
        if not partial or "url" in body or "transport" in body:
            out["url"] = _validate_url(body.get("url"))
        if not partial or "headers" in body:
            out["headers"] = _secret_map(
                body.get("headers"), _HEADER_KEY_RE, "headers",
                previous=previous.get("headers") if partial else None)
        if not partial or "env" in body:
            out["env"] = _secret_map(
                body.get("env"), _ENV_KEY_RE, "env",
                previous=previous.get("env") if partial else None)
        if not partial or "transport" in body:
            out["command"] = ""
            out["args"] = []
    else:
        if not partial or "command" in body or "transport" in body:
            command = _text(body.get("command"), MAX_COMMAND, "command")
            if not command or "\x00" in command or "\n" in command:
                raise ExtensionError("command is required for stdio servers",
                                     "bad_input", 400)
            out["command"] = command
        if not partial or "args" in body:
            args = body.get("args")
            if args is None:
                args = []
            if not isinstance(args, list) or len(args) > MAX_ARGS:
                raise ExtensionError("args must be a list of at most %d strings"
                                     % MAX_ARGS, "bad_input", 400)
            clean_args = []
            for item in args:
                if not isinstance(item, str) or len(item) > MAX_ARG:
                    raise ExtensionError("args must be strings up to %d chars"
                                         % MAX_ARG, "bad_input", 400)
                clean_args.append(item)
            out["args"] = clean_args
        if not partial or "env" in body:
            out["env"] = _secret_map(
                body.get("env"), _ENV_KEY_RE, "env",
                previous=previous.get("env") if partial else None)
        if not partial or "transport" in body:
            out["url"] = ""
            out["headers"] = {}
    return out


def _public_server(row, effective=False):
    return {
        "id": row.get("id"),
        "name": row.get("name"),
        "description": row.get("description") or "",
        "scope": row.get("scope") or "global",
        "workspaceId": row.get("workspaceId") or "",
        "transport": row.get("transport") or "http",
        "url": row.get("url") or "",
        "command": row.get("command") or "",
        "args": list(row.get("args") or []),
        "headers": {key: MASK for key in (row.get("headers") or {})},
        "env": {key: MASK for key in (row.get("env") or {})},
        "hasSecrets": bool(row.get("headers") or row.get("env")),
        "enabled": bool(row.get("enabled", True)),
        "effective": bool(effective),
        "createdAt": row.get("createdAt") or "",
        "updatedAt": row.get("updatedAt") or "",
    }


class ExtensionStore:
    def __init__(self, state_dir, home_dir=None, workspace_path=None):
        self.state_dir = Path(state_dir)
        self.path = self.state_dir / "mcp-servers.json"
        self.home_dir = Path(home_dir) if home_dir else Path.home()
        self.workspace_path = workspace_path
        self.lock = threading.RLock()
        self.data = self._load()

    # ------------------------------------------------------------ storage
    def _empty(self):
        return {"version": VERSION, "servers": []}

    def _load(self):
        if not self.path.exists():
            return self._empty()
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
        except Exception:
            backup = self.path.with_name(
                self.path.name + ".corrupt-" + _now_iso().replace(":", ""))
            try:
                os.replace(self.path, backup)
            except OSError:
                pass
            return self._empty()
        if not isinstance(raw, dict):
            return self._empty()
        return {
            "version": VERSION,
            "servers": [
                row for row in raw.get("servers") or []
                if isinstance(row, dict) and row.get("id")],
        }

    def _save_locked(self):
        self.state_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        payload = json.dumps(self.data, ensure_ascii=False, indent=2)
        fd, tmp = tempfile.mkstemp(
            dir=str(self.state_dir), prefix=".mcp-servers-", suffix=".json")
        try:
            os.fchmod(fd, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(tmp, self.path)
            try:
                os.chmod(self.path, 0o600)
            except OSError:
                pass
        except Exception:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise

    # ------------------------------------------------------------ MCP CRUD
    def _find_locked(self, server_id):
        for row in self.data["servers"]:
            if row.get("id") == server_id:
                return row
        return None

    def _check_unique_locked(self, name, scope, workspace_id, exclude_id=""):
        for row in self.data["servers"]:
            if row.get("id") == exclude_id:
                continue
            if (row.get("name") == name
                    and (row.get("scope") or "global") == scope
                    and (row.get("workspaceId") or "") ==
                    (workspace_id if scope == "workspace" else "")):
                raise ExtensionError(
                    "an MCP server with this name already exists in this scope",
                    "duplicate_name", 409)
        if len(self.data["servers"]) >= MAX_SERVERS:
            raise ExtensionError("too many MCP servers", "too_many", 409)

    def list_servers(self, workspace_id=""):
        workspace_id = str(workspace_id or "").strip()
        with self.lock:
            global_rows = [
                row for row in self.data["servers"]
                if (row.get("scope") or "global") == "global"]
            workspace_rows = [
                row for row in self.data["servers"]
                if (row.get("scope") == "workspace"
                    and workspace_id
                    and row.get("workspaceId") == workspace_id)]
        effective = []
        if workspace_id:
            overridden_names = {row.get("name") for row in workspace_rows}
            for row in global_rows:
                if row.get("name") not in overridden_names:
                    effective.append(_public_server(row))
            for row in workspace_rows:
                effective.append(_public_server(row, effective=True))
        else:
            effective = [_public_server(row) for row in global_rows]
        effective.sort(key=lambda row: str(row.get("name") or "").lower())
        return {"workspaceId": workspace_id, "servers": effective,
                "count": len(effective)}

    def get_server(self, server_id):
        with self.lock:
            row = self._find_locked(server_id)
            if not row:
                raise ExtensionError("MCP server not found", "not_found", 404)
            return {"server": _public_server(row)}

    def create_server(self, body):
        fields = _validate_server_fields(body, partial=False)
        now = _now_iso()
        row = {
            "id": "mcp-" + secrets.token_hex(6),
            "createdAt": now,
            "updatedAt": now,
        }
        row.update(fields)
        with self.lock:
            self._check_unique_locked(
                row["name"], row["scope"], row.get("workspaceId") or "")
            self.data["servers"].append(row)
            self._save_locked()
            public = _public_server(row)
        return {"server": public}

    def update_server(self, server_id, body):
        with self.lock:
            row = self._find_locked(server_id)
            if not row:
                raise ExtensionError("MCP server not found", "not_found", 404)
            fields = _validate_server_fields(
                body, previous=row, partial=True)
            candidate = dict(row)
            candidate.update(fields)
            self._check_unique_locked(
                candidate["name"], candidate.get("scope") or "global",
                candidate.get("workspaceId") or "", exclude_id=server_id)
            row.update(fields)
            row["updatedAt"] = _now_iso()
            self._save_locked()
            public = _public_server(row)
        return {"server": public}

    def delete_server(self, server_id):
        with self.lock:
            row = self._find_locked(server_id)
            if not row:
                raise ExtensionError("MCP server not found", "not_found", 404)
            self.data["servers"] = [
                item for item in self.data["servers"]
                if item.get("id") != server_id]
            self._save_locked()
        return {"ok": True, "removed": True, "id": server_id}

    # ------------------------------------------------------------- catalog
    def _installed_builtin_ids(self):
        root = self.state_dir / "skills"
        ids = set()
        if root.is_dir():
            for child in root.iterdir():
                try:
                    if child.is_dir() and (child / "SKILL.md").is_file():
                        ids.add(child.name)
                except OSError:
                    continue
        return ids

    def _installed_claude_skills(self, workspace_id=""):
        roots = [("global", self.home_dir / ".claude" / "skills")]
        if workspace_id and callable(self.workspace_path):
            try:
                project_dir = self.workspace_path(workspace_id)
            except Exception:
                project_dir = ""
            if project_dir:
                roots.append((
                    "project",
                    Path(str(project_dir)) / ".claude" / "skills"))
        out = []
        for source, root in roots:
            if not root.is_dir():
                continue
            try:
                children = sorted(root.iterdir(), key=lambda p: p.name.lower())
            except OSError:
                continue
            for child in children[:200]:
                try:
                    if child.is_symlink() or not child.is_dir():
                        continue
                    skill_file = child / "SKILL.md"
                    if not skill_file.is_file():
                        continue
                    meta = self._skill_meta(skill_file, child.name)
                    meta["source"] = source
                    out.append(meta)
                except OSError:
                    continue
        return out

    def _skill_meta(self, skill_file, fallback_name):
        name = fallback_name
        description = ""
        try:
            with open(skill_file, "r", encoding="utf-8", errors="replace") as fh:
                head = fh.read(4000)
        except OSError:
            head = ""
        match = re.match(r"^---\s*\n([\s\S]*?)\n---", head)
        front = match.group(1) if match else head
        for line in front.splitlines():
            if line.startswith("name:"):
                name = line.split(":", 1)[1].strip().strip("\"'")[:120] or name
            elif line.startswith("description:"):
                description = line.split(":", 1)[1].strip().strip("\"'")[:300]
        return {"id": fallback_name, "name": name,
                "description": description}

    def _installed_plugins(self):
        path = self.home_dir / ".claude" / "plugins" / "installed_plugins.json"
        if not path.is_file() or path.is_symlink():
            return []
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            return []
        entries = []
        plugins = raw.get("plugins") if isinstance(raw, dict) else raw
        if isinstance(plugins, dict):
            iterable = plugins.items()
        elif isinstance(plugins, list):
            iterable = ((str(item.get("name") or item.get("id") or ""), item)
                        for item in plugins if isinstance(item, dict))
        else:
            iterable = []
        for key, value in iterable:
            if len(entries) >= 200:
                break
            if isinstance(value, list):
                value = value[-1] if value else {}
            if not isinstance(value, dict):
                continue
            name = str(value.get("name") or value.get("id") or key or "")[:120]
            if not name:
                continue
            entries.append({
                "name": name,
                "version": str(value.get("version") or "")[:60],
                "marketplace": str(
                    value.get("marketplace") or value.get("source") or "")[:120],
                "enabled": value.get("enabled") is not False,
            })
        entries.sort(key=lambda row: row["name"].lower())
        return entries

    # ------------------------------------------------------ local plugins
    def _plugin_call(self, operation):
        try:
            return operation(_plugins.PluginManager(self.state_dir))
        except _plugins.PluginError as exc:
            raise ExtensionError(
                str(exc), code=exc.code, status=exc.status) from exc

    def local_plugins(self, include_removed=False):
        return self._plugin_call(
            lambda manager: manager.list_plugins(
                include_removed=include_removed)["plugins"])

    def get_local_plugin(self, plugin_id):
        return self._plugin_call(
            lambda manager: manager.get_plugin(plugin_id))["plugin"]

    def install_local_plugin(self, path):
        return self._plugin_call(
            lambda manager: manager.install_from_path(path))

    def enable_local_plugin(self, plugin_id, enabled=True):
        if not isinstance(enabled, bool):
            raise ExtensionError(
                "enabled must be a boolean", "bad_input", 400)
        return self._plugin_call(
            lambda manager: manager.enable(plugin_id, enabled))

    def uninstall_local_plugin(self, plugin_id):
        return self._plugin_call(
            lambda manager: manager.uninstall(plugin_id))

    def catalog(self, workspace_id="", include_plugins=True):
        workspace_id = str(workspace_id or "").strip()
        installed_builtin = self._installed_builtin_ids()
        builtin = [
            {
                "id": item["id"],
                "name": item["name"],
                "version": item["version"],
                "description": item["description"],
                "installed": item["id"] in installed_builtin,
            }
            for item in BUILTIN_SKILLS
        ]
        payload = {
            "builtinSkills": builtin,
            "installedSkills": self._installed_claude_skills(workspace_id),
            "skillsDir": "skills",
            "mcpServers": self.list_servers(workspace_id)["servers"],
        }
        if include_plugins:
            payload["plugins"] = self._installed_plugins()
            payload["localPlugins"] = self.local_plugins()
        return payload

    def get_builtin_skill(self, skill_id):
        item = next(
            (row for row in BUILTIN_SKILLS if row["id"] == skill_id), None)
        if not item:
            raise ExtensionError("skill not found", "not_found", 404)
        return {
            "skill": {
                "id": item["id"],
                "name": item["name"],
                "version": item["version"],
                "description": item["description"],
                "content": item["content"],
                "installed": skill_id in self._installed_builtin_ids(),
            }
        }

    def install_builtin_skill(self, skill_id):
        item = next(
            (row for row in BUILTIN_SKILLS if row["id"] == skill_id), None)
        if not item:
            raise ExtensionError("skill not found", "not_found", 404)
        root = self.state_dir / "skills"
        target_dir = root / skill_id
        target_file = target_dir / "SKILL.md"
        root.mkdir(parents=True, exist_ok=True, mode=0o700)
        target_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        payload = item["content"]
        fd, tmp = tempfile.mkstemp(
            dir=str(target_dir), prefix=".SKILL-", suffix=".md")
        try:
            os.fchmod(fd, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(tmp, target_file)
        except Exception:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise
        return {
            "ok": True,
            "skill": {"id": item["id"], "name": item["name"],
                      "version": item["version"]},
            "path": "skills/%s/SKILL.md" % skill_id,
        }
