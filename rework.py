#!/usr/bin/env python3
"""Reviewer verdicts, bounded auto-rework chains and PR-watch dedupe.

State lives in ``<state>/rework.json``: 0600, atomic replace, per-instance
RLock; corrupt files are quarantined as ``rework.json.corrupt-<ts>`` and
treated as empty. Routes/PR-watch/provider wiring lives in other modules.
"""
from __future__ import annotations

import copy
import json
import os
import re
import secrets
import tempfile
import threading
import time
from pathlib import Path

VERSION = 1
STATE_FILENAME = "rework.json"
DEFAULT_MAX_ATTEMPTS = 3
DEFAULT_BUDGET_TOKENS = 200000
DEFAULT_REWORK_FEEDBACK = "请根据审阅意见修改并重试。"
MAX_CHAIN_HOPS = 20
MAX_FINDINGS = 20
MAX_DIFF_CHARS = 40000
VERDICTS = ("approve", "request_changes", "comment")
SEVERITIES = ("info", "minor", "major", "critical")
ESCALATION_REASONS = ("rework_limit_reached", "rework_budget_exhausted")

REVIEWER_SYSTEM = (
    "你是独立的代码审阅 Reviewer。请根据任务说明、改动 diff、测试输出和行内批注，"
    "判断这份改动是否可以接受。\n"
    "只输出一个 JSON 对象，不要输出 Markdown 代码围栏或任何其它文字。\n"
    'JSON 形状：{"verdict": "approve|request_changes|comment", '
    '"summary": "不超过 2000 字的中文摘要", '
    '"findings": [{"severity": "info|minor|major|critical", '
    '"file": "相对文件路径", "line": 0, "body": "问题说明"}]}。\n'
    "要求：verdict 只能是 approve、request_changes 或 comment；"
    "findings 最多 20 条，没有问题时返回空数组 []；"
    "severity 只能是 info、minor、major 或 critical；"
    "line 为从 1 开始的行号，未知填 0；"
    "summary 给出总体结论，findings 逐条给出具体问题与修改建议。"
)


class ReworkError(RuntimeError):
    def __init__(self, message, code="bad_request", status=400):
        super().__init__(str(message))
        self.code = str(code or "bad_request")
        self.status = int(status)


def _text(value, limit=None):
    if value is None:
        return ""
    text = value if isinstance(value, str) else str(value)
    text = text.strip()
    return text[:limit] if limit is not None and len(text) > limit else text


def _num(value, default=0, minimum=0):
    """Coerce a stored numeric field, falling back to ``default``."""
    if isinstance(value, bool) or value is None or value == "":
        return int(default)
    try:
        number = int(value)
    except (TypeError, ValueError, OverflowError):
        return int(default)
    if number < minimum:
        return int(default) if minimum > 0 else minimum
    return number


def _tokens(value):
    if isinstance(value, bool):
        return 0
    try:
        number = int(value)
    except (TypeError, ValueError, OverflowError):
        return 0
    return number if number > 0 else 0


def _err(exc, limit=300):
    try:
        text = str(exc)
    except Exception:
        text = ""
    return (text or exc.__class__.__name__)[:limit]


def _atomic_write_json(path, payload):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(str(path.parent), 0o700)
    except OSError:
        pass
    fd, tmp = tempfile.mkstemp(prefix="." + path.name + ".", dir=str(path.parent))
    try:
        try:
            os.chmod(tmp, 0o600)
        except OSError:
            pass
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(payload, handle, ensure_ascii=False, allow_nan=False)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, str(path))
        try:
            os.chmod(str(path), 0o600)
        except OSError:
            pass
    finally:
        try:
            if os.path.exists(tmp):
                os.unlink(tmp)
        except OSError:
            pass


def _norm_finding(item):
    if not isinstance(item, dict):
        return None
    raw_sev = item.get("severity")
    severity = raw_sev.strip().lower() if isinstance(raw_sev, str) else ""
    if severity not in SEVERITIES:
        return None
    raw_body = item.get("body")
    body = _text(raw_body, 2000) if isinstance(raw_body, str) else ""
    if not body:
        return None
    raw_file = item.get("file")
    file_name = _text(raw_file, 500) if isinstance(raw_file, str) else ""
    raw_line, line = item.get("line"), 0
    if not isinstance(raw_line, bool) and isinstance(raw_line, (int, float)):
        try:
            line = max(0, int(raw_line))
        except (ValueError, OverflowError):
            line = 0
    elif isinstance(raw_line, str):
        try:
            line = max(0, int(raw_line.strip()))
        except ValueError:
            line = 0
    return {"severity": severity, "file": file_name, "line": line, "body": body}


def _parse_review_payload(text):
    if not isinstance(text, str) or not text.strip():
        raise ReworkError("AI 审阅失败：Provider 返回内容为空", "review_failed", 502)
    raw = text.strip()
    raw = re.sub(r"^```[A-Za-z0-9_-]*\s*", "", raw)
    raw = re.sub(r"\s*```\s*$", "", raw)
    start, end = raw.find("{"), raw.rfind("}")
    if start < 0 or end <= start:
        raise ReworkError("AI 审阅失败：返回内容不是有效 JSON", "review_failed", 502)
    try:
        parsed = json.loads(raw[start:end + 1])
    except Exception as exc:
        raise ReworkError("AI 审阅失败：无法解析审阅 JSON（%s）" % _err(exc, 120),
                          "review_failed", 502)
    if not isinstance(parsed, dict):
        raise ReworkError("AI 审阅失败：审阅结果必须是 JSON 对象", "review_failed", 502)
    raw_verdict = parsed.get("verdict")
    verdict = raw_verdict.strip().lower() if isinstance(raw_verdict, str) else ""
    if verdict not in VERDICTS:
        raise ReworkError(
            "AI 审阅失败：verdict 非法（需为 approve/request_changes/comment）",
            "review_failed", 502)
    raw_summary = parsed.get("summary")
    if not isinstance(raw_summary, str):
        raise ReworkError("AI 审阅失败：summary 必须是字符串", "review_failed", 502)
    summary = raw_summary.strip()[:2000]
    raw_findings = parsed.get("findings")
    if raw_findings is None:
        raw_findings = []
    if not isinstance(raw_findings, list):
        raise ReworkError("AI 审阅失败：findings 必须是数组", "review_failed", 502)
    findings = []
    for item in raw_findings:
        if len(findings) >= MAX_FINDINGS:
            break
        row = _norm_finding(item)
        if row is not None:
            findings.append(row)
    return verdict, summary, findings


def _feedback_from_verdict(verdict):
    parts = []
    summary = _text(verdict.get("summary"), 4000)
    if summary:
        parts.append(summary)
    findings = verdict.get("findings")
    for row in (findings if isinstance(findings, list) else []):
        if not isinstance(row, dict):
            continue
        body = _text(row.get("body"), 2000)
        if not body:
            continue
        parts.append("- [%s] %s:%d %s" % (
            _text(row.get("severity"), 20) or "info",
            _text(row.get("file"), 300), _num(row.get("line"), 0, 0), body))
    return "\n".join(parts).strip()[:12000] or DEFAULT_REWORK_FEEDBACK


def _norm_history_row(row):
    return {
        "fingerprint": _text(row.get("fingerprint"), 200),
        "at": _text(row.get("at"), 80), "reason": _text(row.get("reason"), 80),
        "verdictId": _text(row.get("verdictId"), 120),
        "fromCodeRunId": _text(row.get("fromCodeRunId"), 120),
        "newCodeRunId": _text(row.get("newCodeRunId"), 120),
        "tokensIn": _num(row.get("tokensIn"), 0, 0),
        "tokensOut": _num(row.get("tokensOut"), 0, 0),
        "error": _text(row.get("error"), 300),
    }


def _norm_verdict_row(row):
    raw_findings = row.get("findings")
    findings = []
    for item in (raw_findings if isinstance(raw_findings, list) else []):
        if len(findings) >= MAX_FINDINGS:
            break
        norm = _norm_finding(item)
        if norm is not None:
            findings.append(norm)
    return {
        "id": _text(row.get("id"), 80),
        "verdict": _text(row.get("verdict"), 40),
        "summary": _text(row.get("summary"), 2000), "findings": findings,
        "provider": _text(row.get("provider"), 80),
        "model": _text(row.get("model"), 200),
        "tokensIn": _num(row.get("tokensIn"), 0, 0),
        "tokensOut": _num(row.get("tokensOut"), 0, 0),
        "createdAt": _text(row.get("createdAt"), 80),
    }


class ReworkManager:
    """Persistent review/rework coordinator for Code Run chains."""

    def __init__(self, state_dir, *, code_workspaces=None, provider_chat_fn=None,
                 provider_ids_fn=None, now=None):
        self.state_dir = Path(state_dir).expanduser()
        self.path = self.state_dir / STATE_FILENAME
        self.code_workspaces = code_workspaces
        self.provider_chat_fn = provider_chat_fn
        self.provider_ids_fn = provider_ids_fn
        self._clock = now
        self._lock = threading.RLock()
        self.data = self._load()

    # ------------------------------------------------------------- storage

    def _empty(self):
        return {"version": VERSION, "chains": {}, "fingerprints": {}}

    def _new_chain(self):
        return {
            "attempts": 0, "maxAttempts": DEFAULT_MAX_ATTEMPTS,
            "budgetTokens": DEFAULT_BUDGET_TOKENS, "spentTokens": 0,
            "history": [], "verdicts": [], "escalated": False,
            "escalatedAt": "", "escalationReason": "",
            "escalationCodeRunId": "",
        }

    def _normalize_chain(self, raw):
        raw = raw if isinstance(raw, dict) else {}
        history, verdicts = raw.get("history"), raw.get("verdicts")
        return {
            "attempts": _num(raw.get("attempts"), 0, 0),
            "maxAttempts": _num(raw.get("maxAttempts"), DEFAULT_MAX_ATTEMPTS, 1),
            "budgetTokens": _num(raw.get("budgetTokens"), DEFAULT_BUDGET_TOKENS, 0),
            "spentTokens": _num(raw.get("spentTokens"), 0, 0),
            "history": [_norm_history_row(r)
                        for r in (history if isinstance(history, list) else [])
                        if isinstance(r, dict)],
            "verdicts": [_norm_verdict_row(r)
                         for r in (verdicts if isinstance(verdicts, list) else [])
                         if isinstance(r, dict)],
            "escalated": bool(raw.get("escalated")),
            "escalatedAt": _text(raw.get("escalatedAt"), 80),
            "escalationReason": _text(raw.get("escalationReason"), 80),
            "escalationCodeRunId": _text(raw.get("escalationCodeRunId"), 120),
        }

    def _corrupt_backup(self):
        stamp = time.strftime("%Y%m%d-%H%M%S", time.gmtime())
        target = self.path.with_name(self.path.name + ".corrupt-" + stamp)
        suffix = 1
        while target.exists():
            suffix += 1
            target = self.path.with_name(
                self.path.name + ".corrupt-" + stamp + "-" + str(suffix))
        try:
            os.replace(str(self.path), str(target))
            try:
                os.chmod(str(target), 0o600)
            except OSError:
                pass
            return str(target)
        except OSError:
            return ""

    def _load(self):
        data = self._empty()
        if not self.path.exists():
            return data
        try:
            os.chmod(str(self.path), 0o600)
        except OSError:
            pass
        try:
            raw_text = self.path.read_text(encoding="utf-8")
        except OSError:
            return data
        except UnicodeError:
            self._corrupt_backup()
            return data
        try:
            parsed = json.loads(raw_text)
        except (ValueError, TypeError):
            self._corrupt_backup()
            return data
        if not isinstance(parsed, dict):
            self._corrupt_backup()
            return data
        chains = parsed.get("chains")
        if isinstance(chains, dict):
            for root_id, chain in chains.items():
                key = _text(root_id, 120)
                if key and isinstance(chain, dict):
                    data["chains"][key] = self._normalize_chain(chain)
        fingerprints = parsed.get("fingerprints")
        if isinstance(fingerprints, dict):
            for fp, at in fingerprints.items():
                key = _text(fp, 200)
                if key:
                    data["fingerprints"][key] = _text(at, 80)
        return data

    def _save(self):
        with self._lock:
            _atomic_write_json(self.path, self.data)

    def _now(self):
        value = ""
        if callable(self._clock):
            try:
                value = self._clock()
            except Exception:
                value = ""
        elif self._clock is not None:
            value = self._clock
        return _text(value, 80) or time.strftime(
            "%Y-%m-%dT%H:%M:%SZ", time.gmtime())

    # ----------------------------------------------------------- run chains

    def _get_run(self, run_id):
        workspaces = self.code_workspaces
        getter = getattr(workspaces, "get_run", None) if workspaces is not None else None
        if not callable(getter):
            raise ReworkError("代码工作区不可用，找不到运行：" + str(run_id),
                              "not_found", 404)
        try:
            run = getter(run_id)
        except Exception as exc:
            code = str(getattr(exc, "code", "") or "")
            try:
                status = int(getattr(exc, "status", 0) or 0)
            except (TypeError, ValueError):
                status = 0
            message = str(exc).lower()
            if (code == "not_found" or status == 404
                    or isinstance(exc, (KeyError, LookupError))
                    or "not found" in message or "不存在" in message):
                raise ReworkError("找不到代码运行：" + str(run_id), "not_found", 404)
            raise ReworkError("读取代码运行失败：" + _err(exc, 200),
                              "run_lookup_failed", 502)
        if not isinstance(run, dict) or not run:
            raise ReworkError("找不到代码运行：" + str(run_id), "not_found", 404)
        row = dict(run)
        if not _text(row.get("id"), 120):
            row["id"] = str(run_id)
        return row

    def _chain(self, code_run_id):
        rid = _text(code_run_id, 120)
        if not rid:
            raise ReworkError("缺少 codeRunId", "not_found", 404)
        first = self._get_run(rid)
        path, seen, current = [first], {rid}, first
        for _ in range(MAX_CHAIN_HOPS):
            parent_id = _text(current.get("parentRunId"), 120)
            if not parent_id or parent_id in seen:
                break
            try:
                parent = self._get_run(parent_id)
            except ReworkError:
                break
            seen.add(parent_id)
            path.append(parent)
            current = parent
        path.reverse()
        root = path[0]
        root_id = _text(root.get("id"), 120) or rid
        ordered, order_seen, current = [], set(), root
        for hop in range(MAX_CHAIN_HOPS + 1):
            cid = _text(current.get("id"), 120)
            if cid and cid in order_seen:
                break
            if cid:
                order_seen.add(cid)
            ordered.append(current)
            if hop == MAX_CHAIN_HOPS:
                break
            next_id = _text(current.get("continuedBy"), 120)
            if not next_id or next_id in order_seen:
                break
            try:
                current = self._get_run(next_id)
            except ReworkError:
                break
        if rid in order_seen:
            return root_id, ordered[-1], ordered
        # The parentRunId path exists but continuedBy does not point back to
        # it; keep the climbed path and follow continuedBy from the run.
        ordered = list(path)
        order_seen = {_text(row.get("id"), 120) for row in ordered}
        tail = first
        for _ in range(MAX_CHAIN_HOPS):
            next_id = _text(tail.get("continuedBy"), 120)
            if not next_id or next_id in order_seen:
                break
            try:
                child = self._get_run(next_id)
            except ReworkError:
                break
            order_seen.add(next_id)
            ordered.append(child)
            tail = child
        return root_id, tail, ordered

    def _ensure_chain(self, root_id):
        chains = self.data.setdefault("chains", {})
        chain = chains.get(root_id)
        if not isinstance(chain, dict):
            chain = chains[root_id] = self._new_chain()
            return chain
        for key, value in self._new_chain().items():
            chain.setdefault(key, value)
        if not isinstance(chain.get("history"), list):
            chain["history"] = []
        if not isinstance(chain.get("verdicts"), list):
            chain["verdicts"] = []
        return chain

    def _summary_for_chain(self, chain):
        if not isinstance(chain, dict):
            return {
                "attempts": 0, "max": DEFAULT_MAX_ATTEMPTS,
                "maxAttempts": DEFAULT_MAX_ATTEMPTS,
                "budgetTokens": DEFAULT_BUDGET_TOKENS, "spentTokens": 0,
                "history": [], "verdicts": [], "escalated": False,
                "escalatedAt": "",
            }
        max_attempts = _num(chain.get("maxAttempts"), DEFAULT_MAX_ATTEMPTS, 1)
        history, verdicts = chain.get("history"), chain.get("verdicts")
        return {
            "attempts": _num(chain.get("attempts"), 0, 0),
            "max": max_attempts, "maxAttempts": max_attempts,
            "budgetTokens": _num(chain.get("budgetTokens"), DEFAULT_BUDGET_TOKENS, 0),
            "spentTokens": _num(chain.get("spentTokens"), 0, 0),
            "history": copy.deepcopy([r for r in (history if isinstance(history, list) else [])
                                      if isinstance(r, dict)]),
            "verdicts": copy.deepcopy([r for r in (verdicts if isinstance(verdicts, list) else [])
                                       if isinstance(r, dict)]),
            "escalated": bool(chain.get("escalated")),
            "escalatedAt": _text(chain.get("escalatedAt"), 80),
        }

    def delivery_summary(self, code_run_id):
        root_id = ""
        try:
            root_id, _tail, _runs = self._chain(code_run_id)
        except Exception:
            root_id = ""
        with self._lock:
            chains = self.data.get("chains")
            chain = chains.get(root_id) if root_id and isinstance(chains, dict) else None
            return self._summary_for_chain(chain)

    def escalations(self):
        out = []
        with self._lock:
            chains = self.data.get("chains")
            if not isinstance(chains, dict):
                return out
            for chain_id, chain in chains.items():
                if not isinstance(chain, dict) or not chain.get("escalated"):
                    continue
                reason = _text(chain.get("escalationReason"), 80)
                if reason not in ESCALATION_REASONS:
                    spent = _num(chain.get("spentTokens"), 0, 0)
                    budget = _num(chain.get("budgetTokens"), DEFAULT_BUDGET_TOKENS, 0)
                    reason = ("rework_budget_exhausted" if spent >= budget
                              else "rework_limit_reached")
                out.append({
                    "chainId": _text(chain_id, 120),
                    "codeRunId": (_text(chain.get("escalationCodeRunId"), 120)
                                  or _text(chain_id, 120)),
                    "attempts": _num(chain.get("attempts"), 0, 0),
                    "maxAttempts": _num(chain.get("maxAttempts"), DEFAULT_MAX_ATTEMPTS, 1),
                    "budgetTokens": _num(chain.get("budgetTokens"), DEFAULT_BUDGET_TOKENS, 0),
                    "spentTokens": _num(chain.get("spentTokens"), 0, 0),
                    "reason": reason,
                    "escalatedAt": _text(chain.get("escalatedAt"), 80),
                })
        return out

    # ------------------------------------------------------------- review

    def _resolve_provider(self, requested):
        provider_id = _text(requested, 80)
        ids = None
        raw_ids = None
        if callable(self.provider_ids_fn):
            try:
                raw_ids = self.provider_ids_fn()
            except Exception:
                raw_ids = None
        elif isinstance(self.provider_ids_fn, (list, tuple)):
            raw_ids = self.provider_ids_fn
        if isinstance(raw_ids, (list, tuple)):
            ids = []
            for item in raw_ids:
                pid = _text(item, 80)
                if pid and pid not in ids:
                    ids.append(pid)
        if ids is not None:
            if provider_id:
                if provider_id not in ids:
                    raise ReworkError("未配置的 Provider：" + provider_id,
                                      "provider_not_configured", 409)
            else:
                provider_id = ids[0] if ids else ""
        if not provider_id:
            raise ReworkError(
                "未配置可用的 AI 审阅 Provider，请先在设置中配置 Provider",
                "provider_not_configured", 409)
        if not callable(self.provider_chat_fn):
            raise ReworkError(
                "AI 审阅 Provider 未就绪，请先在设置中配置 Provider",
                "provider_not_configured", 409)
        return provider_id

    def _tail_diff(self, tail_id, tail_run):
        workspaces = self.code_workspaces
        getter = getattr(workspaces, "get_diff", None) if workspaces is not None else None
        if callable(getter) and tail_id:
            for scope in ("branch", "turn", "uncommitted"):
                try:
                    result = getter(tail_id, scope)
                except Exception:
                    continue
                if isinstance(result, dict):
                    diff = result.get("diff")
                elif isinstance(result, str):
                    diff = result
                else:
                    diff = ""
                if isinstance(diff, str) and diff.strip():
                    return diff[:MAX_DIFF_CHARS]
        fallback = tail_run.get("diff")
        return fallback[:MAX_DIFF_CHARS] if isinstance(fallback, str) and fallback.strip() else ""

    def _comments_summary(self, comments):
        if not isinstance(comments, list):
            return "无"
        lines = []
        for row in comments:
            if not isinstance(row, dict):
                continue
            body = _text(row.get("body"), 1000)
            if not body:
                continue
            file_name = _text(row.get("file"), 300)
            line = _num(row.get("line"), 0, 0)
            lines.append("%s:%d %s" % (file_name, line, body)
                         if file_name else "%d %s" % (line, body))
        return "\n".join(lines)[:3000] if lines else "无"

    def _build_review_prompt(self, tail_run):
        tail_id = _text(tail_run.get("id"), 120)
        diff = self._tail_diff(tail_id, tail_run)
        test_output = str(tail_run.get("testOutput") or "")
        test_output = test_output[-3000:] if len(test_output) > 3000 else test_output
        return (
            "任务说明:\n" + str(tail_run.get("prompt") or "")[:8000] +
            "\n\n改动 diff（最多 40000 字符）:\n" + diff +
            "\n\n测试输出尾部:\n" + (test_output or "无") +
            "\n\n行内批注:\n" + self._comments_summary(tail_run.get("reviewComments"))
        )

    def _call_provider(self, provider_id, prompt, model):
        kwargs = {
            "system": REVIEWER_SYSTEM, "max_tokens": 1200,
            "max_prompt": max(4000, len(prompt)),
            "max_system": len(REVIEWER_SYSTEM),
        }
        if model:
            try:
                return self.provider_chat_fn(
                    provider_id, prompt, settings={"model": model}, **kwargs)
            except TypeError:
                pass
        return self.provider_chat_fn(provider_id, prompt, **kwargs)

    def review(self, code_run_id, body=None):
        body = body if isinstance(body, dict) else {}
        root_id, tail_run, _runs = self._chain(code_run_id)
        provider_id = self._resolve_provider(body.get("providerId"))
        requested_model = _text(body.get("model"), 200)
        prompt = self._build_review_prompt(tail_run)
        try:
            response = self._call_provider(provider_id, prompt, requested_model)
        except Exception as exc:
            raise ReworkError("AI 审阅失败：" + _err(exc, 200), "review_failed", 502)
        if not isinstance(response, dict):
            raise ReworkError("AI 审阅失败：Provider 返回格式无效", "review_failed", 502)
        verdict_value, summary, findings = _parse_review_payload(response.get("text"))
        tokens_in, tokens_out = _tokens(response.get("tokensIn")), _tokens(response.get("tokensOut"))
        verdict = {
            "id": "verdict-" + secrets.token_hex(6),
            "verdict": verdict_value, "summary": summary, "findings": findings,
            "provider": _text(response.get("provider"), 80) or provider_id,
            "model": _text(response.get("model"), 200) or requested_model,
            "tokensIn": tokens_in, "tokensOut": tokens_out,
            "createdAt": self._now(),
        }
        with self._lock:
            chain = self._ensure_chain(root_id)
            chain["verdicts"].append(verdict)
            chain["spentTokens"] = _num(chain.get("spentTokens"), 0, 0) + tokens_in + tokens_out
            self._save()
            rework = self._summary_for_chain(chain)
        return {"ok": True, "verdict": copy.deepcopy(verdict), "rework": rework}

    # ------------------------------------------------------------- rework

    def _mark_escalated(self, chain, reason, code_run_id, now):
        chain["escalated"] = True
        chain["escalatedAt"] = now
        chain["escalationReason"] = reason
        chain["escalationCodeRunId"] = code_run_id

    def request_rework(self, code_run_id, body=None):
        body = body if isinstance(body, dict) else {}
        root_id, tail_run, _runs = self._chain(code_run_id)
        tail_id = _text(tail_run.get("id"), 120)
        now = self._now()
        fingerprint = _text(body.get("fingerprint"), 200)
        verdict_id = _text(body.get("verdictId"), 120)
        reason = _text(body.get("reason"), 80) or _text(body.get("source"), 80) or "manual"
        raw_feedback = _text(body.get("feedback"), 12000)
        with self._lock:
            chain = self._ensure_chain(root_id)
            attempts = _num(chain.get("attempts"), 0, 0)
            max_attempts = _num(chain.get("maxAttempts"), DEFAULT_MAX_ATTEMPTS, 1)
            spent = _num(chain.get("spentTokens"), 0, 0)
            budget = _num(chain.get("budgetTokens"), DEFAULT_BUDGET_TOKENS, 0)
            if attempts >= max_attempts:
                self._mark_escalated(chain, "rework_limit_reached", tail_id, now)
                self._save()
                raise ReworkError("返工次数已达上限（%d/%d），已升级到 Needs You"
                                  % (attempts, max_attempts), "rework_limit_reached", 409)
            if spent >= budget:
                self._mark_escalated(chain, "rework_budget_exhausted", tail_id, now)
                self._save()
                raise ReworkError("返工 token 预算已耗尽（已用 %d / 预算 %d），已升级到 Needs You"
                                  % (spent, budget), "rework_budget_exhausted", 409)
            feedback = raw_feedback
            if not feedback:
                if verdict_id:
                    found = next((row for row in chain["verdicts"] if isinstance(row, dict)
                                  and _text(row.get("id"), 120) == verdict_id), None)
                    if found is None:
                        raise ReworkError("找不到审阅结论：" + verdict_id,
                                          "verdict_not_found", 404)
                    feedback = _feedback_from_verdict(found)
                else:
                    feedback = DEFAULT_REWORK_FEEDBACK
            try:
                result = self.code_workspaces.continue_run(tail_id, {"feedback": feedback})
            except Exception as exc:
                error_text = _err(exc, 300)
                chain["history"].append({
                    "fingerprint": fingerprint, "at": now, "reason": reason,
                    "verdictId": verdict_id, "fromCodeRunId": tail_id,
                    "newCodeRunId": "", "tokensIn": 0, "tokensOut": 0,
                    "error": error_text,
                })
                self._save()
                raise ReworkError("返工启动失败：" + error_text, "rework_start_failed", 502)
            new_id = ""
            if isinstance(result, dict) and isinstance(result.get("run"), dict):
                new_id = _text(result["run"].get("id"), 120)
            attempts += 1
            chain["attempts"] = attempts
            chain["history"].append({
                "fingerprint": fingerprint, "at": now, "reason": reason,
                "verdictId": "", "fromCodeRunId": tail_id,
                "newCodeRunId": new_id, "tokensIn": 0, "tokensOut": 0, "error": "",
            })
            self._save()
            rework = self._summary_for_chain(chain)
        return {"ok": True, "attempt": attempts, "codeRunId": new_id, "rework": rework}

    # ---------------------------------------------------------- pr action

    def _pr_failure_summary(self, observed, watch, action):
        observed = observed if isinstance(observed, dict) else {}
        watch = watch if isinstance(watch, dict) else {}
        action = action if isinstance(action, dict) else {}
        parts, names = [], []
        for key in ("failingChecks", "failedChecks", "failing_checks", "failingNames"):
            rows = observed.get(key)
            if not isinstance(rows, list):
                continue
            for row in rows:
                if isinstance(row, dict):
                    name = _text(row.get("name") or row.get("context") or row.get("check"), 120)
                elif isinstance(row, str):
                    name = _text(row, 120)
                else:
                    name = ""
                if name and name not in names:
                    names.append(name)
        checks = observed.get("checks")
        failing_count = _num(checks.get("failing"), 0, 0) if isinstance(checks, dict) else 0
        raw_failing = observed.get("failing")
        if not failing_count and isinstance(raw_failing, list):
            failing_count = len(raw_failing)
        if not failing_count and isinstance(raw_failing, (int, float)):
            failing_count = _num(raw_failing, 0, 0)
        if not failing_count:
            failing_count = _num(observed.get("failingCount"), 0, 0)
        if names:
            shown = "、".join(names[:12]) + (" 等 %d 项" % len(names) if len(names) > 12 else "")
            total = failing_count if failing_count > len(names) else len(names)
            parts.append("失败检查（%d）：%s" % (total, shown))
        elif failing_count > 0:
            parts.append("失败检查 %d 项" % failing_count)
        mergeable = _text(observed.get("mergeable"), 40).upper()
        merge_state = _text(observed.get("mergeStateStatus"), 40).upper()
        if (observed.get("conflict") is True or observed.get("hasConflict") is True
                or mergeable == "CONFLICTING" or merge_state in ("DIRTY", "CONFLICTING")):
            parts.append("合并冲突")
        review_decision = _text(observed.get("reviewDecision"), 40).upper()
        if (observed.get("changesRequested") is True
                or observed.get("changes_requested") is True
                or review_decision in ("CHANGES_REQUESTED", "REQUEST_CHANGES")):
            parts.append("审阅要求修改")
        new_comments = self._pr_new_comments(observed, watch, action)
        if new_comments > 0:
            parts.append("新增评论 %d 条" % new_comments)
        summary = "；".join(parts).strip() or _text(action.get("reason"), 200)
        return (summary or "PR 状态需要处理")[:800]

    @staticmethod
    def _pr_new_comments(observed, watch, action):
        for source in (observed, action):
            for key in ("newComments", "new_comments", "newCommentCount",
                        "new_comment_count"):
                value = source.get(key)
                if isinstance(value, bool) or value is None:
                    continue
                if isinstance(value, (int, float)) and value >= 0:
                    return int(value)
                if isinstance(value, str) and value.strip().isdigit():
                    return int(value.strip())
        comments_count = (_num(observed.get("commentsCount"), 0, 0)
                          or _num(observed.get("comments_count"), 0, 0))
        if comments_count:
            for raw_seen in (watch.get("commentsSeen"), observed.get("commentsSeen")):
                if isinstance(raw_seen, bool) or raw_seen is None:
                    continue
                try:
                    seen = int(raw_seen)
                except (TypeError, ValueError):
                    continue
                if seen >= 0:
                    return max(0, comments_count - seen)
                break
            return comments_count
        comments = observed.get("comments")
        return len(comments) if isinstance(comments, list) and comments else 0

    def handle_pr_action(self, watch, observed, action):
        try:
            if not isinstance(action, dict) or not action.get("triggered"):
                return
            watch_obj = watch if isinstance(watch, dict) else {}
            code_run_id = _text(watch_obj.get("codeRunId"), 120)
            if not code_run_id:
                return
            fingerprint = _text(action.get("fingerprint"), 200)
            if not fingerprint:
                return
            with self._lock:
                try:
                    root_id, _tail, _runs = self._chain(code_run_id)
                except Exception:
                    return
                fingerprints = self.data.setdefault("fingerprints", {})
                if not isinstance(fingerprints, dict):
                    fingerprints = self.data["fingerprints"] = {}
                if fingerprint in fingerprints:
                    return
                chains = self.data.get("chains")
                chain = chains.get(root_id) if isinstance(chains, dict) else None
                if isinstance(chain, dict):
                    for row in (chain.get("history") or []):
                        if isinstance(row, dict) and _text(row.get("fingerprint"), 200) == fingerprint:
                            return
                summary = self._pr_failure_summary(observed, watch_obj, action)
                try:
                    self.request_rework(code_run_id, {
                        "feedback": "PR 看护触发返工：" + summary,
                        "source": "pr_watch", "fingerprint": fingerprint,
                    })
                except ReworkError as exc:
                    if exc.code in ESCALATION_REASONS:
                        fingerprints[fingerprint] = self._now()
                        self._save()
                    return
                fingerprints[fingerprint] = self._now()
                self._save()
        except Exception:
            return
