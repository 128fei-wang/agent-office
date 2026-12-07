#!/usr/bin/env python3
"""Tests for the external-agent runtime connector. Standard library only."""
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import agent_office_connect as connect  # noqa: E402


class ResolveAgentTest(unittest.TestCase):
    def setUp(self):
        self.agents = [
            {"id": "cc-usr-a", "name": "Claude Code"},
            {"id": "cc-usr-b", "name": "Claude Code 2"},
            {"id": "cc-usr-c", "name": "Codex"},
        ]

    def test_resolves_exact_name_before_prefix(self):
        self.assertEqual(connect.resolve_agent(self.agents, "Claude Code")["id"],
                         "cc-usr-a")

    def test_resolves_by_id(self):
        self.assertEqual(connect.resolve_agent(self.agents, "cc-usr-c")["id"],
                         "cc-usr-c")

    def test_ambiguous_prefix_is_rejected(self):
        with self.assertRaises(connect.ConnectorError):
            connect.resolve_agent(self.agents, "Claude")

    def test_unknown_name_is_rejected(self):
        with self.assertRaises(connect.ConnectorError):
            connect.resolve_agent(self.agents, "nobody")


if __name__ == "__main__":
    unittest.main()
