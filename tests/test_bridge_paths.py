#!/usr/bin/env python3
"""Regression tests for delivered artifact path handling."""
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

try:  # package import (`-m unittest tests.test_x`)
    from . import _bootstrap  # noqa: F401
except ImportError:  # top-level module import (`discover -s tests`, direct run)
    import _bootstrap  # noqa: F401

import bridge  # noqa: E402


class DeliverablePathTest(unittest.TestCase):
    def test_project_root_is_preserved(self):
        self.assertEqual(
            bridge._safe_deliverable_name("backend/app/routers/auth.py", "deliverable.md"),
            "backend/app/routers/auth.py",
        )
        self.assertEqual(
            bridge._safe_deliverable_name("backend/app/services/audit.py", "deliverable.md"),
            "backend/app/services/audit.py",
        )

    def test_traversal_is_removed(self):
        self.assertEqual(
            bridge._safe_deliverable_name("../../etc/passwd", "deliverable.md"),
            "etc/passwd",
        )

    def test_very_deep_paths_keep_the_root(self):
        self.assertEqual(
            bridge._safe_deliverable_name("project/a/b/c/d/e/f/g/h/i.py", "deliverable.md"),
            "project/c/d/e/f/g/h/i.py",
        )

    def test_generated_test_dependency_failures_are_not_false_failures(self):
        missing = bridge._classify_generated_test_run({
            "status": "failed", "reason": "exit 1",
            "output": "ModuleNotFoundError: No module named 'flask'",
        })
        self.assertEqual(missing[0], "unavailable")
        self.assertIn("依赖未安装", missing[1])
        assertion = bridge._classify_generated_test_run({
            "status": "failed", "reason": "exit 1",
            "output": "AssertionError: 1 != 2",
        })
        self.assertEqual(assertion[0], "failed")
        passed = bridge._classify_generated_test_run({"status": "passed", "reason": "ok"})
        self.assertEqual(passed[0], "passed")

    def test_api_paths_are_extracted_for_frontend_prompts(self):
        text = (
            '@app.get("/api/share")\n'
            '@app.route("/api/files/<int:fid>/versions", methods=["GET"])\n'
            'if path == "/api/chat": pass\n'
        )
        paths = bridge._api_paths_from_text(text)
        self.assertIn("/api/share", paths)
        self.assertIn("/api/files/<id>/versions", paths)
        self.assertIn("/api/chat", paths)

    def test_dependency_artifacts_follow_the_task_graph(self):
        mission = {
            "tasks": [
                {"id": "build", "deps": [], "artifactIds": ["a1", "a2"]},
                {"id": "ui", "deps": ["build"], "artifactIds": ["a3"]},
                {"id": "deploy", "deps": ["build", "ui"], "artifactIds": ["a4"]},
            ]
        }
        ids, artifacts = bridge._dependency_task_artifacts(
            mission, {"id": "deploy", "deps": ["build", "ui"]})
        self.assertEqual(ids, ["build", "ui"])
        self.assertEqual(artifacts, ["a1", "a2", "a3"])

    def test_report_repair_recovers_summary_from_done(self):
        repaired, changed = bridge._repair_ai_report({
            "done": ["完成了后端接口"], "next": ["验收"],
        })
        self.assertTrue(changed)
        self.assertIn("完成了后端接口", repaired["summary"])
        self.assertTrue(repaired["solution"])

    def test_context_pack_prefers_dependency_project_files(self):
        import threading
        from unittest import mock

        artifacts = {
            "up": {"id": "up", "name": "brief.docx", "uploadedBy": "boss",
                   "extractedText": "the mission brief"},
            "b1": {"id": "b1", "name": "srv/app/server.py", "uploadedBy": "engineer",
                   "extractedText": "from .db import connect\n" * 20, "size": 400},
            "b2": {"id": "b2", "name": "srv/README.md", "uploadedBy": "engineer",
                   "extractedText": "# App\n\npython -m app.server\n", "size": 100},
            "d1": {"id": "d1", "name": "design.md", "uploadedBy": "designer",
                   "extractedText": "design notes", "size": 50},
            "v1": {"id": "v1", "name": "video.md", "uploadedBy": "video",
                   "extractedText": "video notes", "size": 50},
            "orphan": {"id": "orphan", "name": "failed-rerun.py", "uploadedBy": "engineer",
                       "extractedText": "ORPHANED_BROKEN_CODE", "size": 50},
        }

        class FakeStore:
            lock = threading.RLock()
            data = {"approvals": []}

            def memory_context(self, agent_ids):
                return ""

            def find_artifact(self, artifact_id):
                return artifacts.get(artifact_id)

        mission = {
            "id": "m1",
            "artifactIds": ["up", "d1", "b1", "b2", "v1", "orphan"],
            "tasks": [
                {"id": "build", "deps": [], "artifactIds": ["b1", "b2"]},
                {"id": "ui", "deps": ["build"], "artifactIds": ["d1"]},
            ],
            "decisions": [],
        }
        with mock.patch.object(bridge, "MISSION_STORE", FakeStore()):
            context = bridge._mission_context_pack(
                mission, task={"id": "ui", "deps": ["build"]})
        self.assertIn("the mission brief", context)
        self.assertIn("srv/app/server.py", context)
        self.assertIn("srv/README.md", context)
        self.assertIn("依赖任务已产出的项目文件", context)
        self.assertNotIn("ORPHANED_BROKEN_CODE", context)

    def test_fenced_file_paths_are_not_rewritten(self):
        rows = bridge._parse_fenced_files(
            "```file:backend/app/routers/auth.py\nprint('ok')\n```\n")
        self.assertEqual(rows[0]["name"], "backend/app/routers/auth.py")

    def test_nvidia_nim_is_the_default_openai_provider(self):
        meta = bridge.PROVIDER_CATALOG["nvidia"]
        self.assertEqual(meta["protocol"], "openai")
        self.assertTrue(meta.get("default"))
        self.assertEqual(meta["baseUrl"], "https://integrate.api.nvidia.com/v1")
        self.assertIn("NVIDIA_API_KEY", meta["env"])
        public = bridge.provider_public("nvidia")
        self.assertTrue(public.get("default"))
        self.assertEqual(public.get("model"), "minimaxai/minimax-m3.1-flash")

    def test_real_mode_materialises_a_configured_provider(self):
        from unittest import mock

        fake = {"id": "ext-deepseek", "name": "DeepSeek · API", "source": "external"}
        with mock.patch.object(bridge, "mission_provider_candidates", return_value=["deepseek"]), \
                mock.patch.object(bridge, "ensure_provider_agent", return_value=(fake, True)) as ensure, \
                mock.patch.object(bridge, "save_state") as save:
            self.assertTrue(bridge.ensure_real_mode_provider_agents())
        ensure.assert_called_once_with("deepseek")
        save.assert_called_once()

    def test_real_mode_without_a_configured_provider_stays_empty(self):
        from unittest import mock

        with mock.patch.object(bridge, "mission_provider_candidates", return_value=[]), \
                mock.patch.object(bridge, "save_state") as save:
            self.assertFalse(bridge.ensure_real_mode_provider_agents())
        save.assert_not_called()

    def test_plain_file_labels_are_extracted(self):
        text = (
            "file:README.md\n# Demo\n\n```bash\npython app.py\n```\n\n"
            "file:app.py\n```python\nprint('hello')\n```\n\n"
            "file:templates/index.html\n```html\n<html>{{ title }}</html>\n```\n"
        )
        rows = bridge._parse_fenced_files(text)
        by_name = {row["name"]: row["content"] for row in rows}
        self.assertIn("README.md", by_name)
        self.assertIn("python app.py", by_name["README.md"])
        self.assertEqual(by_name["app.py"], "print('hello')")
        self.assertEqual(by_name["templates/index.html"], "<html>{{ title }}</html>")


if __name__ == "__main__":
    unittest.main()
