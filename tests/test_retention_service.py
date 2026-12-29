"""Tests for the scheduled, lock-aware retention service."""
import datetime
import json
import os
import sqlite3
import stat
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

import retention_service

NOW_TEXT = "2026-12-18T12:00:00Z"
NOW_EPOCH = datetime.datetime(
    2026, 12, 18, 12, 0, tzinfo=datetime.timezone.utc).timestamp()


def _run(run_id, status, created):
    return {
        "id": run_id, "objective": "Run " + run_id, "workspaceId": "ws-1",
        "status": status, "createdAt": created, "updatedAt": created,
        "coordinatorStatus": "idle", "coordinatorSessionActive": False,
        "coordinatorEvents": [], "messageQueue": [], "messageQueueSeq": 0,
        "removed": False, "archived": False,
    }


class FakeOrchestration:
    def __init__(self):
        self.lock = threading.RLock()
        self.data = {"runs": []}
        self._save_version = 0
        self.reloads = 0

    def _load(self):
        self.reloads += 1
        return {"runs": ["reloaded"]}


class RetentionServiceTestBase(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ao-retention-service-"))
        self.state = self.tmp / "state"
        self.logs = self.state / "code" / "logs"
        self.state.mkdir(mode=0o700)
        self.logs.mkdir(parents=True, mode=0o700)
        data = {
            "version": 1,
            "runs": [
                _run("run-old", "done", "2026-01-01T00:00:00Z"),
                _run("run-new", "done", "2026-12-01T00:00:00Z"),
            ],
            "tasks": [], "dispatches": [], "messages": [], "gates": [],
            "handoffs": [], "queue": [], "coordinatorBindings": {},
            "next": 1,
        }
        self.state_file = self.state / "orchestration.json"
        self.state_file.write_text(json.dumps(data), encoding="utf-8")
        self.state_file.chmod(0o600)
        self.log_file = self.logs / "agent.log"
        self.log_file.write_bytes(b"x" * 4096)
        self.log_file.chmod(0o600)
        self.orchestration = FakeOrchestration()
        retention_service._THREAD = None
        env = {
            "AO_RETENTION_ENABLED": "1",
            "AO_RETENTION_KEEP_RUNS": "1",
            "AO_RETENTION_INITIAL_DELAY_SEC": "9999",
            "AO_RETENTION_INTERVAL_SEC": "21600",
            "AO_RETENTION_LOG_MAX_BYTES": "1024",
            "AO_RETENTION_LOG_BACKUPS": "2",
        }
        with mock.patch.dict(os.environ, env, clear=False):
            retention_service.configure(
                self.state,
                orchestration_getter=lambda: self.orchestration)
        retention_service._STATE.update(
            {"lastRunAt": "", "lastReport": None, "lastError": ""})

    def tearDown(self):
        retention_service._CONFIG.clear()

    def settings_path(self):
        return self.state / retention_service.RETENTION_SETTINGS_FILENAME

    def create_evidence_db(self):
        path = self.state / "agent-office.db"
        connection = sqlite3.connect(str(path))
        connection.execute(
            "CREATE TABLE runs (id TEXT PRIMARY KEY, status TEXT NOT NULL)")
        connection.execute(
            "CREATE TABLE run_evidence ("
            "id TEXT PRIMARY KEY, run_id TEXT NOT NULL, kind TEXT NOT NULL, "
            "content TEXT, binary BLOB, collected_by TEXT, "
            "created_at TEXT NOT NULL)")
        connection.executemany(
            "INSERT INTO runs (id, status) VALUES (?, ?)",
            [("run-done", "done"), ("run-wait", "waiting_approval")])
        connection.executemany(
            "INSERT INTO run_evidence "
            "(id, run_id, kind, content, binary, collected_by, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            [
                ("ev-old-1", "run-done", "diff", "a" * 100, None,
                 "bridge", "2026-12-16T00:00:00Z"),
                ("ev-old-2", "run-done", "diff", "b" * 20, None,
                 "bridge", "2026-12-13T00:00:00Z"),
                ("ev-fresh", "run-done", "diff", "f" * 10, None,
                 "bridge", "2026-12-18T11:00:00Z"),
                ("ev-wait", "run-wait", "diff", "w" * 30, None,
                 "bridge", "2026-12-01T00:00:00Z"),
            ])
        connection.commit()
        connection.close()
        path.chmod(0o600)
        return path

    def evidence_ids(self):
        connection = sqlite3.connect(str(self.state / "agent-office.db"))
        try:
            return [
                row[0] for row in connection.execute(
                    "SELECT id FROM run_evidence ORDER BY id")
            ]
        finally:
            connection.close()

class RetentionServiceTest(RetentionServiceTestBase):
    def test_status_reports_storage_and_disabled_thread(self):
        payload = retention_service.status_payload()
        self.assertTrue(payload["configured"])
        self.assertTrue(payload["enabled"])
        self.assertEqual(payload["policy"]["keepRuns"], 1)
        self.assertEqual(payload["policy"]["logKeepFiles"], 120)
        self.assertEqual(payload["policy"]["logArchiveDays"], 14)
        self.assertEqual(payload["stateBytes"], self.state_file.stat().st_size)
        self.assertGreaterEqual(payload["logBytes"], 4096)
        self.assertEqual(payload["archiveFileCount"], 0)
        self.assertEqual(payload["logArchiveBytes"], 0)
        self.assertEqual(payload["logArchivePath"], "")
        self.assertFalse(payload["threadAlive"])

    def test_dry_run_and_confirmation_do_not_write(self):
        before = self.state_file.read_bytes()
        with self.assertRaises(retention_service.RetentionServiceError) as ctx:
            retention_service.run_once(dry_run=False, confirm=False)
        self.assertEqual(ctx.exception.code, "confirmation_required")
        summary = retention_service.run_once(dry_run=True)
        self.assertTrue(summary["dryRun"])
        self.assertEqual(summary["archivedRuns"], 1)
        self.assertEqual(summary["keptRuns"], 1)
        self.assertEqual(self.state_file.read_bytes(), before)
        self.assertEqual(list((self.state / "archive").glob("*")) if (self.state / "archive").exists() else [], [])
        self.assertIsNotNone(retention_service.status_payload()["lastReport"])

    def test_apply_archives_reloads_orchestration_and_rotates_logs(self):
        summary = retention_service.run_once(dry_run=False, confirm=True)
        self.assertTrue(summary["ok"])
        self.assertTrue(summary["changed"])
        self.assertEqual(summary["archivedRuns"], 1)
        self.assertEqual(self.orchestration.reloads, 1)
        self.assertEqual(self.orchestration._save_version, 1)
        self.assertEqual(self.orchestration.data, {"runs": ["reloaded"]})
        remaining = json.loads(self.state_file.read_text("utf-8"))
        self.assertEqual([row["id"] for row in remaining["runs"]], ["run-new"])
        archives = list((self.state / "archive").glob("orchestration-*.json"))
        self.assertEqual(len(archives), 1)
        self.assertEqual(stat.S_IMODE(archives[0].stat().st_mode), 0o600)
        rotated = self.logs / "agent.log.1"
        self.assertTrue(rotated.is_file())
        self.assertEqual(rotated.stat().st_size, 4096)
        active = self.logs / "agent.log"
        self.assertTrue((not active.exists()) or active.stat().st_size == 0)
        self.assertGreaterEqual(summary["logsRotated"], 1)

    def test_start_background_respects_enabled_and_is_idempotent(self):
        self.assertTrue(retention_service.start_background())
        self.assertTrue(retention_service.status_payload()["threadAlive"])
        self.assertFalse(retention_service.start_background())
        thread = retention_service._THREAD
        with mock.patch.dict(os.environ, {"AO_RETENTION_ENABLED": "0"}):
            retention_service.configure(
                self.state, orchestration_getter=lambda: self.orchestration)
        self.assertFalse(retention_service.start_background())
        if thread is not None:
            self.assertIsInstance(thread, threading.Thread)
            self.assertTrue(thread.daemon)

    def test_http_routes_auth_preview_and_confirm(self):
        class Handler:
            browser = True

            def __init__(self, body=None):
                self.body = body or {}
                self.sent = []

            def send_json(self, payload, status=200):
                self.sent.append((status, payload))

            def read_json(self):
                return self.body

        unauth = Handler()
        unauth.browser = False
        retention_service.handle_http(unauth, "GET", "/data/retention")
        self.assertEqual(unauth.sent[-1][0], 401)

        handler = Handler()
        retention_service.handle_http(handler, "GET", "/data/retention")
        status, payload = handler.sent[-1]
        self.assertEqual(status, 200)
        self.assertEqual(payload["retention"]["policy"]["keepRuns"], 1)

        preview = Handler({"dryRun": True})
        retention_service.handle_http(preview, "POST", "/data/retention/run")
        status, payload = preview.sent[-1]
        self.assertEqual(status, 200)
        self.assertTrue(payload["report"]["dryRun"])

        refused = Handler({})
        retention_service.handle_http(refused, "POST", "/data/retention/run")
        status, payload = refused.sent[-1]
        self.assertEqual(status, 400)
        self.assertEqual(payload["code"], "confirmation_required")

        applied = Handler({"confirm": True})
        retention_service.handle_http(applied, "POST", "/data/retention/run")
        status, payload = applied.sent[-1]
        self.assertEqual(status, 200)
        self.assertTrue(payload["report"]["changed"])
        self.assertEqual(payload["report"]["archivedRuns"], 1)

    def test_policy_from_env_reads_log_archive_settings(self):
        env = {
            "AO_RETENTION_LOG_KEEP_FILES": "7",
            "AO_RETENTION_LOG_ARCHIVE_DAYS": "3",
        }
        with mock.patch.dict(os.environ, env, clear=False):
            policy = retention_service.policy_from_env()
        self.assertEqual(policy["logKeepFiles"], 7)
        self.assertEqual(policy["logArchiveDays"], 3)
        zero_env = {
            "AO_RETENTION_LOG_KEEP_FILES": "0",
            "AO_RETENTION_LOG_ARCHIVE_DAYS": "0",
        }
        with mock.patch.dict(os.environ, zero_env, clear=False):
            policy = retention_service.policy_from_env()
        self.assertEqual(policy["logKeepFiles"], 0)
        self.assertEqual(policy["logArchiveDays"], 0)

    def test_summary_report_includes_log_archive_fields(self):
        empty = retention_service._summary_report({})
        self.assertEqual(empty["logsArchived"], 0)
        self.assertEqual(empty["logsWouldArchive"], 0)
        self.assertEqual(empty["logArchiveBytes"], 0)
        self.assertEqual(empty["logArchivePath"], "")
        summary = retention_service._summary_report({
            "dryRun": False,
            "state": {"changed": True, "archivedRuns": 2},
            "logs": [{"rotated": 1}],
            "logsArchived": 3,
            "logsWouldArchive": 0,
            "logsArchivedBytes": 123,
            "logsWouldArchiveBytes": 0,
            "logArchivePath": "/tmp/archive/logs-x.tar.gz",
        })
        self.assertEqual(summary["logsArchived"], 3)
        self.assertEqual(summary["logsWouldArchive"], 0)
        self.assertEqual(summary["logArchiveBytes"], 123)
        self.assertEqual(
            summary["logArchivePath"], "/tmp/archive/logs-x.tar.gz")
        dry = retention_service._summary_report({
            "dryRun": True,
            "logsWouldArchive": 2,
            "logsWouldArchiveBytes": 456,
        })
        self.assertEqual(dry["logsWouldArchive"], 2)
        self.assertEqual(dry["logArchiveBytes"], 456)
        self.assertEqual(dry["logArchivePath"], "")

    def test_run_once_archives_old_logs_and_status_has_new_fields(self):
        env = {
            "AO_RETENTION_ENABLED": "1",
            "AO_RETENTION_KEEP_RUNS": "1",
            "AO_RETENTION_INITIAL_DELAY_SEC": "9999",
            "AO_RETENTION_INTERVAL_SEC": "21600",
            "AO_RETENTION_LOG_MAX_BYTES": "1048576",
            "AO_RETENTION_LOG_BACKUPS": "2",
            "AO_RETENTION_LOG_KEEP_FILES": "1",
            "AO_RETENTION_LOG_ARCHIVE_DAYS": "0",
        }
        with mock.patch.dict(os.environ, env, clear=False):
            retention_service.configure(
                self.state,
                orchestration_getter=lambda: self.orchestration)
        old1 = self.logs / "old1.log"
        old1.write_bytes(b"1" * 10)
        old2 = self.logs / "old2.log"
        old2.write_bytes(b"2" * 20)
        os.utime(str(self.log_file), (NOW_EPOCH - 50, NOW_EPOCH - 50))
        os.utime(str(old1), (NOW_EPOCH - 100, NOW_EPOCH - 100))
        os.utime(str(old2), (NOW_EPOCH - 200, NOW_EPOCH - 200))
        status = retention_service.status_payload()
        self.assertEqual(status["policy"]["logKeepFiles"], 1)
        self.assertEqual(status["policy"]["logArchiveDays"], 0)
        self.assertEqual(status["logArchiveBytes"], 0)
        self.assertEqual(status["logArchivePath"], "")

        dry = retention_service.run_once(dry_run=True, now=NOW_TEXT)
        self.assertTrue(dry["dryRun"])
        self.assertEqual(dry["logsArchived"], 0)
        self.assertEqual(dry["logsWouldArchive"], 2)
        self.assertEqual(dry["logsWouldArchiveBytes"], 30)
        self.assertEqual(dry["logArchiveBytes"], 0)
        self.assertEqual(dry["logArchivePath"], "")
        self.assertFalse((self.state / "archive").exists())
        self.assertTrue(old1.exists())
        self.assertTrue(old2.exists())
        self.assertTrue(self.log_file.exists())

        summary = retention_service.run_once(
            dry_run=False, confirm=True, now=NOW_TEXT)
        self.assertTrue(summary["ok"], summary["errors"])
        self.assertEqual(summary["logsArchived"], 2)
        self.assertEqual(summary["logsWouldArchive"], 0)
        self.assertEqual(summary["logsArchivedBytes"], 30)
        archive_path = Path(summary["logArchivePath"])
        self.assertEqual(
            archive_path,
            self.state / "archive" / "logs-20261218T120000Z.tar.gz")
        self.assertTrue(archive_path.is_file())
        self.assertEqual(
            summary["logArchiveBytes"], archive_path.stat().st_size)
        self.assertFalse(old1.exists())
        self.assertFalse(old2.exists())
        self.assertTrue(self.log_file.exists())
        status = retention_service.status_payload()
        self.assertEqual(status["logArchivePath"], str(archive_path))
        self.assertEqual(
            status["logArchiveBytes"], archive_path.stat().st_size)
        self.assertEqual(status["lastReport"]["logsArchived"], 2)
        self.assertEqual(
            status["lastReport"]["logArchivePath"], str(archive_path))
        self.assertEqual(status["policy"]["logKeepFiles"], 1)

    def test_policy_from_env_reads_governance_settings(self):
        env = {
            "AO_RETENTION_ARCHIVE_KEEP_COUNT": "7",
            "AO_RETENTION_ARCHIVE_MAX_AGE_DAYS": "30",
            "AO_RETENTION_BACKUP_KEEP_UPDATER": "2",
            "AO_RETENTION_BACKUP_KEEP_OTHERS": "4",
            "AO_RETENTION_BACKUP_MAX_AGE_DAYS": "21",
            "AO_RETENTION_BRIDGE_STATE_MAX_AGE_DAYS": "9",
            "AO_RETENTION_EVIDENCE_KEEP_DAYS": "12",
        }
        with mock.patch.dict(os.environ, env, clear=False):
            policy = retention_service.policy_from_env()
        self.assertEqual(policy["archiveKeepCount"], 7)
        self.assertEqual(policy["archiveMaxAgeDays"], 30)
        self.assertEqual(policy["backupKeepUpdater"], 2)
        self.assertEqual(policy["backupKeepOthers"], 4)
        self.assertEqual(policy["backupMaxAgeDays"], 21)
        self.assertEqual(policy["bridgeStateMaxAgeDays"], 9)
        self.assertEqual(policy["evidenceKeepDays"], 12)
        self.assertIs(policy["vacuumDatabases"], True)
        negative = {
            "AO_RETENTION_ARCHIVE_KEEP_COUNT": "-1",
            "AO_RETENTION_BRIDGE_STATE_MAX_AGE_DAYS": "-5",
            "AO_RETENTION_EVIDENCE_KEEP_DAYS": "-3",
        }
        with mock.patch.dict(os.environ, negative, clear=False):
            defaults = retention_service.policy_from_env()
        self.assertEqual(defaults["archiveKeepCount"], 20)
        self.assertEqual(defaults["bridgeStateMaxAgeDays"], 7)
        self.assertEqual(defaults["evidenceKeepDays"], 14)

    def test_summary_report_includes_governance_fields(self):
        empty = retention_service._summary_report({})
        for key in (
                "governanceFreedBytes", "governanceWouldFreeBytes",
                "archivesPruned", "archivesWouldPrune",
                "backupsPruned", "backupsWouldPrune",
                "bridgeStatesPruned", "bridgeStatesWouldPrune",
                "evidencePruned", "evidenceWouldPrune",
                "databasesVacuumed", "databaseBytesBefore",
                "databaseBytesAfter"):
            self.assertEqual(empty[key], 0, key)
        summary = retention_service._summary_report({
            "dryRun": False,
            "governanceFreedBytes": 123,
            "governanceWouldFreeBytes": 456,
            "governance": {
                "archives": {
                    "deleted": ["a.tar.gz", "b.tar.gz"], "wouldDelete": 2,
                },
                "backups": {"deleted": ["c.gz"], "wouldDelete": 1},
                "bridgeStates": {"deleted": [], "wouldDelete": 3},
                "evidence": {"deleted": 3, "wouldDelete": 4},
                "databases": {
                    "vacuumed": 2, "bytesBefore": 1000, "bytesAfter": 600,
                },
            },
        })
        self.assertEqual(summary["governanceFreedBytes"], 123)
        self.assertEqual(summary["governanceWouldFreeBytes"], 456)
        self.assertEqual(summary["archivesPruned"], 2)
        self.assertEqual(summary["archivesWouldPrune"], 2)
        self.assertEqual(summary["backupsPruned"], 1)
        self.assertEqual(summary["backupsWouldPrune"], 1)
        self.assertEqual(summary["bridgeStatesPruned"], 0)
        self.assertEqual(summary["bridgeStatesWouldPrune"], 3)
        self.assertEqual(summary["evidencePruned"], 3)
        self.assertEqual(summary["evidenceWouldPrune"], 4)
        self.assertEqual(summary["databasesVacuumed"], 2)
        self.assertEqual(summary["databaseBytesBefore"], 1000)
        self.assertEqual(summary["databaseBytesAfter"], 600)
        fallback = retention_service._summary_report({
            "governance": {
                "freedBytes": 7,
                "wouldFreeBytes": 9,
                "archives": {"deleted": [], "wouldDelete": 0},
                "backups": {"deleted": [], "wouldDelete": 0},
                "bridgeStates": {"deleted": [], "wouldDelete": 0},
                "databases": {
                    "vacuumed": 0, "bytesBefore": 0, "bytesAfter": 0,
                },
            },
        })
        self.assertEqual(fallback["governanceFreedBytes"], 7)
        self.assertEqual(fallback["governanceWouldFreeBytes"], 9)

    def test_run_once_dry_run_does_not_delete_governance_files(self):
        env = {
            "AO_RETENTION_ENABLED": "1",
            "AO_RETENTION_KEEP_RUNS": "1",
            "AO_RETENTION_INITIAL_DELAY_SEC": "9999",
            "AO_RETENTION_INTERVAL_SEC": "21600",
            "AO_RETENTION_LOG_MAX_BYTES": "1048576",
            "AO_RETENTION_LOG_BACKUPS": "2",
            "AO_RETENTION_ARCHIVE_KEEP_COUNT": "1",
            "AO_RETENTION_ARCHIVE_MAX_AGE_DAYS": "10",
        }
        with mock.patch.dict(os.environ, env, clear=False):
            retention_service.configure(
                self.state,
                orchestration_getter=lambda: self.orchestration)
        archive_dir = self.state / "archive"
        archive_dir.mkdir(mode=0o700)
        newer = archive_dir / "release-new.tar.gz"
        newer.write_bytes(b"n" * 20)
        os.utime(str(newer), (NOW_EPOCH - 20 * 86400,
                              NOW_EPOCH - 20 * 86400))
        older = archive_dir / "release-old.tar.gz"
        older.write_bytes(b"o" * 30)
        os.utime(str(older), (NOW_EPOCH - 40 * 86400,
                              NOW_EPOCH - 40 * 86400))
        state_before = self.state_file.read_bytes()

        dry = retention_service.run_once(dry_run=True, now=NOW_TEXT)
        self.assertTrue(dry["dryRun"])
        self.assertEqual(dry["governanceFreedBytes"], 0)
        self.assertGreater(dry["governanceWouldFreeBytes"], 0)
        self.assertEqual(dry["archivesPruned"], 0)
        self.assertEqual(dry["archivesWouldPrune"], 1)
        self.assertTrue(newer.exists())
        self.assertTrue(older.exists())
        self.assertEqual(self.state_file.read_bytes(), state_before)

        applied = retention_service.run_once(
            dry_run=False, confirm=True, now=NOW_TEXT)
        self.assertTrue(applied["ok"], applied["errors"])
        self.assertEqual(applied["archivesPruned"], 1)
        self.assertEqual(applied["archivesWouldPrune"], 0)
        self.assertEqual(applied["governanceFreedBytes"], 30)
        self.assertEqual(applied["governanceWouldFreeBytes"], 30)
        self.assertTrue(newer.exists())
        self.assertFalse(older.exists())

    def test_run_once_categories_filter_governance_actions(self):
        env = {
            "AO_RETENTION_ENABLED": "1",
            "AO_RETENTION_KEEP_RUNS": "1",
            "AO_RETENTION_INITIAL_DELAY_SEC": "9999",
            "AO_RETENTION_INTERVAL_SEC": "21600",
            "AO_RETENTION_LOG_MAX_BYTES": "1048576",
            "AO_RETENTION_LOG_BACKUPS": "2",
            "AO_RETENTION_ARCHIVE_KEEP_COUNT": "1",
            "AO_RETENTION_ARCHIVE_MAX_AGE_DAYS": "10",
            "AO_RETENTION_BRIDGE_STATE_MAX_AGE_DAYS": "7",
        }
        with mock.patch.dict(os.environ, env, clear=False):
            retention_service.configure(
                self.state,
                orchestration_getter=lambda: self.orchestration)
        archive_dir = self.state / "archive"
        archive_dir.mkdir(mode=0o700)
        newer = archive_dir / "release-new.tar.gz"
        newer.write_bytes(b"n" * 20)
        os.utime(str(newer), (NOW_EPOCH - 20 * 86400,
                              NOW_EPOCH - 20 * 86400))
        older = archive_dir / "release-old.tar.gz"
        older.write_bytes(b"o" * 30)
        os.utime(str(older), (NOW_EPOCH - 40 * 86400,
                              NOW_EPOCH - 40 * 86400))
        bridge_old = self.state / ".bridge-state-old.json"
        bridge_old.write_bytes(b"b" * 15)
        os.utime(str(bridge_old), (NOW_EPOCH - 30 * 86400,
                                   NOW_EPOCH - 30 * 86400))

        summary = retention_service.run_once(
            dry_run=False, confirm=True, now=NOW_TEXT,
            categories=["bridgeState"])
        self.assertTrue(summary["ok"], summary["errors"])
        self.assertEqual(summary["bridgeStatesPruned"], 1)
        self.assertEqual(summary["bridgeStatesWouldPrune"], 0)
        self.assertEqual(summary["archivesPruned"], 0)
        self.assertEqual(summary["archivesWouldPrune"], 0)
        self.assertEqual(summary["governanceFreedBytes"], 15)
        self.assertEqual(summary["governanceWouldFreeBytes"], 15)
        self.assertFalse(bridge_old.exists())
        self.assertTrue(newer.exists())
        self.assertTrue(older.exists())

    def test_http_storage_route_and_categories_passthrough(self):
        class Handler:
            browser = True

            def __init__(self, body=None):
                self.body = body or {}
                self.sent = []

            def send_json(self, payload, status=200):
                self.sent.append((status, payload))

            def read_json(self):
                return self.body

        archive_dir = self.state / "archive"
        archive_dir.mkdir(mode=0o700)
        archived = archive_dir / "orchestration-20260101T000000Z.json"
        archived.write_bytes(b"a" * 12)
        archived.chmod(0o600)

        unauth = Handler()
        unauth.browser = False
        retention_service.handle_http(
            unauth, "GET", "/data/retention/storage")
        self.assertEqual(unauth.sent[-1][0], 401)

        storage_handler = Handler()
        retention_service.handle_http(
            storage_handler, "GET", "/data/retention/storage")
        status, payload = storage_handler.sent[-1]
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        storage = payload["storage"]
        self.assertIn("generatedAt", storage)
        self.assertGreaterEqual(
            storage["totalBytes"],
            sum(item["bytes"] for item in storage["categories"]))
        categories = {item["key"]: item for item in storage["categories"]}
        self.assertEqual(categories["archives"]["bytes"], 12)
        self.assertGreaterEqual(categories["logs"]["bytes"], 4096)
        self.assertEqual(categories["orchestration"]["bytes"],
                         self.state_file.stat().st_size)

        with mock.patch.object(
                retention_service, "run_once",
                return_value={"ok": True, "dryRun": False}) as mocked:
            run_handler = Handler({
                "confirm": True,
                "categories": ["archives", "bridgeState"],
            })
            retention_service.handle_http(
                run_handler, "POST", "/data/retention/run")
            self.assertEqual(run_handler.sent[-1][0], 200)
            self.assertEqual(
                run_handler.sent[-1][1]["report"],
                {"ok": True, "dryRun": False})
            mocked.assert_called_once_with(
                dry_run=False, confirm=True,
                categories=["archives", "bridgeState"])
        with mock.patch.object(
                retention_service, "run_once",
                return_value={"ok": True}) as mocked:
            string_handler = Handler({
                "confirm": True, "categories": "archives",
            })
            retention_service.handle_http(
                string_handler, "POST", "/data/retention/run")
            mocked.assert_called_once_with(
                dry_run=False, confirm=True, categories=None)
        with mock.patch.object(
                retention_service, "run_once",
                return_value={"ok": True}) as mocked:
            bad_handler = Handler({
                "dryRun": True, "categories": ["archives", 1],
            })
            retention_service.handle_http(
                bad_handler, "POST", "/data/retention/run")
            mocked.assert_called_once_with(
                dry_run=True, confirm=False, categories=None)


class RetentionSettingsTest(RetentionServiceTestBase):
    EXPOSED_KEYS = (
        "keepRuns", "keepTasks", "keepDispatches", "keepMessages",
        "keepQueue", "logKeepFiles", "logArchiveDays", "archiveKeepCount",
        "archiveMaxAgeDays", "backupKeepUpdater", "backupKeepOthers",
        "backupMaxAgeDays", "bridgeStateMaxAgeDays", "evidenceKeepDays",
        "vacuumDatabases",
    )
    REQUIRED_KEYS = (
        "keepRuns", "logKeepFiles", "logArchiveDays", "archiveKeepCount",
        "archiveMaxAgeDays", "backupMaxAgeDays",
        "bridgeStateMaxAgeDays", "evidenceKeepDays", "vacuumDatabases",
    )

    def test_settings_defaults_bounds_roundtrip_and_clear(self):
        self.assertEqual(
            retention_service.load_retention_settings(self.state),
            {"overrides": {}})
        payload = retention_service.retention_settings_payload()
        self.assertEqual(payload["overrides"], {})
        self.assertEqual(
            payload["settingsPath"],
            "data-retention-settings.json")
        for key in self.REQUIRED_KEYS:
            self.assertIn(key, payload["defaults"], key)
            self.assertIn(key, payload["bounds"], key)
        for key in self.EXPOSED_KEYS:
            self.assertIn(key, payload["defaults"], key)
            self.assertIn(key, payload["bounds"], key)
        self.assertEqual(payload["defaults"]["evidenceKeepDays"], 14)
        self.assertIs(payload["defaults"]["vacuumDatabases"], True)
        self.assertEqual(
            payload["bounds"]["evidenceKeepDays"], [1, 3650])
        self.assertEqual(payload["bounds"]["archiveKeepCount"], [1, 500])
        self.assertEqual(payload["bounds"]["archiveMaxAgeDays"], [1, 3650])
        self.assertEqual(payload["bounds"]["backupMaxAgeDays"], [1, 3650])
        self.assertEqual(
            payload["bounds"]["bridgeStateMaxAgeDays"], [1, 365])
        self.assertEqual(payload["bounds"]["backupKeepOthers"], [0, 50])
        self.assertEqual(payload["bounds"]["keepRuns"][0], 0)
        # Environment default (keepRuns=1) is part of the effective policy.
        self.assertEqual(payload["effective"]["keepRuns"], 1)
        self.assertEqual(payload["effective"]["evidenceKeepDays"], 14)
        self.assertIs(payload["effective"]["vacuumDatabases"], True)

        saved = retention_service.save_retention_settings(self.state, {
            "keepRuns": 100,
            "logKeepFiles": 50,
            "logArchiveDays": 3,
            "archiveKeepCount": 9,
            "archiveMaxAgeDays": 30,
            "backupMaxAgeDays": 21,
            "bridgeStateMaxAgeDays": 5,
            "evidenceKeepDays": 7,
            "vacuumDatabases": False,
            "unknownKey": 123,
        })
        expected = {
            "keepRuns": 100,
            "logKeepFiles": 50,
            "logArchiveDays": 3,
            "archiveKeepCount": 9,
            "archiveMaxAgeDays": 30,
            "backupMaxAgeDays": 21,
            "bridgeStateMaxAgeDays": 5,
            "evidenceKeepDays": 7,
            "vacuumDatabases": False,
        }
        self.assertEqual(saved["overrides"], expected)
        self.assertEqual(
            retention_service.load_retention_settings(self.state),
            {"overrides": expected})
        settings_file = self.settings_path()
        self.assertTrue(settings_file.is_file())
        self.assertEqual(
            stat.S_IMODE(settings_file.stat().st_mode), 0o600)
        raw = json.loads(settings_file.read_text("utf-8"))
        self.assertEqual(raw["version"], 1)
        self.assertEqual(raw["overrides"], expected)

        payload = retention_service.retention_settings_payload()
        self.assertEqual(payload["overrides"], expected)
        self.assertEqual(payload["effective"]["keepRuns"], 100)
        self.assertEqual(payload["effective"]["logKeepFiles"], 50)
        self.assertEqual(payload["effective"]["evidenceKeepDays"], 7)
        self.assertIs(payload["effective"]["vacuumDatabases"], False)
        self.assertEqual(payload["defaults"]["evidenceKeepDays"], 14)
        status = retention_service.status_payload()
        self.assertEqual(status["policy"]["keepRuns"], 100)
        self.assertEqual(status["policy"]["evidenceKeepDays"], 7)

        cleared = retention_service.save_retention_settings(self.state, {})
        self.assertEqual(cleared["overrides"], {})
        self.assertEqual(
            retention_service.load_retention_settings(self.state),
            {"overrides": {}})
        payload = retention_service.retention_settings_payload()
        self.assertEqual(payload["overrides"], {})
        self.assertEqual(payload["effective"]["keepRuns"], 1)
        self.assertEqual(payload["effective"]["evidenceKeepDays"], 14)
        self.assertIs(payload["effective"]["vacuumDatabases"], True)
        self.assertEqual(
            stat.S_IMODE(self.settings_path().stat().st_mode), 0o600)

    def test_settings_invalid_values_rejected_without_writing(self):
        retention_service.save_retention_settings(
            self.state, {"keepRuns": 42})
        cases = [
            {"keepRuns": "5"},
            {"keepRuns": True},
            {"keepRuns": -1},
            {"keepRuns": 2147483648},
            {"keepTasks": "5"},
            {"keepDispatches": True},
            {"keepMessages": "5"},
            {"keepQueue": -1},
            {"logKeepFiles": "10"},
            {"logKeepFiles": -1},
            {"logKeepFiles": True},
            {"logArchiveDays": "7"},
            {"logArchiveDays": -1},
            {"logArchiveDays": True},
            {"archiveKeepCount": 0},
            {"archiveKeepCount": 501},
            {"archiveKeepCount": True},
            {"archiveKeepCount": "5"},
            {"archiveMaxAgeDays": 0},
            {"archiveMaxAgeDays": 3651},
            {"archiveMaxAgeDays": True},
            {"backupKeepUpdater": 0},
            {"backupKeepUpdater": 11},
            {"backupKeepOthers": -1},
            {"backupKeepOthers": 51},
            {"backupMaxAgeDays": 0},
            {"backupMaxAgeDays": 3651},
            {"backupMaxAgeDays": True},
            {"bridgeStateMaxAgeDays": 0},
            {"bridgeStateMaxAgeDays": 366},
            {"bridgeStateMaxAgeDays": True},
            {"evidenceKeepDays": 0},
            {"evidenceKeepDays": 3651},
            {"evidenceKeepDays": True},
            {"evidenceKeepDays": "14"},
            {"vacuumDatabases": 1},
            {"vacuumDatabases": 0},
            {"vacuumDatabases": "true"},
            {"vacuumDatabases": None},
        ]
        for bad in cases:
            key = next(iter(bad))
            with self.assertRaises(
                    retention_service.RetentionServiceError) as ctx:
                retention_service.save_retention_settings(self.state, bad)
            error = ctx.exception
            self.assertEqual(error.code, "invalid_settings", key)
            self.assertEqual(error.status, 400, key)
            self.assertIn(key, str(error), key)
        with self.assertRaises(
                retention_service.RetentionServiceError) as ctx:
            retention_service.save_retention_settings(self.state, ["bad"])
        self.assertEqual(ctx.exception.code, "invalid_settings")
        self.assertEqual(ctx.exception.status, 400)
        # Include range details in the error message.
        with self.assertRaises(
                retention_service.RetentionServiceError) as ctx:
            retention_service.save_retention_settings(
                self.state, {"evidenceKeepDays": 9999})
        self.assertIn("evidenceKeepDays", str(ctx.exception))
        self.assertIn("3650", str(ctx.exception))
        # Failed saves leave the previous settings untouched.
        self.assertEqual(
            retention_service.load_retention_settings(self.state),
            {"overrides": {"keepRuns": 42}})

    def test_settings_load_tolerates_corruption_and_unknown_fields(self):
        path = self.settings_path()
        cases = [
            "{not valid json",
            "[]",
            json.dumps({"version": 1, "overrides": "bad"}),
            json.dumps({"version": 99, "overrides": {"evidenceKeepDays": 5}}),
        ]
        for raw in cases:
            path.write_text(raw, encoding="utf-8")
            self.assertEqual(
                retention_service.load_retention_settings(self.state),
                {"overrides": {}}, raw)
        path.write_text(json.dumps({
            "version": 1,
            "overrides": {
                "evidenceKeepDays": 5,
                "keepRuns": "bad",
                "archiveKeepCount": 9999,
                "vacuumDatabases": "yes",
                "unknownKey": 7,
            },
        }), encoding="utf-8")
        self.assertEqual(
            retention_service.load_retention_settings(self.state),
            {"overrides": {"evidenceKeepDays": 5}})
        payload = retention_service.retention_settings_payload()
        self.assertEqual(payload["overrides"], {"evidenceKeepDays": 5})
        self.assertEqual(payload["effective"]["evidenceKeepDays"], 5)
        status = retention_service.status_payload()
        self.assertEqual(status["policy"]["evidenceKeepDays"], 5)

    def test_effective_policy_applies_to_run_once_without_reconfigure(self):
        self.create_evidence_db()
        self.assertEqual(
            retention_service.status_payload()["policy"]["evidenceKeepDays"],
            14)
        retention_service.save_retention_settings(
            self.state, {"evidenceKeepDays": 1})
        self.assertEqual(
            retention_service.status_payload()["policy"]["evidenceKeepDays"],
            1)
        dry = retention_service.run_once(dry_run=True, now=NOW_TEXT)
        self.assertTrue(dry["dryRun"])
        self.assertEqual(dry["evidenceWouldPrune"], 2)
        self.assertEqual(dry["evidencePruned"], 0)
        self.assertEqual(dry["governanceWouldFreeBytes"], 120)
        self.assertEqual(dry["governanceFreedBytes"], 0)
        self.assertEqual(len(self.evidence_ids()), 4)

        retention_service.save_retention_settings(
            self.state, {"evidenceKeepDays": 14})
        self.assertEqual(
            retention_service.status_payload()["policy"]["evidenceKeepDays"],
            14)
        dry_again = retention_service.run_once(dry_run=True, now=NOW_TEXT)
        self.assertEqual(dry_again["evidenceWouldPrune"], 0)
        self.assertEqual(dry_again["evidencePruned"], 0)
        self.assertEqual(dry_again["governanceWouldFreeBytes"], 0)
        self.assertEqual(len(self.evidence_ids()), 4)

        retention_service.save_retention_settings(
            self.state, {"evidenceKeepDays": 1})
        applied = retention_service.run_once(
            dry_run=False, confirm=True, now=NOW_TEXT)
        self.assertTrue(applied["ok"], applied["errors"])
        self.assertEqual(applied["evidenceWouldPrune"], 0)
        self.assertEqual(applied["evidencePruned"], 2)
        self.assertGreaterEqual(applied["governanceFreedBytes"], 120)
        self.assertEqual(
            self.evidence_ids(), ["ev-fresh", "ev-wait"])

    def test_summary_report_new_evidence_fields(self):
        empty = retention_service._summary_report({})
        self.assertEqual(empty["evidencePruned"], 0)
        self.assertEqual(empty["evidenceWouldPrune"], 0)
        summary = retention_service._summary_report({
            "governance": {
                "evidence": {"deleted": 4, "wouldDelete": 6},
                "archives": {"deleted": [], "wouldDelete": 0},
            },
        })
        self.assertEqual(summary["evidencePruned"], 4)
        self.assertEqual(summary["evidenceWouldPrune"], 6)
        missing_section = retention_service._summary_report({
            "governance": {"archives": {"deleted": [], "wouldDelete": 0}},
        })
        self.assertEqual(missing_section["evidencePruned"], 0)
        self.assertEqual(missing_section["evidenceWouldPrune"], 0)

    def test_http_settings_routes_auth_validation_and_persistence(self):
        class Handler:
            browser = True

            def __init__(self, body=None, error=None):
                self.body = body if body is not None else {}
                self.error = error
                self.sent = []

            def send_json(self, payload, status=200):
                self.sent.append((status, payload))

            def read_json(self):
                if self.error is not None:
                    raise self.error
                return self.body

        unauth_get = Handler()
        unauth_get.browser = False
        retention_service.handle_http(
            unauth_get, "GET", "/data/retention/settings")
        self.assertEqual(unauth_get.sent[-1][0], 401)
        unauth_post = Handler({"overrides": {"keepRuns": 9}})
        unauth_post.browser = False
        retention_service.handle_http(
            unauth_post, "POST", "/data/retention/settings")
        self.assertEqual(unauth_post.sent[-1][0], 401)
        self.assertEqual(
            retention_service.load_retention_settings(self.state),
            {"overrides": {}})

        for path in ("/data/retention/settings", "/retention/settings"):
            handler = Handler()
            retention_service.handle_http(handler, "GET", path)
            status, payload = handler.sent[-1]
            self.assertEqual(status, 200, path)
            self.assertTrue(payload["ok"])
            settings = payload["settings"]
            self.assertEqual(
                set(settings),
                {"overrides", "effective", "defaults", "bounds",
                 "settingsPath"})
            self.assertEqual(settings["overrides"], {})
            self.assertEqual(settings["effective"]["evidenceKeepDays"], 14)
            self.assertEqual(
                settings["defaults"]["evidenceKeepDays"], 14)
            self.assertEqual(
                settings["bounds"]["evidenceKeepDays"], [1, 3650])

        post = Handler({
            "overrides": {
                "keepRuns": 100, "evidenceKeepDays": 7,
                "vacuumDatabases": False,
            },
        })
        retention_service.handle_http(
            post, "POST", "/data/retention/settings")
        status, payload = post.sent[-1]
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        settings = payload["settings"]
        self.assertEqual(settings["overrides"], {
            "keepRuns": 100, "evidenceKeepDays": 7,
            "vacuumDatabases": False,
        })
        self.assertEqual(settings["effective"]["keepRuns"], 100)
        self.assertEqual(settings["effective"]["evidenceKeepDays"], 7)
        self.assertIs(settings["effective"]["vacuumDatabases"], False)
        self.assertEqual(
            stat.S_IMODE(self.settings_path().stat().st_mode), 0o600)

        get_after = Handler()
        retention_service.handle_http(
            get_after, "GET", "/retention/settings")
        status, payload = get_after.sent[-1]
        self.assertEqual(status, 200)
        self.assertEqual(
            payload["settings"]["overrides"], settings["overrides"])

        clear = Handler({"overrides": {}})
        retention_service.handle_http(
            clear, "POST", "/retention/settings")
        status, payload = clear.sent[-1]
        self.assertEqual(status, 200)
        self.assertEqual(payload["settings"]["overrides"], {})
        self.assertEqual(payload["settings"]["effective"]["keepRuns"], 1)
        self.assertEqual(
            payload["settings"]["effective"]["evidenceKeepDays"], 14)

        invalid_cases = [
            ({}, "overrides"),
            ({"overrides": []}, "overrides"),
            ([1, 2], "overrides"),
            ({"overrides": {"evidenceKeepDays": 0}},
             "evidenceKeepDays"),
            ({"overrides": {"keepRuns": "bad"}}, "keepRuns"),
            ({"overrides": {"vacuumDatabases": "yes"}},
             "vacuumDatabases"),
        ]
        for body, needle in invalid_cases:
            handler = Handler(body)
            retention_service.handle_http(
                handler, "POST", "/data/retention/settings")
            status, payload = handler.sent[-1]
            self.assertEqual(status, 400, body)
            self.assertEqual(payload["code"], "invalid_settings", body)
            self.assertIn(needle, payload["error"], body)

        bad_json = Handler(error=ValueError("bad json"))
        retention_service.handle_http(
            bad_json, "POST", "/data/retention/settings")
        status, payload = bad_json.sent[-1]
        self.assertEqual(status, 400)
        self.assertEqual(payload["code"], "bad_request")

        # Existing routes remain available alongside the new ones.
        old_retention = Handler()
        retention_service.handle_http(
            old_retention, "GET", "/data/retention")
        self.assertEqual(old_retention.sent[-1][0], 200)
        old_storage = Handler()
        retention_service.handle_http(
            old_storage, "GET", "/data/retention/storage")
        self.assertEqual(old_storage.sent[-1][0], 200)
        old_alias = Handler()
        retention_service.handle_http(
            old_alias, "GET", "/retention")
        self.assertEqual(old_alias.sent[-1][0], 200)

    def test_settings_routes_require_configuration(self):
        class Handler:
            browser = True

            def send_json(self, payload, status=200):
                self.sent.append((status, payload))

            def read_json(self):
                return {"overrides": {}}

            def __init__(self):
                self.sent = []

        retention_service._CONFIG.clear()
        get_handler = Handler()
        retention_service.handle_http(
            get_handler, "GET", "/data/retention/settings")
        status, payload = get_handler.sent[-1]
        self.assertEqual(status, 503)
        self.assertEqual(payload["code"], "not_configured")
        post_handler = Handler()
        retention_service.handle_http(
            post_handler, "POST", "/data/retention/settings")
        status, payload = post_handler.sent[-1]
        self.assertEqual(status, 503)
        self.assertEqual(payload["code"], "not_configured")
        with self.assertRaises(
                retention_service.RetentionServiceError) as ctx:
            retention_service.effective_policy()
        self.assertEqual(ctx.exception.status, 503)
        self.assertEqual(ctx.exception.code, "not_configured")


if __name__ == "__main__":
    unittest.main()
