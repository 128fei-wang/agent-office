#!/usr/bin/env python3
"""Local plugin manifest, zip safety and registry lifecycle tests."""
from __future__ import annotations

import json
import os
import stat
import sys
import tempfile
import unittest
import warnings
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import plugins  # noqa: E402


def default_manifest(**overrides):
    manifest = {
        "id": "demo-plugin",
        "name": "Demo Plugin",
        "version": "1.0.0",
        "description": "本地测试插件",
        "entry": "main.py",
        "skills": ["skills/demo.md"],
        "permissions": ["filesystem:read", "network:loopback"],
    }
    manifest.update(overrides)
    return manifest


class PluginManagerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-plugins-")
        self.root = Path(self.tmp.name)
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)

    def tearDown(self):
        self.tmp.cleanup()

    def make_manager(self):
        return plugins.PluginManager(self.state)

    def make_plugin_dir(self, folder="source", manifest=None, files=None):
        source = self.root / folder
        (source / "skills").mkdir(parents=True, mode=0o700)
        manifest_data = (
            manifest if manifest is not None else default_manifest())
        (source / plugins.MANIFEST_NAME).write_text(
            json.dumps(manifest_data, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        (source / "main.py").write_text(
            "print('not executed')\n", encoding="utf-8")
        (source / "skills" / "demo.md").write_text(
            "# Demo Skill\n", encoding="utf-8")
        for relative, content in (files or {}).items():
            target = source / relative
            target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            target.write_bytes(content)
        return source

    def make_zip(self, filename, entries, symlinks=None):
        archive_path = self.root / filename
        with zipfile.ZipFile(
                str(archive_path), "w",
                compression=zipfile.ZIP_DEFLATED) as zf:
            for name, content in entries.items():
                info = zipfile.ZipInfo(name)
                info.compress_type = zipfile.ZIP_DEFLATED
                info.external_attr = (stat.S_IFREG | 0o600) << 16
                zf.writestr(info, content)
            for name, target in (symlinks or {}).items():
                info = zipfile.ZipInfo(name)
                info.create_system = 3
                info.external_attr = (stat.S_IFLNK | 0o777) << 16
                zf.writestr(info, target)
        return archive_path

    def valid_zip_entries(self, manifest=None):
        manifest_data = (
            manifest if manifest is not None else default_manifest())
        return {
            plugins.MANIFEST_NAME: json.dumps(
                manifest_data, ensure_ascii=False),
            "main.py": "print('not executed')\n",
            "skills/demo.md": "# Demo Skill\n",
        }

    def test_validate_manifest_is_pure_and_rejects_unsafe_fields(self):
        normalized = plugins.validate_manifest({
            "id": "demo.plugin-1",
            "name": "Demo",
            "version": "1.2.3-beta.1+build.4",
            "entry": "bin/main.py",
            "skills": "skills/demo.md",
            "permissions": ["filesystem:read"],
        })
        self.assertEqual(normalized["id"], "demo.plugin-1")
        self.assertEqual(normalized["description"], "")
        self.assertEqual(normalized["skills"], ["skills/demo.md"])
        self.assertEqual(normalized["permissions"], ["filesystem:read"])

        bad_cases = [
            ({"id": "Bad/Id"}, "invalid_id"),
            ({"id": ".."}, "invalid_id"),
            ({"version": "1.0"}, "invalid_version"),
            ({"version": "1.0.0/../../x"}, "invalid_version"),
            ({"entry": "../escape.py"}, "path_traversal"),
            ({"entry": "/etc/passwd"}, "path_traversal"),
            ({"skills": ["ok.md", "../escape.md"]}, "path_traversal"),
            ({"permissions": ["bad permission"]}, "invalid_manifest"),
            ({"name": ""}, "invalid_manifest"),
            ({"description": 123}, "invalid_manifest"),
        ]
        for override, code in bad_cases:
            with self.subTest(override=override):
                manifest = default_manifest(**override)
                with self.assertRaises(plugins.PluginError) as ctx:
                    plugins.validate_manifest(manifest)
                self.assertEqual(ctx.exception.code, code)
        with self.assertRaises(plugins.PluginError):
            plugins.validate_manifest([])

    def test_directory_install_lifecycle_and_persistence(self):
        source = self.make_plugin_dir()
        manager = self.make_manager()
        result = manager.install_from_path(source)
        self.assertTrue(result["ok"])
        self.assertFalse(result["idempotent"])
        plugin = result["plugin"]
        self.assertEqual(plugin["id"], "demo-plugin")
        self.assertEqual(plugin["version"], "1.0.0")
        self.assertTrue(plugin["enabled"])
        self.assertEqual(plugin["status"], "installed")
        self.assertEqual(plugin["installPath"], "demo-plugin/1.0.0")
        self.assertNotIn(str(self.root), json.dumps(plugin))

        plugins_root = self.state / "plugins"
        version_dir = plugins_root / "demo-plugin" / "1.0.0"
        self.assertEqual(stat.S_IMODE(plugins_root.stat().st_mode), 0o700)
        self.assertEqual(
            stat.S_IMODE((plugins_root / "demo-plugin").stat().st_mode),
            0o700)
        self.assertEqual(
            stat.S_IMODE(version_dir.stat().st_mode), 0o700)
        self.assertEqual(
            stat.S_IMODE((version_dir / "skills").stat().st_mode),
            0o700)
        self.assertEqual(
            stat.S_IMODE((version_dir / "main.py").stat().st_mode),
            0o600)
        self.assertEqual(
            stat.S_IMODE((version_dir / "skills" / "demo.md").stat().st_mode),
            0o600)
        registry_path = plugins_root / "registry.json"
        self.assertEqual(stat.S_IMODE(registry_path.stat().st_mode), 0o600)
        self.assertTrue((source / "main.py").is_file())
        self.assertFalse(
            (version_dir / "main.py").read_text().startswith("#!"))

        again = manager.install_from_path(source)
        self.assertTrue(again["idempotent"])
        self.assertEqual(
            again["plugin"]["installedAt"],
            plugin["installedAt"],
        )

        (source / "main.py").write_text("changed\n", encoding="utf-8")
        with self.assertRaises(plugins.PluginError) as conflict:
            manager.install_from_path(source)
        self.assertEqual(conflict.exception.code, "version_conflict")
        self.assertEqual(conflict.exception.status, 409)

        other_version = self.make_plugin_dir(
            "source-v2",
            manifest=default_manifest(version="1.0.1"),
        )
        with self.assertRaises(plugins.PluginError) as version_conflict:
            manager.install_from_path(other_version)
        self.assertEqual(version_conflict.exception.code, "version_conflict")
        self.assertEqual(version_conflict.exception.status, 409)

        listed = manager.list_plugins()
        self.assertEqual(listed["count"], 1)
        self.assertEqual(listed["plugins"][0]["id"], "demo-plugin")
        fetched = manager.get_plugin("demo-plugin")["plugin"]
        self.assertEqual(fetched["entry"], "main.py")

        disabled = manager.enable("demo-plugin", False)
        self.assertFalse(disabled["plugin"]["enabled"])
        with self.assertRaises(plugins.PluginError) as bad_enable:
            manager.enable("demo-plugin", "yes")
        self.assertEqual(bad_enable.exception.code, "invalid_enabled")

        reloaded = self.make_manager()
        self.assertFalse(
            reloaded.get_plugin("demo-plugin")["plugin"]["enabled"])
        enabled = reloaded.enable("demo-plugin", True)
        self.assertTrue(enabled["plugin"]["enabled"])

        removed = reloaded.uninstall("demo-plugin")
        self.assertTrue(removed["ok"])
        self.assertTrue(removed["removed"])
        self.assertFalse(removed["alreadyRemoved"])
        self.assertTrue((source / "main.py").is_file())
        self.assertTrue((version_dir / "main.py").is_file())
        self.assertEqual(reloaded.list_plugins()["count"], 0)
        self.assertEqual(
            reloaded.list_plugins(include_removed=True)["count"], 1)
        with self.assertRaises(plugins.PluginError) as hidden:
            reloaded.get_plugin("demo-plugin")
        self.assertEqual(hidden.exception.code, "not_found")
        with self.assertRaises(plugins.PluginError) as enable_removed:
            reloaded.enable("demo-plugin", True)
        self.assertEqual(enable_removed.exception.code, "plugin_removed")
        self.assertTrue(reloaded.uninstall("demo-plugin")["alreadyRemoved"])

        raw_registry = json.loads(registry_path.read_text(encoding="utf-8"))
        raw_record = raw_registry["plugins"]["demo-plugin"]
        self.assertEqual(raw_record["status"], "removed")
        self.assertFalse(raw_record["enabled"])
        self.assertTrue(raw_record["removedAt"])

        restored_source = self.make_plugin_dir("source-restored")
        reinstalled = reloaded.install_from_path(restored_source)
        self.assertTrue(reinstalled["idempotent"])
        self.assertEqual(reinstalled["plugin"]["status"], "installed")
        self.assertTrue(reinstalled["plugin"]["enabled"])

    def test_zip_install_and_zip_security_limits(self):
        manager = self.make_manager()
        valid = self.make_zip("valid.zip", self.valid_zip_entries())
        installed = manager.install_from_path(valid)
        self.assertEqual(installed["plugin"]["id"], "demo-plugin")
        version_dir = self.state / "plugins" / "demo-plugin" / "1.0.0"
        self.assertEqual(stat.S_IMODE(version_dir.stat().st_mode), 0o700)
        self.assertEqual(
            stat.S_IMODE((version_dir / "skills").stat().st_mode),
            0o700)
        self.assertEqual(
            stat.S_IMODE((version_dir / "skills" / "demo.md").stat().st_mode),
            0o600)

        unsafe_entries = [
            ("traversal.zip", "../escape.txt"),
            ("absolute.zip", "/tmp/ao-plugin-escape.txt"),
            ("windows-absolute.zip", "C:/escape.txt"),
            ("windows-traversal.zip", "..\\escape.txt"),
            ("nested-traversal.zip", "sub/../../escape.txt"),
        ]
        for filename, bad_path in unsafe_entries:
            with self.subTest(path=bad_path):
                entries = self.valid_zip_entries()
                entries[bad_path] = "bad"
                archive = self.make_zip(filename, entries)
                with self.assertRaises(plugins.PluginError) as ctx:
                    manager.install_from_path(archive)
                self.assertEqual(ctx.exception.code, "path_traversal")
                self.assertFalse((self.root / "escape.txt").exists())

        symlink_zip = self.make_zip(
            "symlink.zip",
            self.valid_zip_entries(),
            symlinks={"link-to-root": str(self.root)},
        )
        with self.assertRaises(plugins.PluginError) as symlink:
            manager.install_from_path(symlink_zip)
        self.assertEqual(symlink.exception.code, "symlink_not_allowed")

        corrupt = self.root / "corrupt.zip"
        corrupt.write_bytes(b"not a zip archive")
        with self.assertRaises(plugins.PluginError) as bad_zip:
            manager.install_from_path(corrupt)
        self.assertEqual(bad_zip.exception.code, "invalid_zip")

        entries = self.valid_zip_entries()
        duplicate = self.root / "duplicate.zip"
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            with zipfile.ZipFile(str(duplicate), "w") as zf:
                for name, content in entries.items():
                    zf.writestr(name, content)
                zf.writestr("main.py", "duplicate")
        with self.assertRaises(plugins.PluginError) as dup:
            manager.install_from_path(duplicate)
        self.assertEqual(dup.exception.code, "duplicate_path")

        conflict_entries = self.valid_zip_entries()
        conflict_entries["conflict"] = "file"
        conflict_entries["conflict/child.txt"] = "child"
        conflict = self.make_zip("path-conflict.zip", conflict_entries)
        with self.assertRaises(plugins.PluginError) as path_conflict:
            manager.install_from_path(conflict)
        self.assertEqual(path_conflict.exception.code, "duplicate_path")

        too_many = self.root / "too-many.zip"
        with zipfile.ZipFile(str(too_many), "w") as zf:
            for index in range(plugins.MAX_PLUGIN_FILES + 1):
                zf.writestr("f%03d.txt" % index, "")
        with self.assertRaises(plugins.PluginError) as count_error:
            manager.install_from_path(too_many)
        self.assertEqual(count_error.exception.code, "too_many_files")
        self.assertEqual(count_error.exception.status, 413)

        oversized = self.root / "oversized.zip"
        with zipfile.ZipFile(
                str(oversized), "w", compression=zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("blob.bin", b"\0" * (plugins.MAX_TOTAL_BYTES + 1))
        with self.assertRaises(plugins.PluginError) as size_error:
            manager.install_from_path(oversized)
        self.assertEqual(size_error.exception.code, "plugin_too_large")
        self.assertEqual(size_error.exception.status, 413)

    def test_directory_manifest_paths_symlinks_and_missing_entries(self):
        manager = self.make_manager()

        missing_entry = self.make_plugin_dir(
            "missing-entry-source",
            manifest=default_manifest(entry="not-there.py"),
        )
        with self.assertRaises(plugins.PluginError) as missing:
            manager.install_from_path(missing_entry)
        self.assertEqual(missing.exception.code, "manifest_path_missing")

        linked_source = self.make_plugin_dir("linked-source")
        os.symlink(
            str(self.root),
            str(linked_source / "escape-link"),
        )
        with self.assertRaises(plugins.PluginError) as symlink:
            manager.install_from_path(linked_source)
        self.assertEqual(symlink.exception.code, "symlink_not_allowed")

        no_manifest = self.root / "no-manifest"
        no_manifest.mkdir(mode=0o700)
        (no_manifest / "main.py").write_text("x", encoding="utf-8")
        with self.assertRaises(plugins.PluginError) as absent:
            manager.install_from_path(no_manifest)
        self.assertEqual(absent.exception.code, "manifest_missing")

        with self.assertRaises(plugins.PluginError) as missing_source:
            manager.install_from_path(self.root / "does-not-exist")
        self.assertEqual(missing_source.exception.code, "not_found")

        with self.assertRaises(plugins.PluginError) as invalid_source:
            manager.install_from_path(None)
        self.assertEqual(invalid_source.exception.code, "invalid_source")


if __name__ == "__main__":
    unittest.main()
