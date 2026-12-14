#!/usr/bin/env python3
"""Validation tests for the goal-to-DAG coordinator plan."""
import json
import unittest

import bridge


class OrchestrationPlanTest(unittest.TestCase):
    def parse(self, tasks):
        return bridge._validate_orchestration_plan(json.dumps({"tasks": tasks}))

    def test_topological_order_and_deps(self):
        plan = self.parse([
            {"key": "build", "title": "Build", "spec": "do it", "deps": ["requirements"]},
            {"key": "requirements", "title": "Requirements", "spec": "scope", "deps": []},
            {"key": "qa", "title": "QA", "spec": "verify", "deps": ["build"]},
        ])
        self.assertEqual([row["key"] for row in plan], ["requirements", "build", "qa"])

    def test_rejects_duplicate_key(self):
        with self.assertRaises(ValueError):
            self.parse([
                {"key": "a", "title": "A", "deps": []},
                {"key": "a", "title": "A2", "deps": []},
            ])

    def test_rejects_unknown_dep(self):
        with self.assertRaises(ValueError):
            self.parse([{"key": "a", "title": "A", "deps": ["missing"]}])

    def test_rejects_self_and_cycles(self):
        with self.assertRaises(ValueError):
            self.parse([{"key": "a", "title": "A", "deps": ["a"]}])
        with self.assertRaises(ValueError):
            self.parse([
                {"key": "a", "title": "A", "deps": ["b"]},
                {"key": "b", "title": "B", "deps": ["a"]},
            ])

    def test_rejects_bad_shape(self):
        with self.assertRaises(ValueError):
            bridge._validate_orchestration_plan("not json")
        with self.assertRaises(ValueError):
            bridge._validate_orchestration_plan(json.dumps({"tasks": []}))
        with self.assertRaises(ValueError):
            self.parse([{"key": "bad key", "title": "A", "deps": []}])
        with self.assertRaises(ValueError):
            self.parse([{"key": "a", "title": "", "deps": []}])


if __name__ == "__main__":
    unittest.main()
