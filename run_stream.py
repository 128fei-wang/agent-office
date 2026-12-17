"""Run 事件流（SSE）的纯 helper。

只负责校验、编码与轻量签名，不依赖 HTTP handler 或全局桥接状态。
Python 3.9 标准库实现。
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import re

import api_contracts


RUN_ID_MAX_LENGTH = 80
RUN_ID_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$")

DEFAULT_HEARTBEAT_SECONDS = 10.0
DEFAULT_TIMEOUT_SECONDS = 25.0
DEFAULT_POLL_SECONDS = 0.4
MIN_HEARTBEAT_SECONDS = 1.0
MAX_HEARTBEAT_SECONDS = 60.0
MIN_TIMEOUT_SECONDS = 1.0
MAX_TIMEOUT_SECONDS = 60.0
MIN_POLL_SECONDS = 0.1
MAX_POLL_SECONDS = 2.0


def valid_run_id(run_id):
    """校验路径中的 runId，拒绝路径分隔符、查询符、点和超长值。"""
    if not isinstance(run_id, str) or not run_id:
        return False
    if len(run_id) > RUN_ID_MAX_LENGTH:
        return False
    return bool(RUN_ID_PATTERN.fullmatch(run_id))


def _single_line(value, field_name):
    text = str(value)
    if not text:
        raise ValueError(field_name + " must not be empty")
    if "\r" in text or "\n" in text:
        raise ValueError(field_name + " must be a single line")
    return text


def format_sse(event, data, event_id=None):
    """返回标准 SSE 文本帧，行尾固定为 ``\\n``，帧尾为空行。"""
    event_name = _single_line(event, "event")
    lines = []
    if event_id is not None:
        lines.append("id: " + _single_line(event_id, "event_id"))
    lines.append("event: " + event_name)
    payload = json.dumps(
        data,
        ensure_ascii=False,
        separators=(",", ":"),
        allow_nan=False,
    )
    lines.append("data: " + payload)
    return "\n".join(lines) + "\n\n"


def versioned_event_payload(data):
    """Return a copy with additive contract metadata for SSE consumers."""
    out = dict(data) if isinstance(data, dict) else {}
    out.setdefault("schemaVersion", api_contracts.SCHEMA_VERSION)
    out.setdefault("contractVersion", api_contracts.CONTRACT_VERSION)
    return out


def versioned_sse(event, data, event_id=None):
    """Encode an SSE frame with the current event-contract version."""
    return format_sse(event, versioned_event_payload(data), event_id=event_id)


def format_comment(text):
    """返回 SSE 注释帧；每行都加注释前缀，避免内容被解释为事件字段。"""
    clean = "" if text is None else str(text)
    clean = clean.replace("\r\n", "\n").replace("\r", "\n")
    return "".join(": " + line + "\n" for line in clean.split("\n")) + "\n"


def state_signature(value):
    """对轻量、可 JSON 序列化的 run 快照生成稳定 SHA-256 摘要。"""
    canonical = json.dumps(
        value,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
        allow_nan=False,
        default=str,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _bounded_seconds(raw, default, minimum, maximum):
    if raw is None or str(raw).strip() == "":
        return default
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(value):
        return default
    return max(minimum, min(maximum, value))


def stream_settings(environ=None):
    """读取并夹紧 SSE 轮询、心跳和时长上限配置。"""
    env = os.environ if environ is None else environ
    poll_raw = env.get("AO_RUN_STREAM_POLL_SEC")
    if poll_raw is None or str(poll_raw).strip() == "":
        poll_raw = env.get("AO_RUN_STREAM_POLL")
    return {
        "heartbeat_seconds": _bounded_seconds(
            env.get("AO_RUN_STREAM_HEARTBEAT_SEC"),
            DEFAULT_HEARTBEAT_SECONDS,
            MIN_HEARTBEAT_SECONDS,
            MAX_HEARTBEAT_SECONDS,
        ),
        "timeout_seconds": _bounded_seconds(
            env.get("AO_RUN_STREAM_SECONDS"),
            DEFAULT_TIMEOUT_SECONDS,
            MIN_TIMEOUT_SECONDS,
            MAX_TIMEOUT_SECONDS,
        ),
        "poll_seconds": _bounded_seconds(
            poll_raw,
            DEFAULT_POLL_SECONDS,
            MIN_POLL_SECONDS,
            MAX_POLL_SECONDS,
        ),
    }
