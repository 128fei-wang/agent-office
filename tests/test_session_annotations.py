"""Tests for main-session inline annotations (session_annotations + routes)."""
import json
import os
import re
import stat
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import agent_chat  # noqa: E402
import session_annotations  # noqa: E402

SESSION_ID_RE = re.compile(r"^ann-[0-9a-f]{12}$")


class FakeHandler:
    def __init__(self, body=None, browser=True):
        self.browser = browser
        self._body = {} if body is None else body
        self.sent = []

    def read_json(self):
        return self._body

    def send_json(self, payload, status=200):
        self.sent.append((status, payload))


def call_http(method, path, body=None):
    handler = FakeHandler(body)
    agent_chat.handle_http(handler, method, path)
    return handler.sent[-1]


class SessionAnnotationsUnitTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-annotations-")
        self.root = Path(self.tmp.name)
        self.counter = 0

    def tearDown(self):
        self.tmp.cleanup()

    def new_dir(self):
        self.counter += 1
        directory = self.root / ("s%d" % self.counter)
        directory.mkdir(mode=0o700)
        return directory

    def assert_error(self, code, status, fn):
        with self.assertRaises(session_annotations.AnnotationError) as ctx:
            fn()
        self.assertEqual(ctx.exception.code, code)
        self.assertEqual(ctx.exception.status, status)
        return ctx.exception

    # 1) add / list / counts / ordering / defaults -------------------------
    def test_add_list_counts_order_and_defaults(self):
        directory = self.new_dir()
        first = session_annotations.add_annotation(directory, {
            "file": "src/app.py",
            "line": 10,
            "lineContent": "x = 1",
            "body": "  请改成 y = 1  ",
        })
        self.assertRegex(first["id"], SESSION_ID_RE)
        self.assertEqual(first["file"], "src/app.py")
        self.assertEqual(first["line"], 10)
        self.assertEqual(first["lineEnd"], 10)
        self.assertEqual(first["lineContent"], "x = 1")
        self.assertEqual(first["body"], "请改成 y = 1")
        self.assertEqual(first["status"], "open")
        self.assertEqual(first["sentAt"], "")
        self.assertEqual(first["requestId"], "")
        self.assertTrue(first["createdAt"].endswith("Z"))
        self.assertEqual(set(first.keys()), {
            "id", "file", "line", "lineEnd", "lineContent", "body",
            "status", "createdAt", "sentAt", "requestId"})

        second = session_annotations.add_annotation(directory, {
            "file": "b.py", "line": 3, "lineEnd": 5, "body": "第二条"})
        self.assertEqual(second["lineEnd"], 5)
        self.assertEqual(second["lineContent"], "")

        listed = session_annotations.list_annotations(directory)
        self.assertTrue(listed["ok"])
        self.assertEqual(listed["counts"], {
            "total": 2, "open": 2, "sent": 0, "resolved": 0})
        # Newest first even when createdAt shares the same second.
        self.assertEqual([row["id"] for row in listed["annotations"]],
                         [second["id"], first["id"]])

        # Explicit createdAt ordering across stored rows.
        store = directory / "annotations.json"
        data = json.loads(store.read_text(encoding="utf-8"))
        data["annotations"][0]["createdAt"] = "2026-12-21T10:00:00Z"
        data["annotations"][1]["createdAt"] = "2026-12-22T10:00:00Z"
        store.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        ordered = session_annotations.list_annotations(directory)
        self.assertEqual([row["id"] for row in ordered["annotations"]],
                         [second["id"], first["id"]])

        # Missing session directory lists empty without throwing.
        missing = session_annotations.list_annotations(self.root / "nope")
        self.assertEqual(missing["annotations"], [])
        self.assertEqual(missing["counts"]["total"], 0)

    # 2) validation and limit ---------------------------------------------
    def test_validation_errors(self):
        directory = self.new_dir()
        base = {"file": "a.py", "line": 1, "body": "ok"}
        for bad_file in ("/abs/x.py", "../x.py", "a/../../b.py", "", "  ",
                         "a" * 501, "C:/x.py"):
            payload = dict(base, file=bad_file)
            self.assert_error("invalid_file", 400, lambda p=payload: (
                session_annotations.add_annotation(directory, p)))
        for bad_line in (0, -1, "3", None, True, 1.5):
            payload = dict(base, line=bad_line)
            self.assert_error("invalid_line", 400, lambda p=payload: (
                session_annotations.add_annotation(directory, p)))
        self.assert_error("invalid_line", 400, lambda: (
            session_annotations.add_annotation(
                directory, dict(base, line=5, lineEnd=4))))
        self.assert_error("invalid_line", 400, lambda: (
            session_annotations.add_annotation(
                directory, dict(base, line=5, lineEnd="6"))))
        for bad_body in ("", "   ", None):
            payload = dict(base, body=bad_body)
            self.assert_error("empty_body", 400, lambda p=payload: (
                session_annotations.add_annotation(directory, p)))
        self.assert_error("body_too_long", 400, lambda: (
            session_annotations.add_annotation(
                directory, dict(base, body="x" * 2001))))
        self.assertEqual(
            session_annotations.list_annotations(directory)["counts"]["total"], 0)

        # Boundary values are accepted.
        ok_content = session_annotations.add_annotation(directory, {
            "file": "a" * 500, "line": 1, "lineContent": "c" * 600,
            "body": "x" * 2000})
        self.assertEqual(len(ok_content["file"]), 500)
        self.assertEqual(len(ok_content["lineContent"]), 500)
        self.assertEqual(len(ok_content["body"]), 2000)

    def test_annotation_limit_100(self):
        directory = self.new_dir()
        ids = set()
        for index in range(100):
            row = session_annotations.add_annotation(directory, {
                "file": "f.py", "line": index + 1, "body": "n%d" % index})
            ids.add(row["id"])
        self.assertEqual(len(ids), 100)
        self.assertEqual(
            session_annotations.list_annotations(directory)["counts"]["total"],
            100)
        self.assert_error("annotation_limit", 409, lambda: (
            session_annotations.add_annotation(
                directory, {"file": "f.py", "line": 1, "body": "overflow"})))
        self.assertEqual(
            session_annotations.list_annotations(directory)["counts"]["total"],
            100)

    # 3) permissions and corrupt store ------------------------------------
    def test_file_permissions_and_corrupt_store_recovery(self):
        directory = self.new_dir()
        session_annotations.add_annotation(directory, {
            "file": "a.py", "line": 1, "body": "ok"})
        store = directory / "annotations.json"
        self.assertEqual(stat.S_IMODE(os.stat(store).st_mode), 0o600)
        payload = json.loads(store.read_text(encoding="utf-8"))
        self.assertEqual(payload["version"], 1)
        self.assertEqual(len(payload["annotations"]), 1)

        raw = "{not valid json"
        store.write_text(raw, encoding="utf-8")
        listed = session_annotations.list_annotations(directory)
        self.assertTrue(listed["ok"])
        self.assertEqual(listed["annotations"], [])
        self.assertEqual(listed["counts"], {
            "total": 0, "open": 0, "sent": 0, "resolved": 0})
        backups = list(directory.glob("annotations.json.corrupt-*"))
        self.assertEqual(len(backups), 1)
        self.assertEqual(backups[0].read_text(encoding="utf-8"), raw)
        self.assertFalse(store.exists())

        # Wrong-shape JSON is also treated as corrupt and backed up.
        store.write_text(json.dumps({"version": 1, "annotations": "bad"}),
                         encoding="utf-8")
        listed = session_annotations.list_annotations(directory)
        self.assertEqual(listed["annotations"], [])
        self.assertEqual(
            len(list(directory.glob("annotations.json.corrupt-*"))), 2)

        # Store is usable again after recovery.
        added = session_annotations.add_annotation(directory, {
            "file": "b.py", "line": 2, "body": "fresh"})
        self.assertRegex(added["id"], SESSION_ID_RE)
        self.assertEqual(stat.S_IMODE(os.stat(store).st_mode), 0o600)

    # 4) resolve / delete --------------------------------------------------
    def test_resolve_and_delete(self):
        directory = self.new_dir()
        row = session_annotations.add_annotation(directory, {
            "file": "a.py", "line": 1, "body": "first"})
        resolved = session_annotations.resolve_annotation(directory, row["id"])
        self.assertEqual(resolved["status"], "resolved")
        self.assertEqual(resolved["id"], row["id"])
        listed = session_annotations.list_annotations(directory)
        self.assertEqual(listed["annotations"][0]["status"], "resolved")
        self.assertEqual(listed["counts"], {
            "total": 1, "open": 0, "sent": 0, "resolved": 1})

        self.assert_error("not_found", 404, lambda: (
            session_annotations.resolve_annotation(directory, "ann-missing")))

        deleted = session_annotations.delete_annotation(directory, row["id"])
        self.assertEqual(deleted, {"ok": True, "deleted": row["id"]})
        self.assertEqual(
            session_annotations.list_annotations(directory)["counts"]["total"], 0)
        self.assert_error("not_found", 404, lambda: (
            session_annotations.delete_annotation(directory, row["id"])))
        self.assert_error("not_found", 404, lambda: (
            session_annotations.resolve_annotation(directory, "ann-missing")))

    # 5) send_annotations --------------------------------------------------
    def test_send_annotations_message_and_state(self):
        directory = self.new_dir()
        # Start with one annotation that gets sent first.
        prior = session_annotations.add_annotation(directory, {
            "file": "z.py", "line": 2, "lineContent": "zline", "body": "old"})
        first_calls = []

        def first_send(text, mode, rid):
            first_calls.append((text, mode, rid))

        first = session_annotations.send_annotations(
            directory, "ags-test", send_fn=first_send,
            now="2026-12-22T00:00:01Z")
        self.assertEqual(len(first_calls), 1)
        self.assertEqual(first["sentAt"], "2026-12-22T00:00:01Z")
        self.assertEqual(first["requestId"], first_calls[0][2])
        self.assertEqual(first_calls[0][1], "queue")
        self.assertRegex(first["requestId"], r"^annot-[0-9a-f]{12}$")
        self.assertEqual(first["annotations"][0]["id"], prior["id"])
        self.assertEqual(first["annotations"][0]["status"], "sent")
        self.assertEqual(first["counts"], {
            "total": 1, "open": 0, "sent": 1, "resolved": 0})

        # Add one resolved + two open; storage order is not send order.
        resolved_row = session_annotations.add_annotation(directory, {
            "file": "c.py", "line": 1, "body": "resolved one"})
        session_annotations.resolve_annotation(directory, resolved_row["id"])
        open_m = session_annotations.add_annotation(directory, {
            "file": "m.py", "line": 7, "lineContent": "mline",
            "body": "second body"})
        open_a = session_annotations.add_annotation(directory, {
            "file": "a.py", "line": 3, "lineEnd": 5, "body": "third body"})

        calls = []

        def rec(text, mode, rid):
            calls.append((text, mode, rid))

        result = session_annotations.send_annotations(
            directory, "ags-test", send_fn=rec,
            now="2026-12-22T01:02:03Z")
        self.assertEqual(len(calls), 1)
        text, mode, request_id = calls[0]
        self.assertEqual(mode, "queue")
        self.assertRegex(request_id, r"^annot-[0-9a-f]{12}$")
        self.assertNotEqual(request_id, first["requestId"])
        self.assertEqual(result["sentAt"], "2026-12-22T01:02:03Z")
        self.assertEqual(result["requestId"], request_id)
        self.assertEqual(sorted(row["id"] for row in result["annotations"]),
                         sorted([open_m["id"], open_a["id"]]))
        for row in result["annotations"]:
            self.assertEqual(row["status"], "sent")
            self.assertEqual(row["sentAt"], "2026-12-22T01:02:03Z")
            self.assertEqual(row["requestId"], request_id)
        self.assertEqual(result["counts"], {
            "total": 4, "open": 0, "sent": 3, "resolved": 1})

        self.assertTrue(text.startswith("请根据以下行内批注修改（共 2 条）：\n\n"))
        self.assertIn("1. a.py:3-5\n   行内容：（未提供）\n   批注：third body", text)
        self.assertIn("2. m.py:7\n   行内容：mline\n   批注：second body", text)
        self.assertLess(text.index("1. a.py:3-5"), text.index("2. m.py:7"))
        self.assertIn(
            "\n\n汇总：涉及 2 个文件、2 条批注。处理后请运行相关检查并汇报。",
            text)
        self.assertNotIn("z.py", text)
        self.assertNotIn("c.py", text)

        listed = session_annotations.list_annotations(directory)
        self.assertEqual(listed["counts"], {
            "total": 4, "open": 0, "sent": 3, "resolved": 1})
        by_id = {row["id"]: row for row in listed["annotations"]}
        self.assertEqual(by_id[prior["id"]]["requestId"], first["requestId"])
        self.assertEqual(by_id[resolved_row["id"]]["status"], "resolved")
        self.assertEqual(by_id[open_a["id"]]["status"], "sent")

        # No open annotations left.
        empty_calls = []
        self.assert_error("no_open_annotations", 400, lambda: (
            session_annotations.send_annotations(
                directory, "ags-test",
                send_fn=lambda *a: empty_calls.append(a))))
        self.assertEqual(empty_calls, [])

    def test_send_requirements_and_failure_keeps_state(self):
        directory = self.new_dir()
        row = session_annotations.add_annotation(directory, {
            "file": "a.py", "line": 1, "body": "keep me"})

        # send_fn is required to prevent accidental sends.
        with self.assertRaises(RuntimeError):
            session_annotations.send_annotations(directory, "ags-test")

        def boom(text, mode, rid):
            raise RuntimeError("owner down")

        with self.assertRaises(RuntimeError):
            session_annotations.send_annotations(directory, "ags-test", send_fn=boom)
        listed = session_annotations.list_annotations(directory)
        self.assertEqual(listed["counts"], {
            "total": 1, "open": 1, "sent": 0, "resolved": 0})
        self.assertEqual(listed["annotations"][0]["id"], row["id"])
        self.assertEqual(listed["annotations"][0]["status"], "open")
        self.assertEqual(listed["annotations"][0]["sentAt"], "")
        self.assertEqual(listed["annotations"][0]["requestId"], "")

        # now may also be a callable.
        result = session_annotations.send_annotations(
            directory, "ags-test", send_fn=lambda text, mode, rid: None,
            now=lambda: "2026-12-22T02:03:04Z")
        self.assertEqual(result["sentAt"], "2026-12-22T02:03:04Z")


class SessionAnnotationsRouteTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-annotations-route-")
        self.root = Path(self.tmp.name)
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.session_id = "ags-abcdef012345"
        self.session_dir = self.state / "agent-sessions" / self.session_id
        self.session_dir.mkdir(parents=True, mode=0o700)
        self.session = {
            "id": self.session_id,
            "workspaceId": "ws-test",
            "workspaceName": "测试工作区",
            "workspacePath": "/tmp/ws",
            "title": "测试主会话",
            "agentKind": "claude",
            "agentName": "Claude Code",
            "model": "",
            "effort": "",
            "permissionMode": "supervised",
            "status": "idle",
            "agentSessionId": "",
            "lastSeq": 0,
            "queuedCount": 0,
            "lastError": "",
            "providerId": "",
            "ownerAlive": False,
            "archivedAt": "",
            "createdAt": "2026-12-21T00:00:00Z",
            "updatedAt": "2026-12-21T00:00:00Z",
        }
        self.write_session()
        agent_chat.configure(state_dir=self.state, root=ROOT)
        self.original_send = agent_chat._send_message

    def tearDown(self):
        agent_chat._send_message = self.original_send
        self.tmp.cleanup()

    def write_session(self):
        (self.session_dir / "session.json").write_text(
            json.dumps(self.session, ensure_ascii=False), encoding="utf-8")

    def test_annotation_routes_and_send(self):
        base = "/agent-sessions/%s/annotations" % self.session_id

        status, listed = call_http("GET", base)
        self.assertEqual(status, 200)
        self.assertTrue(listed["ok"])
        self.assertEqual(listed["annotations"], [])
        self.assertEqual(listed["counts"]["total"], 0)

        status, added = call_http("POST", base, {
            "file": "src/app.py", "line": 12, "lineEnd": 14,
            "lineContent": "x = 1", "body": "请改成 y"})
        self.assertEqual(status, 201, added)
        self.assertTrue(added["ok"])
        first = added["annotation"]
        self.assertRegex(first["id"], SESSION_ID_RE)
        self.assertEqual(first["status"], "open")
        self.assertEqual(first["lineEnd"], 14)

        status, bad = call_http("POST", base, {
            "file": "../escape.py", "line": 1, "body": "bad"})
        self.assertEqual(status, 400)
        self.assertEqual(bad["code"], "invalid_file")

        status, second = call_http("POST", base, {
            "file": "b.py", "line": 4, "body": "第二条"})
        self.assertEqual(status, 201)
        second_id = second["annotation"]["id"]
        status, resolved = call_http(
            "POST", base + "/%s/resolve" % second_id, {})
        self.assertEqual(status, 200)
        self.assertEqual(resolved["annotation"]["status"], "resolved")

        status, listed = call_http("GET", base)
        self.assertEqual(listed["counts"], {
            "total": 2, "open": 1, "sent": 0, "resolved": 1})

        # Sending requires an alive owner (owner.json with port+token).
        status, not_running = call_http("POST", base + "/send", {})
        self.assertEqual(status, 409)
        self.assertEqual(not_running["code"], "session_not_running")

        (self.session_dir / "owner.json").write_text(
            json.dumps({"port": 1, "token": "tok", "pid": os.getpid()}),
            encoding="utf-8")
        sent_calls = []

        def fake_send(session_id, body):
            sent_calls.append((session_id, body))
            return {"ok": True, "accepted": True}

        agent_chat._send_message = fake_send
        status, sent = call_http("POST", base + "/send", {})
        self.assertEqual(status, 200, sent)
        self.assertTrue(sent["ok"])
        self.assertEqual(len(sent_calls), 1)
        call_sid, call_body = sent_calls[0]
        self.assertEqual(call_sid, self.session_id)
        self.assertEqual(call_body["mode"], "queue")
        self.assertEqual(call_body["requestId"], sent["requestId"])
        self.assertIn("src/app.py:12-14", call_body["text"])
        self.assertIn("请改成 y", call_body["text"])
        self.assertEqual(sent["counts"], {
            "total": 2, "open": 0, "sent": 1, "resolved": 1})
        self.assertEqual(sent["annotations"][0]["id"], first["id"])
        self.assertEqual(sent["annotations"][0]["status"], "sent")

        status, deleted = call_http(
            "POST", base + "/%s/delete" % second_id, {})
        self.assertEqual(status, 200)
        self.assertEqual(deleted, {"ok": True, "deleted": second_id})
        status, listed = call_http("GET", base)
        self.assertEqual(listed["counts"]["total"], 1)
        self.assertEqual(listed["annotations"][0]["status"], "sent")

        # Archived sessions refuse sends before checking open annotations.
        self.session["archivedAt"] = "2026-12-22T00:00:00Z"
        self.write_session()
        status, archived = call_http("POST", base + "/send", {})
        self.assertEqual(status, 409)
        self.assertEqual(archived["code"], "session_archived")

    def test_unknown_session_returns_404(self):
        missing = "/agent-sessions/ags-deadbeef0000/annotations"
        status, payload = call_http("GET", missing)
        self.assertEqual(status, 404)
        self.assertEqual(payload["code"], "not_found")
        for method, path, body in (
            ("POST", missing, {"file": "a.py", "line": 1, "body": "x"}),
            ("POST", missing + "/ann-000000000000/resolve", {}),
            ("POST", missing + "/ann-000000000000/delete", {}),
            ("POST", missing + "/send", {}),
        ):
            status, payload = call_http(method, path, body)
            self.assertEqual(status, 404, (path, payload))
            self.assertEqual(payload["code"], "not_found")


if __name__ == "__main__":
    unittest.main()
