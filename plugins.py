#!/usr/bin/env python3
"""Local Agent Office plugin manifest registry.

Plugins are installed only from an explicitly supplied local directory or zip
path. Nothing is downloaded and no plugin code is ever executed here. Installed
payloads live under ``<state>/plugins/<id>/<version>/``; the registry and all
installed files are private (directories ``0700``, files ``0600``).

``uninstall`` writes a disabled tombstone instead of deleting the installed
copy or the user's source directory. A later install of the exact same payload
can reactivate that version.
"""

from __future__ import annotations

import contextlib
import datetime
import hashlib
import json
import os
import posixpath
import re
import shutil
import stat
import tempfile
import threading
import zipfile
from pathlib import Path

MANIFEST_NAME = "agent-office-plugin.json"
REGISTRY_VERSION = 1
MAX_MANIFEST_BYTES = 64 * 1024
MAX_TOTAL_BYTES = 10 * 1024 * 1024
MAX_PLUGIN_FILES = 500
MAX_SKILLS = 50
MAX_PERMISSIONS = 40
MAX_TEXT = 500
MAX_PATH = 300
MAX_PERMISSION_ENTRY = 80
MAX_ZIP_ENTRIES = 1000

_ID_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
_VERSION_RE = re.compile(
    r"^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?"
    r"(?:\+[0-9A-Za-z.-]+)?$")
_PERMISSION_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$")


class PluginError(RuntimeError):
    """Structured plugin error with stable code and HTTP-like status."""

    def __init__(self, message, code="plugin_error", status=400):
        super().__init__(str(message))
        self.code = code
        self.status = int(status)


def _now_iso():
    return datetime.datetime.now(datetime.timezone.utc).strftime(
        "%Y-%m-%dT%H:%M:%SZ")


def _ensure_private_dir(path):
    path = Path(path)
    try:
        path.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chmod(str(path), 0o700)
    except OSError as exc:
        raise PluginError(
            "could not prepare private plugin directory",
            "state_dir_error", 500) from exc
    return path


def _fsync_dir(path):
    try:
        fd = os.open(str(path), os.O_RDONLY)
    except OSError:
        return
    try:
        try:
            os.fsync(fd)
        except OSError:
            pass
    finally:
        os.close(fd)


def _atomic_write_json(path, payload, mode=0o600):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    text = json.dumps(
        payload, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
    data = text.encode("utf-8")
    fd, tmp = tempfile.mkstemp(prefix=".tmp-", dir=str(path.parent))
    try:
        os.fchmod(fd, mode)
        view = memoryview(data)
        while view:
            written = os.write(fd, view)
            view = view[written:]
        try:
            os.fsync(fd)
        except OSError:
            pass
        os.close(fd)
        fd = -1
        os.replace(str(tmp), str(path))
        try:
            os.chmod(str(path), mode)
        except OSError:
            pass
        _fsync_dir(path.parent)
    finally:
        if fd >= 0:
            try:
                os.close(fd)
            except OSError:
                pass
        try:
            os.unlink(tmp)
        except OSError:
            pass


def _text_field(value, field, required=True, limit=MAX_TEXT):
    if value is None:
        if required:
            raise PluginError(
                "manifest " + field + " is required", "invalid_manifest", 400)
        return ""
    if not isinstance(value, str):
        raise PluginError(
            "manifest " + field + " must be a string",
            "invalid_manifest", 400)
    text = value.strip()
    if required and not text:
        raise PluginError(
            "manifest " + field + " is required", "invalid_manifest", 400)
    if len(text) > limit:
        raise PluginError(
            "manifest " + field + " is too long", "invalid_manifest", 400)
    if "\x00" in text:
        raise PluginError(
            "manifest " + field + " contains a null byte",
            "invalid_manifest", 400)
    return text


def _safe_relative_path(value, field):
    if not isinstance(value, str):
        raise PluginError(
            "manifest " + field + " must be a relative path",
            "invalid_path", 400)
    if not value or len(value) > MAX_PATH or "\x00" in value:
        raise PluginError(
            "manifest " + field + " is invalid", "invalid_path", 400)
    if value.startswith(("/", "\\")) or re.match(r"^[A-Za-z]:", value):
        raise PluginError(
            "manifest " + field + " must not be absolute",
            "path_traversal", 400)
    normalized_separators = value.replace("\\", "/")
    raw_parts = normalized_separators.split("/")
    if any(part == ".." for part in raw_parts):
        raise PluginError(
            "manifest " + field + " must not contain '..'",
            "path_traversal", 400)
    normalized = posixpath.normpath(normalized_separators)
    if normalized in ("", ".", "..") or normalized.startswith("../"):
        raise PluginError(
            "manifest " + field + " escapes the plugin directory",
            "path_traversal", 400)
    return normalized


def _normalize_string_list(value, field, max_items, max_len, pattern=None):
    if value is None:
        return []
    if isinstance(value, str):
        value = [value]
    if not isinstance(value, list) or len(value) > max_items:
        raise PluginError(
            "manifest " + field + " must be a list of at most %d entries"
            % max_items,
            "invalid_manifest", 400)
    out = []
    seen = set()
    for item in value:
        if not isinstance(item, str):
            raise PluginError(
                "manifest " + field + " entries must be strings",
                "invalid_manifest", 400)
        text = item.strip()
        if not text or len(text) > max_len:
            raise PluginError(
                "manifest " + field + " contains an invalid entry",
                "invalid_manifest", 400)
        if pattern is not None and not pattern.match(text):
            raise PluginError(
                "manifest " + field + " contains an invalid entry",
                "invalid_manifest", 400)
        if text not in seen:
            seen.add(text)
            out.append(text)
    return out


def validate_manifest(manifest):
    """Validate and normalize a parsed plugin manifest.

    Pure function: no filesystem access. Raises ``PluginError`` with
    ``invalid_manifest``, ``invalid_path`` or ``path_traversal``.
    """
    if not isinstance(manifest, dict):
        raise PluginError(
            "plugin manifest must be a JSON object", "invalid_manifest", 400)
    plugin_id = _text_field(
        manifest.get("id"), "id", required=True, limit=64)
    if not _ID_RE.match(plugin_id) or plugin_id.endswith(".") \
            or ".." in plugin_id:
        raise PluginError(
            "manifest id must match ^[a-z0-9][a-z0-9._-]{0,63}$",
            "invalid_id", 400)
    version = _text_field(
        manifest.get("version"), "version", required=True, limit=64)
    if not _VERSION_RE.match(version) or ".." in version \
            or version.endswith("."):
        raise PluginError(
            "manifest version must be a semantic version",
            "invalid_version", 400)
    name = _text_field(manifest.get("name"), "name", required=True)
    description = _text_field(
        manifest.get("description"), "description", required=False)
    entry = _safe_relative_path(manifest.get("entry"), "entry")
    raw_skills = manifest.get("skills")
    if raw_skills is None:
        skills = []
    else:
        if isinstance(raw_skills, str):
            raw_skills = [raw_skills]
        if not isinstance(raw_skills, list) or len(raw_skills) > MAX_SKILLS:
            raise PluginError(
                "manifest skills must be a list of at most %d paths"
                % MAX_SKILLS,
                "invalid_manifest", 400)
        skills = [
            _safe_relative_path(item, "skills")
            for item in raw_skills
        ]
        if len(set(skills)) != len(skills):
            raise PluginError(
                "manifest skills contains duplicate paths",
                "invalid_manifest", 400)
    permissions = _normalize_string_list(
        manifest.get("permissions"), "permissions", MAX_PERMISSIONS,
        MAX_PERMISSION_ENTRY, _PERMISSION_RE)
    return {
        "id": plugin_id,
        "name": name,
        "version": version,
        "description": description,
        "entry": entry,
        "skills": skills,
        "permissions": permissions,
    }


def _contained_source_path(root, relative, field, want):
    path = Path(root)
    current = path
    for part in relative.split("/"):
        current = current / part
        try:
            info = os.lstat(str(current))
        except OSError as exc:
            raise PluginError(
                "manifest %s path does not exist: %s" % (field, relative),
                "manifest_path_missing", 400) from exc
        if stat.S_ISLNK(info.st_mode):
            raise PluginError(
                "plugin files must not contain symlinks",
                "symlink_not_allowed", 400)
    try:
        root_real = os.path.realpath(str(path))
        target_real = os.path.realpath(str(current))
        if os.path.commonpath([root_real, target_real]) != root_real:
            raise PluginError(
                "manifest %s escapes the plugin directory" % field,
                "path_traversal", 400)
        info = os.lstat(str(current))
    except (OSError, ValueError) as exc:
        if isinstance(exc, PluginError):
            raise
        raise PluginError(
            "manifest %s path is invalid" % field,
            "invalid_path", 400) from exc
    if want == "file" and not stat.S_ISREG(info.st_mode):
        raise PluginError(
            "manifest %s must reference a regular file" % field,
            "invalid_entry", 400)
    if want == "any" and not (
            stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode)):
        raise PluginError(
            "manifest %s must reference a file or directory" % field,
            "invalid_entry", 400)


def _read_manifest(root):
    path = Path(root) / MANIFEST_NAME
    try:
        info = os.lstat(str(path))
    except OSError as exc:
        raise PluginError(
            "plugin manifest %s is missing" % MANIFEST_NAME,
            "manifest_missing", 400) from exc
    if stat.S_ISLNK(info.st_mode) or not stat.S_ISREG(info.st_mode):
        raise PluginError(
            "plugin manifest must be a regular file",
            "invalid_manifest", 400)
    if info.st_size > MAX_MANIFEST_BYTES:
        raise PluginError(
            "plugin manifest exceeds %d bytes" % MAX_MANIFEST_BYTES,
            "manifest_too_large", 400)
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        raise PluginError(
            "plugin manifest is not valid JSON",
            "invalid_manifest", 400) from exc
    manifest = validate_manifest(raw)
    _validate_manifest_paths(root, manifest)
    return manifest


def _validate_manifest_paths(root, manifest):
    _contained_source_path(root, manifest["entry"], "entry", "file")
    for skill in manifest["skills"]:
        _contained_source_path(root, skill, "skills", "any")


def _copy_regular_file(src, dst, remaining):
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    try:
        src_fd = os.open(str(src), flags)
    except OSError as exc:
        raise PluginError(
            "could not read plugin file", "unreadable_plugin", 400) from exc
    try:
        info = os.fstat(src_fd)
        if not stat.S_ISREG(info.st_mode):
            raise PluginError(
                "plugin contains a non-regular file",
                "unsupported_file_type", 400)
        if info.st_size > remaining:
            raise PluginError(
                "plugin exceeds %d bytes" % MAX_TOTAL_BYTES,
                "plugin_too_large", 413)
        dst.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        try:
            os.chmod(str(dst.parent), 0o700)
        except OSError:
            pass
        out_fd = os.open(
            str(dst),
            os.O_CREAT | os.O_EXCL | os.O_WRONLY,
            0o600,
        )
        try:
            os.fchmod(out_fd, 0o600)
            total = 0
            while True:
                chunk = os.read(src_fd, 65536)
                if not chunk:
                    break
                total += len(chunk)
                if total > remaining:
                    raise PluginError(
                        "plugin exceeds %d bytes" % MAX_TOTAL_BYTES,
                        "plugin_too_large", 413)
                view = memoryview(chunk)
                while view:
                    written = os.write(out_fd, view)
                    view = view[written:]
            try:
                os.fsync(out_fd)
            except OSError:
                pass
            return total
        finally:
            os.close(out_fd)
    finally:
        os.close(src_fd)


def _copy_directory_safely(source, destination):
    source = Path(source)
    destination = Path(destination)
    total_bytes = 0
    file_count = 0
    for current, dirs, files in os.walk(
            str(source), topdown=True, followlinks=False):
        current_path = Path(current)
        rel_dir = current_path.relative_to(source)
        for name in list(dirs):
            path = current_path / name
            try:
                info = os.lstat(str(path))
            except OSError as exc:
                raise PluginError(
                    "could not inspect plugin directory",
                    "unreadable_plugin", 400) from exc
            if stat.S_ISLNK(info.st_mode):
                raise PluginError(
                    "plugin files must not contain symlinks",
                    "symlink_not_allowed", 400)
            if not stat.S_ISDIR(info.st_mode):
                raise PluginError(
                    "plugin contains an unsupported file type",
                    "unsupported_file_type", 400)
            dirs.remove(name)
            target_dir = destination / rel_dir / name
            _ensure_private_dir(target_dir)
            dirs.append(name)
        for name in files:
            path = current_path / name
            try:
                info = os.lstat(str(path))
            except OSError as exc:
                raise PluginError(
                    "could not inspect plugin file",
                    "unreadable_plugin", 400) from exc
            if stat.S_ISLNK(info.st_mode):
                raise PluginError(
                    "plugin files must not contain symlinks",
                    "symlink_not_allowed", 400)
            if not stat.S_ISREG(info.st_mode):
                raise PluginError(
                    "plugin contains an unsupported file type",
                    "unsupported_file_type", 400)
            file_count += 1
            if file_count > MAX_PLUGIN_FILES:
                raise PluginError(
                    "plugin exceeds %d files" % MAX_PLUGIN_FILES,
                    "too_many_files", 413)
            target = destination / rel_dir / name
            total_bytes += _copy_regular_file(
                path, target, MAX_TOTAL_BYTES - total_bytes)
    if total_bytes > MAX_TOTAL_BYTES:
        raise PluginError(
            "plugin exceeds %d bytes" % MAX_TOTAL_BYTES,
            "plugin_too_large", 413)
    return file_count, total_bytes


def validate_zip_member(info):
    """Validate one zip member and return its normalized relative path.

    Rejects absolute/drive paths, ``..`` traversal, encrypted entries,
    symlinks and unsupported file types.
    """
    raw = info.filename
    if not isinstance(raw, str) or not raw or "\x00" in raw:
        raise PluginError("zip contains an invalid path", "invalid_path", 400)
    if raw.startswith(("/", "\\")) or re.match(r"^[A-Za-z]:", raw):
        raise PluginError(
            "zip member path must not be absolute", "path_traversal", 400)
    normalized_separators = raw.replace("\\", "/")
    raw_parts = normalized_separators.split("/")
    if any(part == ".." for part in raw_parts):
        raise PluginError(
            "zip member path must not contain '..'",
            "path_traversal", 400)
    normalized = posixpath.normpath(normalized_separators)
    if normalized in ("", ".", "..") or normalized.startswith("../"):
        raise PluginError(
            "zip member path escapes the plugin directory",
            "path_traversal", 400)
    if info.flag_bits & 0x1:
        raise PluginError(
            "encrypted zip plugins are not supported",
            "encrypted_zip", 400)
    mode = (info.external_attr >> 16) & 0xFFFF
    if mode:
        file_type = stat.S_IFMT(mode)
        if stat.S_ISLNK(mode) or file_type == stat.S_IFLNK:
            raise PluginError(
                "zip plugins must not contain symlinks",
                "symlink_not_allowed", 400)
        if file_type and file_type not in (stat.S_IFREG, stat.S_IFDIR):
            raise PluginError(
                "zip contains an unsupported file type",
                "unsupported_file_type", 400)
        if (file_type == stat.S_IFREG and info.is_dir()) or (
                file_type == stat.S_IFDIR and not info.is_dir()):
            raise PluginError(
                "zip contains an invalid directory entry",
                "invalid_path", 400)
    return normalized


def _extract_zip_safely(zip_path, destination):
    destination = Path(destination)
    seen = set()
    total_bytes = 0
    file_count = 0
    try:
        archive = zipfile.ZipFile(str(zip_path), "r")
    except (OSError, zipfile.BadZipFile) as exc:
        raise PluginError(
            "plugin zip is missing or corrupt", "invalid_zip", 400) from exc
    with archive:
        infos = archive.infolist()
        if len(infos) > MAX_ZIP_ENTRIES:
            raise PluginError(
                "zip contains too many entries", "too_many_files", 413)
        preflight = []
        file_paths = set()
        for info in infos:
            name = validate_zip_member(info)
            if name in seen:
                raise PluginError(
                    "zip contains duplicate paths", "duplicate_path", 400)
            seen.add(name)
            if info.is_dir():
                preflight.append((info, name, True))
                continue
            file_count += 1
            if file_count > MAX_PLUGIN_FILES:
                raise PluginError(
                    "plugin exceeds %d files" % MAX_PLUGIN_FILES,
                    "too_many_files", 413)
            if info.file_size < 0:
                raise PluginError(
                    "zip member has an invalid size", "invalid_zip", 400)
            total_bytes += info.file_size
            if total_bytes > MAX_TOTAL_BYTES:
                raise PluginError(
                    "plugin exceeds %d bytes" % MAX_TOTAL_BYTES,
                    "plugin_too_large", 413)
            file_paths.add(name)
            preflight.append((info, name, False))
        for file_path in file_paths:
            parts = file_path.split("/")
            for index in range(1, len(parts)):
                if "/".join(parts[:index]) in file_paths:
                    raise PluginError(
                        "zip contains conflicting file and directory paths",
                        "duplicate_path", 400)

        actual_bytes = 0
        for info, name, is_dir in preflight:
            target = destination / Path(name)
            root_real = os.path.realpath(str(destination))
            target_real = os.path.realpath(str(target))
            if os.path.commonpath([root_real, target_real]) != root_real:
                raise PluginError(
                    "zip member path escapes the plugin directory",
                    "path_traversal", 400)
            if is_dir:
                _ensure_private_dir(target)
                continue
            parent_rel = target.parent.relative_to(destination)
            current_parent = destination
            for part in parent_rel.parts:
                current_parent = current_parent / part
                _ensure_private_dir(current_parent)
            try:
                source = archive.open(info, "r")
            except (OSError, zipfile.BadZipFile, RuntimeError) as exc:
                raise PluginError(
                    "plugin zip member could not be read",
                    "invalid_zip", 400) from exc
            with source:
                try:
                    out_fd = os.open(
                        str(target),
                        os.O_CREAT | os.O_EXCL | os.O_WRONLY,
                        0o600,
                    )
                except OSError as exc:
                    raise PluginError(
                        "zip contains duplicate or unsafe paths",
                        "duplicate_path", 400) from exc
                try:
                    os.fchmod(out_fd, 0o600)
                    try:
                        while True:
                            chunk = source.read(65536)
                            if not chunk:
                                break
                            actual_bytes += len(chunk)
                            if actual_bytes > MAX_TOTAL_BYTES:
                                raise PluginError(
                                    "plugin exceeds %d bytes"
                                    % MAX_TOTAL_BYTES,
                                    "plugin_too_large", 413)
                            view = memoryview(chunk)
                            while view:
                                written = os.write(out_fd, view)
                                view = view[written:]
                    except (OSError, zipfile.BadZipFile, RuntimeError) as exc:
                        raise PluginError(
                            "plugin zip is corrupt or unreadable",
                            "invalid_zip", 400) from exc
                    try:
                        os.fsync(out_fd)
                    except OSError:
                        pass
                finally:
                    os.close(out_fd)
    return file_count, actual_bytes


def _tree_fingerprint(root):
    root = Path(root)
    digest = hashlib.sha256()
    entries = []
    for current, dirs, files in os.walk(str(root), topdown=True):
        dirs.sort()
        files.sort()
        current_path = Path(current)
        for name in dirs:
            path = current_path / name
            rel = path.relative_to(root).as_posix()
            entries.append(("d", rel))
        for name in files:
            path = current_path / name
            rel = path.relative_to(root).as_posix()
            info = os.lstat(str(path))
            if stat.S_ISLNK(info.st_mode) or not stat.S_ISREG(info.st_mode):
                raise PluginError(
                    "installed plugin contains an unsafe entry",
                    "unsafe_plugin", 400)
            entries.append(("f", rel, info.st_size))
    for entry in sorted(entries):
        digest.update(entry[0].encode("ascii"))
        digest.update(b"\0")
        digest.update(entry[1].encode("utf-8"))
        digest.update(b"\0")
        if entry[0] == "f":
            digest.update(str(entry[2]).encode("ascii"))
            digest.update(b"\0")
            path = root / entry[1]
            with open(str(path), "rb") as handle:
                while True:
                    chunk = handle.read(65536)
                    if not chunk:
                        break
                    digest.update(chunk)
            digest.update(b"\0")
    return digest.hexdigest()


class PluginManager:
    """Install, list, enable and tombstone local plugins."""

    def __init__(self, state_dir):
        self.state_dir = Path(state_dir)
        self.root = _ensure_private_dir(self.state_dir / "plugins")
        self.registry_path = self.root / "registry.json"
        self.lock_path = self.root / ".registry.lock"
        self._thread_lock = threading.RLock()

    @contextlib.contextmanager
    def _locked(self):
        with self._thread_lock:
            _ensure_private_dir(self.root)
            try:
                fd = os.open(
                    str(self.lock_path),
                    os.O_CREAT | os.O_EXCL | os.O_WRONLY,
                    0o600,
                )
            except FileExistsError:
                fd = -1
            except OSError:
                fd = -1
            if fd >= 0:
                try:
                    os.fchmod(fd, 0o600)
                finally:
                    os.close(fd)
            try:
                handle = open(str(self.lock_path), "a+", encoding="utf-8")
                try:
                    os.chmod(str(self.lock_path), 0o600)
                except OSError:
                    pass
                try:
                    import fcntl
                    fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
                except (ImportError, OSError):
                    pass
            except OSError as exc:
                raise PluginError(
                    "could not acquire plugin registry lock",
                    "state_dir_error", 500) from exc
            try:
                yield
            finally:
                try:
                    import fcntl
                    fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
                except (ImportError, OSError):
                    pass
                handle.close()

    def _empty_registry(self):
        return {"version": REGISTRY_VERSION, "plugins": {}}

    def _load_registry(self):
        if not self.registry_path.exists():
            return self._empty_registry()
        try:
            raw = json.loads(
                self.registry_path.read_text(encoding="utf-8"))
            try:
                os.chmod(str(self.registry_path), 0o600)
            except OSError:
                pass
            plugins = raw.get("plugins") if isinstance(raw, dict) else None
            if not isinstance(plugins, dict):
                raise ValueError("plugins must be an object")
            return {
                "version": REGISTRY_VERSION,
                "plugins": {
                    str(key): dict(value)
                    for key, value in plugins.items()
                    if isinstance(value, dict)
                },
            }
        except Exception:
            backup = self.registry_path.with_name(
                self.registry_path.name + ".corrupt-" +
                _now_iso().replace(":", "").replace("-", ""))
            try:
                os.replace(str(self.registry_path), str(backup))
                os.chmod(str(backup), 0o600)
            except OSError:
                pass
            return self._empty_registry()

    def _save_registry(self, data):
        _atomic_write_json(self.registry_path, data, 0o600)

    def _public_record(self, record):
        if not isinstance(record, dict):
            return {}
        manifest = record.get("manifest")
        manifest = manifest if isinstance(manifest, dict) else {}
        plugin_id = str(record.get("id") or "")
        version = str(record.get("version") or "")
        return {
            "id": plugin_id,
            "name": manifest.get("name") or "",
            "version": version,
            "description": manifest.get("description") or "",
            "entry": manifest.get("entry") or "",
            "skills": list(manifest.get("skills") or []),
            "permissions": list(manifest.get("permissions") or []),
            "enabled": bool(record.get("enabled", False)),
            "status": record.get("status") or "installed",
            "installedAt": record.get("installedAt") or "",
            "updatedAt": record.get("updatedAt") or "",
            "removedAt": record.get("removedAt") or "",
            "installPath": (
                "%s/%s" % (plugin_id, version)
                if plugin_id and version else ""),
            "sourceKind": record.get("sourceKind") or "",
        }

    def _record_locked(self, registry, plugin_id, include_removed=False):
        record = registry["plugins"].get(plugin_id)
        if not isinstance(record, dict):
            raise PluginError("plugin not found", "not_found", 404)
        if not include_removed and record.get("status") == "removed":
            raise PluginError("plugin not found", "not_found", 404)
        return record

    def _install_stage(self, destination, source):
        source = Path(source)
        if source.is_symlink():
            raise PluginError(
                "plugin source must not be a symlink",
                "symlink_not_allowed", 400)
        if not source.exists():
            raise PluginError(
                "plugin source path does not exist", "not_found", 404)
        if source.is_dir():
            _copy_directory_safely(source, destination)
            manifest = _read_manifest(destination)
            source_kind = "directory"
        elif source.is_file():
            _extract_zip_safely(source, destination)
            manifest = _read_manifest(destination)
            source_kind = "zip"
        else:
            raise PluginError(
                "plugin source must be a directory or zip file",
                "invalid_source", 400)
        return manifest, source_kind

    def install_from_path(self, path):
        if path is None or not str(path).strip():
            raise PluginError(
                "plugin path is required", "invalid_source", 400)
        source = Path(str(path)).expanduser()
        with self._locked():
            registry = self._load_registry()
            staging_root = Path(tempfile.mkdtemp(
                prefix=".install-", dir=str(self.root)))
            os.chmod(str(staging_root), 0o700)
            staging = staging_root / "payload"
            _ensure_private_dir(staging)
            try:
                manifest, source_kind = self._install_stage(staging, source)
                fingerprint = _tree_fingerprint(staging)
                plugin_id = manifest["id"]
                version = manifest["version"]
                existing = registry["plugins"].get(plugin_id)
                if isinstance(existing, dict):
                    if existing.get("version") != version:
                        raise PluginError(
                            "another version of this plugin is already "
                            "installed",
                            "version_conflict",
                            409,
                        )
                    if existing.get("fingerprint") != fingerprint:
                        raise PluginError(
                            "this plugin version is already installed with "
                            "different contents",
                            "version_conflict",
                            409,
                        )
                    now = _now_iso()
                    if existing.get("status") == "removed":
                        existing["status"] = "installed"
                        existing["enabled"] = True
                        existing["removedAt"] = ""
                        existing["updatedAt"] = now
                    existing["manifest"] = manifest
                    self._save_registry(registry)
                    return {
                        "ok": True,
                        "idempotent": True,
                        "plugin": self._public_record(existing),
                    }

                id_dir = _ensure_private_dir(self.root / plugin_id)
                target = id_dir / version
                if target.exists():
                    existing_fp = _tree_fingerprint(target)
                    if existing_fp != fingerprint:
                        raise PluginError(
                            "plugin version directory already exists with "
                            "different contents",
                            "version_conflict",
                            409,
                        )
                else:
                    os.rename(str(staging), str(target))
                    _ensure_private_dir(target)
                now = _now_iso()
                record = {
                    "id": plugin_id,
                    "version": version,
                    "status": "installed",
                    "enabled": True,
                    "manifest": manifest,
                    "fingerprint": fingerprint,
                    "sourceKind": source_kind,
                    "installedAt": now,
                    "updatedAt": now,
                    "removedAt": "",
                }
                registry["plugins"][plugin_id] = record
                self._save_registry(registry)
                return {
                    "ok": True,
                    "idempotent": False,
                    "plugin": self._public_record(record),
                }
            finally:
                try:
                    shutil.rmtree(str(staging_root))
                except OSError:
                    pass

    def list_plugins(self, include_removed=False):
        with self._locked():
            registry = self._load_registry()
            rows = [
                self._public_record(record)
                for record in registry["plugins"].values()
                if include_removed or record.get("status") != "removed"
            ]
        rows.sort(key=lambda row: (
            str(row.get("name") or "").lower(), row.get("id") or ""))
        return {"plugins": rows, "count": len(rows)}

    def get_plugin(self, plugin_id):
        if not isinstance(plugin_id, str):
            raise PluginError("invalid plugin id", "invalid_id", 400)
        with self._locked():
            registry = self._load_registry()
            record = self._record_locked(registry, plugin_id)
            return {"plugin": self._public_record(record)}

    def enable(self, plugin_id, enabled=True):
        if not isinstance(plugin_id, str):
            raise PluginError("invalid plugin id", "invalid_id", 400)
        if not isinstance(enabled, bool):
            raise PluginError(
                "enabled must be a boolean", "invalid_enabled", 400)
        with self._locked():
            registry = self._load_registry()
            record = self._record_locked(
                registry, plugin_id, include_removed=True)
            if record.get("status") == "removed":
                raise PluginError(
                    "removed plugin cannot be enabled; reinstall it first",
                    "plugin_removed", 409)
            if bool(record.get("enabled")) != enabled:
                record["enabled"] = enabled
                record["updatedAt"] = _now_iso()
                self._save_registry(registry)
            return {"ok": True, "plugin": self._public_record(record)}

    def uninstall(self, plugin_id):
        if not isinstance(plugin_id, str):
            raise PluginError("invalid plugin id", "invalid_id", 400)
        with self._locked():
            registry = self._load_registry()
            record = registry["plugins"].get(plugin_id)
            if not isinstance(record, dict):
                raise PluginError("plugin not found", "not_found", 404)
            already_removed = record.get("status") == "removed"
            if not already_removed:
                now = _now_iso()
                record["enabled"] = False
                record["status"] = "removed"
                record["removedAt"] = now
                record["updatedAt"] = now
                self._save_registry(registry)
            return {
                "ok": True,
                "removed": True,
                "alreadyRemoved": bool(already_removed),
                "id": plugin_id,
            }

