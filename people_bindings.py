#!/usr/bin/env python3
"""agent-office「人 ↔ 助手」绑定层（Office 原生，无 ClawChat 依赖）。

每个 agent 绑定一名真实同事；助手把「要本人拍板的事」变成 handoff，
同事在 Office 页面输入一次性确认码 → 记下"谁/何时/原话/哪张卡"。

三条硬规则由代码拒绝：
  R1 显示名必须是「<同事名> 的助手」——防伪装成本人。
  R2 确认必须带该 handoff 的有效确认码（一码一卡、默认 30 分钟、用后即废）；
     飞哥可用 relayed=True 代答，method=relayed，证明力降级。
  R3 有 pending / expired 的 handoff，任务不许置 completed。

存储：独立 SQLite（默认 state_dir/people.db），纯标准库。
"""
from __future__ import annotations

import datetime
import functools
import hashlib
import hmac
import json
import secrets
import sqlite3
import threading
from pathlib import Path

_LOCK = threading.RLock()

AUTHORITIES = ("L0", "L1", "L2", "L3")
AUTHORITY_MEANING = {
    "L0": "只读：可查资料、给建议，不得对外发言",
    "L1": "只提案：可出草案，所有对外动作要人确认",
    "L2": "可执行但需本人确认：承诺类走 handoff（默认）",
    "L3": "已授权代办：授权范围内可自决，超范围回落 L2",
}
HANDOFF_KINDS = ("decide", "quote", "spend", "invite", "login", "deliver")
BLOCKING = ("pending", "expired")
ASSISTANT_SUFFIX = " 的助手"
CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"   # 去 0/1/I/O，防看错
CODE_TTL_MINUTES = 30
HANDOFF_TTL_HOURS = 24
TABLES = ("people", "bindings", "task_links", "handoffs", "confirmations")


class RuleViolation(Exception):
    def __init__(self, code: str, detail: str = ""):
        super().__init__(code + (f": {detail}" if detail else ""))
        self.code = code
        self.detail = detail


def now_dt():
    return datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0)


def iso(dt):
    return dt.isoformat().replace("+00:00", "Z")


def now_iso():
    return iso(now_dt())


def new_id(prefix):
    return f"{prefix}-{secrets.token_hex(6)}"


def _hash(text):
    return hashlib.sha256(str(text).encode("utf-8")).hexdigest()


SCHEMA = """
CREATE TABLE IF NOT EXISTS people (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE,
    title      TEXT DEFAULT '',
    org        TEXT DEFAULT '',
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS bindings (
    id           TEXT PRIMARY KEY,
    person_id    TEXT NOT NULL REFERENCES people(id),
    agent_id     TEXT NOT NULL,
    display_name TEXT NOT NULL,
    authority    TEXT NOT NULL,
    channels     JSON DEFAULT '{}',
    active       INTEGER DEFAULT 1,
    created_at   TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_bind_agent ON bindings(agent_id) WHERE active=1;
CREATE TABLE IF NOT EXISTS task_links (
    task_id    TEXT NOT NULL,
    binding_id TEXT NOT NULL REFERENCES bindings(id),
    role       TEXT DEFAULT '',
    PRIMARY KEY (task_id, binding_id)
);
CREATE TABLE IF NOT EXISTS handoffs (
    id            TEXT PRIMARY KEY,
    binding_id    TEXT NOT NULL REFERENCES bindings(id),
    task_id       TEXT NOT NULL,
    kind          TEXT NOT NULL,
    question      TEXT NOT NULL,
    options       JSON DEFAULT '[]',
    status        TEXT NOT NULL DEFAULT 'pending',
    sent_at       TEXT NOT NULL,
    expires_at    TEXT NOT NULL,
    resolved_at   TEXT,
    code_hash     TEXT DEFAULT '',
    code_expires  TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_handoff_task ON handoffs(task_id, status);
CREATE TABLE IF NOT EXISTS confirmations (
    id             TEXT PRIMARY KEY,
    handoff_id     TEXT NOT NULL REFERENCES handoffs(id),
    task_id        TEXT NOT NULL,
    person_id      TEXT NOT NULL,
    method         TEXT NOT NULL,        -- office_code | relayed
    quote          TEXT DEFAULT '',
    code_hash_used TEXT DEFAULT '',
    relayed_by     TEXT DEFAULT '',
    at             TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_conf_task ON confirmations(task_id);
"""


def connect(db_path=None):
    path = Path(db_path) if db_path else Path.home() / ".agent-office" / "people.db"
    path.parent.mkdir(parents=True, exist_ok=True)
    # bridge 是 ThreadingHTTPServer：每个请求一个线程，连接必须跨线程复用，
    # 由模块级 RLock 串行化（sqlite3 单连接多线程写入需要外部互斥）。
    conn = sqlite3.connect(str(path), check_same_thread=False, timeout=5.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA busy_timeout=5000")
    conn.executescript(SCHEMA)
    conn.commit()
    return conn


# --------------------------------------------------------------------------- #
# 人 / 绑定
# --------------------------------------------------------------------------- #

def create_person(conn, name, title="", org=""):
    name = str(name or "").strip()
    if not name:
        raise RuleViolation("person_name_required")
    pid = new_id("per")
    try:
        conn.execute("INSERT INTO people(id,name,title,org,created_at) VALUES (?,?,?,?,?)",
                     (pid, name, title, org, now_iso()))
    except sqlite3.IntegrityError:
        raise RuleViolation("person_already_exists", name)
    conn.commit()
    return get_person(conn, pid)


def get_person(conn, person_id):
    row = conn.execute("SELECT * FROM people WHERE id=?", (person_id,)).fetchone()
    if not row:
        raise RuleViolation("person_not_found", str(person_id))
    return dict(row)


def list_people(conn):
    return [dict(r) for r in conn.execute("SELECT * FROM people ORDER BY name")]


def assistant_name(person_name):
    return f"{person_name}{ASSISTANT_SUFFIX}"


def check_display_name(display_name, person_name):
    name = str(display_name or "").strip()
    if not name.endswith(ASSISTANT_SUFFIX) or name == person_name.strip():
        raise RuleViolation("display_name_must_mark_assistant", name)


def create_binding(conn, person_id, agent_id, authority="L2",
                   channels=None, display_name=None):
    person = get_person(conn, person_id)
    agent_id = str(agent_id or "").strip()
    if not agent_id:
        raise RuleViolation("agent_id_required")
    if authority not in AUTHORITIES:
        raise RuleViolation("invalid_authority", str(authority))
    name = display_name or assistant_name(person["name"])
    check_display_name(name, person["name"])
    bid = new_id("bnd")
    try:
        conn.execute(
            "INSERT INTO bindings(id,person_id,agent_id,display_name,authority,"
            "channels,active,created_at) VALUES (?,?,?,?,?,?,1,?)",
            (bid, person["id"], agent_id, name, authority,
             json.dumps(channels or {}, ensure_ascii=False), now_iso()))
    except sqlite3.IntegrityError:
        raise RuleViolation("agent_already_bound", agent_id)
    conn.commit()
    return get_binding(conn, bid)


def get_binding(conn, binding_id):
    row = conn.execute("SELECT * FROM bindings WHERE id=?", (binding_id,)).fetchone()
    if not row:
        raise RuleViolation("binding_not_found", str(binding_id))
    out = dict(row)
    out["channels"] = json.loads(out.get("channels") or "{}")
    return out


def list_bindings(conn, active_only=True):
    sql = ("SELECT b.*, p.name AS person_name FROM bindings b "
           "JOIN people p ON p.id=b.person_id")
    if active_only:
        sql += " WHERE b.active=1"
    out = []
    for row in conn.execute(sql + " ORDER BY p.name"):
        item = dict(row)
        item["channels"] = json.loads(item.get("channels") or "{}")
        out.append(item)
    return out


def set_authority(conn, binding_id, authority):
    if authority not in AUTHORITIES:
        raise RuleViolation("invalid_authority", str(authority))
    conn.execute("UPDATE bindings SET authority=? WHERE id=?", (authority, binding_id))
    conn.commit()
    return get_binding(conn, binding_id)


# --------------------------------------------------------------------------- #
# 任务 ↔ 绑定
# --------------------------------------------------------------------------- #

def attach_task(conn, task_id, binding_id, role=""):
    get_binding(conn, binding_id)
    conn.execute("INSERT OR REPLACE INTO task_links(task_id,binding_id,role) VALUES (?,?,?)",
                 (task_id, binding_id, role))
    conn.commit()


def who(conn, task_id):
    expire_handoffs(conn)
    rows = conn.execute(
        "SELECT b.*, p.name AS person_name, p.title AS person_title, l.role AS task_role "
        "FROM task_links l JOIN bindings b ON b.id=l.binding_id "
        "JOIN people p ON p.id=b.person_id WHERE l.task_id=?", (task_id,)).fetchall()
    members = []
    for row in rows:
        b = dict(row)
        pending = conn.execute(
            "SELECT COUNT(*) c FROM handoffs WHERE binding_id=? AND task_id=? "
            "AND status IN ('pending','expired')", (b["id"], task_id)).fetchone()["c"]
        members.append({
            "person": b["person_name"], "personTitle": b["person_title"],
            "agent": b["agent_id"], "displayName": b["display_name"],
            "authority": b["authority"],
            "authorityMeaning": AUTHORITY_MEANING[b["authority"]],
            "pendingHandoffs": pending, "role": b["task_role"],
        })
    return {
        "taskId": task_id,
        "members": members,
        "pendingCount": sum(m["pendingHandoffs"] for m in members),
        "waitingOn": [m["person"] for m in members if m["pendingHandoffs"]],
    }


# --------------------------------------------------------------------------- #
# handoff + 确认码
# --------------------------------------------------------------------------- #

def create_handoff(conn, binding_id, task_id, kind, question, options=None,
                   ttl_hours=HANDOFF_TTL_HOURS):
    binding = get_binding(conn, binding_id)
    if kind not in HANDOFF_KINDS:
        raise RuleViolation("invalid_handoff_kind", str(kind))
    if binding["authority"] == "L0":
        raise RuleViolation("authority_l0_cannot_request_commitment")
    q = str(question or "").strip()
    if not q:
        raise RuleViolation("handoff_question_required")
    hid = new_id("hof")
    sent = now_dt()
    conn.execute(
        "INSERT INTO handoffs(id,binding_id,task_id,kind,question,options,status,"
        "sent_at,expires_at) VALUES (?,?,?,?,?,?,'pending',?,?)",
        (hid, binding_id, task_id, kind, q,
         json.dumps(list(options or []), ensure_ascii=False),
         iso(sent), iso(sent + datetime.timedelta(hours=ttl_hours))))
    # 自动建任务链接：这样 /tasks/<id>/who 立刻能回答"卡在谁身上"
    conn.execute("INSERT OR IGNORE INTO task_links(task_id,binding_id,role) "
                 "VALUES (?,?,'')", (task_id, binding_id))
    conn.commit()
    return get_handoff(conn, hid)


def get_handoff(conn, handoff_id):
    row = conn.execute("SELECT * FROM handoffs WHERE id=?", (handoff_id,)).fetchone()
    if not row:
        raise RuleViolation("handoff_not_found", str(handoff_id))
    out = dict(row)
    out["options"] = json.loads(out.get("options") or "[]")
    return out


def list_handoffs(conn, task_id=None, status=None):
    expire_handoffs(conn)
    sql = ("SELECT h.*, p.name AS person_name, b.display_name, b.agent_id, b.authority "
           "FROM handoffs h JOIN bindings b ON b.id=h.binding_id "
           "JOIN people p ON p.id=b.person_id WHERE 1=1")
    args = []
    if task_id:
        sql += " AND h.task_id=?"; args.append(task_id)
    if status:
        sql += " AND h.status=?"; args.append(status)
    out = []
    for row in conn.execute(sql + " ORDER BY h.sent_at DESC", args):
        item = dict(row)
        item["options"] = json.loads(item.get("options") or "[]")
        item.pop("code_hash", None)          # 绝不下发哈希
        item.pop("code_expires", None)
        out.append(item)
    return out


def issue_code(conn, handoff_id, ttl_minutes=CODE_TTL_MINUTES):
    """生成一次性确认码（8 位，去 0/1/I/O）。明文只返回这一次，库里只存哈希。"""
    expire_handoffs(conn)
    h = get_handoff(conn, handoff_id)
    if h["status"] != "pending":
        raise RuleViolation("handoff_not_pending", h["status"])
    code = "".join(secrets.choice(CODE_ALPHABET) for _ in range(8))
    expires = now_dt() + datetime.timedelta(minutes=ttl_minutes)
    conn.execute("UPDATE handoffs SET code_hash=?, code_expires=? WHERE id=?",
                 (_hash(code), iso(expires), handoff_id))
    conn.commit()
    return {"handoffId": handoff_id, "code": code,
            "expiresAt": iso(expires), "person": get_person(
                conn, get_binding(conn, h["binding_id"])["person_id"])["name"]}


def resolve_handoff(conn, handoff_id, code="", result="confirmed", quote="",
                    relayed=False, relayed_by="", at=None):
    h = get_handoff(conn, handoff_id)
    stamp = at or now_iso()
    if h["status"] == "pending" and h.get("expires_at") and h["expires_at"] <= stamp:
        conn.execute("UPDATE handoffs SET status='expired', resolved_at=? WHERE id=?",
                     (stamp, handoff_id))
        conn.commit()
        raise RuleViolation("handoff_expired", h.get("expires_at", ""))
    if h["status"] != "pending":
        raise RuleViolation("handoff_not_pending", h["status"])
    if result not in ("confirmed", "declined"):
        raise RuleViolation("invalid_result", str(result))
    binding = get_binding(conn, h["binding_id"])
    person = get_person(conn, binding["person_id"])

    if relayed:
        if not str(relayed_by or "").strip():
            raise RuleViolation("relayed_by_required")
        method, used = "relayed", ""
    else:
        if not str(code or "").strip():
            raise RuleViolation("confirm_code_required")
        if not h["code_hash"]:
            raise RuleViolation("confirm_code_not_issued")
        if h["code_expires"] and h["code_expires"] < stamp:
            raise RuleViolation("confirm_code_expired")
        if not hmac.compare_digest(h["code_hash"], _hash(str(code).strip().upper())):
            raise RuleViolation("bad_confirm_code")
        method, used = "office_code", h["code_hash"][:12]

    cid = new_id("cfm")
    conn.execute(
        "INSERT INTO confirmations(id,handoff_id,task_id,person_id,method,quote,"
        "code_hash_used,relayed_by,at) VALUES (?,?,?,?,?,?,?,?,?)",
        (cid, handoff_id, h["task_id"], person["id"], method, quote, used,
         relayed_by if relayed else "", stamp))
    # 一码一卡：用掉即作废
    conn.execute("UPDATE handoffs SET status=?, resolved_at=?, code_hash='', "
                 "code_expires='' WHERE id=?", (result, stamp, handoff_id))
    conn.commit()
    return {"confirmationId": cid, "handoffId": handoff_id, "person": person["name"],
            "method": method, "result": result, "quote": quote, "at": stamp}


def expire_handoffs(conn, at=None):
    stamp = at or now_iso()
    cur = conn.execute(
        "UPDATE handoffs SET status='expired' WHERE status='pending' AND expires_at<?",
        (stamp,))
    conn.commit()
    return cur.rowcount


# --------------------------------------------------------------------------- #
# 闸门 + 证据
# --------------------------------------------------------------------------- #

def can_complete(conn, task_id):
    expire_handoffs(conn)
    rows = conn.execute(
        "SELECT status FROM handoffs WHERE task_id=? AND status IN ('pending','expired')",
        (task_id,)).fetchall()
    if not rows:
        return True, ""
    pending = sum(1 for r in rows if r["status"] == "pending")
    if pending:
        return False, f"pending_handoff:{pending}"
    return False, f"expired_handoff_needs_decision:{len(rows)}"


def list_confirmations(conn, task_id):
    rows = conn.execute(
        "SELECT c.*, p.name AS person_name FROM confirmations c "
        "JOIN people p ON p.id=c.person_id WHERE c.task_id=? ORDER BY c.at",
        (task_id,)).fetchall()
    return [dict(r) for r in rows]


def task_evidence(conn, task_id):
    expire_handoffs(conn)
    confs = list_confirmations(conn, task_id)
    open_rows = conn.execute(
        "SELECT h.id, h.kind, h.question, h.status, p.name AS person_name "
        "FROM handoffs h JOIN bindings b ON b.id=h.binding_id "
        "JOIN people p ON p.id=b.person_id "
        "WHERE h.task_id=? AND h.status IN ('pending','expired')",
        (task_id,)).fetchall()
    return {
        "taskId": task_id,
        "confirmed": [{"person": c["person_name"], "method": c["method"],
                       "quote": c["quote"], "at": c["at"]} for c in confs],
        "unconfirmed": [{"handoffId": r["id"], "person": r["person_name"],
                         "kind": r["kind"], "question": r["question"],
                         "status": r["status"]} for r in open_rows],
    }


# --------------------------------------------------------------------------- #
# 线程安全：bridge 的每个请求都在新线程里，统一串行化（RLock 可重入）
# --------------------------------------------------------------------------- #

def _serialized(fn):
    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        with _LOCK:
            return fn(*args, **kwargs)
    return wrapper


for _name in ("create_person", "get_person", "list_people", "create_binding",
              "get_binding", "list_bindings", "set_authority", "attach_task", "who",
              "create_handoff", "get_handoff", "list_handoffs", "issue_code",
              "resolve_handoff", "expire_handoffs", "can_complete",
              "list_confirmations", "task_evidence"):
    globals()[_name] = _serialized(globals()[_name])
