#!/usr/bin/env python3
"""Tests for assembling multi-agent mission artifacts into one package."""
import shutil
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import delivery  # noqa: E402


class DeliveryTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ao-delivery-test-"))
        self.files = self.tmp / "uploads"
        self.files.mkdir()
        self.artifacts = []

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def add(self, name, content, uploaded_by="ext-a", created="2026-01-01T00:00:00Z"):
        path = self.files / (str(len(self.artifacts)) + "-" + name.replace("/", "_"))
        data = content.encode("utf-8") if isinstance(content, str) else content
        path.write_bytes(data)
        artifact = {
            "id": "art-" + str(len(self.artifacts)),
            "name": name,
            "path": str(path),
            "size": len(data),
            "createdAt": created,
            "missionId": "msn-test",
            "uploadedBy": uploaded_by,
            "extractedText": data.decode("utf-8", "replace") if isinstance(data, bytes) else content,
        }
        self.artifacts.append(artifact)
        return artifact["id"]

    def mission(self, title="电商运营系统开发", description="开发一个可运行的电商运营系统", tasks=None):
        return {
            "id": "msn-test",
            "title": title,
            "description": description,
            "status": "done",
            "tasks": tasks or [],
        }

    def test_prefers_latest_substantial_version_and_normalizes_paths(self):
        good = self.add("files/src/index.js", "console.log('real');\n" * 30,
                        created="2026-01-01T00:00:00Z")
        placeholder = self.add("src/index.js", "TO", created="2026-01-02T00:00:00Z")
        task = {"id": "t1", "title": "实现", "assigneeId": "a1", "assigneeName": "工程师甲",
                "artifactIds": [good, placeholder], "status": "done",
                "verification": {"status": "passed"}}
        mission = self.mission(tasks=[task])
        view = delivery.summary(mission, self.artifacts)
        self.assertEqual(view["fileCount"], 1)
        self.assertEqual(view["files"][0]["path"], "src/index.js")
        self.assertEqual(view["files"][0]["artifactId"], good)
        self.assertEqual(view["entrypoints"], ["src/index.js"])
        self.assertEqual(view["agentCount"], 1)
        self.assertTrue(any("多版本" in warning for warning in view["warnings"]))
        self.assertEqual(view["status"], "ready")

    def test_build_writes_manifest_delivery_md_and_zip(self):
        index = self.add("src/index.js", "console.log('ok');\n" * 40)
        readme = self.add("README.md", "# Demo\n\nRun node src/index.js\n")
        task = {"id": "t1", "title": "实现", "assigneeId": "a1", "assigneeName": "工程师甲",
                "artifactIds": [index, readme], "status": "done",
                "verification": {"status": "passed"}}
        mission = self.mission(tasks=[task])
        dest = self.tmp / "package"
        view = delivery.build(mission, self.artifacts, dest)
        self.assertTrue((dest / "src" / "index.js").is_file())
        self.assertTrue((dest / "README.md").is_file())
        self.assertTrue((dest / "DELIVERY.md").is_file())
        self.assertTrue((dest / "MANIFEST.json").is_file())
        self.assertIn("src/index.js", (dest / "DELIVERY.md").read_text("utf-8"))
        payload = delivery.zip_dir(dest)
        with zipfile.ZipFile(__import__("io").BytesIO(payload)) as archive:
            names = set(archive.namelist())
        self.assertIn("src/index.js", names)
        self.assertIn("DELIVERY.md", names)
        self.assertEqual(view["status"], "ready")

    def test_nested_project_entrypoint_is_detected(self):
        start = self.add("srv-mgmt/start.sh", "#!/usr/bin/env bash\ncd \"$(dirname \"$0\")\"\n")
        server = self.add("srv-mgmt/app/server.py", "print('ok')\n")
        readme = self.add("srv-mgmt/README.md", "# App\n\nbash start.sh\n")
        task = {"id": "t1", "title": "部署", "assigneeId": "a1", "assigneeName": "甲",
                "artifactIds": [start, server, readme], "status": "done",
                "verification": {"status": "passed"}}
        view = delivery.summary(self.mission(tasks=[task]), self.artifacts)
        self.assertIn("srv-mgmt/start.sh", view["entrypoints"])
        self.assertEqual(view["runHints"][0], "bash srv-mgmt/start.sh")
        self.assertEqual(view["status"], "ready")

    def test_orphaned_newer_artifact_does_not_override_task_result(self):
        task_file = self.add("src/app.js", "console.log('task result');\n" * 30,
                             created="2026-01-01T00:00:00Z")
        orphan = self.add("src/app.js", "console.log('failed retry');\n" * 40,
                          created="2026-01-02T00:00:00Z")
        task = {"id": "t1", "title": "实现", "assigneeId": "a1", "assigneeName": "甲",
                "artifactIds": [task_file], "status": "done",
                "verification": {"status": "passed"}}
        view = delivery.summary(self.mission(tasks=[task]), self.artifacts)
        self.assertEqual([row["artifactId"] for row in view["files"]], [task_file])
        self.assertTrue(any("superseded" in row.get("reason", "") for row in view["skipped"]))
        self.assertNotEqual(orphan, task_file)

    def test_run_sh_is_a_runnable_entrypoint(self):
        run = self.add("run.sh", "#!/usr/bin/env bash\npython3 app.py\n")
        app = self.add("app.py", "print('ok')\n")
        task = {"id": "t1", "title": "部署", "assigneeId": "a1", "assigneeName": "甲",
                "artifactIds": [run, app], "status": "done",
                "verification": {"status": "passed"}}
        view = delivery.summary(self.mission(tasks=[task]), self.artifacts)
        self.assertIn("run.sh", view["entrypoints"])
        self.assertEqual(view["runHints"][0], "bash run.sh")

    def test_unsafe_and_secret_names_are_skipped(self):
        safe = self.add("../../etc/passwd", "root:x:0:0")
        secret = self.add("providers.json", '{"apiKey":"should-not-copy"}')
        task = {"id": "t1", "title": "交付", "assigneeId": "a1", "assigneeName": "甲",
                "artifactIds": [safe, secret], "status": "done"}
        view = delivery.summary(self.mission(tasks=[task]), self.artifacts)
        paths = [row["path"] for row in view["files"]]
        self.assertNotIn("providers.json", paths)
        self.assertNotIn("../etc/passwd", paths)
        self.assertTrue(view["skipped"])
        self.assertTrue(paths)

    def test_delivery_reports_verification_and_test_results(self):
        good = self.add("src/app.py", "print('ok')\n" * 30)
        task = {"id": "t1", "title": "实现", "assigneeId": "a1", "assigneeName": "甲",
                "artifactIds": [good], "status": "done",
                "verification": {"status": "passed", "testRun": {"status": "passed"}}}
        empty = {"id": "t2", "title": "验收", "assigneeId": "a2", "assigneeName": "乙",
                 "artifactIds": [], "status": "done", "verification": {"status": "unverified"}}
        view = delivery.summary(self.mission(tasks=[task, empty]), self.artifacts)
        self.assertEqual(view["verification"]["passed"], 1)
        self.assertEqual(view["verification"]["missing"], 1)
        self.assertEqual(view["verification"]["testsPassed"], 1)
        dest = self.tmp / "verify-package"
        delivery.build(self.mission(tasks=[task, empty]), self.artifacts, dest)
        text = (dest / "DELIVERY.md").read_text("utf-8")
        self.assertIn("## 验证", text)
        self.assertIn("1 通过", text)

    def test_empty_mission_is_explicitly_empty(self):
        view = delivery.summary(self.mission(title="空任务", tasks=[]), [])
        self.assertEqual(view["status"], "empty")
        self.assertEqual(view["fileCount"], 0)
        self.assertTrue(any("没有任何交付文件" in warning for warning in view["warnings"]))
        self.assertFalse(view["runHints"])

    def test_boss_source_and_system_contract_are_kept(self):
        source = self.add("以内存条为例的电商运营详细手册.docx", b"PK\x03\x04demo", uploaded_by="boss")
        contract = self.add("工作流契约-v1.0.md", "# 契约\n\n内容", uploaded_by="system")
        task = {"id": "t1", "title": "需求", "assigneeId": "a1", "assigneeName": "甲",
                "artifactIds": [source], "status": "done"}
        view = delivery.summary(self.mission(tasks=[task]), self.artifacts)
        paths = [row["path"] for row in view["files"]]
        self.assertIn("source/以内存条为例的电商运营详细手册.docx", paths)
        self.assertIn("workflow/工作流契约-v1.0.md", paths)


if __name__ == "__main__":
    unittest.main()
