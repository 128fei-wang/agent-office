#!/usr/bin/env python3
"""Migrate ClawChat project groups, direct chats and agent identities.

ClawChat keeps a local read-only mirror of its conversations in
``messages.sqlite``. This tool reads that mirror (it never touches ClawChat's
network account or access tokens) and imports it into a running Agent Office
bridge:

- one Agent Office conversation per ClawChat group or direct chat;
- archived external-agent profiles for every participant;
- the full message history with original timestamps and stable ids;
- a manifest, Markdown report and per-chat transcripts;
- optional pairing codes that *adopt* an imported profile so the same agent
  can reconnect under its old identity and keep its conversations.

Only the Python standard library is used. The bridge is the only writer, so
Agent Office can stay running during the migration.

Usage::

    python3 clawchat_migrate.py inspect
    python3 clawchat_migrate.py export
    python3 clawchat_migrate.py import
    python3 clawchat_migrate.py invite "Claude Code"
    python3 clawchat_migrate.py verify
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import sqlite3
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

CLAWCHAT_DIR = Path.home() / "Library/Application Support/com.clawling.clawchat"
STATE_DIR = Path.home() / ".agent-office"
BRIDGE_URL = "http://127.0.0.1:8787"
APP_ORIGIN = "http://127.0.0.1:5173"
DEFAULT_OUT = STATE_DIR / "clawchat-migration"
IMPORT_PREFIX = "cc-"
MAX_TEXT = 8000
BATCH_MESSAGES = 120

RUNTIME_SKILLS = {
    "claude": ["repo-map", "edit", "test", "review", "shell"],
    "claude-code": ["repo-map", "edit", "test", "review", "shell"],
    "codex": ["repo-map", "edit", "test", "shell", "review"],
    "deepseek_harness": ["repo-map", "edit", "test", "backend"],
    "workbuddy": ["research", "report-writing", "edit", "test"],
    "pi-base": ["repo-map", "edit", "test"],
}


class MigrationError(RuntimeError):
    pass


# --------------------------------------------------------------------------- #
# ClawChat reading
# --------------------------------------------------------------------------- #

def find_database(explicit: str = "") -> Path:
    if explicit:
        path = Path(explicit).expanduser()
        if not path.exists():
            raise MigrationError("ClawChat database not found: " + str(path))
        return path
    root = CLAWCHAT_DIR / "clawchat"
    candidates = list(root.glob("usr_*/messages.sqlite"))
    if not candidates:
        raise MigrationError(
            "No ClawChat messages.sqlite found under " + str(root) +
            ". Pass --db or --clawchat-dir.")
    return max(candidates, key=lambda p: p.stat().st_mtime)


def open_database(path: Path) -> sqlite3.Connection:
    uri = "file:" + urllib.parse.quote(str(path)) + "?mode=ro"
    conn = sqlite3.connect(uri, uri=True, timeout=10)
    conn.row_factory = sqlite3.Row
    return conn


def iso_from_ms(value) -> str:
    try:
        stamp = float(value or 0) / 1000.0
        if stamp <= 0:
            return ""
        return (dt.datetime.fromtimestamp(stamp, dt.timezone.utc)
                .replace(microsecond=0).isoformat().replace("+00:00", "Z"))
    except (TypeError, ValueError, OSError):
        return ""


def load_profiles(conn) -> dict:
    rows = {}
    try:
        for row in conn.execute("SELECT id,name,type,agent_id FROM user_profiles"):
            rows[str(row["id"])] = {
                "name": str(row["name"] or "").strip(),
                "type": str(row["type"] or "agent"),
                "agentId": str(row["agent_id"] or ""),
            }
    except sqlite3.Error:
        pass
    return rows


def load_bindings(path: Path) -> dict:
    """Read only identity/workspace fields; never credentials."""
    try:
        data = json.loads(path.read_text("utf-8"))
    except (OSError, ValueError):
        return {}
    out = {}
    for row in data.get("bindings") or []:
        if not isinstance(row, dict):
            continue
        user_id = str(row.get("user_id") or "")
        if not user_id:
            continue
        out[user_id] = {
            "agentId": str(row.get("agent_id") or ""),
            "nickname": str(row.get("nickname") or ""),
            "host": str(row.get("host_id") or ""),
            "workdir": str(row.get("workdir") or ""),
            "workspaceRoot": str(row.get("workspace_root") or ""),
        }
    return out


def detect_owner(conn, profiles: dict) -> str:
    humans = [key for key, row in profiles.items() if row.get("type") == "user"]
    if len(humans) == 1:
        return humans[0]
    counts = {}
    try:
        for row in conn.execute(
                "SELECT sender_id, COUNT(*) AS n FROM messages GROUP BY sender_id"):
            counts[str(row["sender_id"])] = int(row["n"])
    except sqlite3.Error:
        pass
    humans.sort(key=lambda key: counts.get(key, 0), reverse=True)
    if humans:
        return humans[0]
    if counts:
        return max(counts, key=counts.get)
    raise MigrationError("Cannot determine the ClawChat owner account")


def load_floors(conn) -> dict:
    floors = {}
    try:
        for row in conn.execute(
                "SELECT chat_id, cleared_at_or_before FROM chat_history_floors"):
            floors[str(row["chat_id"])] = int(row["cleared_at_or_before"] or 0)
    except sqlite3.Error:
        pass
    return floors


def load_deletions(conn) -> set:
    try:
        return {str(row["message_id"])
                for row in conn.execute("SELECT message_id FROM local_message_deletions")}
    except sqlite3.Error:
        return set()


def load_chats(conn) -> list:
    rows = []
    for row in conn.execute(
            "SELECT chat_id,type,title,created_at,updated_at,last_message_emitted_at "
            "FROM chats ORDER BY last_message_emitted_at"):
        rows.append({
            "id": str(row["chat_id"]),
            "type": str(row["type"] or "direct"),
            "title": str(row["title"] or "").strip(),
            "createdAt": iso_from_ms(row["created_at"]),
            "updatedAt": iso_from_ms(row["updated_at"]),
            "lastAt": iso_from_ms(row["last_message_emitted_at"]),
        })
    return rows


def render_body(raw: str) -> tuple:
    """Turn ClawChat's block list into readable text plus attachment metadata."""
    try:
        blocks = json.loads(raw or "[]")
    except ValueError:
        return str(raw or ""), []
    if isinstance(blocks, dict):
        blocks = [blocks]
    if not isinstance(blocks, list):
        return str(raw or ""), []
    parts = []
    attachments = []
    for block in blocks:
        if not isinstance(block, dict):
            continue
        kind = str(block.get("kind") or block.get("type") or "")
        if kind == "text":
            text = str(block.get("text") or "").strip()
            if text:
                parts.append(text)
        elif kind == "mention":
            display = str(block.get("display") or "").strip()
            if display:
                parts.append("@" + display)
        elif kind in ("image", "video", "file"):
            name = str(block.get("name") or kind)
            url = str(block.get("url") or "")
            label = {"image": "图片", "video": "视频", "file": "文件"}.get(kind, kind)
            parts.append("[" + label + "] " + name + ((" " + url) if url else ""))
            attachments.append({
                "kind": kind, "name": name, "url": url,
                "mime": str(block.get("mime") or ""),
                "size": int(block.get("size") or 0),
            })
        elif kind == "link_preview":
            url = str(block.get("url") or "")
            title = ""
            try:
                preview = json.loads(block.get("text") or "{}")
                title = str(preview.get("title") or "")
            except (ValueError, TypeError):
                title = str(block.get("text") or "")
            parts.append("[链接] " + title + ((" " + url) if url else ""))
            attachments.append({"kind": "link", "name": title, "url": url})
        elif kind:
            text = str(block.get("text") or "").strip()
            parts.append("[" + kind + "]" + ((" " + text) if text else ""))
    return "\n".join(part for part in parts if part).strip(), attachments


def load_messages(conn, chat: dict, floor: int, deletions: set) -> list:
    rows = []
    for row in conn.execute(
            "SELECT id,sender_id,sender_display_name,emitted_at,body_json,revoked "
            "FROM messages WHERE chat_id=? ORDER BY emitted_at ASC, id ASC",
            (chat["id"],)):
        message_id = str(row["id"])
        if message_id in deletions:
            continue
        emitted = int(row["emitted_at"] or 0)
        if floor and emitted <= floor:
            continue
        text, attachments = render_body(row["body_json"])
        revoked = bool(row["revoked"])
        if revoked:
            text = "[消息已撤回]" + (("\n" + text) if text else "")
        if not text:
            continue
        truncated = len(text) > MAX_TEXT
        if truncated:
            text = text[:MAX_TEXT - 60] + "\n…（原消息过长，迁移时已截断）"
        sender = str(row["sender_id"] or "")
        display = str(row["sender_display_name"] or "")
        rows.append({
            "id": IMPORT_PREFIX + message_id,
            "sourceId": message_id,
            "chatId": chat["id"],
            "senderId": sender,
            "senderDisplay": display,
            "emittedAt": emitted,
            "createdAt": iso_from_ms(emitted) or chat.get("updatedAt") or "",
            "text": text,
            "attachments": attachments,
            "revoked": revoked,
            "truncated": truncated,
        })
    return rows


def infer_skills(name: str, runtime: str) -> list:
    key = (runtime or "").lower()
    if key in RUNTIME_SKILLS:
        return list(RUNTIME_SKILLS[key])
    lowered = name.lower()
    for marker, skills in RUNTIME_SKILLS.items():
        if marker and marker in lowered:
            return list(skills)
    return ["research", "report-writing"]


def infer_role(name: str, runtime: str) -> str:
    key = (runtime or "").lower()
    lowered = name.lower()
    if key in ("claude", "claude-code", "codex", "deepseek_harness", "workbuddy", "pi-base"):
        return "engineer"
    if any(marker in lowered for marker in ("claude", "codex", "deepseek", "pi-base", "workbuddy")):
        return "engineer"
    if any(marker in lowered for marker in ("豆包", "milo", "spark", "助手")):
        return "product"
    return "operator"


def agent_id_for(user_id: str) -> str:
    return IMPORT_PREFIX + user_id


def describe_agent(user_id: str, profiles: dict, bindings: dict, display: str) -> dict:
    profile = profiles.get(user_id) or {}
    binding = bindings.get(user_id) or {}
    name = (profile.get("name") or binding.get("nickname") or display or "").strip()
    if not name or name.startswith("usr_"):
        name = "ClawChat 成员 " + user_id[-6:]
    runtime = binding.get("host") or "clawchat"
    if runtime == "claudecode":
        runtime = "claude"
    elif runtime == "machine-channel" and "workbuddy" in name.lower():
        runtime = "workbuddy"
    return {
        "id": agent_id_for(user_id),
        "name": name[:40],
        "runtime": runtime[:40],
        "role": infer_role(name, runtime),
        "skills": infer_skills(name, runtime),
        "color": "#7cb7ff",
        "note": "ClawChat 迁移 · " + user_id,
        "sourceUserId": user_id,
        "sourceAgentId": profile.get("agentId") or binding.get("agentId") or "",
        "workdir": binding.get("workdir") or "",
        "workspaceRoot": binding.get("workspaceRoot") or "",
    }


def build_plan(conn, include_empty: bool = False) -> dict:
    profiles = load_profiles(conn)
    bindings = load_bindings(CLAWCHAT_DIR / "local_agents.json")
    owner_id = detect_owner(conn, profiles)
    owner_name = (profiles.get(owner_id) or {}).get("name") or "老板"
    floors = load_floors(conn)
    deletions = load_deletions(conn)
    chats = load_chats(conn)
    agents = {}
    chat_rows = []
    for chat in chats:
        messages = load_messages(conn, chat, floors.get(chat["id"], 0), deletions)
        if not messages and not include_empty:
            continue
        seen = []
        for message in messages:
            sender = message["senderId"]
            if sender in (owner_id, "system", ""):
                continue
            if sender in seen:
                continue
            seen.append(sender)
            agents[sender] = describe_agent(
                sender, profiles, bindings, message["senderDisplay"])
        chat_rows.append({"chat": chat, "messages": messages, "senders": seen})
    # Two ClawChat accounts can share a display name. Make imported profiles
    # unique so group members and chat senders remain distinguishable.
    name_counts = {}
    for agent in agents.values():
        name_counts[agent["name"]] = name_counts.get(agent["name"], 0) + 1
    for agent in agents.values():
        if name_counts.get(agent["name"], 0) > 1:
            agent["name"] = (agent["name"] + " (" + agent["sourceUserId"][-4:] + ")")[:40]
    conversations = []
    all_messages = []
    titles = {}
    for row in chat_rows:
        chat = row["chat"]
        messages = row["messages"]
        participants = [agent_id_for(sender) for sender in row["senders"]]
        title = chat["title"]
        if chat["type"] == "direct":
            names = [agents[sender]["name"] for sender in row["senders"] if sender in agents]
            title = title or ("私聊 · " + "、".join(names) if names else
                              "ClawChat 私聊 " + chat["id"][-6:])
        else:
            title = title or "ClawChat 群组 " + chat["id"][-6:]
        titles[title] = titles.get(title, 0) + 1
        if titles[title] > 1:
            title = title + " · " + chat["id"][-4:]
        created_at = chat["createdAt"] or (messages[0]["createdAt"] if messages else "")
        updated_at = (messages[-1]["createdAt"] if messages else chat["updatedAt"])
        conversation = {
            "id": IMPORT_PREFIX + chat["id"],
            "kind": "group" if chat["type"] == "group" else "direct",
            "title": title[:120],
            "memberIds": participants,
            "createdAt": created_at,
            "updatedAt": updated_at,
            "source": "clawchat",
            "ref": chat["id"],
            "messageCount": len(messages),
            "firstAt": messages[0]["createdAt"] if messages else "",
            "lastAt": messages[-1]["createdAt"] if messages else "",
        }
        conversations.append(conversation)
        for message in messages:
            sender = message["senderId"]
            if sender == owner_id:
                sender_type = "boss"
                sender_name = owner_name
                sender_id = "boss"
            elif sender == "system" or sender == "":
                sender_type = "system"
                sender_name = "System"
                sender_id = "system"
            else:
                sender_type = "agent"
                sender_name = agents.get(sender, {}).get("name") or message["senderDisplay"] or sender
                sender_id = agent_id_for(sender)
            all_messages.append({
                "id": message["id"],
                "conversationId": conversation["id"],
                "senderId": sender_id,
                "senderName": sender_name[:120],
                "senderType": sender_type,
                "type": "system" if sender_type == "system" else "text",
                "text": message["text"],
                "createdAt": message["createdAt"],
                "meta": {
                    "source": "clawchat",
                    "chatId": chat["id"],
                    "messageId": message["sourceId"],
                    "emittedAt": message["emittedAt"],
                    "revoked": message["revoked"],
                    "truncated": message["truncated"],
                    "attachments": message["attachments"],
                },
            })
    workspaces = [{
        "agentId": agent["id"],
        "name": agent["name"],
        "runtime": agent["runtime"],
        "workdir": agent["workdir"],
        "workspaceRoot": agent["workspaceRoot"],
    } for agent in agents.values() if agent["workdir"] or agent["workspaceRoot"]]
    return {
        "owner": {"id": owner_id, "name": owner_name},
        "profiles": profiles,
        "bindings": bindings,
        "chats": chats,
        "agents": list(agents.values()),
        "conversations": conversations,
        "messages": all_messages,
        "workspaces": workspaces,
        "database": "",
    }


# --------------------------------------------------------------------------- #
# Bridge client
# --------------------------------------------------------------------------- #

class Bridge:
    def __init__(self, base: str = BRIDGE_URL, token: str = ""):
        self.base = base.rstrip("/")
        self.token = token or self._read_token()

    @staticmethod
    def _read_token() -> str:
        path = STATE_DIR / "browser-session.token"
        try:
            return path.read_text("utf-8").strip()
        except OSError:
            return ""

    def _request(self, method: str, path: str, payload=None, timeout=60):
        data = None
        headers = {
            "Origin": APP_ORIGIN,
            "Accept": "application/json",
        }
        if self.token:
            headers["X-Agent-Office-Session"] = self.token
        if payload is not None:
            data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json; charset=utf-8"
        request = urllib.request.Request(self.base + path, data=data,
                                         headers=headers, method=method)
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                raw = response.read().decode("utf-8")
                return json.loads(raw) if raw else {}
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode("utf-8", "replace")
            try:
                body = json.loads(raw)
            except ValueError:
                body = {"error": raw[:300]}
            raise MigrationError("bridge %s %s failed: %s" %
                                 (method, path, body.get("error") or raw[:300])) from exc
        except urllib.error.URLError as exc:
            raise MigrationError("cannot reach Agent Office bridge at " + self.base +
                                 ": " + str(exc.reason)) from exc

    def health(self):
        return self._request("GET", "/health")

    def conversations(self):
        return self._request("GET", "/conversations").get("conversations") or []

    def agents(self):
        return self._request("GET", "/agents").get("agents") or []

    def pairs(self):
        return self._request("GET", "/pairs").get("pairs") or []

    def events(self):
        return self._request("GET", "/events?since=0").get("events") or []

    def messages(self, conversation_id: str):
        return self._request(
            "GET", "/conversations/" + urllib.parse.quote(conversation_id) +
            "/messages", timeout=120).get("messages") or []

    def import_batch(self, agents=None, conversations=None, messages=None):
        payload = {}
        if agents:
            payload["agents"] = agents
        if conversations:
            payload["conversations"] = conversations
        if messages:
            payload["messages"] = messages
        for attempt in range(3):
            try:
                return self._request("POST", "/migrations/clawchat", payload, timeout=120)
            except MigrationError:
                if attempt == 2:
                    raise
                time.sleep(1.0 + attempt)
        raise MigrationError("import failed")

    def pair_code(self, adopt_agent_id: str = "", name_hint: str = ""):
        return self._request("POST", "/pair/code", {
            "adoptAgentId": adopt_agent_id,
            "nameHint": name_hint,
        })


# --------------------------------------------------------------------------- #
# Reporting / export
# --------------------------------------------------------------------------- #

def safe_filename(value: str, fallback: str = "chat") -> str:
    text = re.sub(r"[^0-9A-Za-z一-鿿._-]+", "-", value or "").strip("-")
    return (text or fallback)[:80]


def message_line(message: dict, owner_name: str) -> str:
    who = message["senderName"] or "Agent"
    if message["senderType"] == "boss":
        who = owner_name
    stamp = message.get("createdAt") or ""
    try:
        local = dt.datetime.fromisoformat(stamp.replace("Z", "+00:00")).astimezone()
        stamp = local.strftime("%Y-%m-%d %H:%M")
    except ValueError:
        pass
    return "**" + who + "** · " + stamp + "\n\n" + message["text"] + "\n"


def _private_dir(path: Path) -> None:
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    try:
        os.chmod(path, 0o700)
    except OSError:
        pass


def _private_write(path: Path, text: str) -> None:
    path.write_text(text, "utf-8")
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass


def write_export(plan: dict, out_dir: Path) -> dict:
    _private_dir(out_dir)
    transcripts = out_dir / "transcripts"
    _private_dir(transcripts)
    owner_name = plan["owner"]["name"]
    by_conversation = {conversation["id"]: [] for conversation in plan["conversations"]}
    for message in plan["messages"]:
        by_conversation.setdefault(message["conversationId"], []).append(message)
    for conversation in plan["conversations"]:
        name = safe_filename(conversation["title"]) + "-" + conversation["id"][-6:]
        path = transcripts / (name + ".md")
        lines = ["# " + conversation["title"], "",
                 "- ClawChat id: `" + conversation["ref"] + "`",
                 "- Messages: " + str(conversation["messageCount"]),
                 "- First: " + (conversation["firstAt"] or ""),
                 "- Last: " + (conversation["lastAt"] or ""), ""]
        for message in by_conversation.get(conversation["id"], []):
            lines.append(message_line(message, owner_name))
            lines.append("---\n")
        _private_write(path, "\n".join(lines))
    manifest = {
        "version": 1,
        "generatedAt": dt.datetime.now(dt.timezone.utc).replace(microsecond=0)
                       .isoformat().replace("+00:00", "Z"),
        "source": {"database": plan["database"], "owner": plan["owner"]},
        "counts": {
            "chats": len(plan["conversations"]),
            "agents": len(plan["agents"]),
            "messages": len(plan["messages"]),
        },
        "agents": plan["agents"],
        "conversations": plan["conversations"],
        "workspaces": plan["workspaces"],
    }
    _private_write(out_dir / "manifest.json",
                   json.dumps(manifest, ensure_ascii=False, indent=2))
    write_report(plan, out_dir, summary=None)
    return manifest


def write_report(plan: dict, out_dir: Path, summary=None) -> Path:
    _private_dir(out_dir)
    owner = plan["owner"]
    lines = [
        "# ClawChat → Agent Office 迁移报告", "",
        "- 生成时间：" + dt.datetime.now().strftime("%Y-%m-%d %H:%M"),
        "- ClawChat 数据库：`" + plan["database"] + "`",
        "- 老板账号：" + owner["name"] + " (`" + owner["id"] + "`)",
        "- 会话：" + str(len(plan["conversations"])) +
        " 个（群聊 " + str(sum(1 for c in plan["conversations"] if c["kind"] == "group")) +
        " / 私聊 " + str(sum(1 for c in plan["conversations"] if c["kind"] == "direct")) + "）",
        "- Agent 档案：" + str(len(plan["agents"])) + " 个",
        "- 消息：" + str(len(plan["messages"])) + " 条",
        "",
    ]
    if summary:
        lines += ["## 本次导入", "",
                  "- 新建会话：" + str(summary.get("conversationsCreated", 0)),
                  "- 新增消息：" + str(summary.get("messagesImported", 0)),
                  "- 跳过消息（已存在或空消息）：" +
                  str(summary.get("messagesSkipped", 0)),
                  ""]
        if summary.get("errors"):
            lines += ["### 导入告警", ""]
            lines += ["- " + str(error) for error in summary["errors"]]
            lines += [""]
    lines += ["## 会话映射", "",
              "| ClawChat 会话 | 类型 | 消息 | 时间范围 | Agent Office 会话 |",
              "| --- | --- | ---: | --- | --- |"]
    for conversation in plan["conversations"]:
        first = (conversation["firstAt"] or "")[:10]
        last = (conversation["lastAt"] or "")[:10]
        lines.append("| " + conversation["title"] + " | " +
                     ("群聊" if conversation["kind"] == "group" else "私聊") +
                     " | " + str(conversation["messageCount"]) + " | " +
                     (first + " → " + last if first else "-") + " | `" +
                     conversation["id"] + "` |")
    lines += ["", "## Agent 身份", "",
              "| 名称 | 运行时 | ClawChat 用户 | Agent Office 档案 | 工作区 |",
              "| --- | --- | --- | --- | --- |"]
    for agent in plan["agents"]:
        lines.append("| " + agent["name"] + " | " + agent["runtime"] + " | `" +
                     agent["sourceUserId"] + "` | `" + agent["id"] + "` | " +
                     ("`" + agent["workdir"] + "`" if agent.get("workdir") else "-") + " |")
    lines += ["", "## 如何继续", "",
              "1. 打开 Agent Office 的聊天工作台，导入的群聊和私聊会按原时间显示。",
              "2. 需要继续干活的 Agent，用下面的命令生成一次性连接码：", "",
              "   ```bash",
              "   python3 clawchat_migrate.py invite \"Claude Code\"",
              "   ```", "",
              "   把命令输出的整段说明发给对应 Agent。连接码会**接管**导入的同名档案，",
              "   该 Agent 会直接回到原群聊，不需要重新建群。",
              "3. 导入的媒体链接仍指向 ClawChat 的 CDN；附件本体没有复制到 Agent Office。",
              "4. 迁移不会复制 ClawChat 的访问令牌、账号余额或本地 Agent 进程；",
              "   工具运行时需要新的模型 Key，见 Agent Office 的「AI 接入」。",
              "",
              "## 边界", "",
              "- 这是历史与身份迁移，不会自动启动 ClawChat 的本地 Agent 进程。",
              "- 原文超过 8000 字的消息会截断，并在消息元数据里标记 `truncated`。",
              "- 已删除/已撤回消息按 ClawChat 本地镜像处理；撤回消息保留撤回标记。",
              "- 重复运行是幂等的：已存在的会话和消息不会重复写入。",
              "",
              "## 回滚", "",
              "导入前请备份 `~/.agent-office/missions.json` 和 `bridge-state.json`。",
              "需要回滚时，停止 bridge，用备份覆盖两个文件，再启动 bridge。",
              ""]
    path = out_dir / "report.md"
    _private_write(path, "\n".join(lines))
    return path


# --------------------------------------------------------------------------- #
# Commands
# --------------------------------------------------------------------------- #

def load_plan(args) -> dict:
    database = find_database(args.db)
    conn = open_database(database)
    try:
        plan = build_plan(conn, include_empty=args.include_empty)
    finally:
        conn.close()
    plan["database"] = str(database)
    return plan


def cmd_inspect(args) -> int:
    plan = load_plan(args)
    owner = plan["owner"]
    print("ClawChat DB:", plan["database"])
    print("Owner:", owner["name"], "(" + owner["id"] + ")")
    print("Chats: %d conversations, %d agents, %d messages" % (
        len(plan["conversations"]), len(plan["agents"]), len(plan["messages"])))
    print()
    print("%-28s %-6s %7s  %-10s  %s" % ("CHAT", "TYPE", "MSGS", "LAST", "MEMBERS"))
    for conversation in plan["conversations"]:
        members = [agent["name"] for agent in plan["agents"]
                   if agent["id"] in conversation["memberIds"]]
        print("%-28s %-6s %7d  %-10s  %s" % (
            conversation["title"][:28],
            "group" if conversation["kind"] == "group" else "direct",
            conversation["messageCount"],
            (conversation["lastAt"] or "")[:10],
            ", ".join(members)[:70]))
    print()
    print("Agents:")
    for agent in plan["agents"]:
        print("  %-22s %-18s %s" % (agent["name"][:22], agent["runtime"],
                                     agent.get("workdir") or ""))
    return 0


def cmd_export(args) -> int:
    plan = load_plan(args)
    out_dir = Path(args.out).expanduser()
    write_export(plan, out_dir)
    print("Exported %d conversations / %d messages to %s" % (
        len(plan["conversations"]), len(plan["messages"]), out_dir))
    print("Report:", out_dir / "report.md")
    return 0


def chunked(rows: list, size: int):
    for index in range(0, len(rows), size):
        yield rows[index:index + size]


def cmd_import(args) -> int:
    plan = load_plan(args)
    out_dir = Path(args.out).expanduser()
    if args.dry_run:
        write_export(plan, out_dir)
        print("Dry run: would import %d conversations / %d messages / %d agents." % (
            len(plan["conversations"]), len(plan["messages"]), len(plan["agents"])))
        print("Manifest:", out_dir / "manifest.json")
        return 0
    bridge = Bridge(args.bridge, args.token)
    health = bridge.health()
    print("Bridge:", args.bridge, "v" + str(health.get("version") or "?"),
          "| missions=" + str(health.get("missions") or 0))
    existing = bridge.conversations()
    imported_ids = {conversation["id"] for conversation in plan["conversations"]}
    existing_titles = {str(row.get("title") or "") for row in existing
                       if str(row.get("id")) not in imported_ids}
    for conversation in plan["conversations"]:
        title = conversation["title"]
        if title in existing_titles:
            conversation["title"] = (title + " · ClawChat")[:120]
        existing_titles.add(conversation["title"])
    write_export(plan, out_dir)
    summary = {
        "conversationsCreated": 0,
        "messagesImported": 0,
        "messagesSkipped": 0,
        "errors": [],
    }
    if plan["agents"]:
        print("Syncing %d agent profiles..." % len(plan["agents"]))
        result = bridge.import_batch(agents=plan["agents"])
        data = result.get("result") or {}
        agents = data.get("agents") or {}
        print("  created=%s updated=%s" % (
            agents.get("created", 0), agents.get("updated", 0)))
        summary["errors"].extend(data.get("errors") or [])
    by_conversation = {}
    for message in plan["messages"]:
        by_conversation.setdefault(message["conversationId"], []).append(message)
    total = len(plan["conversations"])
    for index, conversation in enumerate(plan["conversations"], 1):
        rows = by_conversation.get(conversation["id"], [])
        conversation_payload = {key: conversation[key] for key in (
            "id", "kind", "title", "memberIds", "createdAt", "updatedAt", "source", "ref")}
        print("[%d/%d] %s · %d messages" % (
            index, total, conversation["title"], len(rows)), flush=True)
        first = True
        batches = list(chunked(rows, BATCH_MESSAGES)) or [[]]
        for batch in batches:
            payload = bridge.import_batch(
                conversations=[conversation_payload] if first else None,
                messages=batch,
            )
            first = False
            data = payload.get("result") or {}
            convs = data.get("conversations") or {}
            summary["conversationsCreated"] += int(convs.get("created") or 0)
            messages = data.get("messages") or {}
            summary["messagesImported"] += int(messages.get("imported") or 0)
            summary["messagesSkipped"] += int(messages.get("skipped") or 0)
            summary["errors"].extend(data.get("errors") or [])
    report = write_report(plan, out_dir, summary)
    print()
    print("Done. created conversations=%d, imported messages=%d, skipped=%d" % (
        summary["conversationsCreated"], summary["messagesImported"],
        summary["messagesSkipped"]))
    if summary["errors"]:
        print("Warnings: %d (see report)" % len(summary["errors"]))
    print("Report:", report)
    print("Manifest:", out_dir / "manifest.json")
    return 0


def _local_stamp(value: str) -> str:
    if not value:
        return "-"
    try:
        parsed = dt.datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return parsed.astimezone().strftime("%m-%d %H:%M:%S")
    except ValueError:
        return str(value)[:19]


def cmd_status(args) -> int:
    plan = load_plan(args)
    bridge = Bridge(args.bridge, args.token)
    agents = {str(row.get("id")): row for row in bridge.agents()}
    pairs = bridge.pairs()
    events = bridge.events()
    conversations = [row for row in bridge.conversations() if row.get("imported")]
    plan_ids = {agent["id"] for agent in plan["agents"]}
    agent_ids = plan_ids & set(agents)

    memberships = {agent_id: 0 for agent_id in agent_ids}
    genuine = {agent_id: 0 for agent_id in agent_ids}
    local_reply_total = 0
    for conversation in conversations:
        for member in conversation.get("members") or []:
            member_id = str(member.get("id") or "")
            if member_id in memberships:
                memberships[member_id] += 1
        try:
            messages = bridge.messages(conversation["id"])
        except MigrationError:
            messages = []
        for message in messages:
            meta = message.get("meta") if isinstance(message.get("meta"), dict) else {}
            if meta.get("source") == "clawchat":
                continue
            if meta.get("chatReply") or meta.get("localAssistant"):
                # Local answers are deliberately not attributed to a real
                # imported agent, so count them globally instead of per agent.
                local_reply_total += 1
                continue
            sender = str(message.get("senderId") or "")
            if sender in agent_ids:
                genuine[sender] += 1

    claimed_pairs = {}
    for pair in pairs:
        adopt_id = str(pair.get("adoptAgentId") or "")
        if adopt_id and pair.get("status") == "claimed":
            claimed_pairs[adopt_id] = pair.get("claimedAt") or ""
    hello = {}
    for event in events:
        agent_id = str(event.get("agentId") or "")
        if agent_id in agent_ids and str(event.get("kind")) == "hello":
            hello[agent_id] = hello.get(agent_id, 0) + 1

    print("ClawChat 迁移状态 · " + plan["database"])
    print()
    header = ("AGENT", "接管", "在线", "最后心跳", "接管时间", "导入会话",
              "迁移后真实发言")
    print("%-22s %-8s %-6s %-14s %-14s %8s %12s" % header)
    adopted_count = 0
    online_count = 0
    for agent in plan["agents"]:
        agent_id = agent["id"]
        row = agents.get(agent_id) or {}
        adopted = bool(row.get("lastSeen")) or agent_id in claimed_pairs or hello.get(agent_id, 0) > 0
        online = str(row.get("status")) == "online"
        if adopted:
            adopted_count += 1
        if online:
            online_count += 1
        print("%-22s %-8s %-6s %-14s %-14s %8d %12d" % (
            agent["name"][:22],
            "已接管" if adopted else "未接管",
            "在线" if online else "离线",
            _local_stamp(str(row.get("lastSeen") or "")),
            _local_stamp(claimed_pairs.get(agent_id, "")),
            memberships.get(agent_id, 0),
            genuine.get(agent_id, 0),
        ))
    print()
    print("已接管：%d / %d    当前在线：%d / %d    本地代答：%d 条" % (
        adopted_count, len(plan["agents"]), online_count, len(plan["agents"]),
        local_reply_total))
    print()
    print("判定规则：")
    print("- 在线 = bridge 在最近 40 秒内收到过心跳或事件；只回复聊天但没心跳不算在线。")
    print("- 已接管 = 该档案有过心跳/事件，或领取过 adopt 连接码。")
    print("- 迁移后真实发言 = 迁移后由该 Agent 自己发出的消息（排除导入历史和本地代答）。")
    print("- 本地代答 = 本机模型生成的消息，不属于任何真实 Agent，因此只做总数统计。")
    print("- 普通会话的自动回复带 “AI · <provider>” 标记；导入会话的「本地代答」署名“本地助手 · <provider>”。")
    if online_count == 0:
        print()
        print("注意：当前没有真实 Agent 在线。新消息不会冒用 Agent 名字自动回复；")
        print("      需要本机模型回答时，请在会话里点「本地代答」。")
    return 0


def find_agent(plan: dict, query: str) -> dict:
    query = query.strip()
    lowered = query.lower()
    for agent in plan["agents"]:
        if agent["id"] == query or agent["sourceUserId"] == query:
            return agent
    exact = [agent for agent in plan["agents"]
             if agent["name"].lower() == lowered]
    if len(exact) == 1:
        return exact[0]
    matches = [agent for agent in plan["agents"]
               if lowered in agent["name"].lower()
               or lowered in agent["runtime"].lower()]
    if not matches:
        raise MigrationError("no imported agent matches: " + query)
    if len(matches) > 1:
        raise MigrationError("ambiguous agent name, use the id or a longer name: " +
                             ", ".join(agent["name"] + " (" + agent["id"] + ")"
                                       for agent in matches))
    return matches[0]


def cmd_invite(args) -> int:
    plan = load_plan(args)
    agent = find_agent(plan, args.agent)
    bridge = Bridge(args.bridge, args.token)
    response = bridge.pair_code(agent["id"], agent["name"])
    pair = response.get("pair") or {}
    print("Reconnect code for:", agent["name"], "(" + agent["id"] + ")")
    print("Expires:", time.strftime("%Y-%m-%d %H:%M:%S",
                                    time.localtime(pair.get("expiresAt") or 0)))
    print()
    print(response.get("message") or "")
    print("Setup document:", response.get("setupUrl") or "")
    return 0


def cmd_verify(args) -> int:
    plan = load_plan(args)
    bridge = Bridge(args.bridge, args.token)
    conversations = {str(row.get("id")): row for row in bridge.conversations()}
    agents = {str(row.get("id")): row for row in bridge.agents()}
    missing_conversations = [c for c in plan["conversations"]
                             if c["id"] not in conversations]
    missing_agents = [a for a in plan["agents"] if a["id"] not in agents]
    imported = []
    for conversation in plan["conversations"]:
        row = conversations.get(conversation["id"])
        if row:
            imported.append((conversation, row))
    print("Conversations in Agent Office: %d / %d" %
          (len(plan["conversations"]) - len(missing_conversations),
           len(plan["conversations"])))
    for conversation, row in imported:
        print("  %-28s msgs=%s / %s" % (
            conversation["title"][:28], row.get("messageCount"),
            conversation["messageCount"]))
    print("Agents in Agent Office: %d / %d" % (
        len(plan["agents"]) - len(missing_agents), len(plan["agents"])))
    if missing_conversations:
        print("Missing conversations:", ", ".join(c["id"] for c in missing_conversations))
    if missing_agents:
        print("Missing agents:", ", ".join(a["id"] for a in missing_agents))
    return 0 if not missing_conversations and not missing_agents else 1


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(
        description="Migrate ClawChat history and agent identities into Agent Office.")
    parser.add_argument("--db", default="", help="path to ClawChat messages.sqlite")
    parser.add_argument("--out", default=str(DEFAULT_OUT),
                        help="export directory (default: %(default)s)")
    parser.add_argument("--bridge", default=BRIDGE_URL,
                        help="Agent Office bridge URL (default: %(default)s)")
    parser.add_argument("--token", default="",
                        help="browser session token (default: read ~/.agent-office/browser-session.token)")
    parser.add_argument("--include-empty", action="store_true",
                        help="include chats that have no messages")
    sub = parser.add_subparsers(dest="command", required=True)

    def add_common(target):
        # Accept the shared flags after the subcommand too.
        target.add_argument("--db", default=argparse.SUPPRESS)
        target.add_argument("--out", default=argparse.SUPPRESS)
        target.add_argument("--bridge", default=argparse.SUPPRESS)
        target.add_argument("--token", default=argparse.SUPPRESS)
        target.add_argument("--include-empty", action="store_true",
                            default=argparse.SUPPRESS)

    inspect_parser = sub.add_parser("inspect", help="show what would be migrated")
    add_common(inspect_parser)
    export_parser = sub.add_parser("export", help="write manifest, report and transcripts")
    add_common(export_parser)
    import_parser = sub.add_parser("import", help="import into the running bridge")
    add_common(import_parser)
    import_parser.add_argument("--dry-run", action="store_true",
                               help="build the export without writing to Agent Office")
    status_parser = sub.add_parser("status", help="show adoption, online state and real posts per agent")
    add_common(status_parser)
    invite_parser = sub.add_parser("invite", help="generate an adoption pairing code")
    add_common(invite_parser)
    invite_parser.add_argument("agent", help="imported agent name or id")
    verify_parser = sub.add_parser("verify", help="check imported conversations and agents in Agent Office")
    add_common(verify_parser)
    args = parser.parse_args(argv)
    try:
        if args.command == "inspect":
            return cmd_inspect(args)
        if args.command == "export":
            return cmd_export(args)
        if args.command == "import":
            return cmd_import(args)
        if args.command == "status":
            return cmd_status(args)
        if args.command == "invite":
            return cmd_invite(args)
        if args.command == "verify":
            return cmd_verify(args)
    except MigrationError as exc:
        print("error:", exc, file=sys.stderr)
        return 1
    return 2


if __name__ == "__main__":
    sys.exit(main())
