#!/usr/bin/env python3
"""Unit tests for storage snapshots and conservative data governance."""
import datetime
import json
import os
import shutil
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import data_governance
import retention

NOW_TEXT = "2026-12-18T12:00:00Z"
NOW_DT = datetime.datetime(2026, 12, 18, 12, 0, tzinfo=datetime.timezone.utc)
NOW_EPOCH = NOW_DT.timestamp()
DAY = 86400


class GovernanceTestBase(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ao-governance-test-"))
        self.state = self.tmp / "state"
        self.state.mkdir(mode=0o700)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def write_file(self, relative, content, mtime=None):
        path = self.state / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        payload = content if isinstance(content, bytes) else content.encode()
        path.write_bytes(payload)
        path.chmod(0o600)
        if mtime is not None:
            os.utime(str(path), (mtime, mtime))
        return path

    def make_dir(self, relative, mtime=None):
        path = self.state / relative
        path.mkdir(parents=True, exist_ok=True)
        if mtime is not None:
            os.utime(str(path), (mtime, mtime))
        return path

    def policy(self, **overrides):
        value = dict(data_governance.GOVERNANCE_DEFAULTS)
        value.update(overrides)
        return value

    def create_sqlite_with_free_pages(self, relative="app.db",
                                      rows=240, payload_size=1000):
        path = self.state / relative
        connection = sqlite3.connect(str(path))
        connection.execute(
            "CREATE TABLE blob_rows (id INTEGER PRIMARY KEY, body TEXT)")
        payload = "x" * payload_size
        connection.executemany(
            "INSERT INTO blob_rows (body) VALUES (?)",
            [(payload,) for _ in range(rows)],
        )
        connection.commit()
        connection.execute("DELETE FROM blob_rows WHERE id != 1")
        connection.commit()
        free = connection.execute("PRAGMA freelist_count").fetchone()[0]
        connection.close()
        return path, int(free)


class StorageSnapshotTest(GovernanceTestBase):
    def test_snapshot_reports_all_categories(self):
        self.write_file("code/worktrees/wt-a/a.txt", b"a" * 10)
        self.write_file("code/worktrees/wt-b/b.txt", b"b" * 20)
        self.write_file("code/logs/bridge.log", b"l" * 40)
        self.write_file("archive/orchestration-20260101T000000Z.json",
                        b"o" * 25)
        self.write_file("archive/logs-20260101T000000Z.tar.gz", b"g" * 35)
        self.write_file("backups/updater-1/meta.json", b"m" * 12)
        self.write_file("backups/updater-1/payload.bin", b"p" * 18)
        self.write_file("backups/regular.gz", b"r" * 22)
        self.write_file("agent-sessions/sess-1/events.jsonl", b"e" * 15)
        self.write_file("uploads/upload.txt", b"u" * 11)
        self.write_file("deliveries/result.zip", b"d" * 13)
        self.write_file("orchestration.json", b"j" * 17)
        self.write_file("app.db", b"s" * 6)
        self.write_file("app.db-wal", b"w" * 4)
        self.write_file("app.db-shm", b"h" * 5)
        self.write_file(".bridge-state-old.json", b"b" * 7)
        self.write_file(".bridge-state-new.json", b"n" * 8)
        self.write_file("agent-permissions.json", b"a" * 9)
        self.write_file("agent-permissions-settings.json", b"s" * 4)
        self.write_file("agent-context-settings.json", b"c" * 6)
        self.write_file("stray.txt", b"x" * 3)

        snapshot = data_governance.storage_snapshot(self.state, now=NOW_TEXT)
        self.assertEqual(snapshot["generatedAt"], NOW_TEXT)
        keys = [item["key"] for item in snapshot["categories"]]
        self.assertEqual(keys, [
            "worktrees", "logs", "archives", "backups", "sessions",
            "uploads", "deliveries", "orchestration", "databases",
            "bridgeState", "permissions", "other",
        ])
        categories = {
            item["key"]: item for item in snapshot["categories"]
        }
        expected = {
            "worktrees": (30, 2, 2, False,
                          "工作树由既有清理流程管理：在工作树看板 → 清理旧工作树 预览并释放",
                          "工作树"),
            "logs": (40, 1, 1, True, "归档 / 轮转旧日志", "运行日志"),
            "archives": (60, 2, 2, True, "清理超出保留个数且超龄的归档", "归档包"),
            "backups": (52, 3, 2, True, "清理超龄且非最新的备份", "备份"),
            "sessions": (15, 1, 1, False,
                         "已结束会话保留用于恢复与审计，暂不自动删除", "会话记录"),
            "uploads": (11, 1, 1, False, "", "上传"),
            "deliveries": (13, 1, 1, False, "", "交付物"),
            "orchestration": (17, 1, 1, True, "按保留策略归档 / 裁剪", "编排状态"),
            "databases": (15, 3, 1, True, "清理后 VACUUM 回收空闲页", "数据库"),
            "bridgeState": (15, 2, 2, True, "清理过期临时状态快照", "桥临时状态"),
            "permissions": (19, 3, 3, False, "哈希审计链只增不删", "权限审计"),
            "other": (3, 1, 1, False, "", "其它"),
        }
        for key, (total_bytes, files, count, actionable, hint, label) in (
                expected.items()):
            entry = categories[key]
            self.assertEqual(entry["bytes"], total_bytes, key)
            self.assertEqual(entry["files"], files, key)
            self.assertEqual(entry["count"], count, key)
            self.assertIs(entry["actionable"], actionable, key)
            self.assertEqual(entry["hint"], hint, key)
            self.assertEqual(entry["label"], label, key)
        category_sum = sum(item["bytes"] for item in snapshot["categories"])
        self.assertEqual(snapshot["totalBytes"], category_sum)
        self.assertGreaterEqual(snapshot["totalBytes"], category_sum)
        self.assertEqual(
            snapshot["totalFiles"],
            sum(item["files"] for item in snapshot["categories"]))

    def test_snapshot_missing_paths_return_zero_categories(self):
        snapshot = data_governance.storage_snapshot(self.state, now=NOW_DT)
        self.assertEqual(snapshot["generatedAt"], NOW_TEXT)
        self.assertEqual(snapshot["totalBytes"], 0)
        self.assertEqual(snapshot["totalFiles"], 0)
        self.assertEqual(len(snapshot["categories"]), 12)
        for entry in snapshot["categories"]:
            self.assertEqual(entry["bytes"], 0, entry["key"])
            self.assertEqual(entry["files"], 0, entry["key"])
            self.assertEqual(entry["count"], 0, entry["key"])

    def test_snapshot_does_not_follow_symlinks(self):
        outside = self.tmp / "outside"
        outside.mkdir()
        big = outside / "big.bin"
        big.write_bytes(b"z" * 1000)
        outside_dir = self.tmp / "outside-dir"
        outside_dir.mkdir()
        (outside_dir / "nested.bin").write_bytes(b"y" * 2000)

        uploads = self.state / "uploads"
        uploads.mkdir()
        (uploads / "real.txt").write_bytes(b"r" * 5)
        (uploads / "link.bin").symlink_to(big)
        archive = self.state / "archive"
        archive.mkdir()
        (archive / "link-archive.tar.gz").symlink_to(big)
        worktrees = self.state / "code" / "worktrees"
        worktrees.mkdir(parents=True)
        (worktrees / "wt-real").mkdir()
        (worktrees / "wt-real" / "a.txt").write_bytes(b"a" * 3)
        (worktrees / "wt-link").symlink_to(
            outside_dir, target_is_directory=True)

        snapshot = data_governance.storage_snapshot(self.state, now=NOW_TEXT)
        categories = {
            item["key"]: item for item in snapshot["categories"]
        }
        self.assertEqual(categories["uploads"]["bytes"], 5)
        self.assertEqual(categories["uploads"]["files"], 1)
        self.assertEqual(categories["uploads"]["count"], 1)
        self.assertEqual(categories["archives"]["bytes"], 0)
        self.assertEqual(categories["archives"]["files"], 0)
        self.assertEqual(categories["archives"]["count"], 0)
        self.assertEqual(categories["worktrees"]["bytes"], 3)
        self.assertEqual(categories["worktrees"]["files"], 1)
        self.assertEqual(categories["worktrees"]["count"], 1)
        self.assertEqual(snapshot["totalBytes"], 8)


class ArchivesGovernanceTest(GovernanceTestBase):
    def test_archives_conservative_candidates_dry_run_and_delete(self):
        files = {}
        mtimes = {
            "logs-1.tar.gz": NOW_EPOCH - 20 * DAY,
            "logs-2.tar.gz": NOW_EPOCH - 19 * DAY,
            "logs-3.tar.gz": NOW_EPOCH - 18 * DAY,
            "logs-4.tar.gz": NOW_EPOCH - 17 * DAY,
            "logs-5.tar.gz": NOW_EPOCH - 16 * DAY,
            "tmp-fresh-a.tar.gz": NOW_EPOCH - 3600,
            "tmp-fresh-b.tar.gz": NOW_EPOCH - 7200,
            "tmp-fresh-c.tar.gz": NOW_EPOCH - 10800,
        }
        sizes = {
            "logs-1.tar.gz": 10, "logs-2.tar.gz": 20,
            "logs-3.tar.gz": 30, "logs-4.tar.gz": 40,
            "logs-5.tar.gz": 50, "tmp-fresh-a.tar.gz": 5,
            "tmp-fresh-b.tar.gz": 6, "tmp-fresh-c.tar.gz": 7,
        }
        for name, mtime in mtimes.items():
            files[name] = self.write_file(
                "archive/" + name, b"x" * sizes[name], mtime=mtime)

        policy = self.policy(
            archiveKeepCount=2, archiveMaxAgeDays=10)

        dry = data_governance.apply_governance(
            self.state, policy, now=NOW_TEXT, dry_run=True,
            categories=["archives"])
        self.assertTrue(dry["ok"])
        self.assertTrue(dry["dryRun"])
        self.assertEqual(dry["categories"], ["archives"])
        archives = dry["archives"]
        self.assertEqual(
            archives["candidates"],
            ["logs-1.tar.gz", "logs-2.tar.gz", "logs-3.tar.gz"])
        self.assertEqual(archives["wouldDelete"], 3)
        self.assertEqual(archives["deleted"], [])
        self.assertEqual(archives["bytes"], 60)
        self.assertEqual(dry["freedBytes"], 0)
        self.assertEqual(dry["wouldFreeBytes"], 60)
        self.assertEqual(dry["errors"], [])
        for path in files.values():
            self.assertTrue(path.exists())

        only_backups = data_governance.apply_governance(
            self.state, policy, now=NOW_TEXT, dry_run=False,
            categories=["backups"])
        self.assertTrue(only_backups["ok"])
        self.assertEqual(only_backups["categories"], ["backups"])
        self.assertEqual(only_backups["archives"]["candidates"], [])
        self.assertEqual(only_backups["archives"]["deleted"], [])
        self.assertEqual(only_backups["freedBytes"], 0)
        for path in files.values():
            self.assertTrue(path.exists())

        applied = data_governance.apply_governance(
            self.state, policy, now=NOW_TEXT, dry_run=False,
            categories=["archives"])
        self.assertTrue(applied["ok"])
        archives = applied["archives"]
        self.assertEqual(
            archives["deleted"],
            ["logs-1.tar.gz", "logs-2.tar.gz", "logs-3.tar.gz"])
        self.assertEqual(archives["wouldDelete"], 0)
        self.assertEqual(archives["bytes"], 60)
        self.assertEqual(applied["freedBytes"], 60)
        self.assertEqual(applied["wouldFreeBytes"], 60)
        self.assertEqual(applied["errors"], [])
        for name in ("logs-1.tar.gz", "logs-2.tar.gz", "logs-3.tar.gz"):
            self.assertFalse(files[name].exists())
        for name in (
                "logs-4.tar.gz", "logs-5.tar.gz",
                "tmp-fresh-a.tar.gz", "tmp-fresh-b.tar.gz",
                "tmp-fresh-c.tar.gz"):
            self.assertTrue(files[name].exists(), name)

    def test_archives_new_file_beyond_keep_window_is_kept(self):
        kept_old = [
            self.write_file(
                "archive/keep-old-a.tar.gz", b"a" * 5,
                mtime=NOW_EPOCH - 30 * DAY),
            self.write_file(
                "archive/keep-old-b.tar.gz", b"b" * 6,
                mtime=NOW_EPOCH - 40 * DAY),
        ]
        fresh = [
            self.write_file(
                "archive/tmp-fresh-a.tar.gz", b"c" * 7,
                mtime=NOW_EPOCH - 3600),
            self.write_file(
                "archive/tmp-fresh-b.tar.gz", b"d" * 8,
                mtime=NOW_EPOCH - 7200),
            self.write_file(
                "archive/tmp-fresh-c.tar.gz", b"e" * 9,
                mtime=NOW_EPOCH - 10800),
        ]
        report = data_governance.apply_governance(
            self.state,
            self.policy(archiveKeepCount=2, archiveMaxAgeDays=10),
            now=NOW_TEXT,
            dry_run=False,
            categories=["archives"],
        )
        self.assertTrue(report["ok"])
        self.assertEqual(report["archives"]["candidates"], [])
        self.assertEqual(report["freedBytes"], 0)
        for path in kept_old + fresh:
            self.assertTrue(path.exists(), path.name)


class BackupsGovernanceTest(GovernanceTestBase):
    def test_backups_conservative_rules_dry_run_and_delete(self):
        updater_latest = self.make_dir(
            "backups/updater-latest", mtime=NOW_EPOCH - 50 * DAY)
        self.write_file("backups/updater-latest/meta.json", b"m" * 10)
        self.write_file("backups/updater-latest/blob.bin", b"b" * 20)
        updater_old_a = self.make_dir(
            "backups/updater-old-a", mtime=NOW_EPOCH - 60 * DAY)
        self.write_file("backups/updater-old-a/meta.json", b"m" * 10)
        updater_old_b = self.make_dir(
            "backups/updater-old-b", mtime=NOW_EPOCH - 70 * DAY)
        self.write_file("backups/updater-old-b/meta.json", b"m" * 6)
        self.write_file("backups/updater-old-b/data.bin", b"d" * 9)
        fresh = {}
        for name, size, age in (
                ("other-fresh-a.gz", 11, 1),
                ("other-fresh-b.gz", 12, 2),
                ("other-fresh-c.gz", 13, 3)):
            fresh[name] = self.write_file(
                "backups/" + name, b"f" * size,
                mtime=NOW_EPOCH - age * DAY)
        old_one = self.write_file(
            "backups/other-old-1.gz", b"o" * 14,
            mtime=NOW_EPOCH - 20 * DAY)
        old_dir = self.make_dir(
            "backups/other-old-dir", mtime=NOW_EPOCH - 25 * DAY)
        self.write_file("backups/other-old-dir/payload.bin", b"p" * 15)
        # Ensure directory mtimes stay as configured after child writes.
        os.utime(str(updater_latest), (NOW_EPOCH - 50 * DAY,
                                       NOW_EPOCH - 50 * DAY))
        os.utime(str(updater_old_a), (NOW_EPOCH - 60 * DAY,
                                      NOW_EPOCH - 60 * DAY))
        os.utime(str(updater_old_b), (NOW_EPOCH - 70 * DAY,
                                      NOW_EPOCH - 70 * DAY))
        os.utime(str(old_dir), (NOW_EPOCH - 25 * DAY,
                                 NOW_EPOCH - 25 * DAY))

        policy = self.policy(
            backupKeepUpdater=1, backupKeepOthers=2,
            backupMaxAgeDays=14)

        dry = data_governance.apply_governance(
            self.state, policy, now=NOW_TEXT, dry_run=True,
            categories=["backups"])
        self.assertTrue(dry["ok"])
        backups = dry["backups"]
        self.assertEqual(backups["candidates"], [
            "other-old-1.gz", "other-old-dir",
            "updater-old-a", "updater-old-b",
        ])
        self.assertEqual(backups["wouldDelete"], 4)
        self.assertEqual(backups["deleted"], [])
        self.assertEqual(backups["bytes"], 14 + 15 + 10 + 15)
        self.assertEqual(dry["freedBytes"], 0)
        self.assertEqual(dry["wouldFreeBytes"], 54)
        self.assertTrue(updater_latest.is_dir())
        self.assertTrue(updater_old_a.is_dir())
        self.assertTrue(updater_old_b.is_dir())
        self.assertTrue(old_one.exists())
        self.assertTrue(old_dir.is_dir())

        applied = data_governance.apply_governance(
            self.state, policy, now=NOW_TEXT, dry_run=False,
            categories=["backups"])
        self.assertTrue(applied["ok"])
        backups = applied["backups"]
        self.assertEqual(
            backups["deleted"],
            ["other-old-1.gz", "other-old-dir",
             "updater-old-a", "updater-old-b"])
        self.assertEqual(backups["wouldDelete"], 0)
        self.assertEqual(applied["freedBytes"], 54)
        self.assertEqual(applied["wouldFreeBytes"], 54)
        self.assertFalse(updater_old_a.exists())
        self.assertFalse(updater_old_b.exists())
        self.assertFalse(old_one.exists())
        self.assertFalse(old_dir.exists())
        self.assertTrue(updater_latest.is_dir())
        self.assertTrue((updater_latest / "meta.json").is_file())
        for path in fresh.values():
            self.assertTrue(path.exists())

    def test_backups_fresh_updater_beyond_keep_window_is_kept(self):
        self.write_file("backups/updater-new/meta.json", b"n" * 5)
        self.write_file("backups/updater-fresh/meta.json", b"f" * 5)
        self.write_file("backups/updater-old/meta.json", b"o" * 5)
        now = NOW_EPOCH
        os.utime(str(self.state / "backups/updater-new"),
                 (now - 1 * DAY, now - 1 * DAY))
        os.utime(str(self.state / "backups/updater-fresh"),
                 (now - 2 * DAY, now - 2 * DAY))
        os.utime(str(self.state / "backups/updater-old"),
                 (now - 30 * DAY, now - 30 * DAY))
        report = data_governance.apply_governance(
            self.state,
            self.policy(backupKeepUpdater=1, backupMaxAgeDays=14),
            now=NOW_TEXT,
            dry_run=False,
            categories=["backups"],
        )
        self.assertTrue(report["ok"])
        self.assertEqual(report["backups"]["deleted"], ["updater-old"])
        self.assertTrue((self.state / "backups/updater-new").is_dir())
        self.assertTrue((self.state / "backups/updater-fresh").is_dir())
        self.assertFalse((self.state / "backups/updater-old").exists())


class BridgeStatesGovernanceTest(GovernanceTestBase):
    def test_bridge_states_old_files_only(self):
        old_one = self.write_file(
            ".bridge-state-old.json", b"o" * 10,
            mtime=NOW_EPOCH - 8 * DAY)
        old_two = self.write_file(
            ".bridge-state-old2.json", b"t" * 12,
            mtime=NOW_EPOCH - 30 * DAY)
        fresh = self.write_file(
            ".bridge-state-new.json", b"n" * 20,
            mtime=NOW_EPOCH - 2 * DAY)
        edge = self.write_file(
            ".bridge-state-edge.json", b"e" * 9,
            mtime=NOW_EPOCH - 7 * DAY)
        main_state = self.write_file(
            "bridge-state.json", b"m" * 30,
            mtime=NOW_EPOCH - 60 * DAY)
        policy = self.policy(bridgeStateMaxAgeDays=7)
        dry = data_governance.apply_governance(
            self.state, policy, now=NOW_TEXT, dry_run=True,
            categories=["bridgeState"])
        self.assertTrue(dry["ok"])
        self.assertEqual(
            dry["bridgeStates"]["candidates"],
            [".bridge-state-old.json", ".bridge-state-old2.json"])
        self.assertEqual(dry["bridgeStates"]["wouldDelete"], 2)
        self.assertEqual(dry["bridgeStates"]["bytes"], 22)
        self.assertEqual(dry["freedBytes"], 0)
        self.assertEqual(dry["wouldFreeBytes"], 22)
        self.assertTrue(old_one.exists())
        self.assertTrue(old_two.exists())

        applied = data_governance.apply_governance(
            self.state, policy, now=NOW_TEXT, dry_run=False,
            categories=["bridgeState"])
        self.assertTrue(applied["ok"])
        self.assertEqual(
            applied["bridgeStates"]["deleted"],
            [".bridge-state-old.json", ".bridge-state-old2.json"])
        self.assertEqual(applied["freedBytes"], 22)
        self.assertEqual(applied["wouldFreeBytes"], 22)
        self.assertFalse(old_one.exists())
        self.assertFalse(old_two.exists())
        self.assertTrue(fresh.exists())
        self.assertTrue(edge.exists())
        self.assertTrue(main_state.exists())


class DatabasesGovernanceTest(GovernanceTestBase):
    def test_vacuum_dry_run_and_real_run_requires_free_pages(self):
        path, free_pages = self.create_sqlite_with_free_pages()
        self.assertGreater(free_pages, 0)
        before = path.stat().st_size
        policy = self.policy()

        dry = data_governance.apply_governance(
            self.state, policy, now=NOW_TEXT, dry_run=True,
            categories=["databases"])
        self.assertTrue(dry["ok"])
        self.assertEqual(dry["databases"]["candidates"], ["app.db"])
        self.assertEqual(dry["databases"]["vacuumed"], 0)
        self.assertEqual(dry["databases"]["bytesBefore"], before)
        self.assertEqual(dry["databases"]["bytesAfter"], before)
        self.assertEqual(dry["freedBytes"], 0)
        self.assertEqual(dry["wouldFreeBytes"], 0)
        self.assertEqual(path.stat().st_size, before)

        applied = data_governance.apply_governance(
            self.state, policy, now=NOW_TEXT, dry_run=False,
            categories=["databases"])
        self.assertTrue(applied["ok"], applied["errors"])
        self.assertGreaterEqual(applied["databases"]["vacuumed"], 1)
        self.assertEqual(applied["databases"]["bytesBefore"], before)
        after = applied["databases"]["bytesAfter"]
        self.assertLessEqual(after, before)
        self.assertLess(after, before)
        self.assertEqual(path.stat().st_size, after)
        self.assertEqual(applied["freedBytes"], before - after)
        self.assertEqual(applied["wouldFreeBytes"], 0)

    def test_vacuum_disabled_policy_skips(self):
        path, _free = self.create_sqlite_with_free_pages()
        before = path.stat().st_size
        applied = data_governance.apply_governance(
            self.state,
            self.policy(vacuumDatabases=False),
            now=NOW_TEXT,
            dry_run=False,
            categories=["databases"],
        )
        self.assertTrue(applied["ok"])
        self.assertEqual(applied["databases"]["vacuumed"], 0)
        self.assertEqual(applied["databases"]["skipped"], 1)
        self.assertEqual(applied["databases"]["bytesBefore"], before)
        self.assertEqual(applied["databases"]["bytesAfter"], before)
        self.assertEqual(applied["freedBytes"], 0)
        self.assertEqual(path.stat().st_size, before)

    def test_corrupt_database_is_reported_without_raising(self):
        bad = self.write_file("broken.db", b"not a sqlite database")
        raw = bad.read_bytes()
        valid, _free = self.create_sqlite_with_free_pages("valid.db", rows=80)
        report = data_governance.apply_governance(
            self.state, self.policy(), now=NOW_TEXT, dry_run=False,
            categories=["databases"])
        self.assertFalse(report["ok"])
        self.assertGreaterEqual(report["databases"]["vacuumed"], 1)
        self.assertTrue(report["databases"]["errors"])
        self.assertTrue(any(
            "broken.db" in message
            for message in report["databases"]["errors"]))
        self.assertEqual(report["errors"], report["databases"]["errors"])
        self.assertEqual(bad.read_bytes(), raw)
        self.assertLessEqual(
            report["databases"]["bytesAfter"],
            report["databases"]["bytesBefore"])
        self.assertTrue(valid.is_file())


class GovernanceSemanticsTest(GovernanceTestBase):
    def test_combined_freed_would_free_and_ok_semantics(self):
        self.write_file("archive/release-new.tar.gz", b"n" * 20,
                        mtime=NOW_EPOCH - 20 * DAY)
        self.write_file("archive/release-old.tar.gz", b"o" * 30,
                        mtime=NOW_EPOCH - 40 * DAY)
        self.write_file(".bridge-state-old.json", b"b" * 15,
                        mtime=NOW_EPOCH - 30 * DAY)
        db_path, _free = self.create_sqlite_with_free_pages()
        before_db = db_path.stat().st_size
        policy = self.policy(
            archiveKeepCount=1, archiveMaxAgeDays=10,
            bridgeStateMaxAgeDays=7)

        dry = data_governance.apply_governance(
            self.state, policy, now=NOW_TEXT, dry_run=True)
        self.assertTrue(dry["ok"])
        self.assertEqual(
            dry["categories"],
            ["archives", "backups", "bridgeState", "databases"])
        self.assertEqual(dry["freedBytes"], 0)
        self.assertEqual(
            dry["wouldFreeBytes"],
            dry["archives"]["bytes"] + dry["backups"]["bytes"] +
            dry["bridgeStates"]["bytes"])
        self.assertEqual(dry["wouldFreeBytes"], 30 + 15)
        self.assertEqual(dry["databases"]["vacuumed"], 0)
        self.assertEqual(dry["databases"]["bytesBefore"], before_db)
        self.assertEqual(dry["databases"]["bytesAfter"], before_db)

        applied = data_governance.apply_governance(
            self.state, policy, now=NOW_TEXT, dry_run=False)
        self.assertTrue(applied["ok"], applied["errors"])
        db_reclaimed = max(
            0, applied["databases"]["bytesBefore"] -
            applied["databases"]["bytesAfter"])
        self.assertEqual(
            applied["freedBytes"], 30 + 15 + db_reclaimed)
        self.assertEqual(applied["wouldFreeBytes"], 30 + 15)
        self.assertEqual(applied["archives"]["deleted"],
                         ["release-old.tar.gz"])
        self.assertEqual(applied["bridgeStates"]["deleted"],
                         [".bridge-state-old.json"])
        self.assertGreaterEqual(applied["databases"]["vacuumed"], 1)

    def test_policy_normalization_and_category_filter(self):
        resolved = data_governance._resolve_policy({
            "archiveKeepCount": 0,
            "archiveMaxAgeDays": 99999,
            "backupKeepUpdater": True,
            "vacuumDatabases": "false",
        })
        self.assertEqual(resolved["archiveKeepCount"], 1)
        self.assertEqual(resolved["archiveMaxAgeDays"], 3650)
        self.assertEqual(
            resolved["backupKeepUpdater"],
            data_governance.GOVERNANCE_DEFAULTS["backupKeepUpdater"])
        self.assertIs(resolved["vacuumDatabases"], False)
        self.assertEqual(
            data_governance._normalize_categories([]),
            ["archives", "backups", "bridgeState", "databases"])
        self.assertEqual(
            data_governance._normalize_categories(
                ["databases", "unknown", "archives"]),
            ["archives", "databases"])
        self.assertEqual(
            data_governance._normalize_categories(["unknown"]), [])


class RetentionGovernanceIntegrationTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ao-retention-gov-"))
        self.state = self.tmp / "state"
        self.logs = self.tmp / "logs"
        self.state.mkdir(mode=0o700)
        self.logs.mkdir(mode=0o700)
        self.now = NOW_TEXT

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def write_state(self, data):
        path = self.state / "orchestration.json"
        path.write_text(json.dumps(data), encoding="utf-8")
        path.chmod(0o600)
        return path

    def simple_state(self):
        def run(run_id, status, created):
            return {
                "id": run_id, "objective": "Run " + run_id,
                "workspaceId": "ws-1", "status": status,
                "createdAt": created, "updatedAt": created,
                "coordinatorStatus": "idle",
                "coordinatorSessionActive": False,
                "coordinatorEvents": [], "messageQueue": [],
                "messageQueueSeq": 0, "removed": False, "archived": False,
            }

        return {
            "version": 1,
            "runs": [
                run("run-old", "done", "2026-01-01T00:00:00Z"),
                run("run-new", "running", "2026-12-01T00:00:00Z"),
            ],
            "tasks": [], "dispatches": [], "messages": [], "gates": [],
            "handoffs": [], "coordinatorBindings": {}, "next": 1,
        }

    def write_file(self, relative, content, mtime=None, root=None):
        base = root or self.state
        path = base / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
        path.chmod(0o600)
        if mtime is not None:
            os.utime(str(path), (mtime, mtime))
        return path

    def test_apply_retention_integrates_governance_report(self):
        self.write_state(self.simple_state())
        log = self.write_file("bridge.log", b"L" * 200, root=self.logs)
        new_archive = self.write_file(
            "archive/release-new.tar.gz", b"n" * 20,
            mtime=NOW_EPOCH - 20 * DAY)
        old_archive = self.write_file(
            "archive/release-old.tar.gz", b"o" * 30,
            mtime=NOW_EPOCH - 40 * DAY)
        report = retention.apply_retention(
            self.state,
            self.logs,
            policy={
                "keepRuns": 1,
                "logMaxBytes": 50,
                "logBackups": 2,
                "archiveKeepCount": 1,
                "archiveMaxAgeDays": 10,
            },
            now=self.now,
        )
        self.assertTrue(report["ok"], report["errors"])
        governance = report["governance"]
        self.assertIsInstance(governance, dict)
        self.assertTrue(governance["ok"])
        self.assertEqual(
            report["governanceFreedBytes"], governance["freedBytes"])
        self.assertEqual(
            report["governanceWouldFreeBytes"], governance["wouldFreeBytes"])
        self.assertGreater(report["governanceFreedBytes"], 0)
        self.assertGreaterEqual(report["governanceWouldFreeBytes"], 30)
        self.assertEqual(report["archivedRuns"], 1)
        self.assertEqual(report["logsRotated"], 1)
        self.assertTrue((self.logs / "bridge.log.1").is_file())
        self.assertTrue(log.exists() is False or log.stat().st_size == 0)
        self.assertFalse(old_archive.exists())
        self.assertTrue(new_archive.exists())
        self.assertGreater(
            report["policy"]["archiveKeepCount"], 0)

    def test_apply_retention_categories_filter_governance_only(self):
        self.write_state(self.simple_state())
        self.write_file("bridge.log", b"L" * 200, root=self.logs)
        archive_a = self.write_file(
            "archive/release-new.tar.gz", b"n" * 20,
            mtime=NOW_EPOCH - 20 * DAY)
        archive_b = self.write_file(
            "archive/release-old.tar.gz", b"o" * 30,
            mtime=NOW_EPOCH - 40 * DAY)
        bridge_old = self.write_file(
            ".bridge-state-old.json", b"b" * 15,
            mtime=NOW_EPOCH - 30 * DAY)
        report = retention.apply_retention(
            self.state,
            self.logs,
            policy={
                "keepRuns": 1,
                "logMaxBytes": 50,
                "logBackups": 2,
                "archiveKeepCount": 1,
                "archiveMaxAgeDays": 10,
                "bridgeStateMaxAgeDays": 7,
            },
            now=self.now,
            categories=["bridgeState"],
        )
        self.assertTrue(report["ok"], report["errors"])
        self.assertEqual(report["archivedRuns"], 1)
        self.assertEqual(report["logsRotated"], 1)
        self.assertFalse(bridge_old.exists())
        self.assertTrue(archive_a.exists())
        self.assertTrue(archive_b.exists())
        self.assertEqual(
            report["governance"]["categories"], ["bridgeState"])
        self.assertEqual(report["governance"]["archives"]["candidates"], [])
        self.assertEqual(report["governanceFreedBytes"], 15)
        self.assertEqual(report["governanceWouldFreeBytes"], 15)

    def test_governance_errors_make_report_not_ok_but_state_and_logs_run(self):
        self.write_state(self.simple_state())
        self.write_file("bridge.log", b"L" * 200, root=self.logs)
        broken = self.write_file("broken.db", b"not sqlite")
        report = retention.apply_retention(
            self.state,
            self.logs,
            policy={
                "keepRuns": 1,
                "logMaxBytes": 50,
                "logBackups": 2,
            },
            now=self.now,
            categories=["databases"],
        )
        self.assertFalse(report["ok"])
        self.assertFalse(report["governance"]["ok"])
        self.assertTrue(report["governance"]["errors"])
        self.assertIn("broken.db", " ".join(report["errors"]))
        self.assertTrue(any(
            detail.get("stage") == "governance"
            for detail in report["errorDetails"]))
        self.assertEqual(report["archivedRuns"], 1)
        self.assertEqual(report["logsRotated"], 1)
        self.assertTrue((self.logs / "bridge.log.1").is_file())
        self.assertTrue(broken.exists())

    def test_governance_exception_is_isolated(self):
        self.write_state(self.simple_state())
        self.write_file("bridge.log", b"L" * 200, root=self.logs)
        with mock.patch.object(
                data_governance, "apply_governance",
                side_effect=RuntimeError("governance boom")):
            report = retention.apply_retention(
                self.state,
                self.logs,
                policy={
                    "keepRuns": 1,
                    "logMaxBytes": 50,
                    "logBackups": 2,
                },
                now=self.now,
            )
        self.assertFalse(report["ok"])
        self.assertIn("governance boom", " ".join(report["errors"]))
        self.assertTrue(any(
            detail.get("stage") == "governance" and
            detail.get("code") == "governance_error"
            for detail in report["errorDetails"]))
        self.assertEqual(report["governanceFreedBytes"], 0)
        self.assertEqual(report["governanceWouldFreeBytes"], 0)
        self.assertEqual(report["archivedRuns"], 1)
        self.assertEqual(report["logsRotated"], 1)
        self.assertEqual(
            report["governance"]["archives"]["deleted"], [])

    def test_policy_new_keys_defaults_ranges_and_validation(self):
        defaults = retention.DEFAULT_POLICY
        self.assertEqual(defaults["archiveKeepCount"], 20)
        self.assertEqual(defaults["archiveMaxAgeDays"], 60)
        self.assertEqual(defaults["backupKeepUpdater"], 1)
        self.assertEqual(defaults["backupKeepOthers"], 3)
        self.assertEqual(defaults["backupMaxAgeDays"], 14)
        self.assertEqual(defaults["bridgeStateMaxAgeDays"], 7)
        self.assertIs(defaults["vacuumDatabases"], True)
        self.assertEqual(
            data_governance.GOVERNANCE_DEFAULTS,
            {
                "archiveKeepCount": 20,
                "archiveMaxAgeDays": 60,
                "backupKeepUpdater": 1,
                "backupKeepOthers": 3,
                "backupMaxAgeDays": 14,
                "bridgeStateMaxAgeDays": 7,
                "vacuumDatabases": True,
            })
        normalized = retention._normalize_policy({
            "archiveKeepCount": 3,
            "archiveMaxAgeDays": 10,
            "backupKeepUpdater": 2,
            "backupKeepOthers": 0,
            "backupMaxAgeDays": 9,
            "bridgeStateMaxAgeDays": 5,
            "vacuumDatabases": 0,
        })
        self.assertEqual(normalized["archiveKeepCount"], 3)
        self.assertEqual(normalized["archiveMaxAgeDays"], 10)
        self.assertEqual(normalized["backupKeepUpdater"], 2)
        self.assertEqual(normalized["backupKeepOthers"], 0)
        self.assertEqual(normalized["backupMaxAgeDays"], 9)
        self.assertEqual(normalized["bridgeStateMaxAgeDays"], 5)
        self.assertIs(normalized["vacuumDatabases"], False)
        self.assertIs(
            retention._policy_json(normalized)["vacuumDatabases"], False)

        clamped = retention._normalize_policy({
            "archiveKeepCount": 9999,
            "archiveMaxAgeDays": 999999,
            "backupKeepUpdater": 99,
            "backupKeepOthers": 99,
            "backupMaxAgeDays": 999999,
            "bridgeStateMaxAgeDays": 9999,
            "vacuumDatabases": "false",
        })
        self.assertEqual(clamped["archiveKeepCount"], 500)
        self.assertEqual(clamped["archiveMaxAgeDays"], 3650)
        self.assertEqual(clamped["backupKeepUpdater"], 10)
        self.assertEqual(clamped["backupKeepOthers"], 50)
        self.assertEqual(clamped["backupMaxAgeDays"], 3650)
        self.assertEqual(clamped["bridgeStateMaxAgeDays"], 365)
        self.assertIs(clamped["vacuumDatabases"], False)
        self.assertIs(
            retention._normalize_policy(
                {"vacuumDatabases": "yes"})["vacuumDatabases"], True)
        aliased = retention._normalize_policy({
            "archive_keep_count": 4,
            "archive_max_age_days": 12,
            "backup_keep_updater": 3,
            "backup_keep_others": 4,
            "backup_max_age_days": 11,
            "bridge_state_max_age_days": 6,
            "vacuum_databases": False,
        })
        self.assertEqual(aliased["archiveKeepCount"], 4)
        self.assertEqual(aliased["archiveMaxAgeDays"], 12)
        self.assertEqual(aliased["backupKeepUpdater"], 3)
        self.assertEqual(aliased["backupKeepOthers"], 4)
        self.assertEqual(aliased["backupMaxAgeDays"], 11)
        self.assertEqual(aliased["bridgeStateMaxAgeDays"], 6)
        self.assertIs(aliased["vacuumDatabases"], False)

        for bad in (
                {"archiveKeepCount": 0},
                {"archiveKeepCount": -1},
                {"archiveKeepCount": True},
                {"archiveKeepCount": "5"},
                {"archiveMaxAgeDays": 0},
                {"backupKeepUpdater": 0},
                {"backupKeepOthers": -1},
                {"backupKeepOthers": True},
                {"backupMaxAgeDays": 0},
                {"bridgeStateMaxAgeDays": 0},
                {"bridgeStateMaxAgeDays": "7"}):
            with self.assertRaises(retention.RetentionError):
                retention._normalize_policy(bad)


if __name__ == "__main__":
    unittest.main()
