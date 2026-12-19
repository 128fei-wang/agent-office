#!/usr/bin/env python3
"""Unit tests for v1.90 main-session workspace files, commands and terminal."""
import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

try:
    from . import _bootstrap  # noqa: F401
except ImportError:
    import _bootstrap  # noqa: F401

import agent_chat  # noqa: E402
import session_files  # noqa: E402
from session_files import SessionFileError  # noqa: E402


class SessionFilesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-v190-files-")
        self.root = Path(self.tmp.name) / "repo"
        self.root.mkdir()
        (self.root / "src").mkdir()
        (self.root / "src" / "app.ts").write_text("export const x = 1;\n", encoding="utf-8")
        (self.root / "README.md").write_text("# Demo\n", encoding="utf-8")
        (self.root / "node_modules").mkdir()
        (self.root / "node_modules" / "dep.js").write_text("x", encoding="utf-8")
        (self.root / ".git").mkdir()
        (self.root / ".git" / "config").write_text("secret", encoding="utf-8")
        (self.root / "b-empty").mkdir()
        self.outside = Path(self.tmp.name) / "outside.txt"
        self.outside.write_text("outside", encoding="utf-8")
        try:
            (self.root / "escape-link.txt").symlink_to(self.outside)
            (self.root / "dir-escape").symlink_to(self.outside.parent)
        except OSError:
            pass
        (self.root / "bin.dat").write_bytes(b"abc\x00def")
        (self.root / "latin.txt").write_bytes(b"\xff\xfe\x00bad")
        (self.root / "big.txt").write_text("a" * (session_files.MAX_READ_BYTES + 10), encoding="utf-8")
        (self.root / ".env").write_text("SECRET=1", encoding="utf-8")
        (self.root / ".env.example").write_text("SECRET=", encoding="utf-8")
        (self.root / "providers.json").write_text("{}", encoding="utf-8")
        (self.root / "deploy.pem").write_text("key", encoding="utf-8")
        (self.root / ".ssh").mkdir()
        (self.root / ".ssh" / "id_rsa").write_text("key", encoding="utf-8")

    def tearDown(self):
        self.tmp.cleanup()

    def test_list_tree_filters_and_orders(self):
        result = session_files.list_tree(str(self.root))
        self.assertTrue(result["ok"])
        self.assertEqual(result["path"], "")
        entries = result["entries"]
        names = [row["name"] for row in entries]
        kinds = [row["kind"] for row in entries]
        first_file = kinds.index("file")
        self.assertTrue(all(kind == "dir" for kind in kinds[:first_file]))
        self.assertTrue(all(kind == "file" for kind in kinds[first_file:]))
        dir_names = [row["name"] for row in entries if row["kind"] == "dir"]
        file_names = [row["name"] for row in entries if row["kind"] == "file"]
        self.assertEqual(dir_names, ["b-empty", "src"])
        self.assertNotIn("node_modules", dir_names)
        self.assertNotIn(".git", dir_names)
        self.assertNotIn("escape-link.txt", file_names)
        self.assertNotIn("dir-escape", dir_names)
        self.assertIn("README.md", file_names)
        self.assertIn("src", dir_names)
        app = next(row for row in session_files.list_tree(str(self.root), "src")["entries"]
                   if row["name"] == "app.ts")
        self.assertEqual(app["path"], "src/app.ts")
        self.assertEqual(app["kind"], "file")
        self.assertGreater(app["size"], 0)
        deep = session_files.list_tree(str(self.root), "", depth=2)["entries"]
        self.assertIn("src/app.ts", [row["path"] for row in deep])
        limited = session_files.list_tree(str(self.root), "", limit=2)
        self.assertTrue(limited["truncated"])
        self.assertEqual(len(limited["entries"]), 2)

    def test_list_tree_rejects_traversal_and_bad_paths(self):
        for rel in ("../outside", "src/../../x", "/etc", ".git", ".git/config"):
            with self.assertRaises(SessionFileError) as exc:
                session_files.list_tree(str(self.root), rel)
            self.assertIn(exc.exception.code, ("bad_path",))
        with self.assertRaises(SessionFileError) as missing:
            session_files.list_tree(str(self.root), "src/app.ts")
        self.assertEqual(missing.exception.code, "not_directory")
        with self.assertRaises(SessionFileError) as ws:
            session_files.list_tree("")
        self.assertEqual(ws.exception.code, "workspace_required")

    def test_read_file_errors_and_success(self):
        result = session_files.read_file(str(self.root), "src/app.ts")
        file = result["file"]
        self.assertEqual(file["path"], "src/app.ts")
        self.assertEqual(file["content"], "export const x = 1;\n")
        self.assertEqual(file["language"], "typescript")
        self.assertEqual(len(file["hash"]), 64)
        example = session_files.read_file(str(self.root), ".env.example")
        self.assertEqual(example["file"]["content"], "SECRET=")
        for rel, code in [
            (".env", "protected_file"), ("providers.json", "protected_file"),
            ("deploy.pem", "protected_file"), (".ssh/id_rsa", "protected_file"),
            ("bin.dat", "binary_file"), ("latin.txt", "binary_file"),
            ("big.txt", "too_large"), ("missing.txt", "not_found"),
            ("src", "is_directory"), ("../outside.txt", "bad_path"),
            ("escape-link.txt", "bad_path"), ("dir-escape/outside.txt", "bad_path"),
        ]:
            with self.assertRaises(SessionFileError, msg=rel) as exc:
                session_files.read_file(str(self.root), rel)
            self.assertEqual(exc.exception.code, code, rel)

    def test_write_file_create_edit_conflict_and_protection(self):
        created = session_files.write_file(str(self.root), "src/new.ts", "export const y = 2;")
        self.assertEqual(created["file"]["path"], "src/new.ts")
        content = (self.root / "src" / "new.ts").read_text(encoding="utf-8")
        self.assertEqual(content, "export const y = 2;")
        first_hash = created["file"]["hash"]
        updated = session_files.write_file(
            str(self.root), "src/new.ts", "export const y = 3;", first_hash)
        self.assertNotEqual(updated["file"]["hash"], first_hash)
        with self.assertRaises(SessionFileError) as stale:
            session_files.write_file(
                str(self.root), "src/new.ts", "stale", first_hash)
        self.assertEqual((stale.exception.code, stale.exception.status),
                         ("file_changed", 409))
        self.assertEqual(
            (self.root / "src" / "new.ts").read_text(encoding="utf-8"),
            "export const y = 3;")
        # Missing file with expected hash -> conflict
        with self.assertRaises(SessionFileError) as gone:
            session_files.write_file(
                str(self.root), "src/gone.ts", "x", "a" * 64)
        self.assertEqual(gone.exception.code, "file_changed")
        # Existing file overwrite without hash
        session_files.write_file(str(self.root), "README.md", "# New\n")
        self.assertEqual((self.root / "README.md").read_text(encoding="utf-8"), "# New\n")
        leftovers = [p.name for p in (self.root / "src").iterdir() if p.name.startswith(".ao-edit-")]
        self.assertEqual(leftovers, [])
        for rel, content, code in [
            (".env", "x", "protected_file"),
            ("keys/id.key", "x", "protected_file"),
            ("/tmp/x.txt", "x", "bad_path"),
            ("../x.txt", "x", "bad_path"),
            ("missing-dir/x.txt", "x", "missing_parent"),
            ("src/app.ts", "a" * (session_files.MAX_WRITE_BYTES + 1), "too_large"),
            ("src/app.ts", 123, "bad_content"),
            ("src", "x", "is_directory"),
            ("dir-escape/new.txt", "x", "bad_path"),
        ]:
            with self.assertRaises(SessionFileError, msg=rel) as exc:
                session_files.write_file(str(self.root), rel, content)
            self.assertEqual(exc.exception.code, code, rel)

    def test_project_commands_valid_invalid_and_missing(self):
        missing = session_files.project_commands(str(self.root))
        self.assertTrue(missing["ok"])
        self.assertEqual(missing["source"], "none")
        self.assertEqual(missing["commands"], [])
        self.assertEqual(missing["errorMessage"], "")
        (self.root / "orca.yaml").write_text(
            "testCommand: python3 -m unittest\nrunCommand: python3 app.py\n"
            "baseBranch: dev\nconcurrency: 2\n", encoding="utf-8")
        result = session_files.project_commands(str(self.root))
        self.assertEqual(result["source"], "orca.yaml")
        self.assertEqual(result["commands"], [
            {"id": "test", "label": "运行测试", "command": "python3 -m unittest"},
            {"id": "run", "label": "运行项目", "command": "python3 app.py"},
        ])
        (self.root / "orca.yaml").write_text(
            "testCommand: [bad]\nunknownThing: 1\n", encoding="utf-8")
        invalid = session_files.project_commands(str(self.root))
        self.assertEqual(invalid["commands"], [])
        self.assertTrue(invalid["errors"])
        self.assertTrue(invalid["errorMessage"].startswith("orca.yaml 配置无效"))
        self.assertIn("unknownThing", invalid["unknownKeys"])


def write_session_file(state, session_id, **fields):
    directory = Path(state) / "agent-sessions" / session_id
    directory.mkdir(parents=True, exist_ok=True)
    record = {
        "id": session_id, "workspaceId": "ws-test", "workspaceName": "测试",
        "workspacePath": "", "title": "默认", "agentKind": "claude",
        "agentName": "Claude Code", "model": "", "effort": "",
        "permissionMode": "auto-edits", "providerId": "", "status": "exited",
        "agentSessionId": "", "lastSeq": 0, "queuedCount": 0, "lastError": "",
        "ownerAlive": False, "archivedAt": "",
        "createdAt": "2026-12-19T00:00:00Z", "updatedAt": "2026-12-19T00:00:00Z",
    }
    record.update(fields)
    (directory / "session.json").write_text(
        json.dumps(record, ensure_ascii=False), encoding="utf-8")
    return directory


class SessionFilesRoutesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-v190-routes-")
        self.state = Path(self.tmp.name) / "state"
        self.state.mkdir(parents=True)
        self.workspace = Path(self.tmp.name) / "ws"
        self.workspace.mkdir()
        (self.workspace / "hello.txt").write_text("hi", encoding="utf-8")
        self.terminal_calls = []
        self.hooks = {
            "terminal_available": lambda: True,
            "terminal_start": lambda rid, cwd, cols, rows, tid="": (
                self.terminal_calls.append(("start", rid, cwd, cols, rows, tid)) or
                {"ok": True, "terminal": {"id": "term-1", "alive": True}, "terminals": []}),
            "terminal_list": lambda rid: (
                self.terminal_calls.append(("list", rid)) or [{"id": "term-1"}]),
            "terminal_attach": lambda rid, tid="": (
                self.terminal_calls.append(("attach", rid, tid)) or
                {"ok": True, "terminal": {"id": tid, "alive": True}, "terminals": []}),
            "terminal_read": lambda rid, cursor=0, wait=10.0, tid="": (
                self.terminal_calls.append(("read", rid, cursor, wait, tid)) or
                {"cursor": cursor + 2, "data": "aGk=", "alive": True}),
            "terminal_write": lambda rid, data, tid="": (
                self.terminal_calls.append(("input", rid, data, tid)) or {"ok": True}),
            "terminal_resize": lambda rid, cols, rows, tid="": (
                self.terminal_calls.append(("resize", rid, cols, rows, tid)) or {"cols": cols, "rows": rows}),
            "terminal_stop": lambda rid, tid="", grace_seconds=None: (
                self.terminal_calls.append(("stop", rid, tid, grace_seconds)) or
                {"ok": True, "stopped": True, "terminals": []}),
        }
        self.old_hooks = agent_chat._CONFIG.get("session_worker_hooks")
        agent_chat.configure(
            state_dir=self.state, root=ROOT,
            session_worker_hooks=lambda: self.hooks)
        self.sid = "ags-abcdef123456"
        write_session_file(self.state, self.sid, workspacePath=str(self.workspace))

    def tearDown(self):
        agent_chat._CONFIG["session_worker_hooks"] = self.old_hooks
        self.tmp.cleanup()

    def test_file_routes_and_archived_write(self):
        listed = agent_chat._session_files_list(self.sid, "", 1)
        self.assertEqual([e["name"] for e in listed["entries"]], ["hello.txt"])
        read = agent_chat._session_file_read(self.sid, "hello.txt")
        self.assertEqual(read["file"]["content"], "hi")
        written = agent_chat._session_file_write(
            self.sid, {"path": "hello.txt", "content": "hello",
                       "expectedHash": read["file"]["hash"]})
        self.assertEqual(written["file"]["path"], "hello.txt")
        with self.assertRaises(agent_chat.AgentChatError) as stale:
            agent_chat._session_file_write(
                self.sid, {"path": "hello.txt", "content": "x",
                           "expectedHash": read["file"]["hash"]})
        self.assertEqual((stale.exception.code, stale.exception.status),
                         ("file_changed", 409))
        with self.assertRaises(agent_chat.AgentChatError) as protected:
            agent_chat._session_file_read(self.sid, ".env")
        self.assertEqual((protected.exception.code, protected.exception.status),
                         ("protected_file", 403))
        with self.assertRaises(agent_chat.AgentChatError) as missing:
            agent_chat._session_file_read(self.sid, "nope.txt")
        self.assertEqual(missing.exception.status, 404)
        write_session_file(self.state, self.sid, workspacePath=str(self.workspace),
                           archivedAt="2026-12-19T02:00:00Z")
        with self.assertRaises(agent_chat.AgentChatError) as archived:
            agent_chat._session_file_write(
                self.sid, {"path": "hello.txt", "content": "x"})
        self.assertEqual((archived.exception.code, archived.exception.status),
                         ("session_archived", 409))
        # Archived sessions remain readable
        self.assertEqual(
            agent_chat._session_file_read(self.sid, "hello.txt")["file"]["content"],
            "hello")
        commands = agent_chat._session_file_commands(self.sid)
        self.assertEqual(commands["commands"], [])
        self.assertEqual(commands["source"], "none")

    def test_terminal_ops_are_scoped_to_session_workspace(self):
        started = agent_chat._session_terminal(self.sid, {
            "op": "start", "cols": 120, "rows": 40, "terminalId": ""})
        self.assertTrue(started["ok"])
        self.assertEqual(self.terminal_calls[-1],
                         ("start", self.sid, str(self.workspace.resolve()), 120, 40, ""))
        listed = agent_chat._session_terminal(self.sid, {"op": "list"})
        self.assertEqual(listed["terminals"][0]["id"], "term-1")
        attached = agent_chat._session_terminal(
            self.sid, {"op": "attach", "terminalId": "term-1"})
        self.assertEqual(attached["terminal"]["id"], "term-1")
        read = agent_chat._session_terminal(
            self.sid, {"op": "read", "cursor": 2, "wait": 1.5, "terminalId": "term-1"})
        self.assertEqual(read["terminal"]["cursor"], 4)
        self.assertEqual(self.terminal_calls[-1], ("read", self.sid, 2, 1.5, "term-1"))
        written = agent_chat._session_terminal(self.sid, {
            "op": "input", "data": "echo hi\n", "terminalId": "term-1"})
        self.assertTrue(written["ok"])
        self.assertEqual(self.terminal_calls[-1], ("input", self.sid, "echo hi\n", "term-1"))
        resized = agent_chat._session_terminal(self.sid, {
            "op": "resize", "cols": 90, "rows": 25, "terminalId": "term-1"})
        self.assertEqual(resized["cols"], 90)
        stopped = agent_chat._session_terminal(self.sid, {
            "op": "stop", "terminalId": "term-1", "graceSeconds": 1})
        self.assertTrue(stopped["stopped"])
        with self.assertRaises(agent_chat.AgentChatError) as badop:
            agent_chat._session_terminal(self.sid, {"op": "nope"})
        self.assertEqual((badop.exception.code, badop.exception.status),
                         ("bad_op", 400))
        write_session_file(self.state, self.sid, workspacePath=str(self.workspace),
                           archivedAt="2026-12-19T02:00:00Z")
        with self.assertRaises(agent_chat.AgentChatError) as archived:
            agent_chat._session_terminal(self.sid, {"op": "start"})
        self.assertEqual((archived.exception.code, archived.exception.status),
                         ("session_archived", 409))
        # Archived sessions can still list/read for read-only viewing.
        self.assertEqual(
            agent_chat._session_terminal(self.sid, {"op": "list"})["terminals"][0]["id"],
            "term-1")

    def test_terminal_unavailable_and_missing_hooks(self):
        self.hooks["terminal_available"] = lambda: False
        with self.assertRaises(agent_chat.AgentChatError) as unsupported:
            agent_chat._session_terminal(self.sid, {"op": "start"})
        self.assertEqual((unsupported.exception.code, unsupported.exception.status),
                         ("terminal_unsupported", 501))
        agent_chat._CONFIG["session_worker_hooks"] = None
        with self.assertRaises(agent_chat.AgentChatError) as missing:
            agent_chat._session_terminal(self.sid, {"op": "start"})
        self.assertEqual(missing.exception.status, 503)


if __name__ == "__main__":
    unittest.main()
