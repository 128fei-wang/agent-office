#!/usr/bin/env python3
"""数据验证深度检查、严格只读与浏览器投影测试。"""
from __future__ import annotations

import datetime
import hashlib
import json
import os
import secrets
import shutil
import socket
import sqlite3
import stat
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock
from urllib.request import ProxyHandler, build_opener


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import agentdb  # noqa: E402
import health_check  # noqa: E402
import local_agents  # noqa: E402


BRIDGE = ROOT / "bridge.py"
OPENER = build_opener(ProxyHandler({}))
FAKE_DB_SECRET = "ao-depth-db-secret-4d2f8a91"
FAKE_BRIDGE_SECRET = "ao-depth-bridge-secret-9c7e1f"
FAKE_REMOTE_SECRET = "ao-depth-remote-secret-6b3a2d"
FAKE_EVIDENCE_KEY = "ao-depth-evidence-key-5e8c91"
SENSITIVE_PREFIXES = (
    "ANTHROPIC_", "OPENAI_", "DEEPSEEK_", "GEMINI_", "GOOGLE_",
    "MOONSHOT_", "KIMI_", "DASHSCOPE_", "QWEN_", "DOUBAO_",
    "ARK_", "WORKBUDDY_", "OLLAMA_",
)


def _write_json(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


def _healthy_state(root, home):
    state = root / "state"
    state.mkdir(parents=True, exist_ok=True)
    state.chmod(0o700)
    home.mkdir(parents=True, exist_ok=True)
    _write_json(state / "orchestration.json", {
        "version": 1,
        "runs": [],
        "tasks": [],
        "dispatches": [],
        "messages": [],
        "gates": [],
        "handoffs": [],
        "coordinatorBindings": {},
        "next": 1,
    })
    _write_json(state / "code-workspaces.json", {
        "version": 1,
        "workspaces": [],
        "runs": [],
        "setupRuns": {},
    })
    return state


def _find_check(report, section, check_id):
    return next(
        item for item in report.get(section, {}).get("checks", [])
        if item.get("id") == check_id
    )


def _bridge_state_payload(secret=""):
    return {
        "agents": [],
        "events": [],
        "nextEvent": 1,
        "demo": False,
        "pairs": [],
        "assignments": [],
        "company": None,
        "messages": [],
        "messageSeq": 0,
        "note": secret,
    }


def _remote_hosts_payload(secret=""):
    return {
        "version": 1,
        "server": {
            "enabled": False,
            "hostId": "host-sentinel-123",
            "name": "Private Host Sentinel",
            "environment": "",
            "transports": [],
            "createdAt": "2026-12-16T00:00:00Z",
            "updatedAt": "2026-12-16T00:00:00Z",
        },
        "pairingCodes": [],
        "devices": [{
            "id": "device-1",
            "name": "Private Device",
            "token": secret,
            "url": "https://example.invalid/private?token=" + secret,
            "path": "/Users/private/device",
        }],
        "sessions": [],
        "hosts": [{
            "id": "host-1",
            "name": "Private Host",
            "endpoint": "ssh://private@example.invalid/secret",
        }],
        "pendingPairings": [],
        "projectSetups": {"private-project": {"path": "/Users/private/repo"}},
        "relayJobs": {},
    }


def _snapshot_tree(root):
    snapshot = {}
    for path in sorted(root.rglob("*")):
        rel = path.relative_to(root).as_posix()
        info = path.lstat()
        if stat.S_ISLNK(info.st_mode):
            snapshot[rel] = ("symlink", os.readlink(str(path)))
        elif stat.S_ISDIR(info.st_mode):
            snapshot[rel] = ("dir", info.st_mtime_ns)
        else:
            raw = path.read_bytes()
            snapshot[rel] = (
                "file",
                info.st_size,
                info.st_mtime_ns,
                hashlib.sha256(raw).hexdigest(),
            )
    return snapshot


def _json_type_counts(data):
    counts = {
        "object": 0,
        "array": 0,
        "string": 0,
        "number": 0,
        "boolean": 0,
        "null": 0,
    }
    for value in data.values():
        if value is None:
            counts["null"] += 1
        elif isinstance(value, bool):
            counts["boolean"] += 1
        elif isinstance(value, (int, float)):
            counts["number"] += 1
        elif isinstance(value, str):
            counts["string"] += 1
        elif isinstance(value, list):
            counts["array"] += 1
        elif isinstance(value, dict):
            counts["object"] += 1
    return counts


class DataHealthDepthTest(unittest.TestCase):
    def setUp(self):
        self.tmp_obj = tempfile.TemporaryDirectory(
            prefix="ao-health-depth-")
        self.tmp = Path(self.tmp_obj.name)
        self.home = self.tmp / "home"
        self.state = _healthy_state(self.tmp, self.home)
        self._connections = []
        self._old_path = os.environ.get("PATH", "")
        local_agents._CACHE.update({"at": 0.0, "agents": []})
        self._env_patch = mock.patch.dict(os.environ, {
            "HOME": str(self.home),
            "AGENT_OFFICE_SESSION_TOKEN": "",
            "BRIDGE_TOKEN": "",
        }, clear=False)
        self._env_patch.start()
        self._common_patch = mock.patch.object(
            local_agents, "_COMMON_DIRS", [])
        self._common_patch.start()
        self._path_dirs_patch = mock.patch.object(
            local_agents, "_path_dirs", lambda: [])
        self._path_dirs_patch.start()
        self.empty_bin = self.tmp / "empty-bin"
        self.empty_bin.mkdir()
        os.environ["PATH"] = str(self.empty_bin)

    def tearDown(self):
        for conn in reversed(self._connections):
            try:
                conn.close()
            except sqlite3.Error:
                pass
        self._path_dirs_patch.stop()
        self._common_patch.stop()
        self._env_patch.stop()
        local_agents._CACHE.update({"at": 0.0, "agents": []})
        os.environ["PATH"] = self._old_path
        self.tmp_obj.cleanup()

    def _collect(self):
        return health_check.collect_report(self.state, home=self.home)

    def _open_wal_db(self, *, secret="", private_table=False):
        path = self.state / "agent-office.db"
        conn = sqlite3.connect(str(path))
        self._connections.append(conn)
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA wal_autocheckpoint=0")
        conn.execute(
            "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)")
        conn.execute(
            "CREATE TABLE runs (id TEXT PRIMARY KEY, status TEXT)")
        conn.execute(
            "CREATE TABLE events (id TEXT PRIMARY KEY, payload TEXT)")
        conn.execute(
            "INSERT INTO meta(key, value) VALUES('schema_version', '1')")
        conn.execute(
            "INSERT INTO meta(key, value) VALUES('note', ?)", (secret,))
        conn.execute(
            "INSERT INTO runs(id, status) VALUES('run-1', 'done')")
        conn.execute(
            "INSERT INTO runs(id, status) VALUES('run-2', 'ready')")
        conn.execute(
            "INSERT INTO events(id, payload) VALUES('ev-1', '{}')")
        if private_table:
            conn.execute(
                "CREATE TABLE private_table_sentinel (id TEXT)")
            conn.execute(
                "INSERT INTO private_table_sentinel(id) VALUES('row-1')")
        conn.commit()
        return conn

    def test_missing_depth_files_are_skip(self):
        report = self._collect()
        for check_id in (
                "data.sqlite.integrity",
                "data.bridge-state",
                "data.remote-hosts",
                "data.backups",
                "data.evidence"):
            self.assertEqual(
                _find_check(report, "data", check_id)["status"],
                "skip",
                check_id)
        self.assertEqual(report["overall"], "ok")

    def test_wal_database_integrity_counts_and_hides_row_content(self):
        conn = self._open_wal_db(
            secret=FAKE_DB_SECRET, private_table=True)
        wal_path = self.state / "agent-office.db-wal"
        shm_path = self.state / "agent-office.db-shm"
        self.assertTrue(wal_path.is_file())
        self.assertTrue(shm_path.is_file())
        self.assertGreater(wal_path.stat().st_size, 0)

        report = self._collect()
        check = _find_check(report, "data", "data.sqlite.integrity")
        self.assertEqual(check["status"], "ok")
        details = check["details"]
        self.assertEqual(
            details["sizeBytes"],
            (self.state / "agent-office.db").stat().st_size)
        self.assertEqual(details["sidecarCount"], 2)
        self.assertEqual(details["tableCount"], 4)
        self.assertEqual(details["rowCount"], 6)
        self.assertEqual(details["journalMode"], "wal")
        self.assertEqual(details["quickCheck"], "ok")
        self.assertNotIn("tables", details)
        self.assertNotIn("rows", details)

        serialized = json.dumps(report, ensure_ascii=False)
        human = health_check.render_human(report)
        browser = json.dumps(
            health_check.browser_report(report), ensure_ascii=False)
        for text in (serialized, human, browser):
            self.assertNotIn(FAKE_DB_SECRET, text)
            self.assertNotIn("private_table_sentinel", text)
        self.assertNotIn(str(self.state), json.dumps(check))
        self.assertNotIn(str(self.state), browser)
        self.assertIsNotNone(conn)

    def test_corrupt_database_reports_error_and_cleans_temp_dirs(self):
        db_path = self.state / "agent-office.db"
        db_path.write_bytes(b"not a sqlite database " +
                            FAKE_DB_SECRET.encode("utf-8"))
        isolated_tmp = self.tmp / "process-tmp"
        isolated_tmp.mkdir()
        with mock.patch.object(
                tempfile, "tempdir", str(isolated_tmp)):
            report = self._collect()
            self.assertEqual(list(isolated_tmp.iterdir()), [])
        check = _find_check(report, "data", "data.sqlite.integrity")
        self.assertEqual(check["status"], "error")
        self.assertEqual(check["details"]["quickCheck"], "failed")
        self.assertEqual(report["overall"], "error")
        serialized = json.dumps(report, ensure_ascii=False)
        human = health_check.render_human(report)
        self.assertNotIn(FAKE_DB_SECRET, serialized)
        self.assertNotIn(FAKE_DB_SECRET, human)
        self.assertNotIn(str(self.state), json.dumps(check))

        with mock.patch.object(
                tempfile, "tempdir", str(isolated_tmp)), \
                mock.patch.object(
                    health_check, "_copy_file_limited",
                    side_effect=OSError("copy denied")):
            copy_error = self._collect()
            self.assertEqual(list(isolated_tmp.iterdir()), [])
        copy_check = _find_check(
            copy_error, "data", "data.sqlite.integrity")
        self.assertEqual(copy_check["status"], "error")
        self.assertIn("OSError", copy_check["summary"])
        self.assertNotIn(FAKE_DB_SECRET, json.dumps(copy_error))

    def test_oversized_database_warns_without_opening_sqlite(self):
        db_path = self.state / "agent-office.db"
        db_path.write_bytes(b"x" * 64)
        with mock.patch.object(
                health_check, "MAX_SQLITE_BYTES", 16), \
                mock.patch.object(health_check.sqlite3, "connect") as connect:
            report = self._collect()
        check = _find_check(report, "data", "data.sqlite.integrity")
        self.assertEqual(check["status"], "warn")
        self.assertTrue(check["details"]["oversized"])
        self.assertEqual(check["details"]["quickCheck"], "skipped")
        self.assertEqual(check["details"]["sizeBytes"], 64)
        connect.assert_not_called()

    def test_bridge_state_parse_shape_limits_and_redaction(self):
        payload = _bridge_state_payload(FAKE_BRIDGE_SECRET)
        payload["privatePath"] = str(self.state)
        payload["sensitive-key-name-sentinel"] = "ignored"
        _write_json(self.state / "bridge-state.json", payload)
        report = self._collect()
        check = _find_check(report, "data", "data.bridge-state")
        self.assertEqual(check["status"], "ok")
        details = check["details"]
        self.assertEqual(details["keyCount"], len(payload))
        self.assertEqual(
            details["topLevelTypes"], _json_type_counts(payload))
        self.assertEqual(
            details["sizeBytes"],
            (self.state / "bridge-state.json").stat().st_size)
        self.assertNotIn(str(self.state), json.dumps(check))
        self.assertNotIn(
            "sensitive-key-name-sentinel", json.dumps(check))
        for text in (
                json.dumps(report, ensure_ascii=False),
                health_check.render_human(report)):
            self.assertNotIn(FAKE_BRIDGE_SECRET, text)
        self.assertNotIn(
            str(self.state),
            json.dumps(health_check.browser_report(report),
                       ensure_ascii=False))

        (self.state / "bridge-state.json").write_text(
            '{"token": "' + FAKE_BRIDGE_SECRET + '", BROKEN}',
            encoding="utf-8")
        report = self._collect()
        check = _find_check(report, "data", "data.bridge-state")
        self.assertEqual(check["status"], "error")
        self.assertNotIn(FAKE_BRIDGE_SECRET, json.dumps(report))
        self.assertNotIn(FAKE_BRIDGE_SECRET, health_check.render_human(report))
        self.assertNotIn(str(self.state), json.dumps(check))

        _write_json(self.state / "bridge-state.json", [])
        report = self._collect()
        check = _find_check(report, "data", "data.bridge-state")
        self.assertEqual(check["status"], "error")
        self.assertIn("顶层", check["summary"])

        _write_json(self.state / "bridge-state.json", payload)
        with mock.patch.object(
                health_check, "MAX_BRIDGE_STATE_BYTES", 8):
            report = self._collect()
        check = _find_check(report, "data", "data.bridge-state")
        self.assertEqual(check["status"], "warn")
        self.assertTrue(check["details"]["oversized"])

    def test_remote_hosts_structure_limits_and_redaction(self):
        payload = _remote_hosts_payload(FAKE_REMOTE_SECRET)
        _write_json(self.state / "remote-hosts.json", payload)
        report = self._collect()
        check = _find_check(report, "data", "data.remote-hosts")
        self.assertEqual(check["status"], "ok")
        details = check["details"]
        self.assertEqual(details["keyCount"], len(payload))
        self.assertEqual(details["shapeIssueCount"], 0)
        self.assertEqual(
            details["topLevelTypes"], _json_type_counts(payload))
        for text in (
                json.dumps(report, ensure_ascii=False),
                health_check.render_human(report)):
            for forbidden in (
                    FAKE_REMOTE_SECRET, "example.invalid",
                    "/Users/private", "Private Host", "host-sentinel-123"):
                self.assertNotIn(forbidden, text)
        browser_text = json.dumps(
            health_check.browser_report(report), ensure_ascii=False)
        self.assertNotIn(FAKE_REMOTE_SECRET, browser_text)
        self.assertNotIn(str(self.state), browser_text)
        self.assertNotIn("example.invalid", browser_text)

        broken_shape = json.loads(json.dumps(payload))
        broken_shape["hosts"] = {}
        _write_json(self.state / "remote-hosts.json", broken_shape)
        report = self._collect()
        check = _find_check(report, "data", "data.remote-hosts")
        self.assertEqual(check["status"], "error")
        self.assertEqual(check["details"]["shapeIssueCount"], 1)
        self.assertNotIn('"hosts"', json.dumps(check))

        (self.state / "remote-hosts.json").write_text(
            '{"token": "' + FAKE_REMOTE_SECRET + '", BROKEN}',
            encoding="utf-8")
        report = self._collect()
        check = _find_check(report, "data", "data.remote-hosts")
        self.assertEqual(check["status"], "error")
        self.assertNotIn(FAKE_REMOTE_SECRET, json.dumps(report))
        self.assertNotIn(FAKE_REMOTE_SECRET, health_check.render_human(report))

        _write_json(self.state / "remote-hosts.json", payload)
        with mock.patch.object(
                health_check, "MAX_REMOTE_HOSTS_BYTES", 8):
            report = self._collect()
        check = _find_check(report, "data", "data.remote-hosts")
        self.assertEqual(check["status"], "warn")
        self.assertTrue(check["details"]["oversized"])

    def test_backups_inventory_and_unreadable_warning(self):
        backups = self.state / "backups"
        nested = backups / "nested"
        nested.mkdir(parents=True)
        first = backups / "private-snapshot-one.json"
        second = nested / "private-snapshot-two.bin"
        first.write_bytes(b"abc")
        second.write_bytes(b"12345")
        older = datetime.datetime(
            2026, 12, 1, tzinfo=datetime.timezone.utc).timestamp()
        newer = datetime.datetime(
            2026, 12, 2, tzinfo=datetime.timezone.utc).timestamp()
        os.utime(first, (older, older))
        os.utime(second, (newer, newer))

        report = self._collect()
        check = _find_check(report, "data", "data.backups")
        self.assertEqual(check["status"], "ok")
        self.assertEqual(check["details"], {
            "count": 2,
            "totalBytes": 8,
            "latestAt": "2026-12-02T00:00:00Z",
        })
        serialized = json.dumps(check, ensure_ascii=False)
        human = health_check.render_human(report)
        for text in (serialized, human):
            self.assertNotIn("private-snapshot-one.json", text)
            self.assertNotIn("private-snapshot-two.bin", text)
        self.assertNotIn(str(self.state), serialized)
        browser_details = health_check.browser_report(
            report)["data"]["checks"]
        backup_browser = next(
            item for item in browser_details
            if item["id"] == "data.backups")
        self.assertEqual(backup_browser["details"], {
            "count": 2,
            "totalBytes": 8,
            "latestAt": "2026-12-02T00:00:00Z",
        })

        with mock.patch.object(
                health_check.os, "walk",
                side_effect=OSError("unreadable")):
            direct = health_check._backup_check(self.state)
        self.assertEqual(direct["status"], "warn")
        self.assertNotIn(str(self.state), json.dumps(direct))

    def test_evidence_existence_json_parse_and_no_key_leak(self):
        report = self._collect()
        self.assertEqual(
            _find_check(report, "data", "data.evidence")["status"], "skip")

        evidence_dir = self.state
        _write_json(evidence_dir / "evidence.json", {
            "schema": "agent-office.evidence/1",
            "seq": 0,
            "head": "head-sentinel",
            "receipts": [],
        })
        _write_json(evidence_dir / "evidence.anchor", {
            "schema": "agent-office.evidence.anchor/1",
            "seq": 0,
            "head": "head-sentinel",
            "keyId": "key-id-sentinel",
            "updatedAt": "2026-12-16T00:00:00Z",
        })
        (evidence_dir / "evidence.key").write_text(
            FAKE_EVIDENCE_KEY, encoding="utf-8")
        report = self._collect()
        check = _find_check(report, "data", "data.evidence")
        self.assertEqual(check["status"], "ok")
        self.assertEqual(check["details"], {
            "presentCount": 3,
            "jsonValidCount": 2,
            "missingCount": 0,
            "invalidFileCount": 0,
        })
        for text in (
                json.dumps(report, ensure_ascii=False),
                health_check.render_human(report)):
            self.assertNotIn(FAKE_EVIDENCE_KEY, text)
            self.assertNotIn("head-sentinel", text)
        self.assertNotIn(
            str(self.state),
            json.dumps(health_check.browser_report(report),
                       ensure_ascii=False))

        (evidence_dir / "evidence.anchor").write_text(
            '{"token": "' + FAKE_EVIDENCE_KEY + '", BROKEN}',
            encoding="utf-8")
        report = self._collect()
        check = _find_check(report, "data", "data.evidence")
        self.assertEqual(check["status"], "warn")
        self.assertEqual(report["overall"], "warn")
        self.assertNotIn(FAKE_EVIDENCE_KEY, json.dumps(report))
        self.assertNotIn(FAKE_EVIDENCE_KEY, health_check.render_human(report))

        (evidence_dir / "evidence.json").unlink()
        (evidence_dir / "evidence.anchor").unlink()
        report = self._collect()
        self.assertEqual(
            _find_check(report, "data", "data.evidence")["status"], "skip")

    def test_readonly_contract_preserves_all_depth_files_and_cleans_temp(self):
        self._open_wal_db(secret="clean-db-row")
        _write_json(
            self.state / "bridge-state.json",
            _bridge_state_payload("clean-bridge"))
        _write_json(
            self.state / "remote-hosts.json",
            _remote_hosts_payload("clean-remote"))
        backups = self.state / "backups"
        backups.mkdir()
        (backups / "snapshot.json").write_text("{}", encoding="utf-8")
        _write_json(self.state / "evidence.json", {
            "schema": "agent-office.evidence/1",
            "seq": 0,
            "receipts": [],
        })
        _write_json(self.state / "evidence.anchor", {
            "schema": "agent-office.evidence.anchor/1",
            "seq": 0,
        })
        (self.state / "evidence.key").write_text(
            "00" * 32, encoding="utf-8")

        isolated_tmp = self.tmp / "process-tmp"
        isolated_tmp.mkdir()
        before = _snapshot_tree(self.state)
        for required in (
                "agent-office.db",
                "agent-office.db-wal",
                "agent-office.db-shm",
                "bridge-state.json",
                "remote-hosts.json",
                "backups/snapshot.json"):
            self.assertIn(required, before)
        with mock.patch.object(
                tempfile, "tempdir", str(isolated_tmp)):
            report = self._collect()
        after = _snapshot_tree(self.state)
        self.assertEqual(before, after)
        self.assertEqual(list(isolated_tmp.iterdir()), [])
        self.assertEqual(
            _find_check(
                report, "data", "data.sqlite.integrity")["status"], "ok")

    def test_browser_report_whitelists_depth_details_only(self):
        report = {
            "generatedAt": "2026-12-16T00:00:00Z",
            "version": "1",
            "overall": "warn",
            "data": {
                "status": "warn",
                "checks": [
                    {
                        "id": "data.sqlite.integrity",
                        "status": "ok",
                        "summary": (
                            "SQLite 正常 " + FAKE_DB_SECRET + " " +
                            str(self.state)),
                        "details": {
                            "sizeBytes": 4096,
                            "sidecarCount": 2,
                            "tableCount": 3,
                            "rowCount": 8,
                            "journalMode": "wal",
                            "quickCheck": "ok",
                            "tableNames": ["private_table_sentinel"],
                            "path": str(self.state),
                            "unknown": {"token": FAKE_DB_SECRET},
                        },
                    },
                    {
                        "id": "data.bridge-state",
                        "status": "ok",
                        "summary": "bridge-state 可解析",
                        "details": {
                            "sizeBytes": 100,
                            "keyCount": 2,
                            "topLevelTypes": {
                                "object": 1,
                                "array": 1,
                                "password": 9,
                            },
                            "apiKey": FAKE_BRIDGE_SECRET,
                        },
                    },
                    {
                        "id": "data.remote-hosts",
                        "status": "ok",
                        "summary": "remote-hosts 可解析",
                        "details": {
                            "sizeBytes": 200,
                            "keyCount": 3,
                            "shapeIssueCount": 0,
                            "hosts": ["private-host"],
                            "url": "https://example.invalid/private",
                        },
                    },
                    {
                        "id": "data.backups",
                        "status": "ok",
                        "summary": "备份统计",
                        "details": {
                            "count": 2,
                            "totalBytes": 8,
                            "latestAt": "2026-12-02T00:00:00Z",
                            "directory": str(self.state),
                            "filename": "private-snapshot.json",
                        },
                    },
                    {
                        "id": "data.evidence",
                        "status": "warn",
                        "summary": "evidence 部分缺失",
                        "details": {
                            "presentCount": 2,
                            "jsonValidCount": 1,
                            "missingCount": 1,
                            "invalidFileCount": 1,
                            "secret": FAKE_EVIDENCE_KEY,
                        },
                    },
                ],
                "counts": {"ok": 4, "warn": 1, "total": 5},
                "summary": "数据检查",
            },
            "sources": {
                "status": "ok",
                "checks": [],
                "counts": {"ok": 0, "total": 0},
                "summary": "",
            },
        }
        result = health_check.browser_report(report)
        serialized = json.dumps(result, ensure_ascii=False)
        checks = {item["id"]: item for item in result["data"]["checks"]}

        sqlite_details = checks["data.sqlite.integrity"]["details"]
        self.assertEqual(sqlite_details["sizeBytes"], 4096)
        self.assertEqual(sqlite_details["sidecarCount"], 2)
        self.assertEqual(sqlite_details["tableCount"], 3)
        self.assertEqual(sqlite_details["rowCount"], 8)
        self.assertEqual(sqlite_details["journalMode"], "wal")
        self.assertEqual(sqlite_details["quickCheck"], "ok")
        self.assertNotIn("tableNames", sqlite_details)
        self.assertNotIn("path", sqlite_details)

        bridge_details = checks["data.bridge-state"]["details"]
        self.assertEqual(bridge_details["topLevelTypes"], {
            "object": 1,
            "array": 1,
        })
        self.assertNotIn("apiKey", bridge_details)

        self.assertEqual(
            checks["data.backups"]["details"]["latestAt"],
            "2026-12-02T00:00:00Z")
        self.assertEqual(
            checks["data.evidence"]["details"]["invalidFileCount"], 1)

        for forbidden in (
                FAKE_DB_SECRET, FAKE_BRIDGE_SECRET, FAKE_EVIDENCE_KEY,
                "private_table_sentinel", "private-snapshot.json",
                "private-host", "example.invalid", str(self.state)):
            self.assertNotIn(forbidden, serialized)
        self.assertNotIn('"hosts"', serialized)
        self.assertNotIn('"directory"', serialized)


def _free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def _wait_until(predicate, timeout=30.0, interval=0.1):
    deadline = time.monotonic() + timeout
    last_error = None
    while time.monotonic() < deadline:
        try:
            value = predicate()
            if value:
                return value
        except Exception as exc:  # noqa: BLE001
            last_error = exc
        time.sleep(interval)
    if last_error is not None:
        raise AssertionError("等待 bridge 失败：%r" % (last_error,))
    raise AssertionError("等待 bridge 超时")


class DataHealthDepthApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp_obj = tempfile.TemporaryDirectory(
            prefix="ao-health-depth-api-")
        cls.root = Path(cls.tmp_obj.name)
        cls.state = cls.root / "state"
        cls.state.mkdir(mode=0o700)
        cls.state.chmod(0o700)
        cls.home = cls.root / "home"
        cls.home.mkdir()
        cls.session = secrets.token_hex(32)
        token_path = cls.state / "browser-session.token"
        token_path.write_text(cls.session + "\n", encoding="utf-8")
        token_path.chmod(0o600)
        _write_json(cls.state / "orchestration.json", {
            "version": 1,
            "runs": [],
            "tasks": [],
            "dispatches": [],
            "messages": [],
            "gates": [],
            "handoffs": [],
            "coordinatorBindings": {},
            "next": 1,
        })
        _write_json(cls.state / "code-workspaces.json", {
            "version": 1,
            "workspaces": [],
            "runs": [],
            "setupRuns": {},
        })
        providers_path = cls.state / "providers.json"
        _write_json(providers_path, {})
        providers_path.chmod(0o600)
        _write_json(
            cls.state / "bridge-state.json",
            _bridge_state_payload(FAKE_BRIDGE_SECRET))
        _write_json(
            cls.state / "remote-hosts.json",
            _remote_hosts_payload(FAKE_REMOTE_SECRET))
        backups = cls.state / "backups"
        backups.mkdir()
        (backups / "snapshot.bin").write_bytes(b"backup")

        conn = agentdb.connect(cls.state / "agent-office.db")
        agentdb.init_schema(conn)
        conn.execute(
            "INSERT INTO meta(key, value) VALUES('note', ?)",
            (FAKE_DB_SECRET,))
        conn.execute(
            "INSERT INTO events(id, type, created_at) "
            "VALUES('ev-1', 'test', '2026-12-16T00:00:00Z')")
        conn.commit()
        conn.close()

        cls.path_bin = cls.root / "bin"
        cls.path_bin.mkdir()
        git_path = shutil.which("git")
        if git_path:
            os.symlink(git_path, cls.path_bin / "git")

        cls.port = _free_port()
        cls.base = "http://127.0.0.1:%d" % cls.port
        env = {
            key: value for key, value in os.environ.items()
            if not key.startswith(SENSITIVE_PREFIXES) and key not in {
                "BRIDGE_TOKEN", "BRIDGE_STATE_DIR", "BRIDGE_STATE",
                "BRIDGE_PROVIDERS", "AGENT_OFFICE_SESSION_TOKEN",
                "AGENT_OFFICE_BRIDGE_URL",
                "AGENT_OFFICE_SESSION_HOST_DIR",
                "AGENT_OFFICE_SESSION_HOST_NO_AUTOSTART",
            }
        }
        env.update({
            "HOME": str(cls.home),
            "PATH": str(cls.path_bin),
            "PYTHONDONTWRITEBYTECODE": "1",
            "BRIDGE_TOKEN": "",
            "AGENT_OFFICE_SESSION_TOKEN": "",
            "BRIDGE_STATE_DIR": str(cls.state),
            "BRIDGE_STATE": str(cls.state / "bridge-state.json"),
            "BRIDGE_PROVIDERS": str(providers_path),
            "AGENT_OFFICE_BRIDGE_URL": cls.base,
            "AO_SESSION_HOST_IDLE_EXIT": "1",
        })
        cls.log_path = cls.root / "bridge.log"
        with cls.log_path.open("ab") as log:
            cls.proc = subprocess.Popen(
                [sys.executable, "-I", str(BRIDGE),
                 "--port", str(cls.port)],
                cwd=str(cls.root),
                env=env,
                stdout=log,
                stderr=subprocess.STDOUT,
            )
        try:
            _wait_until(lambda: cls._request("/health")[0] == 200)
        except Exception as exc:
            log_tail = ""
            try:
                log_tail = cls.log_path.read_text(
                    encoding="utf-8", errors="replace")[-3000:]
            except OSError:
                pass
            cls._stop_bridge()
            cls.tmp_obj.cleanup()
            raise AssertionError(
                "%s\nbridge log:\n%s" % (exc, log_tail))

    @classmethod
    def _stop_bridge(cls):
        proc = getattr(cls, "proc", None)
        if proc is not None and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=5)

    @classmethod
    def tearDownClass(cls):
        cls._stop_bridge()
        cls.tmp_obj.cleanup()

    @classmethod
    def _request(cls, path, session=None, timeout=30):
        headers = {
            "Content-Type": "application/json",
            "Origin": "http://127.0.0.1:5173",
        }
        if session is not None:
            headers["X-Agent-Office-Session"] = session
        request = urllib.request.Request(
            cls.base + path, method="GET", headers=headers)
        try:
            with OPENER.open(request, timeout=timeout) as response:
                raw = response.read().decode("utf-8")
                return response.status, json.loads(raw)
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode("utf-8")
            return exc.code, json.loads(raw)

    def test_data_health_api_includes_depth_checks(self):
        status, payload = self._request(
            "/data/health", session=self.session)
        self.assertEqual(status, 200)
        self.assertTrue(payload.get("ok"))
        report = payload["report"]
        self.assertEqual(report["overall"], "ok")
        expected = {
            "data.sqlite.integrity": "ok",
            "data.bridge-state": "ok",
            "data.remote-hosts": "ok",
            "data.backups": "ok",
            "data.evidence": "skip",
        }
        for check_id, expected_status in expected.items():
            check = _find_check(report, "data", check_id)
            self.assertEqual(
                check["status"], expected_status, check_id)
        sqlite_check = _find_check(
            report, "data", "data.sqlite.integrity")
        self.assertEqual(sqlite_check["details"]["tableCount"], 13)
        self.assertEqual(sqlite_check["details"]["rowCount"], 4)
        self.assertEqual(sqlite_check["details"]["quickCheck"], "ok")
        self.assertEqual(
            _find_check(
                report, "data", "data.remote-hosts"
            )["details"]["shapeIssueCount"],
            0)
        serialized = json.dumps(payload, ensure_ascii=False)
        for forbidden in (
                FAKE_DB_SECRET, FAKE_BRIDGE_SECRET, FAKE_REMOTE_SECRET,
                self.session, str(self.state), str(self.home)):
            self.assertNotIn(forbidden, serialized)


if __name__ == "__main__":
    unittest.main()
