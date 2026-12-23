#!/usr/bin/env python3
"""Inline line-level annotations for main-session diff review (v1.96).

Pure file-backed storage under ``<session_dir>/annotations.json`` with 0600
atomic writes.  Callers (``agent_chat.py``) translate ``AnnotationError`` into
HTTP errors; sending is injected via ``send_fn`` so this module never imports
the bridge or agent_chat.
"""
from __future__ import annotations

import json
import os
import re
import secrets
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

STORE_NAME = "annotations.json"
STORE_VERSION = 1
MAX_ANNOTATIONS = 100
MAX_FILE_LENGTH = 500
MAX_LINE_CONTENT = 500
MAX_BODY_LENGTH = 2000
STATUSES = ("open", "sent", "resolved")
_DRIVE_RE = re.compile(r"^[A-Za-z]:")

_LOCK = threading.RLock()


class AnnotationError(RuntimeError):
    def __init__(self, message: str, code: str = "bad_request",
                 status: int = 400) -> None:
        super().__init__(str(message))
        self.code = str(code or "bad_request")
        self.status = int(status or 400)


def _utc_now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _store_path(session_dir: Any) -> Path:
    return Path(session_dir) / STORE_NAME


def _atomic_write_json(path: Path, payload: Dict[str, Any]) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(str(path.parent), 0o700)
    except OSError:
        pass
    fd, tmp = tempfile.mkstemp(prefix="." + path.name + ".", dir=str(path.parent))
    try:
        os.chmod(tmp, 0o600)
        with open(tmp, "w", encoding="utf-8") as handle:
            json.dump(payload, handle, ensure_ascii=False)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, str(path))
    finally:
        try:
            if os.path.exists(tmp):
                os.unlink(tmp)
        except OSError:
            pass


def _backup_corrupt(path: Path) -> None:
    stamp = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
    base = path.with_name(path.name + ".corrupt-" + stamp)
    target = base
    index = 1
    while target.exists():
        target = base.with_name(base.name + "-" + str(index))
        index += 1
    try:
        os.replace(str(path), str(target))
    except OSError:
        pass


def _load(session_dir: Any) -> List[Dict[str, Any]]:
    path = _store_path(session_dir)
    if not path.is_file():
        return []
    try:
        with open(path, "r", encoding="utf-8") as handle:
            data = json.load(handle)
        if not isinstance(data, dict) or not isinstance(data.get("annotations"), list):
            raise ValueError("invalid annotations store")
    except Exception:
        _backup_corrupt(path)
        return []
    return [row for row in data["annotations"] if isinstance(row, dict)]


def _save(session_dir: Any, rows: List[Dict[str, Any]]) -> None:
    _atomic_write_json(_store_path(session_dir), {
        "version": STORE_VERSION,
        "annotations": rows,
    })


def _counts(rows: List[Dict[str, Any]]) -> Dict[str, int]:
    return {
        "total": len(rows),
        "open": sum(1 for row in rows if row.get("status") == "open"),
        "sent": sum(1 for row in rows if row.get("status") == "sent"),
        "resolved": sum(1 for row in rows if row.get("status") == "resolved"),
    }


def _sorted_desc(rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    # Reverse first so stable sorting keeps newest-added first when timestamps
    # share the same whole-second value.
    ordered = list(reversed(rows))
    ordered.sort(key=lambda row: str(row.get("createdAt") or ""), reverse=True)
    return ordered


def _new_id(prefix: str, existing_ids: set) -> str:
    for _ in range(16):
        candidate = prefix + secrets.token_hex(6)
        if candidate not in existing_ids:
            return candidate
    return prefix + secrets.token_hex(6)


def _as_int(value: Any) -> Optional[int]:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float) and value.is_integer():
        return int(value)
    return None


def _clean_file(value: Any) -> str:
    if not isinstance(value, str):
        raise AnnotationError("文件路径必须是工作区内的相对路径", "invalid_file", 400)
    text = value.strip().replace("\\", "/")
    if not text or len(text) > MAX_FILE_LENGTH:
        raise AnnotationError("文件路径为空或超过 500 个字符", "invalid_file", 400)
    if "\x00" in text or text.startswith("/") or _DRIVE_RE.match(text):
        raise AnnotationError("文件路径必须是工作区内的相对路径", "invalid_file", 400)
    if any(part == ".." for part in text.split("/")):
        raise AnnotationError("文件路径不能跳出工作区", "invalid_file", 400)
    return text


def _clean_anchor(body: Dict[str, Any]) -> tuple:
    raw_line = body.get("line")
    line = _as_int(raw_line)
    if line is None or line < 1:
        raise AnnotationError("行号必须是大于等于 1 的整数", "invalid_line", 400)
    raw_end = body.get("lineEnd")
    if raw_end is None or raw_end == "":
        line_end = line
    else:
        line_end = _as_int(raw_end)
        if line_end is None or line_end < line:
            raise AnnotationError("结束行必须是大于等于起始行的整数", "invalid_line", 400)
    return line, line_end


def _clean_body(body: Dict[str, Any]) -> str:
    raw = body.get("body")
    text = raw.strip() if isinstance(raw, str) else ""
    if not text:
        raise AnnotationError("批注内容不能为空", "empty_body", 400)
    if len(text) > MAX_BODY_LENGTH:
        raise AnnotationError("批注内容不能超过 2000 个字符", "body_too_long", 400)
    return text


def list_annotations(session_dir: Any) -> Dict[str, Any]:
    with _LOCK:
        rows = _load(session_dir)
        ordered = _sorted_desc(rows)
        return {
            "ok": True,
            "annotations": ordered,
            "counts": _counts(rows),
        }


def add_annotation(session_dir: Any, body: Any) -> Dict[str, Any]:
    payload = body if isinstance(body, dict) else {}
    file_path = _clean_file(payload.get("file"))
    line, line_end = _clean_anchor(payload)
    raw_content = payload.get("lineContent")
    line_content = ("" if raw_content is None else str(raw_content)).strip()[:MAX_LINE_CONTENT]
    annotation_body = _clean_body(payload)
    with _LOCK:
        rows = _load(session_dir)
        if len(rows) >= MAX_ANNOTATIONS:
            raise AnnotationError(
                "每个会话最多保存 %d 条批注" % MAX_ANNOTATIONS,
                "annotation_limit", 409)
        existing = {str(row.get("id") or "") for row in rows}
        record = {
            "id": _new_id("ann-", existing),
            "file": file_path,
            "line": line,
            "lineEnd": line_end,
            "lineContent": line_content,
            "body": annotation_body,
            "status": "open",
            "createdAt": _utc_now(),
            "sentAt": "",
            "requestId": "",
        }
        rows.append(record)
        _save(session_dir, rows)
        return dict(record)


def _find(rows: List[Dict[str, Any]], annotation_id: Any) -> Optional[int]:
    target = str(annotation_id or "")
    if not target:
        return None
    for index, row in enumerate(rows):
        if str(row.get("id") or "") == target:
            return index
    return None


def resolve_annotation(session_dir: Any, annotation_id: Any) -> Dict[str, Any]:
    with _LOCK:
        rows = _load(session_dir)
        index = _find(rows, annotation_id)
        if index is None:
            raise AnnotationError("批注不存在", "not_found", 404)
        rows[index]["status"] = "resolved"
        _save(session_dir, rows)
        return dict(rows[index])


def delete_annotation(session_dir: Any, annotation_id: Any) -> Dict[str, Any]:
    with _LOCK:
        rows = _load(session_dir)
        index = _find(rows, annotation_id)
        if index is None:
            raise AnnotationError("批注不存在", "not_found", 404)
        removed = rows.pop(index)
        _save(session_dir, rows)
        return {"ok": True, "deleted": str(removed.get("id") or annotation_id)}


def _anchor_text(row: Dict[str, Any]) -> str:
    file_path = str(row.get("file") or "")
    line = _as_int(row.get("line")) or 0
    line_end = _as_int(row.get("lineEnd")) or line
    if line_end > line:
        return "%s:%d-%d" % (file_path, line, line_end)
    return "%s:%d" % (file_path, line)


def _compose_message(open_items: List[Dict[str, Any]]) -> str:
    blocks: List[str] = []
    for index, row in enumerate(open_items, 1):
        content = str(row.get("lineContent") or "").strip() or "（未提供）"
        blocks.append(
            "%d. %s\n   行内容：%s\n   批注：%s" % (
                index, _anchor_text(row), content, str(row.get("body") or "")))
    files = {str(row.get("file") or "") for row in open_items}
    return (
        "请根据以下行内批注修改（共 %d 条）：\n\n%s\n\n"
        "汇总：涉及 %d 个文件、%d 条批注。处理后请运行相关检查并汇报。" % (
            len(open_items), "\n\n".join(blocks), len(files), len(open_items)))


def _resolve_now(now: Any) -> str:
    if now is None:
        return _utc_now()
    if callable(now):
        return str(now())
    return str(now)


def send_annotations(session_dir: Any, session_id: str,
                     send_fn: Optional[Callable[[str, str, str], Any]] = None,
                     now: Any = None) -> Dict[str, Any]:
    if send_fn is None:
        raise RuntimeError("send_annotations requires send_fn")
    with _LOCK:
        rows = _load(session_dir)
        open_items = [row for row in rows if row.get("status") == "open"]
        if not open_items:
            raise AnnotationError("没有待发送的批注", "no_open_annotations", 400)
        open_items.sort(key=lambda row: (
            str(row.get("file") or ""),
            _as_int(row.get("line")) or 0,
            _as_int(row.get("lineEnd")) or 0,
            str(row.get("id") or ""),
        ))
        text = _compose_message(open_items)
        request_id = "annot-" + secrets.token_hex(6)
        sent_at = _resolve_now(now)
        send_fn(text, "queue", request_id)
        sent_ids = {str(row.get("id") or "") for row in open_items}
        for row in rows:
            if str(row.get("id") or "") in sent_ids:
                row["status"] = "sent"
                row["sentAt"] = sent_at
                row["requestId"] = request_id
        _save(session_dir, rows)
        return {
            "ok": True,
            "sentAt": sent_at,
            "requestId": request_id,
            "annotations": [dict(row) for row in open_items],
            "counts": _counts(rows),
        }
