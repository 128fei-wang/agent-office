#!/usr/bin/env python3
"""Competitor observation radar v0.1 (E3).

Collects GitHub proxy metrics for a small competitor list (Orca first):
repository stars/forks/open issues, latest releases, recent commits and
updated issues.  Produces a dated daily report (Markdown) with a curated
capability-matrix diff, keeps bounded history in ``competitor-radar.json``
(``0600``) and creates a visible workbench Run when an orchestration backend
and a workspace are available.

Network access is read-only GitHub REST through ``urllib`` with bounded
timeouts.  Tokens are read only from ``GITHUB_TOKEN`` / ``GH_TOKEN`` and are
never persisted or echoed; every dynamic item carries the ``html_url``
returned by GitHub as its evidence link.
"""

from __future__ import annotations

import copy
import datetime
import json
import os
import re
import socket
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

VERSION = 1
STATE_FILENAME = "competitor-radar.json"
MAX_REPORTS = 14
MAX_ITEMS = 5
MAX_MARKDOWN = 60000
MAX_TEXT = 300
DEFAULT_TIMEOUT = 15.0
DEFAULT_API_BASE = "https://api.github.com"
USER_AGENT = "agent-office-competitor-radar/1.0"

_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")
_REPO_RE = re.compile(r"^[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}$")
_REPORT_ID_RE = re.compile(r"^radar-[0-9]{4}-[0-9]{2}-[0-9]{2}$")
_CAPABILITY_ID_RE = re.compile(r"^[a-z][a-z0-9_]{0,40}$")

STATUS_VALUES = ("yes", "partial", "no", "unknown")
STATUS_LABELS = {
    "yes": "支持",
    "partial": "部分支持",
    "no": "不支持",
    "unknown": "未知",
}

DEFAULT_COMPETITORS = (
    {"id": "orca", "name": "Orca", "repo": "stablyai/orca", "priority": True},
    {"id": "cline", "name": "Cline", "repo": "cline/cline", "priority": False},
    {"id": "n8n", "name": "n8n", "repo": "n8n-io/n8n", "priority": False},
    {"id": "dify", "name": "Dify", "repo": "langgenius/dify", "priority": False},
    {"id": "openhands", "name": "OpenHands", "repo": "All-Hands-AI/OpenHands",
     "priority": False},
)

CAPABILITIES = (
    {"id": "parallel_agents", "name": "并行 Agent / Worker"},
    {"id": "worktree_isolation", "name": "隔离 worktree"},
    {"id": "approval_permissions", "name": "审批与权限控制"},
    {"id": "files_editor_terminal", "name": "文件 / 编辑器 / 终端"},
    {"id": "mcp_plugins", "name": "MCP / 插件生态"},
    {"id": "workflows_automation", "name": "工作流与自动化"},
    {"id": "notifications_mobile", "name": "通知与移动端"},
    {"id": "open_source", "name": "开源仓库"},
)

# Curated baseline from docs/ORCA_ANATOMY.md; other cells start as unknown
# until an operator (or a later collector) fills them in with evidence.
_DEFAULT_MATRIX = {
    "orca": {
        "parallel_agents": (
            "yes", "https://github.com/stablyai/orca"),
        "worktree_isolation": (
            "yes", "https://github.com/stablyai/orca"),
        "approval_permissions": (
            "yes", "https://github.com/stablyai/orca"),
        "files_editor_terminal": (
            "yes", "https://github.com/stablyai/orca"),
        "mcp_plugins": (
            "yes", "https://github.com/stablyai/orca"),
        "workflows_automation": (
            "yes", "https://github.com/stablyai/orca"),
        "notifications_mobile": (
            "yes", "https://github.com/stablyai/orca"),
        "open_source": ("yes", "https://github.com/stablyai/orca"),
    },
}


class RadarError(RuntimeError):
    def __init__(self, message, code="radar_error", status=400):
        super().__init__(_clean(message, 500))
        self.code = str(code or "radar_error")
        self.status = int(status or 400)


def _now_iso(timestamp=None):
    value = time.time() if timestamp is None else float(timestamp)
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(value))


def _today(timestamp=None):
    value = time.time() if timestamp is None else float(timestamp)
    return time.strftime("%Y-%m-%d", time.gmtime(value))


def _clean(value, limit=MAX_TEXT):
    text = str(value if value is not None else "")
    text = text.replace("\x00", "").replace("\r", " ").replace("\n", " ")
    text = re.sub(r"\s+", " ", text).strip()
    limit = max(1, int(limit))
    if len(text) > limit:
        return text[: max(1, limit - 1)] + "…"
    return text


def _https_url(value, limit=500):
    text = str(value or "").strip()
    if len(text) > limit or not text:
        return ""
    parsed = urllib.parse.urlparse(text)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return ""
    return text


def _int(value):
    try:
        return max(0, int(value))
    except (TypeError, ValueError):
        return 0


def _default_matrix(competitors):
    matrix = {}
    for competitor in competitors:
        cid = competitor["id"]
        cells = {}
        known = _DEFAULT_MATRIX.get(cid) or {}
        for capability in CAPABILITIES:
            cap_id = capability["id"]
            if cap_id in known:
                status, evidence = known[cap_id]
            elif cap_id == "open_source":
                status = "yes"
                evidence = "https://github.com/" + competitor["repo"]
            else:
                status, evidence = "unknown", ""
            cells[cap_id] = {
                "status": status,
                "evidence": evidence,
                "updatedAt": "",
            }
        matrix[cid] = cells
    return matrix


def _normalize_loaded_matrix(raw, competitors):
    base = _default_matrix(competitors)
    if not isinstance(raw, dict):
        return base
    for competitor in competitors:
        cid = competitor["id"]
        cells = raw.get(cid)
        if not isinstance(cells, dict):
            continue
        for capability in CAPABILITIES:
            cap_id = capability["id"]
            cell = cells.get(cap_id)
            if not isinstance(cell, dict):
                continue
            status = str(cell.get("status") or "unknown").strip().lower()
            if status not in STATUS_VALUES:
                status = "unknown"
            base[cid][cap_id] = {
                "status": status,
                "evidence": _https_url(cell.get("evidence")),
                "updatedAt": str(cell.get("updatedAt") or "")[:40],
            }
    return base


def matrix_rows(matrix, competitors):
    rows = []
    for competitor in competitors:
        cid = competitor["id"]
        cells = (matrix.get(cid) if isinstance(matrix, dict) else {}) or {}
        for capability in CAPABILITIES:
            cap_id = capability["id"]
            cell = cells.get(cap_id) if isinstance(cells, dict) else None
            cell = cell if isinstance(cell, dict) else {}
            status = str(cell.get("status") or "unknown")
            rows.append({
                "competitorId": cid,
                "competitorName": competitor["name"],
                "repo": competitor["repo"],
                "capabilityId": cap_id,
                "capabilityName": capability["name"],
                "status": status if status in STATUS_VALUES else "unknown",
                "statusLabel": STATUS_LABELS.get(status, STATUS_LABELS["unknown"]),
                "evidence": _https_url(cell.get("evidence")),
            })
    return rows


def diff_matrix(previous, current, competitors):
    """Return added/changed/removed capability cells with evidence links."""
    prev_rows = {
        (row["competitorId"], row["capabilityId"]): row
        for row in matrix_rows(previous or {}, competitors)
    }
    cur_rows = {
        (row["competitorId"], row["capabilityId"]): row
        for row in matrix_rows(current or {}, competitors)
    }
    changes = []
    for key, row in cur_rows.items():
        before = prev_rows.get(key)
        if before is None:
            changes.append({
                "kind": "added",
                "competitorId": row["competitorId"],
                "competitorName": row["competitorName"],
                "capabilityId": row["capabilityId"],
                "capabilityName": row["capabilityName"],
                "from": "",
                "to": row["status"],
                "fromLabel": "",
                "toLabel": row["statusLabel"],
                "evidence": row["evidence"],
            })
        elif (before["status"] != row["status"]
              or before["evidence"] != row["evidence"]):
            changes.append({
                "kind": "changed",
                "competitorId": row["competitorId"],
                "competitorName": row["competitorName"],
                "capabilityId": row["capabilityId"],
                "capabilityName": row["capabilityName"],
                "from": before["status"],
                "to": row["status"],
                "fromLabel": before["statusLabel"],
                "toLabel": row["statusLabel"],
                "evidence": row["evidence"],
            })
    for key, row in prev_rows.items():
        if key not in cur_rows:
            changes.append({
                "kind": "removed",
                "competitorId": row["competitorId"],
                "competitorName": row["competitorName"],
                "capabilityId": row["capabilityId"],
                "capabilityName": row["capabilityName"],
                "from": row["status"],
                "to": "",
                "fromLabel": row["statusLabel"],
                "toLabel": "",
                "evidence": row["evidence"],
            })
    return changes


class CompetitorRadar:
    """Stateful radar store; safe for concurrent browser requests."""

    def __init__(
        self,
        state_dir,
        clock=None,
        api_base="",
        token=None,
        timeout=DEFAULT_TIMEOUT,
        fetcher=None,
        create_run=None,
        workspace_provider=None,
    ):
        self.state_dir = Path(state_dir).expanduser()
        self.path = self.state_dir / STATE_FILENAME
        self.clock = clock or time.time
        self.lock = threading.RLock()
        self.timeout = max(0.2, min(float(timeout), 60.0))
        self.api_base = (
            str(api_base).strip()
            or os.environ.get("AO_RADAR_GITHUB_API", "").strip()
            or DEFAULT_API_BASE
        ).rstrip("/")
        self.token = (
            token if token is not None
            else (os.environ.get("GITHUB_TOKEN")
                  or os.environ.get("GH_TOKEN") or "")
        ).strip()
        self.fetcher = fetcher
        self.create_run = create_run
        self.workspace_provider = workspace_provider
        self._opener = urllib.request.build_opener(
            urllib.request.ProxyHandler({}),
        )
        self.data = self._load()

    # ----------------------------------------------------------- storage
    def _empty(self):
        competitors = [dict(row) for row in DEFAULT_COMPETITORS]
        return {
            "version": VERSION,
            "competitors": competitors,
            "matrix": _default_matrix(competitors),
            "reports": [],
            "lastSnapshot": None,
            "lastMatrix": None,
        }

    def _load(self):
        if not self.path.exists():
            return self._empty()
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
            if not isinstance(raw, dict):
                raise ValueError("state must be an object")
            try:
                os.chmod(str(self.path), 0o600)
            except OSError:
                pass
            empty = self._empty()
            competitors = empty["competitors"]
            raw_competitors = raw.get("competitors")
            if isinstance(raw_competitors, list) and raw_competitors:
                cleaned = []
                for row in raw_competitors[:8]:
                    if not isinstance(row, dict):
                        continue
                    cid = str(row.get("id") or "").strip()
                    repo = str(row.get("repo") or "").strip()
                    if not _ID_RE.match(cid) or not _REPO_RE.match(repo):
                        continue
                    cleaned.append({
                        "id": cid,
                        "name": _clean(row.get("name") or cid, 80),
                        "repo": repo,
                        "priority": bool(row.get("priority", False)),
                    })
                if cleaned:
                    competitors = cleaned
            return {
                "version": VERSION,
                "competitors": competitors,
                "matrix": _normalize_loaded_matrix(
                    raw.get("matrix"), competitors),
                "reports": [
                    row for row in (raw.get("reports") or [])
                    if isinstance(row, dict) and row.get("id")
                ][-MAX_REPORTS:],
                "lastSnapshot": (
                    raw.get("lastSnapshot")
                    if isinstance(raw.get("lastSnapshot"), dict) else None),
                "lastMatrix": (
                    raw.get("lastMatrix")
                    if isinstance(raw.get("lastMatrix"), dict)
                    else (raw.get("matrix")
                          if isinstance(raw.get("matrix"), dict)
                          else None)),
            }
        except Exception:
            backup = self.path.with_name(
                self.path.name + ".corrupt-" +
                _now_iso(self.clock()).replace(":", "").replace("-", ""))
            try:
                os.replace(str(self.path), str(backup))
                os.chmod(str(backup), 0o600)
            except OSError:
                pass
            return self._empty()

    def _save_locked(self):
        self.state_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        payload = json.dumps(
            self.data, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
        fd, tmp = tempfile.mkstemp(
            dir=str(self.state_dir), prefix=".competitor-radar-",
            suffix=".json")
        try:
            os.fchmod(fd, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(tmp, str(self.path))
            try:
                os.chmod(str(self.path), 0o600)
            except OSError:
                pass
        except Exception:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise

    # ------------------------------------------------------------ GitHub
    def _fetch_json(self, path):
        url = self.api_base + path
        headers = {
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": USER_AGENT,
        }
        if self.token:
            headers["Authorization"] = "Bearer " + self.token
        request = urllib.request.Request(url, headers=headers, method="GET")
        try:
            with self._opener.open(request, timeout=self.timeout) as response:
                raw = response.read(2 * 1024 * 1024)
        except urllib.error.HTTPError as exc:
            if exc.code in (403, 429):
                raise RadarError(
                    "GitHub API rate limit or access denied (HTTP %d)" %
                    exc.code, "rate_limited", 502) from exc
            if exc.code == 404:
                raise RadarError(
                    "GitHub repository not found", "repo_not_found",
                    404) from exc
            raise RadarError(
                "GitHub API request failed (HTTP %d)" % exc.code,
                "github_error", 502) from exc
        except (urllib.error.URLError, socket.timeout, TimeoutError,
                OSError) as exc:
            raise RadarError(
                "GitHub API request failed: " + _clean(exc, 160),
                "network_error", 502) from exc
        try:
            return json.loads(raw.decode("utf-8", "replace"))
        except ValueError as exc:
            raise RadarError(
                "GitHub API returned invalid JSON", "bad_github_response",
                502) from exc

    def _safe_fetch(self, path, errors, label):
        try:
            return self._fetch_json(path)
        except RadarError as exc:
            errors.append("%s: %s (%s)" % (label, str(exc), exc.code))
            return None

    def _collect_one(self, competitor):
        repo = competitor["repo"]
        quoted = urllib.parse.quote(repo, safe="/")
        repo_data = self._fetch_json("/repos/" + quoted)
        if not isinstance(repo_data, dict):
            raise RadarError(
                "GitHub repository response was invalid",
                "bad_github_response", 502)
        partial_errors = []
        releases_raw = self._safe_fetch(
            "/repos/%s/releases?per_page=%d" % (quoted, MAX_ITEMS),
            partial_errors, "releases")
        commits_raw = self._safe_fetch(
            "/repos/%s/commits?per_page=%d" % (quoted, MAX_ITEMS),
            partial_errors, "commits")
        issues_raw = self._safe_fetch(
            "/repos/%s/issues?state=all&sort=updated&per_page=%d" % (
                quoted, MAX_ITEMS * 2),
            partial_errors, "issues")
        releases = []
        for row in (releases_raw if isinstance(releases_raw, list) else []):
            if not isinstance(row, dict):
                continue
            url = _https_url(row.get("html_url"))
            tag = _clean(row.get("tag_name") or row.get("name"), 80)
            if not url or not tag:
                continue
            releases.append({
                "tag": tag,
                "name": _clean(row.get("name") or tag, 160),
                "publishedAt": str(row.get("published_at") or "")[:40],
                "url": url,
            })
            if len(releases) >= MAX_ITEMS:
                break
        commits = []
        for row in (commits_raw if isinstance(commits_raw, list) else []):
            if not isinstance(row, dict):
                continue
            commit = row.get("commit") if isinstance(row.get("commit"), dict) else {}
            message = str(commit.get("message") or "").split("\n", 1)[0]
            url = _https_url(row.get("html_url"))
            sha = str(row.get("sha") or "")[:7]
            if not url or not sha:
                continue
            author = commit.get("author") if isinstance(
                commit.get("author"), dict) else {}
            commits.append({
                "sha": sha,
                "message": _clean(message, 160),
                "date": str(author.get("date") or "")[:40],
                "url": url,
            })
            if len(commits) >= MAX_ITEMS:
                break
        issues = []
        for row in (issues_raw if isinstance(issues_raw, list) else []):
            if not isinstance(row, dict) or row.get("pull_request"):
                continue
            url = _https_url(row.get("html_url"))
            number = _int(row.get("number"))
            if not url or not number:
                continue
            issues.append({
                "number": number,
                "title": _clean(row.get("title"), 160),
                "state": (
                    "closed" if str(row.get("state") or "").lower() == "closed"
                    else "open"),
                "updatedAt": str(row.get("updated_at") or "")[:40],
                "url": url,
            })
            if len(issues) >= MAX_ITEMS:
                break
        return {
            "competitorId": competitor["id"],
            "name": competitor["name"],
            "repo": repo,
            "url": _https_url(repo_data.get("html_url")) or
            ("https://github.com/" + repo),
            "description": _clean(repo_data.get("description"), 240),
            "stars": _int(repo_data.get("stargazers_count")),
            "forks": _int(repo_data.get("forks_count")),
            "openIssues": _int(repo_data.get("open_issues_count")),
            "pushedAt": str(repo_data.get("pushed_at") or "")[:40],
            "fetchedAt": _now_iso(self.clock()),
            "releases": releases,
            "commits": commits,
            "issues": issues,
            "partialErrors": partial_errors[:10],
        }

    def collect(self, competitors):
        """Return (snapshots, errors); never raises for one bad repo."""
        snapshots = []
        errors = []
        for competitor in competitors:
            try:
                if callable(self.fetcher):
                    snapshot = self.fetcher(competitor, self)
                else:
                    snapshot = self._collect_one(competitor)
                if not isinstance(snapshot, dict):
                    raise RadarError(
                        "collector returned invalid snapshot",
                        "bad_snapshot", 502)
                snapshot.setdefault("competitorId", competitor["id"])
                snapshot.setdefault("name", competitor["name"])
                snapshot.setdefault("repo", competitor["repo"])
                snapshot.setdefault("url",
                                    "https://github.com/" + competitor["repo"])
                snapshots.append(snapshot)
            except RadarError as exc:
                errors.append({
                    "competitorId": competitor["id"],
                    "name": competitor["name"],
                    "repo": competitor["repo"],
                    "code": exc.code,
                    "error": _clean(str(exc), 300),
                })
            except Exception as exc:  # pragma: no cover - defensive
                errors.append({
                    "competitorId": competitor["id"],
                    "name": competitor["name"],
                    "repo": competitor["repo"],
                    "code": "collect_failed",
                    "error": _clean(exc, 300),
                })
        return snapshots, errors

    # ------------------------------------------------------------- diff
    @staticmethod
    def diff_snapshots(previous, snapshots):
        prev_rows = {}
        if isinstance(previous, dict):
            for row in previous.get("snapshots") or []:
                if isinstance(row, dict) and row.get("competitorId"):
                    prev_rows[row["competitorId"]] = row
        out = []
        for snap in snapshots:
            prev = prev_rows.get(snap.get("competitorId"))
            baseline = prev is None
            prev_release_urls = {
                item.get("url") for item in (prev or {}).get("releases") or []
                if isinstance(item, dict)
            }
            prev_commit_shas = {
                item.get("sha") for item in (prev or {}).get("commits") or []
                if isinstance(item, dict)
            }
            prev_issues = {
                item.get("url"): item for item in (prev or {}).get("issues") or []
                if isinstance(item, dict)
            }
            new_releases = [] if baseline else [
                item for item in snap.get("releases") or []
                if item.get("url") not in prev_release_urls
            ]
            new_commits = [] if baseline else [
                item for item in snap.get("commits") or []
                if item.get("sha") not in prev_commit_shas
            ]
            new_issues = [] if baseline else [
                item for item in snap.get("issues") or []
                if item.get("url") not in prev_issues
            ]
            closed_issues = [] if baseline else [
                item for item in snap.get("issues") or []
                if item.get("state") == "closed"
                and (prev_issues.get(item.get("url")) or {}).get("state") == "open"
            ]
            stars = _int(snap.get("stars"))
            forks = _int(snap.get("forks"))
            open_issues = _int(snap.get("openIssues"))
            out.append({
                "competitorId": snap.get("competitorId", ""),
                "name": snap.get("name", ""),
                "repo": snap.get("repo", ""),
                "url": snap.get("url", ""),
                "baseline": baseline,
                "stars": stars,
                "starsDelta": None if baseline else stars - _int(prev.get("stars")),
                "forks": forks,
                "forksDelta": None if baseline else forks - _int(prev.get("forks")),
                "openIssues": open_issues,
                "openIssuesDelta": (
                    None if baseline
                    else open_issues - _int(prev.get("openIssues"))),
                "newReleases": new_releases[:MAX_ITEMS],
                "newCommits": new_commits[:MAX_ITEMS],
                "newIssues": new_issues[:MAX_ITEMS],
                "closedIssues": closed_issues[:MAX_ITEMS],
                "partialErrors": list(snap.get("partialErrors") or []),
            })
        return out

    # ----------------------------------------------------------- matrix
    def update_matrix(self, body):
        body = body if isinstance(body, dict) else {}
        changes = body.get("changes")
        if changes is None and "competitorId" in body:
            changes = [body]
        if not isinstance(changes, list) or not changes:
            raise RadarError(
                "changes must be a non-empty list", "bad_matrix", 400)
        if len(changes) > 64:
            raise RadarError("too many matrix changes", "bad_matrix", 400)
        with self.lock:
            competitors = self.data.get("competitors") or []
            by_id = {row["id"]: row for row in competitors}
            capability_ids = {row["id"] for row in CAPABILITIES}
            validated = []
            for item in changes:
                if not isinstance(item, dict):
                    raise RadarError(
                        "matrix change must be an object", "bad_matrix", 400)
                cid = str(item.get("competitorId") or "").strip()
                cap_id = str(item.get("capabilityId") or "").strip()
                status = str(item.get("status") or "").strip().lower()
                evidence_raw = item.get("evidence", "")
                if cid not in by_id:
                    raise RadarError(
                        "unknown competitorId", "bad_matrix", 400)
                if cap_id not in capability_ids:
                    raise RadarError(
                        "unknown capabilityId", "bad_matrix", 400)
                if status not in STATUS_VALUES:
                    raise RadarError(
                        "status must be yes, partial, no or unknown",
                        "bad_matrix", 400)
                if evidence_raw in (None, ""):
                    evidence = ""
                else:
                    evidence = _https_url(evidence_raw)
                    if not evidence:
                        raise RadarError(
                            "evidence must be an http(s) URL", "bad_matrix",
                            400)
                validated.append((cid, cap_id, status, evidence))
            now = _now_iso(self.clock())
            matrix = self.data.setdefault(
                "matrix", _default_matrix(competitors))
            for cid, cap_id, status, evidence in validated:
                cell = matrix.setdefault(cid, {}).setdefault(
                    cap_id, {"status": "unknown", "evidence": "",
                             "updatedAt": ""})
                cell["status"] = status
                cell["evidence"] = evidence
                cell["updatedAt"] = now
            self._save_locked()
            return {
                "matrix": matrix_rows(matrix, competitors),
                "updated": len(validated),
            }

    # ---------------------------------------------------------- reports
    def _run_objective(self, date, snapshots, diffs):
        new_releases = sum(len(row["newReleases"]) for row in diffs)
        new_commits = sum(len(row["newCommits"]) for row in diffs)
        new_issues = sum(len(row["newIssues"]) for row in diffs)
        return (
            "竞品观察雷达日报 %s：%d 家竞品，新增 %d 条 Release、"
            "%d 条提交、%d 个 Issue" % (
                date, len(snapshots), new_releases, new_commits,
                new_issues))

    def _create_workbench_run(self, objective, workspace_id):
        run_id = ""
        run_error = ""
        if not callable(self.create_run):
            return run_id, "当前 bridge 未提供 Run 服务，日报仅保存在雷达中"
        workspace = str(workspace_id or "").strip()
        if not workspace and callable(self.workspace_provider):
            try:
                workspace = str(self.workspace_provider() or "").strip()
            except Exception:
                workspace = ""
        if not workspace:
            return run_id, "没有可用工作区，未创建工作台 Run"
        try:
            created = self.create_run({
                "objective": _clean(objective, 4000),
                "workspaceId": workspace,
            })
            if isinstance(created, dict):
                summary = created.get("run")
                summary = summary if isinstance(summary, dict) else created
                run_id = str(summary.get("id") or "")
            if not run_id:
                run_error = "工作台 Run 已提交但未返回编号"
        except Exception as exc:
            run_error = "创建工作台 Run 失败：" + _clean(str(exc), 200)
        return run_id, run_error

    @staticmethod
    def _render_report(date, collected_at, snapshots, diffs, matrix_changes,
                       matrix_baseline, errors, run_id, run_error):
        lines = [
            "# 竞品观察雷达日报 · " + date,
            "",
            "- 采集时间：%s（GitHub REST API 代理指标）" % collected_at,
            "- 覆盖竞品：%d 家（Orca 优先）· 每项动态均附 GitHub 原始链接" %
            len(snapshots),
        ]
        if run_id:
            lines.append("- 工作台 Run：`%s`" % run_id)
        elif run_error:
            lines.append("- 工作台 Run：未创建（%s）" % run_error)
        lines.extend([
            "",
            "## 指标概览",
            "",
            "| 竞品 | Stars | ΔStars | Forks | 未关闭 Issues | 最新 Release | 仓库链接 |",
            "|---|---:|---:|---:|---:|---|---|",
        ])
        diff_by_id = {row["competitorId"]: row for row in diffs}
        for snap in snapshots:
            diff = diff_by_id.get(snap.get("competitorId"), {})
            delta = diff.get("starsDelta")
            delta_text = "—" if delta is None else ("%+d" % delta)
            releases = snap.get("releases") or []
            latest = releases[0] if releases else None
            latest_text = (
                "[%s](%s)" % (latest["tag"], latest["url"])
                if latest else "—")
            lines.append("| %s | %d | %s | %d | %d | %s | [%s](%s) |" % (
                snap.get("name") or snap.get("competitorId"),
                _int(snap.get("stars")),
                delta_text,
                _int(snap.get("forks")),
                _int(snap.get("openIssues")),
                latest_text,
                snap.get("repo") or "",
                snap.get("url") or "",
            ))
        lines.extend(["", "## 每日动态", ""])
        if not snapshots:
            lines.append("- 本次采集没有获得任何竞品数据。")
        for snap in snapshots:
            diff = diff_by_id.get(snap.get("competitorId")) or {}
            name = snap.get("name") or snap.get("competitorId")
            repo = snap.get("repo") or ""
            lines.append("### %s（%s）" % (name, repo))
            lines.append("")
            if diff.get("baseline"):
                releases = snap.get("releases") or []
                commits = snap.get("commits") or []
                parts = [
                    "Stars %d" % _int(snap.get("stars")),
                    "Forks %d" % _int(snap.get("forks")),
                    "未关闭 Issues %d" % _int(snap.get("openIssues")),
                ]
                if releases:
                    parts.append("最新 Release [%s](%s)" % (
                        releases[0]["tag"], releases[0]["url"]))
                if commits:
                    parts.append("最近提交 [%s](%s) %s" % (
                        commits[0]["sha"], commits[0]["url"],
                        commits[0].get("message") or ""))
                lines.append("- 首次采集基线：" + " · ".join(parts))
            else:
                stars_delta = diff.get("starsDelta") or 0
                forks_delta = diff.get("forksDelta") or 0
                issues_delta = diff.get("openIssuesDelta") or 0
                lines.append(
                    "- 指标：Stars %d（%+d）· Forks %d（%+d）· "
                    "未关闭 Issues %d（%+d）" % (
                        _int(snap.get("stars")), stars_delta,
                        _int(snap.get("forks")), forks_delta,
                        _int(snap.get("openIssues")), issues_delta))
                new_items = False
                for item in diff.get("newReleases") or []:
                    new_items = True
                    lines.append("- 新 Release：[%s](%s)（%s）" % (
                        item.get("tag"), item.get("url"),
                        item.get("publishedAt") or "时间未知"))
                for item in diff.get("newCommits") or []:
                    new_items = True
                    lines.append("- 新提交：[%s](%s) %s" % (
                        item.get("sha"), item.get("url"),
                        item.get("message") or ""))
                for item in diff.get("newIssues") or []:
                    new_items = True
                    lines.append("- 新 Issue/动态：[#%s %s](%s)（%s）" % (
                        item.get("number"), item.get("title"),
                        item.get("url"),
                        "已关闭" if item.get("state") == "closed" else "开放"))
                for item in diff.get("closedIssues") or []:
                    new_items = True
                    lines.append("- 已关闭 Issue：[#%s %s](%s)" % (
                        item.get("number"), item.get("title"),
                        item.get("url")))
                if not new_items:
                    lines.append("- 无新增 Release / 提交 / Issue")
            for detail in diff.get("partialErrors") or []:
                lines.append("- 部分接口采集失败：%s" % _clean(detail, 200))
            lines.append("")
        lines.extend(["## 能力矩阵变更", ""])
        if matrix_baseline:
            lines.append("- 首次记录能力矩阵基线（竞品 × 能力，证据链接见「能力矩阵」）。")
        elif matrix_changes:
            for change in matrix_changes:
                arrow = "%s → %s" % (
                    change.get("fromLabel") or "（无）",
                    change.get("toLabel") or "（无）")
                evidence = change.get("evidence") or ""
                link = ("（[证据](%s)）" % evidence) if evidence else ""
                lines.append("- %s · %s：%s%s" % (
                    change.get("competitorName"),
                    change.get("capabilityName"), arrow, link))
        else:
            lines.append("- 能力矩阵较上一份日报无变更。")
        lines.append("")
        if errors:
            lines.extend(["## 数据缺口", ""])
            for row in errors:
                lines.append("- %s（%s）：%s（%s）" % (
                    row.get("name"), row.get("repo"), row.get("error"),
                    row.get("code")))
            lines.append("")
        lines.extend([
            "## 证据说明",
            "",
            "- 所有发布、提交、Issue 链接均来自 GitHub REST API 返回的 "
            "`html_url`，可直接打开核对原始记录。",
            "- 指标为代理值（Stars/Forks/开放 Issue 数），不代表产品质量结论。",
        ])
        text = "\n".join(lines) + "\n"
        if len(text) > MAX_MARKDOWN:
            text = text[:MAX_MARKDOWN - 40] + "\n…（日报内容已截断）\n"
        return text

    def generate_report(self, workspace_id="", trigger="manual"):
        with self.lock:
            competitors = copy.deepcopy(
                self.data.get("competitors") or
                [dict(row) for row in DEFAULT_COMPETITORS])
            previous_snapshot = copy.deepcopy(self.data.get("lastSnapshot"))
            previous_matrix = copy.deepcopy(self.data.get("lastMatrix"))
            matrix = copy.deepcopy(self.data.get("matrix") or
                                   _default_matrix(competitors))
            had_previous_report = bool(self.data.get("reports"))
        snapshots, errors = self.collect(competitors)
        if not snapshots and errors:
            first = errors[0]
            raise RadarError(
                "all competitor collections failed: " + str(first.get("error")),
                "radar_collect_failed", 502)
        now_ts = self.clock()
        now = _now_iso(now_ts)
        date = _today(now_ts)
        diffs = self.diff_snapshots(previous_snapshot, snapshots)
        matrix_baseline = not had_previous_report or previous_matrix is None
        matrix_changes = (
            [] if matrix_baseline
            else diff_matrix(previous_matrix, matrix, competitors))
        objective = self._run_objective(date, snapshots, diffs)
        run_id, run_error = self._create_workbench_run(objective, workspace_id)
        markdown = self._render_report(
            date, now, snapshots, diffs, matrix_changes, matrix_baseline,
            errors, run_id, run_error)
        summary = {
            "competitors": len(snapshots),
            "newReleases": sum(len(row["newReleases"]) for row in diffs),
            "newCommits": sum(len(row["newCommits"]) for row in diffs),
            "newIssues": sum(len(row["newIssues"]) for row in diffs),
            "matrixChanges": len(matrix_changes),
            "errors": len(errors),
        }
        report = {
            "id": "radar-" + date,
            "date": date,
            "trigger": _clean(trigger, 40) or "manual",
            "generatedAt": now,
            "objective": objective,
            "markdown": markdown,
            "summary": summary,
            "diff": diffs,
            "matrixChanges": matrix_changes,
            "matrixBaseline": matrix_baseline,
            "errors": errors,
            "runId": run_id,
            "runError": run_error,
            "snapshots": snapshots,
        }
        with self.lock:
            self.data["competitors"] = competitors
            reports = [
                row for row in (self.data.get("reports") or [])
                if row.get("id") != report["id"]
            ]
            reports.append(report)
            self.data["reports"] = reports[-MAX_REPORTS:]
            self.data["lastSnapshot"] = {"date": date, "at": now,
                                         "snapshots": snapshots}
            self.data["lastMatrix"] = copy.deepcopy(matrix)
            self._save_locked()
        return copy.deepcopy(report)

    # ------------------------------------------------------------ public
    def _report_summary(self, report):
        return {
            "id": report.get("id", ""),
            "date": report.get("date", ""),
            "trigger": report.get("trigger", "manual"),
            "generatedAt": report.get("generatedAt", ""),
            "objective": report.get("objective", ""),
            "summary": copy.deepcopy(report.get("summary") or {}),
            "matrixBaseline": bool(report.get("matrixBaseline")),
            "runId": report.get("runId", ""),
            "runError": report.get("runError", ""),
            "errors": copy.deepcopy(report.get("errors") or []),
        }

    def public_report(self, report):
        out = self._report_summary(report)
        out["markdown"] = str(report.get("markdown") or "")
        out["matrixChanges"] = copy.deepcopy(
            report.get("matrixChanges") or [])
        out["diff"] = copy.deepcopy(report.get("diff") or [])
        return out

    def get_state(self):
        with self.lock:
            competitors = copy.deepcopy(self.data.get("competitors") or [])
            matrix = copy.deepcopy(self.data.get("matrix") or {})
            reports = copy.deepcopy(self.data.get("reports") or [])
            last = copy.deepcopy(self.data.get("lastSnapshot") or None)
        return {
            "version": VERSION,
            "competitors": competitors,
            "capabilities": [dict(row) for row in CAPABILITIES],
            "matrix": matrix_rows(matrix, competitors),
            "reports": [self._report_summary(row) for row in reversed(reports)],
            "latestReport": (
                self.public_report(reports[-1]) if reports else None),
            "lastSnapshotDate": (
                str((last or {}).get("date") or "") if last else ""),
            "statusLabels": dict(STATUS_LABELS),
        }

    def get_report(self, report_id):
        report_id = str(report_id or "").strip()
        if not _REPORT_ID_RE.match(report_id):
            raise RadarError("invalid report id", "invalid_id", 400)
        with self.lock:
            report = next(
                (row for row in self.data.get("reports") or []
                 if row.get("id") == report_id), None)
            if not report:
                raise RadarError("report not found", "not_found", 404)
            return self.public_report(report)
