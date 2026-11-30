#!/usr/bin/env python3
"""Assemble a mission's agent outputs into one coherent delivery package.

The mission engine deliberately keeps per-task artifacts separate: they are the
audit trail. This module turns those artifacts into a single folder with
normalized paths, newest/best versions, a manifest and run hints, so a user can
see what the team actually produced instead of downloading a flat pile of
randomly-prefixed files.

It does not execute generated code. It only copies artifact bytes, removes path
traversal and secret-like names, and writes README/MANIFEST metadata.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import zipfile
from pathlib import Path

DELIVERY_VERSION = "1.0"
RESERVED = {"DELIVERY.md", "MANIFEST.json"}
FORBIDDEN_NAMES = {
    ".env", "providers.json", "bridge-state.json", "missions.json",
    "id_rsa", "id_ed25519", "credentials.json", "auth.json",
}
CODE_EXTENSIONS = {
    ".py", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".html", ".htm",
    ".css", ".scss", ".sh", ".go", ".rs", ".java", ".c", ".cpp", ".h",
    ".json", ".yml", ".yaml", ".toml", ".sql",
}
SYSTEM_WORDS = (
    "系统", "平台", "应用", "网站", "商城", "电商", "工具", "服务",
    "system", "platform", "application", "website", "service", "server",
    "app", "tool", "dashboard", "api",
)


def _text(value, limit=1000):
    return str(value or "").strip()[:limit]


def _sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def normalize_path(name):
    """Return a safe, canonical relative path for an artifact name."""
    raw = str(name or "").replace("\\", "/").strip()
    while raw.startswith("./"):
        raw = raw[2:]
    if raw.startswith("files/"):
        raw = raw[6:]
    parts = []
    for part in raw.split("/"):
        part = part.strip()
        if part in ("", ".", ".."):
            continue
        if part in FORBIDDEN_NAMES or part.startswith(".env"):
            return ""
        parts.append(part)
    if not parts:
        return ""
    # Keep one directory level for generated docs, but do not let a model
    # create an arbitrary deep tree outside the package.
    if len(parts) > 8:
        parts = parts[:7] + [parts[-1]]
    return "/".join(parts)


def _task_index(mission):
    by_artifact = {}
    for task in (mission or {}).get("tasks") or []:
        for artifact_id in task.get("artifactIds") or []:
            by_artifact[str(artifact_id)] = task
    return by_artifact


def _artifact_bytes(artifact):
    path = str(artifact.get("path") or "")
    if path:
        try:
            file_path = Path(path)
            if file_path.is_file():
                return file_path.read_bytes(), ""
        except OSError as exc:
            return b"", "无法读取文件：" + str(exc)[:120]
    text = str(artifact.get("extractedText") or "")
    if text:
        return text.encode("utf-8"), ""
    return b"", "交付文件缺失或为空"


def _is_code(path):
    return Path(path).suffix.lower() in CODE_EXTENSIONS


def _looks_like_system(mission):
    text = (_text(mission.get("title"), 200) + " " +
            _text(mission.get("description"), 2000)).lower()
    return any(word in text for word in SYSTEM_WORDS)


def selected_files(mission, artifacts):
    """Choose one best artifact per normalized path.

    Prefer a substantial version (>= 200 bytes) over a tiny placeholder, then
    the newest version. The artifact stores the original display name, so paths
    such as ``files/src/index.js`` and ``src/index.js`` merge as intended.
    """
    task_by_artifact = _task_index(mission)
    # A failed or superseded run leaves its artifacts in history, but the task
    # now points at the latest delivery. Do not let an orphaned newer file
    # override the task's actual result in the package.
    referenced = set(task_by_artifact)
    groups = {}
    skipped = []
    for artifact in artifacts or []:
        if not isinstance(artifact, dict):
            continue
        artifact_id = str(artifact.get("id") or "")
        if str(artifact.get("missionId") or "") and mission:
            if artifact.get("missionId") != mission.get("id"):
                continue
        if mission and referenced and artifact_id not in referenced:
            if str(artifact.get("uploadedBy") or "") not in ("boss", "user", "system"):
                skipped.append({"name": str(artifact.get("name") or "file"),
                                "reason": "superseded artifact is not referenced by any current task"})
                continue
        name = str(artifact.get("name") or "file")
        path = normalize_path(name)
        if not path:
            skipped.append({"name": name, "reason": "unsafe or secret-like name"})
            continue
        if artifact.get("uploadedBy") == "system" and name.startswith("工作流契约"):
            path = "workflow/" + path
        elif artifact.get("uploadedBy") == "boss":
            path = "source/" + path
        task = task_by_artifact.get(artifact_id) or {}
        score = (
            1 if int(artifact.get("size") or 0) >= 200 else 0,
            str(artifact.get("createdAt") or ""),
            int(artifact.get("size") or 0),
        )
        row = {
            "path": path,
            "name": name,
            "artifactId": artifact_id,
            "size": int(artifact.get("size") or 0),
            "createdAt": str(artifact.get("createdAt") or ""),
            "taskId": task.get("id") or "",
            "taskTitle": task.get("title") or "",
            "agentId": task.get("assigneeId") or artifact.get("uploadedBy") or "",
            "agentName": task.get("assigneeName") or "",
            "verification": (task.get("verification") or {}).get("status") or "",
            "score": score,
        }
        groups.setdefault(path, []).append(row)
    files = []
    duplicates = []
    for path, rows in groups.items():
        rows.sort(key=lambda item: item["score"], reverse=True)
        chosen = dict(rows[0])
        if len(rows) > 1:
            duplicates.append({"path": path, "versions": len(rows),
                               "selected": chosen["artifactId"]})
        chosen.pop("score", None)
        files.append(chosen)
    files.sort(key=lambda item: item["path"])
    return files, duplicates, skipped


def _entry_candidates(paths):
    """Return runnable entry files, including projects nested under one root."""
    names = ("start.sh", "run.sh", "package.json", "server.py", "app.py", "main.py",
             "src/index.js", "index.js", "index.html")
    rows = []
    for path in paths:
        if Path(path).name not in names:
            continue
        depth = path.count("/")
        # Ignore fixtures/docs nested more than a normal project root.
        if depth > 3:
            continue
        rows.append((depth, path))
    rows.sort()
    return [path for _, path in rows[:8]]


def _run_hints(files):
    paths = {row["path"] for row in files}
    hints = []
    entries = _entry_candidates(paths)
    # Prefer a concrete start script at the root or in the delivered project root.
    for path in entries:
        name = Path(path).name
        if name in ("start.sh", "run.sh") and path.count("/") <= 2:
            hints.insert(0, "bash " + path)
            break
    has_start_script = any(Path(path).name in ("start.sh", "run.sh") for path in entries)
    if "package.json" in paths:
        hints.append("npm install")
        hints.append("npm start（若 package.json 有 start；否则 npm run dev）")
    if "index.html" in paths and not has_start_script:
        hints.append("python3 -m http.server 8000（然后打开 http://127.0.0.1:8000）")
    for path in entries:
        name = Path(path).name
        root = str(Path(path).parent)
        if name == "package.json" and root not in ("", "."):
            hints.append("cd %s && npm install && npm start" % root)
        elif name == "index.html" and root not in ("", ".") and not has_start_script:
            hints.append("cd %s && python3 -m http.server 8000" % root)
        elif name in ("server.py", "app.py", "main.py") and path.count("/") <= 2 \
                and not has_start_script:
            hints.append("python3 " + path)
    for name in ("src/index.js", "index.js"):
        if name in paths:
            hints.append("node " + name)
            break
    if "Dockerfile" in paths:
        hints.append("docker build -t mission-delivery .")
    if "requirements.txt" in paths:
        hints.append("pip install -r requirements.txt")
    return hints


def summary(mission, artifacts):
    files, duplicates, skipped = selected_files(mission, artifacts)
    tasks = (mission or {}).get("tasks") or []
    agents = {}
    for row in files:
        key = row.get("agentId") or row.get("agentName") or "unknown"
        item = agents.setdefault(key, {
            "id": key, "name": row.get("agentName") or key, "files": 0, "tasks": set()
        })
        item["files"] += 1
        if row.get("taskId"):
            item["tasks"].add(row["taskId"])
    agent_rows = []
    for item in agents.values():
        item["taskCount"] = len(item.pop("tasks"))
        agent_rows.append(item)
    agent_rows.sort(key=lambda item: (-item["files"], item["name"]))
    entrypoints = []
    paths = {row["path"] for row in files}
    for path in _entry_candidates(paths):
        if path not in entrypoints:
            entrypoints.append(path)
    if "Dockerfile" in paths and "Dockerfile" not in entrypoints:
        entrypoints.append("Dockerfile")
    code_files = [row for row in files if _is_code(row["path"])]
    docs = [row for row in files if row["path"].lower().endswith((".md", ".txt", ".pdf", ".docx"))]
    warnings = []
    if not files:
        warnings.append("没有任何交付文件")
    if files and not any(row["path"].lower().endswith("readme.md") for row in files):
        warnings.append("没有 README.md；已生成 DELIVERY.md 说明")
    if _looks_like_system(mission):
        if not code_files:
            warnings.append("任务描述像系统开发，但没有检测到代码文件")
        if not entrypoints:
            warnings.append("没有检测到可运行入口（package.json / server.py / index.html）")
    missing_tasks = [t.get("title") or t.get("id") for t in tasks
                     if t.get("status") == "done" and not (t.get("artifactIds") or [])]
    if missing_tasks:
        warnings.append("以下已完成任务没有交付文件：" + "、".join(str(x) for x in missing_tasks[:6]))
    failed_verification = [row["path"] for row in files
                           if row.get("verification") == "failed"]
    if failed_verification:
        warnings.append("有验证失败的任务交付：" + "、".join(failed_verification[:5]))
    if duplicates:
        warnings.append("有 %d 个路径存在多版本，已选最新/最完整版本" % len(duplicates))
    verification = {"passed": 0, "failed": 0, "unverified": 0, "missing": 0,
                    "testsPassed": 0, "testsFailed": 0, "testsSkipped": 0}
    for task in tasks:
        report = task.get("verification") or {}
        state = str(report.get("status") or "")
        if state == "passed":
            verification["passed"] += 1
        elif state == "failed":
            verification["failed"] += 1
        elif state in ("unverified", "none", ""):
            verification["missing"] += 1
        else:
            verification["unverified"] += 1
        test_run = report.get("testRun") or {}
        test_state = str(test_run.get("status") or "")
        if test_state == "passed":
            verification["testsPassed"] += 1
        elif test_state == "failed":
            verification["testsFailed"] += 1
        elif test_state:
            verification["testsSkipped"] += 1
    # Multiple versions are evidence of a rerun, not an incomplete package.
    blocking_warnings = [warning for warning in warnings
                         if "多版本" not in warning and "没有 README.md" not in warning]
    status = "empty" if not files else ("partial" if blocking_warnings else "ready")
    return {
        "version": DELIVERY_VERSION,
        "status": status,
        "missionId": (mission or {}).get("id") or "",
        "title": (mission or {}).get("title") or "",
        "fileCount": len(files),
        "taskCount": len(tasks),
        "tasksWithFiles": len({row["taskId"] for row in files if row["taskId"]}),
        "agentCount": len(agent_rows),
        "codeFiles": len(code_files),
        "docFiles": len(docs),
        "entrypoints": entrypoints,
        "verification": verification,
        "runHints": _run_hints(files),
        "agents": agent_rows,
        "files": files,
        "duplicates": duplicates,
        "skipped": skipped,
        "warnings": warnings,
    }


def _markdown(mission, view):
    lines = [
        "# " + (mission.get("title") or "Mission delivery"),
        "",
        "- 任务：" + str(mission.get("id") or ""),
        "- 状态：" + str(mission.get("status") or ""),
        "- 交付状态：" + view["status"],
        "- 文件：" + str(view["fileCount"]) + " · 任务：" + str(view["taskCount"]) +
        " · Agent：" + str(view["agentCount"]),
        "",
        "## 目标",
        "",
        str(mission.get("description") or ""),
        "",
        "## 运行提示",
        "",
    ]
    lines += ["- " + hint for hint in view["runHints"]] or ["- 没有检测到自动运行入口，请查看文件与 README。"]
    verification = view.get("verification") or {}
    lines += ["", "## 验证", "", "- 任务验证：%s 通过 · %s 失败 · %s 未验证" % (
        verification.get("passed", 0), verification.get("failed", 0),
        verification.get("missing", 0) + verification.get("unverified", 0))]
    if verification.get("testsPassed") or verification.get("testsFailed") or verification.get("testsSkipped"):
        lines.append("- 自动化测试：%s 通过 · %s 失败 · %s 未执行" % (
            verification.get("testsPassed", 0), verification.get("testsFailed", 0),
            verification.get("testsSkipped", 0)))
    lines += ["", "## 文件", ""]
    for row in view["files"]:
        lines.append("- `" + row["path"] + "` · " + str(row["size"]) + " B" +
                     (" · " + row["taskTitle"] if row.get("taskTitle") else ""))
    lines += ["", "## Agent 贡献", ""]
    for agent in view["agents"]:
        lines.append("- **" + agent["name"] + "** · " + str(agent["files"]) + " 个文件 · " +
                     str(agent["taskCount"]) + " 个任务")
    if view["warnings"]:
        lines += ["", "## 交付警告", ""]
        lines += ["- " + warning for warning in view["warnings"]]
    lines += ["", "## 多版本说明", ""]
    if view["duplicates"]:
        for row in view["duplicates"][:20]:
            lines.append("- `" + row["path"] + "` · " + str(row["versions"]) + " 个版本，已选最新/最完整")
    else:
        lines.append("- 无")
    lines.append("")
    return "\n".join(lines)


def build(mission, artifacts, dest):
    """Write the assembled delivery folder and return its summary."""
    dest = Path(dest)
    if dest.exists():
        shutil.rmtree(dest)
    dest.mkdir(parents=True, exist_ok=True)
    view = summary(mission, artifacts)
    by_path = {row["path"]: row for row in view["files"]}
    written = []
    for artifact in artifacts or []:
        if not isinstance(artifact, dict):
            continue
        path = normalize_path(str(artifact.get("name") or "file"))
        if not path:
            continue
        if artifact.get("uploadedBy") == "system" and str(artifact.get("name") or "").startswith("工作流契约"):
            path = "workflow/" + path
        elif artifact.get("uploadedBy") == "boss":
            path = "source/" + path
        chosen = by_path.get(path)
        if not chosen or chosen.get("artifactId") != artifact.get("id"):
            continue
        data, error = _artifact_bytes(artifact)
        if error or not data:
            view["warnings"].append(path + "：" + (error or "空文件"))
            continue
        target = dest / path
        target.parent.mkdir(parents=True, exist_ok=True)
        if path in RESERVED:
            continue
        target.write_bytes(data)
        written.append({"path": path, "size": len(data), "sha256": _sha256_bytes(data)})
    # README is generated only when the team did not deliver one; DELIVERY.md
    # always describes the assembled package.
    (dest / "DELIVERY.md").write_text(_markdown(mission, view), "utf-8")
    if not any(path.lower().endswith("readme.md") for path in by_path):
        (dest / "README.md").write_text(_markdown(mission, view), "utf-8")
        written.append({"path": "README.md", "size": (dest / "README.md").stat().st_size,
                        "sha256": _sha256_bytes((dest / "README.md").read_bytes())})
    manifest = dict(view)
    manifest["written"] = written
    (dest / "MANIFEST.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), "utf-8")
    view["written"] = written
    view["dest"] = str(dest)
    return view


def zip_dir(folder):
    folder = Path(folder)
    import io
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as archive:
        for path in sorted(folder.rglob("*")):
            if path.is_file():
                archive.write(path, str(path.relative_to(folder)).replace(os.sep, "/"))
    return buf.getvalue()
