#!/usr/bin/env python3
"""Read-only session context estimation, quick-ask packs and portable handoffs.

This module never talks to the session owner process and never writes session
state.  It only transforms an already-loaded session record plus its event log
into bounded, deterministic views that are safe to hand to a lightweight LLM.
"""
from __future__ import annotations

import json
import os
import tempfile
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

import handoff

DEFAULT_CONTEXT_BUDGET = 16000
DEFAULT_QUICK_ASK_BUDGET = 4000
MIN_QUICK_ASK_BUDGET = 1024
MAX_QUICK_ASK_BUDGET = 8000
DEFAULT_HANDOFF_BUDGET = 16000
MIN_HANDOFF_BUDGET = 1024
MAX_HANDOFF_BUDGET = 64000
MAX_SCAN_EVENTS = 2000

DEFAULT_WARN_RATIO = 0.7
DEFAULT_CRITICAL_RATIO = 0.9
CONTEXT_SETTINGS_FILENAME = "agent-context-settings.json"
CONTEXT_SETTINGS_VERSION = 1
MIN_CONTEXT_BUDGET = 1024
MAX_CONTEXT_BUDGET = 2000000
MIN_CONTEXT_HANDOFF_BUDGET = 1024
MAX_CONTEXT_HANDOFF_BUDGET = 200000
MIN_WARN_RATIO = 0.1
MAX_WARN_RATIO = 0.95
MIN_CRITICAL_RATIO = 0.15
MAX_CRITICAL_RATIO = 1.0
LEDGER_HISTORY_LIMIT = 12

MAX_PACK_MESSAGES = 6
MAX_PACK_MESSAGE_CHARS = 1200
MAX_PACK_TOOLS = 8
MAX_PACK_TOOL_INPUT_CHARS = 300
MAX_PACK_TOOL_RESULTS = 4
MAX_PACK_TOOL_RESULT_CHARS = 400
MAX_PACK_ERROR_CHARS = 600
MAX_HANDOFF_TOOL_RESULT_CHARS = 400

AGENT_PROVIDER_MAP = {"claude": "anthropic", "codex": "openai"}
# Mirrors bridge.PROVIDER_CATALOG order for "first configured provider" lookup.
KNOWN_PROVIDER_IDS = (
    "nvidia", "doubao", "deepseek", "workbuddy", "gemini",
    "openai", "anthropic", "kimi", "qwen", "ollama",
)
PROVIDER_NOT_CONFIGURED_MESSAGE = "尚未配置可用的 Provider，请先在设置中配置 API Key"

QUICK_ASK_SYSTEM_PROMPT = (
    "你是 Agent Office 主会话的只读状态助手。你只能依据下面提供的「会话状态摘要」回答，"
    "不得臆测未给出的历史、代码或工具结果，也不要假装读取了完整会话历史。"
    "请使用中文，并严格按以下四段结构回答：\n"
    "现状：当前会话正在做什么、已经完成了什么。\n"
    "卡点：当前阻塞、待审批或可能出错的地方；没有则写「无明显卡点」。\n"
    "下一步：建议用户或主 Agent 接下来做什么。\n"
    "依据：引用状态摘要中的具体字段、最近消息或工具结果。\n"
    "如果摘要信息不足，请在「卡点」或「依据」中明确说明缺少哪些信息。"
)

_KIND_ORDER = {"message": 0, "tool_use": 1, "tool_result": 2, "error": 3}


class SessionContextError(RuntimeError):
    def __init__(self, message: str, code: str = "bad_request", status: int = 400) -> None:
        super().__init__(str(message))
        self.code = str(code or "bad_request")
        self.status = int(status)


# ------------------------------------------------------------------ helpers
def _estimate(text: Any) -> int:
    return handoff.estimate_tokens(text)


def _truncate(text: Any, max_tokens: int) -> str:
    return handoff._truncate_to_tokens(str(text or ""), max_tokens)


def _clip_chars(text: Any, limit: int) -> str:
    value = str(text or "")
    if limit <= 0:
        return ""
    if len(value) <= limit:
        return value
    if limit == 1:
        return "…"
    return value[:limit - 1] + "…"


def _as_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    return _json_text(value)


def _json_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    try:
        return json.dumps(value, ensure_ascii=False, sort_keys=True)
    except Exception:
        return str(value)


def _field(event: Dict[str, Any], key: str, default: Any = None) -> Any:
    if not isinstance(event, dict):
        return default
    if key in event:
        return event.get(key)
    for container_key in ("payload", "data"):
        nested = event.get(container_key)
        if isinstance(nested, dict) and key in nested:
            return nested.get(key)
    return default


def _seq_of(event: Dict[str, Any]) -> int:
    try:
        return int(_field(event, "seq") or 0)
    except (TypeError, ValueError):
        return 0


def _sorted_events(events: Any) -> List[Dict[str, Any]]:
    rows = [row for row in (events or []) if isinstance(row, dict)]
    indexed = list(enumerate(rows))
    indexed.sort(key=lambda pair: (_seq_of(pair[1]), pair[0]))
    return [row for _, row in indexed]


def _scan_events(events: Any) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    ordered = _sorted_events(events)
    if len(ordered) > MAX_SCAN_EVENTS:
        return ordered, ordered[-MAX_SCAN_EVENTS:]
    return ordered, ordered


def _event_token_text(event: Dict[str, Any]) -> str:
    kind = str(_field(event, "type") or "")
    if kind in ("user_message", "assistant_text"):
        return _as_text(_field(event, "text"))
    if kind == "tool_use":
        return _json_text(_field(event, "input"))
    if kind == "tool_result":
        return _as_text(_field(event, "content"))
    if kind == "error":
        return _as_text(_field(event, "message"))
    return ""


def _float_value(value: Any) -> float:
    if isinstance(value, bool):
        return 0.0
    if isinstance(value, (int, float)):
        return max(0.0, float(value))
    try:
        text = str(value or "").strip()
        return max(0.0, float(text)) if text else 0.0
    except (TypeError, ValueError):
        return 0.0


def usage_input_tokens(usage: Any) -> int:
    """Estimate provider-reported input tokens from a turn usage object."""
    if not isinstance(usage, dict):
        return 0
    total = 0.0
    for key in ("input_tokens", "prompt_tokens", "total_tokens"):
        value = _float_value(usage.get(key))
        if value > 0:
            total += value
            break
    for key in (
        "cache_read_input_tokens", "cache_creation_input_tokens",
        "cached_input_tokens", "prompt_cache_hit_tokens",
        "cache_creation_tokens",
    ):
        total += _float_value(usage.get(key))
    return int(round(total))


def usage_output_tokens(usage: Any) -> int:
    """Read provider-reported output tokens from a turn usage object."""
    if not isinstance(usage, dict):
        return 0
    for key in ("output_tokens", "completion_tokens"):
        value = _float_value(usage.get(key))
        if value > 0:
            return int(round(value))
    return 0


def _number_or_none(value: Any) -> Optional[float]:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return value


def _int_or_zero(value: Any) -> int:
    if isinstance(value, bool):
        return 0
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


# ------------------------------------------------------- context settings
def context_settings_defaults() -> Dict[str, Any]:
    return {
        "budgetTokens": DEFAULT_CONTEXT_BUDGET,
        "warnRatio": DEFAULT_WARN_RATIO,
        "criticalRatio": DEFAULT_CRITICAL_RATIO,
        "handoffBudgetTokens": DEFAULT_HANDOFF_BUDGET,
    }


def _context_settings_path(state_dir: Any) -> Path:
    return Path(state_dir) / CONTEXT_SETTINGS_FILENAME


def _is_plain_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _valid_int_setting(value: Any, low: int, high: int) -> bool:
    return (
        isinstance(value, int) and not isinstance(value, bool) and
        low <= value <= high
    )


def _valid_ratio_setting(value: Any, low: float, high: float) -> bool:
    if not _is_plain_number(value):
        return False
    number = float(value)
    if number != number or number in (float("inf"), float("-inf")):
        return False
    return low <= number <= high


def _atomic_write_settings(path: Path, payload: Dict[str, Any]) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(str(path.parent), 0o700)
    except OSError:
        pass
    fd, tmp = tempfile.mkstemp(prefix="." + path.name + ".", dir=str(path.parent))
    try:
        os.chmod(tmp, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(payload, handle, ensure_ascii=False, sort_keys=True)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(tmp, 0o600)
        os.replace(tmp, str(path))
    except Exception:
        try:
            if os.path.exists(tmp):
                os.unlink(tmp)
        except OSError:
            pass
        raise


def load_context_settings(state_dir: Any) -> Dict[str, Any]:
    """Load context governance settings from disk, falling back per field."""
    settings = context_settings_defaults()
    if not state_dir:
        return settings
    path = _context_settings_path(state_dir)
    try:
        with open(path, "r", encoding="utf-8") as handle:
            raw = json.load(handle)
    except Exception:
        return settings
    if not isinstance(raw, dict):
        return settings
    if _valid_int_setting(raw.get("budgetTokens"),
                           MIN_CONTEXT_BUDGET, MAX_CONTEXT_BUDGET):
        settings["budgetTokens"] = int(raw["budgetTokens"])
    if _valid_int_setting(raw.get("handoffBudgetTokens"),
                          MIN_CONTEXT_HANDOFF_BUDGET, MAX_CONTEXT_HANDOFF_BUDGET):
        settings["handoffBudgetTokens"] = int(raw["handoffBudgetTokens"])
    if _valid_ratio_setting(raw.get("warnRatio"),
                            MIN_WARN_RATIO, MAX_WARN_RATIO):
        settings["warnRatio"] = float(raw["warnRatio"])
    if _valid_ratio_setting(raw.get("criticalRatio"),
                            MIN_CRITICAL_RATIO, MAX_CRITICAL_RATIO):
        settings["criticalRatio"] = float(raw["criticalRatio"])
    if settings["criticalRatio"] <= settings["warnRatio"]:
        settings["criticalRatio"] = round(
            min(MAX_CRITICAL_RATIO, settings["warnRatio"] + 0.05), 4)
    return settings


def _require_int_setting(patch: Dict[str, Any], key: str, label: str,
                         low: int, high: int) -> Optional[int]:
    if key not in patch:
        return None
    value = patch.get(key)
    if not _valid_int_setting(value, low, high):
        raise SessionContextError(
            "%s 需为 %d–%d 之间的整数" % (label, low, high),
            "invalid_settings", 400)
    return int(value)


def _require_ratio_setting(patch: Dict[str, Any], key: str, label: str,
                           low: float, high: float) -> Optional[float]:
    if key not in patch:
        return None
    value = patch.get(key)
    if not _valid_ratio_setting(value, low, high):
        raise SessionContextError(
            "%s 需为 %.2f–%.2f 之间的数值" % (label, low, high),
            "invalid_settings", 400)
    return float(value)


def save_context_settings(state_dir: Any, patch: Any) -> Dict[str, Any]:
    """Validate and atomically persist a partial context settings patch."""
    if not isinstance(patch, dict):
        raise SessionContextError("设置必须是对象", "invalid_settings", 400)
    if not state_dir:
        raise SessionContextError(
            "上下文设置服务未配置", "not_configured", 503)
    updated = load_context_settings(state_dir)
    budget = _require_int_setting(
        patch, "budgetTokens", "budgetTokens",
        MIN_CONTEXT_BUDGET, MAX_CONTEXT_BUDGET)
    if budget is not None:
        updated["budgetTokens"] = budget
    handoff_budget = _require_int_setting(
        patch, "handoffBudgetTokens", "handoffBudgetTokens",
        MIN_CONTEXT_HANDOFF_BUDGET, MAX_CONTEXT_HANDOFF_BUDGET)
    if handoff_budget is not None:
        updated["handoffBudgetTokens"] = handoff_budget
    warn = _require_ratio_setting(
        patch, "warnRatio", "warnRatio", MIN_WARN_RATIO, MAX_WARN_RATIO)
    if warn is not None:
        updated["warnRatio"] = warn
    critical = _require_ratio_setting(
        patch, "criticalRatio", "criticalRatio",
        MIN_CRITICAL_RATIO, MAX_CRITICAL_RATIO)
    if critical is not None:
        updated["criticalRatio"] = critical
    if updated["criticalRatio"] <= updated["warnRatio"]:
        raise SessionContextError(
            "criticalRatio 必须大于 warnRatio（criticalRatio=%.2f, warnRatio=%.2f）" % (
                updated["criticalRatio"], updated["warnRatio"]),
            "invalid_settings", 400)
    payload = {"version": CONTEXT_SETTINGS_VERSION}
    payload.update(updated)
    _atomic_write_settings(_context_settings_path(state_dir), payload)
    return updated


def _pending_permissions(session: Dict[str, Any], events: List[Dict[str, Any]]) -> List[Any]:
    explicit = session.get("pendingPermissions")
    if isinstance(explicit, list):
        return list(explicit)
    pending: Dict[str, str] = {}
    for row in events:
        kind = str(_field(row, "type") or "")
        request_id = str(_field(row, "requestId") or "")
        if kind == "permission_request" and request_id:
            label = str(
                _field(row, "toolName") or _field(row, "description") or request_id)
            pending[request_id] = label
        elif kind == "permission_resolved" and request_id:
            pending.pop(request_id, None)
    return list(pending.values())


def _format_pending(items: List[Any]) -> str:
    labels: List[str] = []
    for item in items:
        if isinstance(item, dict):
            label = str(
                item.get("toolName") or item.get("description") or
                item.get("requestId") or "权限请求")
        else:
            label = str(item)
        if label:
            labels.append(label)
    return "、".join(labels) if labels else "无"


def _status_summary(session: Dict[str, Any], events: List[Dict[str, Any]]) -> str:
    session = session if isinstance(session, dict) else {}
    pending = _pending_permissions(session, events)
    lines = [
        "[会话状态]",
        "id: " + str(session.get("id") or ""),
        "title: " + str(session.get("title") or ""),
        "agentKind: " + str(session.get("agentKind") or ""),
        "model: " + str(session.get("model") or ""),
        "permissionMode: " + str(session.get("permissionMode") or ""),
        "status: " + str(session.get("status") or ""),
        "pendingPermissions: " + _format_pending(pending),
        "lastError: " + str(session.get("lastError") or ""),
    ]
    return "\n".join(lines)


# -------------------------------------------------------------- estimation
def _ratio_or_default(value: Any, default: float) -> float:
    if not _is_plain_number(value):
        return float(default)
    number = float(value)
    if number != number or number in (float("inf"), float("-inf")):
        return float(default)
    return number


def _build_context_ledger(scanned: List[Dict[str, Any]]) -> Dict[str, Any]:
    turns = 0
    input_total = 0
    output_total = 0
    cost_total = 0.0
    peak_input = 0
    last_input = 0
    history_all: List[Dict[str, Any]] = []
    for row in scanned:
        if str(_field(row, "type") or "") != "turn_complete":
            continue
        usage = _field(row, "usage")
        if not isinstance(usage, dict):
            continue
        input_tokens = usage_input_tokens(usage)
        output_tokens = usage_output_tokens(usage)
        cost = _number_or_none(_field(row, "costUsd"))
        duration = _number_or_none(_field(row, "durationMs"))
        turns += 1
        input_total += input_tokens
        output_total += output_tokens
        if cost is not None:
            cost_total += float(cost)
        if input_tokens > peak_input:
            peak_input = input_tokens
        last_input = input_tokens
        history_all.append({
            "seq": _seq_of(row),
            "inputTokens": int(input_tokens),
            "outputTokens": int(output_tokens),
            "totalTokens": int(input_tokens + output_tokens),
            "costUsd": cost,
            "durationMs": duration,
        })
    history = sorted(
        history_all, key=lambda item: int(item.get("seq") or 0)
    )[-LEDGER_HISTORY_LIMIT:]
    return {
        "turns": turns,
        "inputTokens": int(input_total),
        "outputTokens": int(output_total),
        "totalTokens": int(input_total + output_total),
        "costUsd": round(cost_total, 6),
        "peakInputTokens": int(peak_input),
        "avgInputTokens": (
            round(float(input_total) / turns, 1) if turns else 0.0),
        "lastInputTokens": int(last_input),
        "history": history,
    }


def estimate_context(
    events: Any,
    budget_tokens: Any = DEFAULT_CONTEXT_BUDGET,
    warn_ratio: Any = DEFAULT_WARN_RATIO,
    critical_ratio: Any = DEFAULT_CRITICAL_RATIO,
) -> Dict[str, Any]:
    """Estimate current context usage from the event log (read-only)."""
    ordered, scanned = _scan_events(events)
    estimated_by_text = 0
    for row in scanned:
        text = _event_token_text(row)
        if text:
            estimated_by_text += _estimate(text)

    last_turn: Optional[Dict[str, Any]] = None
    provider_tokens = 0
    for row in reversed(scanned):
        if str(_field(row, "type") or "") != "turn_complete":
            continue
        turn: Dict[str, Any] = {}
        usage = _field(row, "usage")
        if isinstance(usage, dict):
            turn["usage"] = usage
            provider_tokens = usage_input_tokens(usage)
        cost = _number_or_none(_field(row, "costUsd"))
        if cost is not None:
            turn["costUsd"] = cost
        duration = _number_or_none(_field(row, "durationMs"))
        if duration is not None:
            turn["durationMs"] = duration
        last_turn = turn
        break

    budget = _int_or_zero(budget_tokens) or DEFAULT_CONTEXT_BUDGET
    if budget <= 0:
        budget = DEFAULT_CONTEXT_BUDGET
    if provider_tokens > 0:
        estimated = int(provider_tokens)
        source = "provider"
    else:
        estimated = int(estimated_by_text)
        source = "estimate"
    warn = _ratio_or_default(warn_ratio, DEFAULT_WARN_RATIO)
    critical = _ratio_or_default(critical_ratio, DEFAULT_CRITICAL_RATIO)
    exact_ratio = float(estimated) / float(budget)
    if exact_ratio >= critical:
        level = "critical"
        recommended_action = "handoff_now"
    elif exact_ratio >= warn:
        level = "warn"
        recommended_action = "consider_handoff"
    else:
        level = "ok"
        recommended_action = "none"
    return {
        "estimatedTokens": estimated,
        "budgetTokens": budget,
        "usageRatio": round(exact_ratio, 4),
        "source": source,
        "lastTurn": last_turn,
        "eventCount": len(ordered),
        "scannedEvents": len(scanned),
        "warnRatio": warn,
        "criticalRatio": critical,
        "level": level,
        "recommendedAction": recommended_action,
        "ledger": _build_context_ledger(scanned),
    }


# -------------------------------------------------------------- status pack
def _select_pack_items(
    scanned: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    messages: List[Dict[str, Any]] = []
    tool_uses: List[Dict[str, Any]] = []
    tool_results: List[Dict[str, Any]] = []
    last_error: Optional[Dict[str, Any]] = None
    for index in range(len(scanned) - 1, -1, -1):
        row = scanned[index]
        kind = str(_field(row, "type") or "")
        seq = _seq_of(row)
        if (kind in ("user_message", "assistant_text") and
                len(messages) < MAX_PACK_MESSAGES):
            text = _as_text(_field(row, "text")).strip()
            if text:
                messages.append({
                    "kind": "message", "seq": seq, "order": index,
                    "role": "用户" if kind == "user_message" else "助手",
                    "body": _clip_chars(text, MAX_PACK_MESSAGE_CHARS),
                })
        elif kind == "tool_use" and len(tool_uses) < MAX_PACK_TOOLS:
            name = str(_field(row, "name") or "工具")
            input_text = _clip_chars(
                _json_text(_field(row, "input")), MAX_PACK_TOOL_INPUT_CHARS)
            tool_uses.append({
                "kind": "tool_use", "seq": seq, "order": index,
                "name": name, "body": input_text,
            })
        elif kind == "tool_result" and len(tool_results) < MAX_PACK_TOOL_RESULTS:
            content = _as_text(_field(row, "content")).strip()
            tool_results.append({
                "kind": "tool_result", "seq": seq, "order": index,
                "body": _clip_chars(content or "（空）", MAX_PACK_TOOL_RESULT_CHARS),
            })
        elif kind == "error" and last_error is None:
            message = _as_text(_field(row, "message")).strip() or "未知错误"
            last_error = {
                "kind": "error", "seq": seq, "order": index,
                "body": _clip_chars(message, MAX_PACK_ERROR_CHARS),
            }
    items = messages + tool_uses + tool_results
    if last_error is not None:
        items.append(last_error)
    return items


def _pack_sort_key(item: Dict[str, Any]) -> Tuple[int, int, int]:
    return (
        int(item.get("seq") or 0),
        int(_KIND_ORDER.get(str(item.get("kind") or ""), 9)),
        int(item.get("order") or 0),
    )


def _render_pack(summary: str, items: List[Dict[str, Any]]) -> str:
    groups: Dict[str, List[Dict[str, Any]]] = {
        "message": [], "tool_use": [], "tool_result": [], "error": [],
    }
    for item in sorted(items, key=_pack_sort_key):
        groups.setdefault(str(item.get("kind") or ""), []).append(item)
    sections = [summary]
    if groups["message"]:
        lines = ["[最近对话]"]
        for item in groups["message"]:
            lines.append("%s（#%s）：%s" % (
                item.get("role") or "消息", item.get("seq"), item.get("body") or ""))
        sections.append("\n".join(lines))
    if groups["tool_use"]:
        lines = ["[最近工具调用]"]
        for item in groups["tool_use"]:
            lines.append("- %s：%s" % (
                item.get("name") or "工具", item.get("body") or ""))
        sections.append("\n".join(lines))
    if groups["tool_result"]:
        lines = ["[最近工具结果]"]
        for item in groups["tool_result"]:
            lines.append("- %s" % (item.get("body") or ""))
        sections.append("\n".join(lines))
    if groups["error"]:
        sections.append("[最后错误]\n" + "\n".join(
            str(item.get("body") or "") for item in groups["error"]))
    return "\n\n".join(sections)


def _quick_ask_budget(value: Any) -> int:
    if value is None:
        return DEFAULT_QUICK_ASK_BUDGET
    if isinstance(value, bool) or not isinstance(value, int):
        raise SessionContextError(
            "快问快答预算需为 1024–8000 之间的整数", "bad_request", 400)
    if value < MIN_QUICK_ASK_BUDGET or value > MAX_QUICK_ASK_BUDGET:
        raise SessionContextError(
            "快问快答预算需在 1024–8000 之间", "bad_request", 400)
    return value


def _status_pack_budget(value: Any) -> int:
    if value is None:
        return DEFAULT_QUICK_ASK_BUDGET
    if isinstance(value, bool):
        raise SessionContextError("快问快答预算无效", "bad_request", 400)
    try:
        budget = int(value)
    except (TypeError, ValueError):
        raise SessionContextError("快问快答预算无效", "bad_request", 400)
    return max(1, budget)


def build_status_pack(
    session: Dict[str, Any],
    events: Any,
    budget: Any = DEFAULT_QUICK_ASK_BUDGET,
    budget_tokens: Any = None,
) -> Dict[str, Any]:
    """Build a token-bounded status pack for quick-ask.

    The pack never exceeds ``budget`` under :func:`handoff.estimate_tokens`.
    When the content is too large, the oldest items are cropped first; the
    newest remaining item is truncated only when it alone cannot fit.
    """
    if budget_tokens is not None:
        budget = budget_tokens
    pack_budget = _status_pack_budget(budget)
    ordered, scanned = _scan_events(events)
    summary = _status_summary(session if isinstance(session, dict) else {}, scanned)
    selected = sorted(_select_pack_items(scanned), key=_pack_sort_key)

    text = _render_pack(summary, selected)
    while _estimate(text) > pack_budget and selected:
        if len(selected) > 1:
            selected.pop(0)
            text = _render_pack(summary, selected)
            continue
        item = selected[0]
        body = str(item.get("body") or "")
        low, high = 0, len(body)
        best = 0
        while low <= high:
            middle = (low + high + 1) // 2
            trial = dict(item, body=body[:middle])
            if _estimate(_render_pack(summary, [trial])) <= pack_budget:
                best = middle
                low = middle + 1
            else:
                high = middle - 1
        selected = [dict(item, body=body[:best])] if best > 0 else []
        text = _render_pack(summary, selected)
        break

    if _estimate(text) > pack_budget:
        text = _truncate(summary, pack_budget) if not selected else _truncate(text, pack_budget)
    final_tokens = _estimate(text)
    if final_tokens > pack_budget:
        text = _truncate(text, pack_budget)
        final_tokens = _estimate(text)
    return {
        "text": text,
        "estimatedTokens": int(final_tokens),
        "budgetTokens": pack_budget,
        "eventCount": len(ordered),
        "scannedEvents": len(scanned),
        "includedEvents": len(selected),
    }


# --------------------------------------------------------------- quick-ask
def resolve_provider(
    session: Dict[str, Any],
    body: Dict[str, Any],
    provider_settings_getter: Optional[Callable[[str], Any]],
) -> Tuple[str, Optional[Dict[str, Any]]]:
    session = session if isinstance(session, dict) else {}
    body = body if isinstance(body, dict) else {}
    explicit: List[str] = []
    for raw in (body.get("providerId"), session.get("providerId")):
        pid = str(raw or "").strip().lower()
        if pid and pid not in explicit:
            explicit.append(pid)
    mapped = AGENT_PROVIDER_MAP.get(
        str(session.get("agentKind") or "").strip().lower(), "")
    candidates = list(explicit)
    if mapped and mapped not in candidates:
        candidates.append(mapped)

    if callable(provider_settings_getter):
        def _settings(provider_id: str) -> Optional[Dict[str, Any]]:
            try:
                value = provider_settings_getter(provider_id)
            except Exception:
                return None
            return value if isinstance(value, dict) else None

        def _configured(value: Optional[Dict[str, Any]]) -> bool:
            return isinstance(value, dict) and bool(value.get("configured", True))

        for pid in candidates:
            settings = _settings(pid)
            if _configured(settings):
                return pid, settings
        # Some callers expose a full mapping when called without an id.
        try:
            bundle = provider_settings_getter(None)  # type: ignore[call-arg]
        except Exception:
            bundle = None
        if isinstance(bundle, dict):
            for pid in KNOWN_PROVIDER_IDS:
                item = bundle.get(pid)
                if _configured(item if isinstance(item, dict) else None):
                    return pid, item  # type: ignore[return-value]
        for pid in KNOWN_PROVIDER_IDS:
            if pid in candidates:
                continue
            settings = _settings(pid)
            if _configured(settings):
                return pid, settings
        return "", None

    # Without a settings getter, only an explicitly recorded provider can be
    # trusted (no catalog is available to enumerate configured providers).
    if explicit:
        return explicit[0], None
    return "", None


def _error_summary(exc: BaseException) -> str:
    text = " ".join(str(exc or "").split())
    if not text:
        text = exc.__class__.__name__
    return text[:200]


def quick_ask(
    session: Dict[str, Any],
    events: Any,
    body: Any,
    provider_chat: Optional[Callable[..., Any]] = None,
    provider_settings_getter: Optional[Callable[[str], Any]] = None,
) -> Dict[str, Any]:
    """Answer a question from an isolated status pack without touching the session."""
    if isinstance(body, str):
        body = {"question": body}
    if not isinstance(body, dict):
        body = {}
    raw_question = body.get("question")
    if not isinstance(raw_question, str):
        raise SessionContextError(
            "question 必须是 1–2000 个字符的字符串", "bad_request", 400)
    question = raw_question.strip()
    if not question:
        raise SessionContextError("问题不能为空", "bad_request", 400)
    if len(raw_question) > 2000 or len(question) > 2000:
        raise SessionContextError("问题不能超过 2000 个字符", "bad_request", 400)
    budget = _quick_ask_budget(body.get("budgetTokens"))

    provider_id, settings = resolve_provider(
        session, body, provider_settings_getter)
    if not provider_id:
        raise SessionContextError(
            PROVIDER_NOT_CONFIGURED_MESSAGE, "provider_not_configured", 409)
    if not callable(provider_chat):
        raise SessionContextError(
            "快问快答失败：Provider 调用器未配置", "quick_ask_failed", 502)

    pack = build_status_pack(
        session if isinstance(session, dict) else {}, events, budget=budget)
    prompt = pack["text"] + "\n\n【用户问题】\n" + question
    model = str(body.get("model") or "").strip()
    kwargs: Dict[str, Any] = {
        "system": QUICK_ASK_SYSTEM_PROMPT,
        "max_tokens": 400,
        "max_prompt": max(4000, len(prompt)),
        "max_system": 2000,
    }
    if model and isinstance(settings, dict):
        kwargs["settings"] = dict(settings, model=model)

    started = time.monotonic()
    try:
        result = provider_chat(provider_id, prompt, **kwargs)
    except Exception as exc:
        raise SessionContextError(
            "快问快答失败：" + _error_summary(exc), "quick_ask_failed", 502)
    duration_ms = int(round((time.monotonic() - started) * 1000))
    if not isinstance(result, dict):
        raise SessionContextError(
            "快问快答失败：Provider 返回格式无效", "quick_ask_failed", 502)
    answer = str(result.get("text") or "").strip()
    if not answer:
        raise SessionContextError(
            "快问快答失败：Provider 返回空回答", "quick_ask_failed", 502)
    result_model = str(
        result.get("model") or model or
        (settings.get("model") if isinstance(settings, dict) else "") or "")
    result_provider = str(result.get("provider") or provider_id)
    return {
        "ok": True,
        "answer": answer,
        "model": result_model,
        "provider": result_provider,
        "tokensIn": _int_or_zero(result.get("tokensIn")),
        "tokensOut": _int_or_zero(result.get("tokensOut")),
        "durationMs": max(0, duration_ms),
        "pack": {
            "estimatedTokens": int(pack["estimatedTokens"]),
            "eventCount": int(pack["eventCount"]),
        },
    }


# ----------------------------------------------------------------- handoff
def _handoff_budget(value: Any) -> int:
    if value is None:
        return DEFAULT_HANDOFF_BUDGET
    if isinstance(value, bool) or not isinstance(value, int):
        raise SessionContextError(
            "交接预算需为 1024–64000 之间的整数", "bad_handoff_budget", 400)
    if value < MIN_HANDOFF_BUDGET or value > MAX_HANDOFF_BUDGET:
        raise SessionContextError(
            "交接预算需在 1024–64000 之间", "bad_handoff_budget", 400)
    return value


def _first_user_message(
    ordered: List[Dict[str, Any]],
) -> Tuple[Optional[Dict[str, Any]], str]:
    for row in ordered:
        if str(_field(row, "type") or "") != "user_message":
            continue
        text = _as_text(_field(row, "text"))
        if text.strip():
            return row, text
    return None, ""


def _render_handoff(
    original_text: str,
    recent_items: List[Dict[str, Any]],
    tool_items: List[Dict[str, Any]],
    original_truncated: bool = False,
) -> str:
    original_body = original_text
    if original_truncated:
        original_body = (original_body + "\n…（原请求过长，已按预算截断）").strip("\n")
    if original_body:
        original_section = "## 原请求\n" + original_body
    else:
        original_section = "## 原请求\n（无用户消息）"
    recent_sorted = sorted(recent_items, key=lambda item: (
        int(item.get("seq") or 0), int(item.get("order") or 0)))
    if recent_sorted:
        recent_lines = [
            "%s（#%s）：%s" % (
                item.get("role") or "消息", item.get("seq"), item.get("text") or "")
            for item in recent_sorted
        ]
        recent_section = "## 最近轮次\n" + "\n".join(recent_lines)
    else:
        recent_section = "## 最近轮次\n（无）"
    tools_sorted = sorted(tool_items, key=lambda item: (
        int(item.get("seq") or 0), int(item.get("order") or 0)))
    if tools_sorted:
        tool_lines = [
            "- %s：%s" % (item.get("name") or "工具", item.get("body") or "")
            for item in tools_sorted
        ]
        tool_section = "## 关键工具结果\n" + "\n".join(tool_lines)
    else:
        tool_section = "## 关键工具结果\n（无）"
    return "\n\n".join([original_section, recent_section, tool_section])


def build_handoff(
    session: Dict[str, Any],
    events: Any,
    budget: Any = DEFAULT_HANDOFF_BUDGET,
    budget_tokens: Any = None,
) -> Dict[str, Any]:
    """Build a portable handoff that always preserves the original request."""
    if budget_tokens is not None:
        budget = budget_tokens
    handoff_budget = _handoff_budget(budget)
    ordered = _sorted_events(events)

    first_row, first_text = _first_user_message(ordered)
    first_seq = _seq_of(first_row) if first_row is not None else 0

    tool_names: Dict[str, str] = {}
    for row in ordered:
        if str(_field(row, "type") or "") != "tool_use":
            continue
        tool_use_id = str(_field(row, "toolUseId") or "")
        if tool_use_id and tool_use_id not in tool_names:
            tool_names[tool_use_id] = str(_field(row, "name") or "工具")

    recent_candidates: List[Dict[str, Any]] = []
    tool_candidates: List[Dict[str, Any]] = []
    total_user = 0
    total_assistant = 0
    total_tools = 0
    first_marked = False
    for index, row in enumerate(ordered):
        kind = str(_field(row, "type") or "")
        seq = _seq_of(row)
        if kind == "user_message":
            text = _as_text(_field(row, "text"))
            if not text.strip():
                continue
            total_user += 1
            if first_row is not None and not first_marked and row is first_row:
                first_marked = True
                continue
            recent_candidates.append({
                "kind": "user", "role": "用户", "seq": seq, "order": index,
                "text": text,
            })
        elif kind == "assistant_text":
            text = _as_text(_field(row, "text"))
            if not text.strip():
                continue
            total_assistant += 1
            recent_candidates.append({
                "kind": "assistant", "role": "助手", "seq": seq, "order": index,
                "text": text,
            })
        elif kind == "tool_result":
            total_tools += 1
            tool_use_id = str(_field(row, "toolUseId") or "")
            name = tool_names.get(tool_use_id) or str(_field(row, "name") or "工具")
            content = _as_text(_field(row, "content")).strip()
            tool_candidates.append({
                "kind": "tool", "name": name, "seq": seq, "order": index,
                "body": _clip_chars(content or "（空）", MAX_HANDOFF_TOOL_RESULT_CHARS),
            })

    # 1) Original request: always kept, truncated only when it cannot fit.
    original_included = first_row is not None
    original_truncated = False
    original_text = first_text if original_included else ""
    if original_included:
        if _estimate(_render_handoff(original_text, [], [])) > handoff_budget:
            original_truncated = True
            low, high = 0, len(first_text)
            best = 0
            while low <= high:
                middle = (low + high + 1) // 2
                if _estimate(_render_handoff(
                        first_text[:middle], [], [], original_truncated=True)) <= handoff_budget:
                    best = middle
                    low = middle + 1
                else:
                    high = middle - 1
            original_text = first_text[:best]

    included_recent: List[Dict[str, Any]] = []
    included_tools: List[Dict[str, Any]] = []
    # 2) Recent turns: newest first fills the remaining budget.
    recent_order = sorted(
        recent_candidates, key=lambda item: (item["seq"], item["order"]), reverse=True)
    for candidate in recent_order:
        trial = included_recent + [candidate]
        if _estimate(_render_handoff(
                original_text, trial, included_tools, original_truncated)) <= handoff_budget:
            included_recent = trial
    # 3) Tool results: newest first fills whatever remains.
    tool_order = sorted(
        tool_candidates, key=lambda item: (item["seq"], item["order"]), reverse=True)
    for candidate in tool_order:
        trial = included_tools + [candidate]
        if _estimate(_render_handoff(
                original_text, included_recent, trial, original_truncated)) <= handoff_budget:
            included_tools = trial

    text = _render_handoff(
        original_text, included_recent, included_tools, original_truncated)
    if _estimate(text) > handoff_budget:
        text = _truncate(text, handoff_budget)

    included_user = (1 if original_included else 0) + sum(
        1 for item in included_recent if item.get("kind") == "user")
    included_assistant = sum(
        1 for item in included_recent if item.get("kind") == "assistant")
    included_tools_count = len(included_tools)

    seqs: List[int] = []
    if original_included:
        seqs.append(first_seq)
    seqs.extend(int(item.get("seq") or 0) for item in included_recent)
    seqs.extend(int(item.get("seq") or 0) for item in included_tools)
    source_from = min(seqs) if seqs else 0
    source_to = max(seqs) if seqs else 0

    return {
        "text": text,
        "estimatedTokens": int(_estimate(text)),
        "budgetTokens": handoff_budget,
        "included": {
            "userMessages": int(included_user),
            "assistantMessages": int(included_assistant),
            "toolResults": int(included_tools_count),
        },
        "omitted": {
            "userMessages": int(max(0, total_user - included_user)),
            "assistantMessages": int(max(0, total_assistant - included_assistant)),
            "toolResults": int(max(0, total_tools - included_tools_count)),
        },
        "sourceSeq": {"from": int(source_from), "to": int(source_to)},
    }
