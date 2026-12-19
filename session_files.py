"""Safe workspace file operations and project commands for main sessions (v1.90).

All paths are resolved inside the session workspace. Symlinks that escape the
workspace, sensitive files, binary/large files and traversal attempts are
rejected with stable error codes so the UI can show actionable Chinese copy.
"""
import hashlib
import os
import re
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import project_config

SKIP_DIRS = {
    ".git", "node_modules", "dist", "build", "__pycache__", ".venv", "venv",
    ".next", ".nuxt", ".pnpm-store", ".cache", ".DS_Store", "coverage",
    "target", ".idea", ".vscode", ".pytest_cache", ".mypy_cache", ".ssh",
}
MAX_READ_BYTES = 512 * 1024
MAX_WRITE_BYTES = 512 * 1024
MAX_TREE_ENTRIES = 400
MAX_TREE_DEPTH = 3
PROTECTED_NAMES = {
    ".env", "providers.json", "credentials.json", ".npmrc", ".netrc",
    "id_rsa", "id_ed25519", ".claude.json", ".git-credentials",
}
PROTECTED_SUFFIXES = (
    ".pem", ".key", ".p12", ".pfx", ".keystore", ".jks", ".kdbx",
)
LANGUAGE_BY_SUFFIX = {
    ".ts": "typescript", ".tsx": "typescript", ".js": "javascript",
    ".jsx": "javascript", ".mjs": "javascript", ".cjs": "javascript",
    ".py": "python", ".md": "markdown", ".markdown": "markdown",
    ".json": "json", ".css": "css", ".scss": "scss", ".html": "html",
    ".htm": "html", ".xml": "xml", ".yml": "yaml", ".yaml": "yaml",
    ".toml": "toml", ".sh": "shell", ".bash": "shell", ".zsh": "shell",
    ".sql": "sql", ".go": "go", ".rs": "rust", ".java": "java",
    ".c": "c", ".h": "c", ".cc": "cpp", ".cpp": "cpp", ".hpp": "cpp",
    ".rb": "ruby", ".php": "php", ".swift": "swift", ".kt": "kotlin",
    ".txt": "text", ".ini": "ini", ".conf": "text", ".vue": "vue",
    ".svelte": "svelte",
}
PATH_RE = re.compile(r"^[A-Za-z0-9._/@+\- ]+$")


class SessionFileError(RuntimeError):
    def __init__(self, message: str, code: str = "file_error",
                 status: int = 400) -> None:
        super().__init__(str(message))
        self.code = str(code or "file_error")
        self.status = int(status or 400)


def _workspace_root(workspace: Any) -> Path:
    raw = str(workspace or "").strip()
    if not raw:
        raise SessionFileError("当前会话未关联工作区", "workspace_required", 400)
    try:
        root = Path(raw).expanduser().resolve(strict=True)
    except OSError:
        raise SessionFileError("工作区目录不存在", "workspace_missing", 404)
    if not root.is_dir():
        raise SessionFileError("工作区不是目录", "workspace_missing", 404)
    return root


def _within(child: Path, root: Path) -> bool:
    return child == root or root in child.parents


def _is_protected(rel: str) -> bool:
    lower = rel.lower()
    parts = [part for part in lower.split("/") if part]
    if any(part == ".ssh" or part == ".git" for part in parts):
        return True
    name = parts[-1] if parts else ""
    if name == ".env.example":
        return False
    if name in PROTECTED_NAMES or name.startswith(".env."):
        return True
    return any(name.endswith(suffix) for suffix in PROTECTED_SUFFIXES)


def _relative_parts(rel: Any) -> List[str]:
    if rel is None:
        return []
    if not isinstance(rel, str):
        raise SessionFileError("文件路径格式无效", "bad_path", 400)
    text = rel.strip().replace("\\", "/")
    if "\x00" in text:
        raise SessionFileError("文件路径包含非法字符", "bad_path", 400)
    if text.startswith("/") or re.match(r"^[A-Za-z]:", text):
        raise SessionFileError("只允许工作区内的相对路径", "bad_path", 400)
    if len(text) > 800:
        raise SessionFileError("文件路径过长", "bad_path", 400)
    parts = [part for part in text.split("/") if part and part != "."]
    if any(part == ".." for part in parts):
        raise SessionFileError("文件路径不能跳出工作区", "bad_path", 400)
    return parts


def _resolve(root: Path, rel: Any, allow_root: bool = False) -> Tuple[Path, str]:
    parts = _relative_parts(rel)
    if not parts and not allow_root:
        raise SessionFileError("缺少文件路径", "bad_path", 400)
    if parts and any(part == ".git" for part in parts):
        raise SessionFileError("不允许访问 .git 目录", "bad_path", 403)
    current = root
    for part in parts:
        current = current / part
        try:
            if current.is_symlink():
                try:
                    resolved = current.resolve(strict=True)
                except OSError:
                    raise SessionFileError("符号链接目标不存在", "bad_path", 400)
                if not _within(resolved, root):
                    raise SessionFileError("不允许通过符号链接访问工作区外文件", "bad_path", 403)
        except OSError:
            raise SessionFileError("无法访问该路径", "bad_path", 400)
    if current.exists() or current.is_symlink():
        try:
            resolved = current.resolve(strict=False)
        except OSError:
            resolved = current
        if not _within(resolved, root):
            raise SessionFileError("文件路径超出工作区范围", "bad_path", 403)
    return current, "/".join(parts)


def _language_for(path: str) -> str:
    suffix = Path(path).suffix.lower()
    return LANGUAGE_BY_SUFFIX.get(suffix, "text")


def _hash_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _entry_size(path: Path) -> int:
    try:
        return int(path.lstat().st_size)
    except OSError:
        return 0


def _walk_tree(root: Path, base_rel: str, depth: int, limit: int,
               out: List[Dict[str, Any]]) -> None:
    directory = root.joinpath(*base_rel.split("/")) if base_rel else root
    try:
        children = list(directory.iterdir())
    except OSError:
        return
    dirs: List[Tuple[str, Path]] = []
    files: List[Tuple[str, Path]] = []
    for child in children:
        name = child.name
        if not name or name == ".DS_Store" or name in SKIP_DIRS:
            continue
        try:
            if child.is_symlink():
                target = child.resolve(strict=True)
                if not _within(target, root):
                    continue
                is_dir = target.is_dir()
            else:
                is_dir = child.is_dir()
        except OSError:
            continue
        item = (name, child)
        if is_dir:
            dirs.append(item)
        elif child.is_file():
            files.append(item)
    dirs.sort(key=lambda row: row[0].casefold())
    files.sort(key=lambda row: row[0].casefold())
    for name, child in dirs + files:
        if len(out) >= limit:
            return
        rel = (base_rel + "/" + name) if base_rel else name
        is_dir = child.is_dir() and not child.is_symlink() or (
            child.is_symlink() and child.resolve().is_dir())
        if is_dir:
            out.append({"path": rel, "name": name, "kind": "dir"})
            if depth > 1:
                _walk_tree(root, rel, depth - 1, limit, out)
        else:
            out.append({
                "path": rel, "name": name, "kind": "file",
                "size": _entry_size(child),
            })


def list_tree(workspace: Any, rel: Any = "", depth: Any = 1,
              limit: Any = MAX_TREE_ENTRIES) -> Dict[str, Any]:
    root = _workspace_root(workspace)
    path, rel_text = _resolve(root, rel, allow_root=True)
    if not path.exists():
        raise SessionFileError("目录不存在", "not_found", 404)
    if not path.is_dir():
        raise SessionFileError("目标不是目录", "not_directory", 400)
    try:
        depth_value = max(1, min(MAX_TREE_DEPTH, int(depth or 1)))
    except (TypeError, ValueError):
        depth_value = 1
    try:
        limit_value = max(1, min(MAX_TREE_ENTRIES, int(limit or MAX_TREE_ENTRIES)))
    except (TypeError, ValueError):
        limit_value = MAX_TREE_ENTRIES
    entries: List[Dict[str, Any]] = []
    _walk_tree(root, rel_text, depth_value, limit_value + 1, entries)
    truncated = len(entries) > limit_value
    entries = entries[:limit_value]
    return {
        "ok": True,
        "path": rel_text,
        "entries": entries,
        "truncated": truncated,
        "limit": limit_value,
    }


def read_file(workspace: Any, rel: Any) -> Dict[str, Any]:
    root = _workspace_root(workspace)
    path, rel_text = _resolve(root, rel)
    if not rel_text:
        raise SessionFileError("缺少文件路径", "bad_path", 400)
    if _is_protected(rel_text):
        raise SessionFileError(
            "该文件可能包含密钥或敏感配置，已禁止在编辑器中查看", "protected_file", 403)
    if not path.exists():
        raise SessionFileError("文件不存在", "not_found", 404)
    if path.is_dir():
        raise SessionFileError("目标是目录，不能作为文件读取", "is_directory", 400)
    try:
        size = int(path.stat().st_size)
    except OSError:
        raise SessionFileError("无法读取文件信息", "read_failed", 400)
    if size > MAX_READ_BYTES:
        raise SessionFileError(
            "文件过大（超过 512 KB），请在外部编辑器中打开", "too_large", 413)
    try:
        raw = path.read_bytes()
    except OSError:
        raise SessionFileError("读取文件失败", "read_failed", 400)
    if b"\x00" in raw[:8192]:
        raise SessionFileError("暂不支持在编辑器中查看二进制文件", "binary_file", 415)
    try:
        content = raw.decode("utf-8")
    except UnicodeDecodeError:
        raise SessionFileError("文件不是有效的 UTF-8 文本", "binary_file", 415)
    return {
        "ok": True,
        "file": {
            "path": rel_text,
            "content": content,
            "size": len(raw),
            "hash": _hash_bytes(raw),
            "language": _language_for(rel_text),
        },
    }


def write_file(workspace: Any, rel: Any, content: Any,
               expected_hash: Any = "") -> Dict[str, Any]:
    root = _workspace_root(workspace)
    path, rel_text = _resolve(root, rel)
    if not rel_text:
        raise SessionFileError("缺少文件路径", "bad_path", 400)
    if _is_protected(rel_text):
        raise SessionFileError(
            "该文件可能包含密钥或敏感配置，已禁止通过编辑器保存", "protected_file", 403)
    if not isinstance(content, str):
        raise SessionFileError("文件内容必须是文本", "bad_content", 400)
    data = content.encode("utf-8")
    if len(data) > MAX_WRITE_BYTES:
        raise SessionFileError(
            "文件内容过大（超过 512 KB），未保存", "too_large", 413)
    if b"\x00" in data:
        raise SessionFileError("不能保存包含 NUL 字节的二进制内容", "bad_content", 400)
    parent = path.parent
    if not parent.exists() or not parent.is_dir():
        raise SessionFileError("上级目录不存在，无法保存", "missing_parent", 400)
    try:
        resolved_parent = parent.resolve(strict=True)
    except OSError:
        raise SessionFileError("无法访问上级目录", "bad_path", 400)
    if not _within(resolved_parent, root):
        raise SessionFileError("文件路径超出工作区范围", "bad_path", 403)
    if path.exists():
        if path.is_dir():
            raise SessionFileError("目标是目录，不能保存为文件", "is_directory", 400)
        if path.is_symlink():
            raise SessionFileError("不允许保存到符号链接", "bad_path", 403)
    expected = str(expected_hash or "").strip().lower()
    if expected:
        if not path.exists():
            raise SessionFileError("文件已被删除，请重新加载文件列表", "file_changed", 409)
        try:
            current = path.read_bytes()
        except OSError:
            raise SessionFileError("读取当前文件失败", "write_failed", 400)
        if _hash_bytes(current) != expected:
            raise SessionFileError("文件已被外部修改，请重新加载后再保存", "file_changed", 409)
    tmp_name: Optional[str] = None
    try:
        fd, tmp_name = tempfile.mkstemp(
            prefix=".ao-edit-", suffix=".tmp", dir=str(resolved_parent))
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        if path.exists():
            try:
                os.chmod(tmp_name, path.stat().st_mode & 0o777)
            except OSError:
                pass
        os.replace(tmp_name, str(path))
        tmp_name = None
    except OSError:
        raise SessionFileError("保存文件失败", "write_failed", 400)
    finally:
        if tmp_name:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
    return {
        "ok": True,
        "file": {
            "path": rel_text,
            "size": len(data),
            "hash": _hash_bytes(data),
        },
    }


def project_commands(workspace: Any) -> Dict[str, Any]:
    root = _workspace_root(workspace)
    config_path = root / project_config.PROJECT_CONFIG_FILENAME
    try:
        result = project_config.load_project_config(str(root))
    except Exception as exc:
        raise SessionFileError(
            "读取 orca.yaml 失败：" + str(exc)[:200], "project_config_failed", 400)
    errors = result.get("errors") if isinstance(result, dict) else []
    errors = errors if isinstance(errors, list) else []
    unknown = result.get("unknownKeys") if isinstance(result, dict) else []
    unknown = unknown if isinstance(unknown, list) else []
    config = result.get("config") if isinstance(result, dict) else {}
    config = config if isinstance(config, dict) else {}
    if errors:
        messages = []
        for row in errors[:4]:
            if isinstance(row, dict):
                messages.append(str(row.get("message") or row.get("code") or ""))
            else:
                messages.append(str(row))
        return {
            "ok": True,
            "source": "orca.yaml",
            "configFile": project_config.PROJECT_CONFIG_FILENAME,
            "commands": [],
            "errors": errors[:10],
            "unknownKeys": unknown[:30],
            "errorMessage": "orca.yaml 配置无效：" + "；".join(
                message for message in messages if message),
            "setupCommand": "",
        }
    commands: List[Dict[str, str]] = []
    test_command = str(config.get("testCommand") or "").strip()
    run_command = str(config.get("runCommand") or "").strip()
    if test_command:
        commands.append({"id": "test", "label": "运行测试", "command": test_command})
    if run_command:
        commands.append({"id": "run", "label": "运行项目", "command": run_command})
    return {
        "ok": True,
        "source": "orca.yaml" if config_path.exists() else "none",
        "configFile": project_config.PROJECT_CONFIG_FILENAME,
        "commands": commands,
        "errors": [],
        "unknownKeys": unknown[:30],
        "errorMessage": "",
        "setupCommand": str(config.get("setupCommand") or "")[:4000],
    }
