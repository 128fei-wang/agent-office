#!/usr/bin/env python3
"""Tests for bounded portable handoffs and history readback."""
import unittest

import handoff


class HandoffTest(unittest.TestCase):
    def test_default_budget_preserves_evidence_and_bounds_large_history(self):
        history = []
        for index in range(40):
            history.append({
                "id": "worker-log-%d" % index,
                "kind": "worker",
                "label": "worker %d" % index,
                "text": ("record-%d " % index) + ("x" * 4000),
            })
        history[0]["text"] += "\nLATE_NEEDLE_MARKER"
        result = handoff.build_handoff(
            run={"id": "run-1", "objective": "Ship the feature"},
            task={
                "id": "task-1",
                "title": "Implement bounded handoff",
                "spec": (
                    "MUST preserve public API compatibility\n"
                    "Do not modify work.html\n"
                    "Acceptance: tests pass"),
                "status": "review",
            },
            source_dispatch={
                "id": "disp-1",
                "providerId": "anthropic",
                "model": "claude-sonnet-4-5",
                "status": "failed",
                "error": "timeout",
                "diffStat": "1 file changed, +2 -0",
                "tests": "Ran 4 tests: OK",
                "diff": "diff --git a/src/a.py b/src/a.py\n+ok\n",
            },
            history=history,
            target={"providerId": "openai", "model": "gpt-5-codex"},
            reason="retry")
        self.assertEqual(result["budgetTokens"], 16000)
        self.assertLessEqual(result["estimatedTokens"], 16000)
        self.assertTrue(result["budgetSatisfied"])
        self.assertTrue(result["truncated"])
        self.assertGreater(result["omitted"]["omittedChars"], 0)
        fields = result["fields"]
        self.assertIn("Ship the feature", fields["goal"])
        self.assertTrue(any("MUST preserve public API compatibility" in row
                            for row in fields["constraints"]))
        self.assertIn("src/a.py", fields["changedFiles"])
        self.assertTrue(any("Ran 4 tests: OK" in row
                            for row in fields["verification"]))
        self.assertTrue(any("timeout" in row for row in fields["unfinished"]))
        self.assertIn("src/a.py", result["handoffText"])
        self.assertNotIn("LATE_NEEDLE_MARKER", result["handoffText"])

        found = handoff.readback(history, query="LATE_NEEDLE_MARKER")
        self.assertEqual(found["total"], 1)
        self.assertEqual(found["matches"][0]["recordId"], "worker-log-0")
        self.assertIn("LATE_NEEDLE_MARKER",
                      found["matches"][0]["preview"])

    def test_new_instruction_is_never_truncated_or_counted_in_budget(self):
        instruction = "NEW_START\n" + ("instruction-" * 2500) + "\nNEW_END"
        result = handoff.build_handoff(
            run={"id": "run-2", "objective": "Keep the task moving"},
            task={"id": "task-2", "title": "Continue", "spec": "MUST keep this"},
            source_dispatch={"id": "disp-2", "status": "failed"},
            history=[{"id": "h", "kind": "worker", "text": "y" * 20000}],
            instruction=instruction,
            budget_tokens=128)
        self.assertLessEqual(result["estimatedTokens"], 128)
        self.assertTrue(result["budgetSatisfied"])
        self.assertEqual(result["instruction"], instruction)
        self.assertEqual(result["instructionTokens"],
                         handoff.estimate_tokens(instruction))
        self.assertIn(instruction, result["prompt"])
        self.assertGreater(result["totalEstimatedTokens"], 128)
        self.assertTrue(result["instructionPreserved"])

    def test_readback_supports_bounded_previews_and_offsets(self):
        source = [{
            "id": "log-1", "kind": "worker", "label": "worker log",
            "text": "prefix-" + ("a" * 1000) + "-suffix",
        }]
        page = handoff.readback(
            source, record_ids=["log-1"], offset=900, max_chars=200)
        self.assertEqual(page["total"], 1)
        row = page["records"][0]
        self.assertEqual(row["recordId"], "log-1")
        self.assertEqual(row["offset"], 900)
        self.assertEqual(len(row["text"]), 114)
        self.assertIn("suffix", row["text"])

        long_query = "x" * 900
        long_source = [{
            "id": "log-2", "kind": "worker", "label": "worker log",
            "text": "head-" + long_query + "-tail",
        }]
        bounded = handoff.readback(
            long_source, query=long_query, max_chars=200)
        self.assertEqual(bounded["total"], 1)
        self.assertLessEqual(
            len(bounded["matches"][0]["preview"]), 200)
        self.assertEqual(bounded["matches"][0]["offset"], 5)

    def test_code_run_handoff_extracts_diff_and_preserves_long_feedback(self):
        feedback = "FIX_START " + ("z" * 18000) + " FIX_END"
        result = handoff.build_code_run_handoff(
            {
                "id": "cr-parent",
                "prompt": "MUST keep public behavior",
                "status": "failed",
                "providerId": "anthropic",
                "model": "claude-sonnet-4-5",
                "diff": "diff --git a/app.py b/app.py\n+fixed\n",
                "diffStat": "1 file changed, +1 -0",
                "tests": "tests failed",
                "failReason": "unit_test_failed",
            },
            instruction=feedback,
            comments=[{"file": "app.py", "line": 1, "body": "Keep edge case"}],
            budget_tokens=256)
        self.assertEqual(result["instruction"], feedback)
        self.assertIn(feedback, result["prompt"])
        self.assertIn("app.py", result["fields"]["changedFiles"])
        self.assertTrue(any(ref.get("label") == "review comments"
                            for ref in result["sourceRefs"]))
        self.assertLessEqual(result["estimatedTokens"], 256)

    def test_budget_validation(self):
        with self.assertRaises(ValueError):
            handoff.normalize_budget(1)
        with self.assertRaises(ValueError):
            handoff.normalize_budget("not-a-number")
        self.assertEqual(handoff.normalize_budget(None), 16000)

    def test_tight_budget_keeps_each_evidence_section(self):
        result = handoff.build_handoff(
            run={"id": "run-tight", "objective": "goal " * 2000},
            task={
                "id": "task-tight",
                "title": "Keep evidence",
                "spec": "MUST_KEEP_CONSTRAINT_9C1\nDo not edit work.html",
            },
            source_dispatch={
                "id": "disp-tight",
                "status": "failed",
                "tests": "Ran 12 tests: OK",
                "diff": "diff --git a/src/tight.py b/src/tight.py\n+ok\n",
                "error": "timeout",
            },
            history=[{
                "id": "long-log", "kind": "worker",
                "text": "h" * 50000,
            }],
            budget_tokens=160)
        self.assertLessEqual(result["estimatedTokens"], 160)
        for marker in (
                "## Key Constraints", "MUST_KEEP_CONSTRAINT_9C1",
                "## Task Goal", "## Changed Files", "src/tight.py",
                "## Verification Conclusions", "Ran 12 tests: OK",
                "## Unfinished Items", "timeout"):
            self.assertIn(marker, result["handoffText"])
        self.assertTrue(result["truncated"])

    def test_from_json_parses_handoff_objects(self):
        parsed = handoff.from_json('{"id":"handoff-json","budgetTokens":64}')
        self.assertEqual(parsed["id"], "handoff-json")
        self.assertEqual(handoff.from_json(parsed), parsed)
        self.assertEqual(handoff.from_json("not-json"), {})
        self.assertEqual(handoff.from_json("[1,2]"), {})


if __name__ == "__main__":
    unittest.main()
