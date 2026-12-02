#!/usr/bin/env python3
"""Tests for the default multi-agent workflow v2.0 standard."""
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

try:  # package import (`-m unittest tests.test_x`)
    from . import _bootstrap  # noqa: F401
except ImportError:  # top-level module import (`discover -s tests`, direct run)
    import _bootstrap  # noqa: F401

import missions  # noqa: E402
import workflow  # noqa: E402


def agents():
    rows = missions.builtin_directory()
    rows.append({
        "id": "ext-test", "name": "Test Worker", "role": "engineer",
        "titleZh": "测试执行器", "titleEn": "Test Worker",
        "skills": ["edit", "test", "review"], "color": "#7cb7ff",
        "source": "external", "virtual": False,
    })
    return rows


class WorkflowTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ao-workflow-test-"))
        self.store = missions.MissionStore(self.tmp / "missions.json", self.tmp / "uploads")
        self.directory = agents()

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def make(self, **kwargs):
        body = {
            "title": "Workflow mission",
            "description": "Build and launch a landing page with copy, design, code, QA and analytics.",
            "acceptance": "Page works on mobile and conversion events are verified.",
            "autoDiscuss": False,
        }
        body.update(kwargs)
        return self.store.create_mission(body, self.directory)

    def test_default_mission_attaches_standard_and_contract(self):
        mission = self.make()
        wf = mission["workflow"]
        self.assertTrue(wf["enabled"])
        self.assertEqual(wf["id"], "multi-agent-v2")
        self.assertEqual(wf["version"], "2.0")
        self.assertEqual([stage["id"] for stage in wf["stages"]],
                         ["G0", "G1", "G2", "G3", "G4", "G5", "G6", "G7", "G8"])
        self.assertTrue(wf["contract"]["interfaces"])
        self.assertTrue(wf["contract"]["dataModel"])
        self.assertTrue(wf["contract"]["testEntry"])
        self.assertTrue(wf["contract"]["fileOwnership"])
        self.assertTrue(wf["contract"]["artifactId"])
        self.assertEqual(wf["contract"]["artifactName"], "工作流契约-v1.0.md")
        contract = next((a for a in mission["artifacts"] if a["id"] == wf["contract"]["artifactId"]), None)
        self.assertIsNotNone(contract)
        self.assertIn("## 4. 文件所有权", contract["extractedText"])
        self.assertTrue(wf["checks"]["ok"])
        self.assertEqual(wf["taskCardCoverage"]["covered"], wf["taskCardCoverage"]["total"])

    def test_every_task_has_card_wave_ownership_and_verifier(self):
        mission = self.make()
        for task in mission["tasks"]:
            self.assertTrue(task["taskCard"]["goal"])
            self.assertTrue(task["taskCard"]["inputs"])
            self.assertTrue(task["taskCard"]["outputs"])
            self.assertTrue(task["taskCard"]["successCriteria"])
            self.assertTrue(task["taskCard"]["nonGoals"])
            self.assertTrue(task["ownership"]["scope"])
            self.assertGreaterEqual(task["wave"], 1)
            self.assertTrue(task["verifierId"])
            self.assertNotEqual(task["verifierId"], task["assigneeId"])
            self.assertEqual(task["verificationMode"], "independent")

    def test_waves_follow_dependencies_and_stay_bounded(self):
        mission = self.make()
        by_id = {task["id"]: task for task in mission["tasks"]}
        for task in mission["tasks"]:
            for dep in task.get("deps") or []:
                if dep in by_id:
                    self.assertGreater(task["wave"], by_id[dep]["wave"],
                                       "%s must run after %s" % (task["key"], by_id[dep]["key"]))
        waves = mission["workflow"]["waves"]
        self.assertTrue(waves)
        self.assertLessEqual(max(wave["size"] for wave in waves), workflow.MAX_WAVE_SIZE)
        qa = next(task for task in mission["tasks"] if task["key"] == "qa")
        self.assertIn("content", [by_id[dep]["key"] for dep in qa["deps"]])

    def test_single_agent_mission_uses_system_verifier(self):
        mission = self.make(memberIds=["ext-test"])
        self.assertEqual(mission["workflow"]["mode"], "single-agent")
        for task in mission["tasks"]:
            self.assertEqual(task["verifierId"], "system")
            self.assertEqual(task["assigneeId"], "ext-test")
            self.assertTrue(task["verificationMode"] == "independent")
        gates = {gate["id"]: gate for gate in mission["workflow"]["gates"]}
        self.assertNotEqual(gates["G7"]["status"], "passed")

    def test_standby_ownership_scopes_are_unique(self):
        # Multiple idle agents get standby tasks with the same title; the
        # key must keep their file-ownership scopes distinct.
        a = workflow.ownership_for({"key": "standby-ext-a", "title": "环境与协作预检"})
        b = workflow.ownership_for({"key": "standby-ext-b", "title": "环境与协作预检"})
        self.assertNotEqual(a["scope"], b["scope"])

    def test_task_edit_refreshes_card_and_verifier(self):
        mission = self.make()
        task = next(item for item in mission["tasks"] if item["key"] == "build")
        updated = self.store.update_task(task["id"], {
            "title": "Build v2",
            "acceptance": "New acceptance is executable.",
        })
        self.assertIn("Build v2", updated["taskCard"]["goal"])
        self.assertEqual(updated["taskCard"]["successCriteria"], "New acceptance is executable.")
        self.assertTrue(updated["taskCard"]["nonGoals"])
        self.assertNotEqual(updated["verifierId"], updated["assigneeId"])

    def test_manual_verification_gets_independent_verifier_metadata(self):
        mission = self.make()
        task = next(item for item in mission["tasks"] if item["key"] == "build")
        saved = self.store.save_task_verification(task["id"], {
            "status": "passed", "level": "syntax", "reason": "syntax check passed",
            "files": 1, "passed": 1, "failed": 0, "skipped": 0, "checks": [],
        })
        meta = saved["verification"]["workflow"]
        self.assertEqual(meta["standard"], "multi-agent-v2")
        self.assertEqual(meta["stage"], "G6")
        self.assertEqual(meta["authorId"], task["assigneeId"])
        self.assertNotEqual(meta["verifierId"], meta["authorId"])
        self.assertTrue(meta["independent"])
        self.assertEqual(meta["method"], "deterministic-evidence")

    def test_prompt_and_contract_include_required_standard_blocks(self):
        mission = self.make()
        task = next(item for item in mission["tasks"] if item["key"] == "build")
        prompt = workflow.prompt_block(mission, task)
        for needle in ("多 Agent 工作流 v2.0", "任务卡", "文件所有权", "独立验收",
                       "先列 3-7 步计划", "20 步", "30 次工具调用"):
            self.assertIn(needle, prompt)
        markdown = workflow.contract_markdown(mission)
        for needle in ("## 2. 接口", "## 3. 数据模型", "## 4. 文件所有权",
                       "## 5. 命名与测试入口", "## 6. 波次", "## 8. 停止条件",
                       "## 变更记录"):
            self.assertIn(needle, markdown)

    def test_bridge_task_prompt_injects_the_standard(self):
        import bridge
        mission = self.make()
        task = next(item for item in mission["tasks"] if item["key"] == "build")
        prompt = bridge._mission_task_prompt(mission, task)
        for needle in ("多 Agent 工作流 v2.0", "任务卡", "文件所有权", "独立验收",
                       "先列 3-7 步计划"):
            self.assertIn(needle, prompt)

    def test_task_prompt_does_not_repeat_the_full_contract(self):
        import bridge
        old_store = bridge.MISSION_STORE
        bridge.MISSION_STORE = self.store
        try:
            mission = self.make()
            task = next(item for item in mission["tasks"] if item["key"] == "design")
            prompt = bridge._mission_task_prompt(mission, task)
            self.assertIn("执行标准：多 Agent 工作流 v2.0", prompt)
            self.assertIn("依赖 需求边界与验收", prompt)
            self.assertNotIn("任务：需求边界与验收", prompt)
            self.assertNotIn("## 4. 文件所有权", prompt)
        finally:
            bridge.MISSION_STORE = old_store

    def test_recommendation_exposes_stage_and_task_card(self):
        result = self.store.recommend(self.directory, {
            "description": "Build and test a landing page with copy, design and QA.",
            "acceptance": "Tests pass.",
        })
        self.assertTrue(result["tasks"])
        for row in result["tasks"]:
            self.assertTrue(row["stage"].startswith("G"))
            self.assertTrue(row["stageLabelZh"])
            self.assertTrue(row["taskCard"]["successCriteria"])

    def test_legacy_mission_is_marked_not_migrated(self):
        summary = workflow.public_summary({"id": "msn-old", "tasks": []})
        self.assertFalse(summary["enabled"])
        self.assertTrue(summary["legacy"])
        self.assertIn("旧任务", summary["messageZh"])


if __name__ == "__main__":
    unittest.main()
