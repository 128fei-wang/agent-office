#!/usr/bin/env python3
"""Unit tests for local agent detection and the native folder picker."""
from types import SimpleNamespace
import os
import tempfile
import unittest
from pathlib import Path

import local_agents


class LocalAgentsTest(unittest.TestCase):
    def tearDown(self):
        local_agents._CACHE.update({"at": 0.0, "agents": []})

    def test_path_env_includes_local_node_distribution_bins(self):
        original_home = os.environ.get("HOME")
        original_path = os.environ.get("PATH", "")
        tmp = tempfile.TemporaryDirectory(prefix="ao-path-env-")
        try:
            home = Path(tmp.name)
            node_bin = home / ".local" / "node-v24.0.0-darwin-arm64" / "bin"
            node_bin.mkdir(parents=True)
            os.environ["HOME"] = str(home)
            os.environ["PATH"] = "/usr/bin:/bin"
            self.assertIn(str(node_bin), local_agents.path_env().split(os.pathsep))
        finally:
            if original_home is not None:
                os.environ["HOME"] = original_home
            os.environ["PATH"] = original_path
            tmp.cleanup()

    def test_detect_returns_runnable_agents_with_commands(self):
        original_search = local_agents._search_path
        original_version = local_agents._version
        try:
            local_agents._search_path = lambda binary: "/tmp/bin/" + binary
            local_agents._version = lambda path: (
                path.endswith("claude"),
                "1.2.3" if path.endswith("claude") else "",
                "" if path.endswith("claude") else "需要 Node.js",
            )
            agents = local_agents.detect(force=True)
        finally:
            local_agents._search_path = original_search
            local_agents._version = original_version
        self.assertEqual(
            [a["id"] for a in agents],
            [item["id"] for item in local_agents._CANDIDATES])
        claude = next(a for a in agents if a["id"] == "claude")
        codex = next(a for a in agents if a["id"] == "codex")
        self.assertTrue(claude["available"])
        self.assertTrue(claude["found"])
        self.assertTrue(claude["executable"])
        self.assertTrue(claude["supportsModel"])
        self.assertTrue(claude["supportsEffort"])
        self.assertEqual(
            claude["capabilities"]["effort"]["values"],
            list(local_agents.CLAUDE_EFFORTS))
        self.assertEqual(
            claude["capabilities"]["permissionModes"],
            list(local_agents.PERMISSION_MODES))
        self.assertIn("$AGENT_OFFICE_PROMPT", claude["command"])
        self.assertIn("--restricted", claude["command"])
        self.assertIn("acceptEdits", claude["command"])
        self.assertFalse(codex["available"])
        self.assertTrue(codex["executable"])
        self.assertEqual(codex["command"], "")
        self.assertIn("Node", codex["reason"])

    def test_more_agents_expose_commands_versions_and_capabilities(self):
        original_search = local_agents._search_path
        original_version = local_agents._version
        try:
            local_agents._search_path = lambda binary: (
                "/tmp/bin/" + binary
                if binary in ("gemini", "opencode", "aider", "goose",
                              "cursor-agent") else "")
            local_agents._version = lambda path: (True, "9.8.7", "")
            agents = local_agents.detect(force=True)
        finally:
            local_agents._search_path = original_search
            local_agents._version = original_version
        ids = [agent["id"] for agent in agents]
        self.assertEqual(
            ids, ["gemini", "opencode", "aider", "goose", "cursor-agent"])
        for agent in agents:
            self.assertTrue(agent["available"])
            self.assertEqual(agent["version"], "9.8.7")
            self.assertTrue(agent["supportsModel"])
            self.assertFalse(agent["supportsEffort"])
            self.assertEqual(
                agent["capabilities"]["model"]["mode"], "any")
            self.assertEqual(
                agent["capabilities"]["permissionModes"], ["auto-edits"])
            self.assertIn("$AGENT_OFFICE_PROMPT", agent["command"])
        by_id = {agent["id"]: agent for agent in agents}
        self.assertIn("--sandbox", by_id["gemini"]["command"])
        self.assertIn("run", by_id["opencode"]["command"])
        self.assertIn("--message", by_id["aider"]["command"])
        self.assertIn("run -t", by_id["goose"]["command"])
        self.assertIn("-p", by_id["cursor-agent"]["command"])

    def test_probe_reports_missing_unavailable_unknown_and_all_candidates(self):
        original_search = local_agents._search_path
        original_version = local_agents._version
        try:
            local_agents._search_path = lambda binary: (
                "/tmp/bin/" + binary if binary == "claude" else "")
            local_agents._version = lambda path: (
                False, "", "broken runtime")
            all_rows = local_agents.detect(force=True, include_missing=True)
            missing = local_agents.probe_agent("codex", force=True)
            unavailable = local_agents.probe_agent("claude", force=True)
            unknown = local_agents.probe_agent("does-not-exist", force=True)
            summary = local_agents.summary(force=True)
        finally:
            local_agents._search_path = original_search
            local_agents._version = original_version
        self.assertEqual(
            [row["id"] for row in all_rows],
            [item["id"] for item in local_agents._CANDIDATES])
        self.assertFalse(missing["found"])
        self.assertFalse(missing["available"])
        self.assertIn("not installed", missing["reason"])
        self.assertTrue(unavailable["found"])
        self.assertTrue(unavailable["executable"])
        self.assertFalse(unavailable["available"])
        self.assertIn("broken runtime", unavailable["reason"])
        self.assertFalse(unknown["found"])
        self.assertIn("unknown local agent", unknown["reason"])
        self.assertEqual(unknown["capabilities"]["permissionModes"], [])
        self.assertEqual(summary["knownCount"], len(local_agents._CANDIDATES))
        self.assertEqual(summary["availableCount"], 0)
        self.assertTrue(summary["missing"])

    def test_claude_worker_command_exposes_bash_and_keeps_coordinator_restricted(self):
        original_search = local_agents._search_path
        original_version = local_agents._version
        try:
            local_agents._search_path = lambda binary: "/tmp/bin/" + binary
            local_agents._version = lambda path: (True, "1.2.3", "")
            agents = local_agents.detect(force=True)
        finally:
            local_agents._search_path = original_search
            local_agents._version = original_version
        claude = next(agent for agent in agents if agent["id"] == "claude")
        self.assertIn("--restricted", claude["command"])
        self.assertIn(
            '--tools "Bash,Read,Edit,Write,Glob,Grep" --allowedTools "Bash"',
            claude["command"],
        )
        self.assertIn(
            '--tools "Bash" --allowedTools "Bash"',
            claude["coordinatorCommand"],
        )
        self.assertIn("--output-format stream-json", claude["coordinatorCommand"])
        self.assertIn("--verbose", claude["coordinatorCommand"])
        # Worker logs are stream-json so live tool/text activity can be parsed.
        self.assertIn("--output-format stream-json", claude["command"])
        self.assertIn("--verbose", claude["command"])

    def test_codex_worker_command_enables_network_access(self):
        original_search = local_agents._search_path
        original_version = local_agents._version
        try:
            local_agents._search_path = lambda binary: (
                "/tmp/bin/" + binary if binary == "codex" else "")
            local_agents._version = lambda path: (True, "1.2.3", "")
            agents = local_agents.detect(force=True)
        finally:
            local_agents._search_path = original_search
            local_agents._version = original_version
        codex = next(agent for agent in agents if agent["id"] == "codex")
        self.assertIn("--sandbox workspace-write", codex["command"])
        self.assertIn(
            "-c sandbox_workspace_write.network_access=true",
            codex["command"],
        )

    def test_permission_command_rewrites_builtin_worker_modes(self):
        original_search = local_agents._search_path
        original_version = local_agents._version
        try:
            local_agents._search_path = lambda binary: "/tmp/bin/" + binary
            local_agents._version = lambda path: (True, "1.2.3", "")
            agents = local_agents.detect(force=True)
        finally:
            local_agents._search_path = original_search
            local_agents._version = original_version

        claude = next(agent for agent in agents if agent["id"] == "claude")
        codex = next(agent for agent in agents if agent["id"] == "codex")
        claude_cmd = claude["command"]
        codex_cmd = codex["command"]

        self.assertEqual(local_agents.permission_command(claude_cmd, "auto-edits"),
                         claude_cmd)
        self.assertEqual(local_agents.permission_command(claude_cmd, None),
                         claude_cmd)
        self.assertEqual(local_agents.permission_command(claude_cmd, "read-only"),
                         claude_cmd)
        self.assertEqual(local_agents.permission_command(codex_cmd, "auto-edits"),
                         codex_cmd)
        self.assertEqual(local_agents.permission_command(codex_cmd, "invalid"),
                         codex_cmd)

        claude_supervised = local_agents.permission_command(
            claude_cmd, "supervised")
        self.assertIn("--restricted", claude_supervised)
        self.assertIn("--permission-mode manual", claude_supervised)
        self.assertIn('--allowedTools "Bash"', claude_supervised)
        self.assertIn('--tools "Bash,Read,Edit,Write,Glob,Grep"',
                      claude_supervised)
        self.assertIn('"$AGENT_OFFICE_PROMPT"', claude_supervised)
        self.assertNotIn("acceptEdits", claude_supervised)

        claude_auto = local_agents.permission_command(claude_cmd, "auto")
        self.assertIn("--restricted", claude_auto)
        self.assertIn("--permission-mode auto", claude_auto)

        claude_full = local_agents.permission_command(claude_cmd, "full")
        self.assertNotIn("--restricted", claude_full)
        self.assertIn("--permission-mode bypassPermissions", claude_full)
        self.assertIn('"$AGENT_OFFICE_PROMPT"', claude_full)
        self.assertIn("--output-format stream-json", claude_full)
        self.assertIn("--verbose", claude_full)

        for mode in ("supervised", "auto-edits", "auto"):
            codex_sandboxed = local_agents.permission_command(codex_cmd, mode)
            self.assertIn("--sandbox workspace-write", codex_sandboxed)
            self.assertNotIn("danger-full-access", codex_sandboxed)
            self.assertNotIn(
                "--dangerously-bypass-approvals-and-sandbox",
                codex_sandboxed)
            self.assertIn(
                "-c sandbox_workspace_write.network_access=true",
                codex_sandboxed)

        codex_full = local_agents.permission_command(codex_cmd, "full")
        self.assertIn("--sandbox danger-full-access", codex_full)
        self.assertNotIn("--sandbox workspace-write", codex_full)
        self.assertNotIn("workspace-write", codex_full)
        self.assertIn('"$AGENT_OFFICE_PROMPT"', codex_full)

        for mode in local_agents.PERMISSION_MODES:
            claude_once = local_agents.permission_command(claude_cmd, mode)
            self.assertEqual(
                local_agents.permission_command(claude_once, mode), claude_once)
            codex_once = local_agents.permission_command(codex_cmd, mode)
            self.assertEqual(
                local_agents.permission_command(codex_once, mode), codex_once)

        self.assertIn("--restricted",
                      local_agents.permission_command(claude_full, "supervised"))
        self.assertIn(
            "--permission-mode manual",
            local_agents.permission_command(claude_full, "supervised"))
        self.assertIn(
            "--sandbox workspace-write",
            local_agents.permission_command(codex_full, "supervised"))
        self.assertNotIn(
            "danger-full-access",
            local_agents.permission_command(codex_full, "supervised"))

        custom = "python3 /tmp/worker.py --permission-mode acceptEdits"
        self.assertEqual(local_agents.permission_command(custom, "full"), custom)
        self.assertEqual(local_agents.permission_command("printf claude", "auto"),
                         "printf claude")
        self.assertEqual(
            local_agents.permission_command(claude["coordinatorCommand"], "full"),
            claude["coordinatorCommand"])
        claude_equals = claude_cmd.replace(
            "--permission-mode acceptEdits", "--permission-mode=acceptEdits")
        self.assertIn(
            "--permission-mode=manual",
            local_agents.permission_command(claude_equals, "supervised"))
        codex_equals = codex_cmd.replace(
            "--sandbox workspace-write", "--sandbox=workspace-write")
        self.assertIn(
            "--sandbox=danger-full-access",
            local_agents.permission_command(codex_equals, "full"))

    def test_permission_support_uses_declared_agent_capabilities(self):
        claude_cmd = local_agents._command(
            local_agents._CANDIDATES[0]["command"], "/tmp/bin/claude")
        gemini_cmd = local_agents._command(
            local_agents._CANDIDATES[2]["command"], "/tmp/bin/gemini")
        opencode_cmd = local_agents._command(
            local_agents._CANDIDATES[3]["command"], "/tmp/bin/opencode")
        custom = 'python3 /tmp/worker.py "$AGENT_OFFICE_PROMPT" --mode full'

        claude_full = local_agents.permission_support(claude_cmd, "full")
        self.assertTrue(claude_full["known"])
        self.assertEqual(claude_full["agent"], "claude")
        self.assertTrue(claude_full["supported"])
        self.assertEqual(
            claude_full["permissionModes"],
            list(local_agents.PERMISSION_MODES))

        gemini_auto = local_agents.permission_support(
            gemini_cmd, "auto-edits")
        self.assertTrue(gemini_auto["known"])
        self.assertEqual(gemini_auto["agent"], "gemini")
        self.assertTrue(gemini_auto["supported"])
        self.assertEqual(gemini_auto["permissionModes"], ["auto-edits"])
        for mode in ("supervised", "auto", "full"):
            with self.subTest(agent="gemini", mode=mode):
                support = local_agents.permission_support(gemini_cmd, mode)
                self.assertTrue(support["known"])
                self.assertFalse(support["supported"])
                self.assertEqual(support["mode"], mode)

        self.assertFalse(
            local_agents.permission_support(opencode_cmd, "auto")["supported"])
        unknown = local_agents.permission_support(custom, "full")
        self.assertFalse(unknown["known"])
        self.assertEqual(unknown["permissionModes"], [])

    def test_model_effort_reach_builtin_claude_and_codex_commands(self):
        original_search = local_agents._search_path
        original_version = local_agents._version
        try:
            local_agents._search_path = lambda binary: "/tmp/bin/" + binary
            local_agents._version = lambda path: (True, "1.2.3", "")
            agents = local_agents.detect(force=True)
        finally:
            local_agents._search_path = original_search
            local_agents._version = original_version
        claude = next(agent for agent in agents if agent["id"] == "claude")
        codex = next(agent for agent in agents if agent["id"] == "codex")

        claude_result = local_agents.apply_model_effort(
            claude["command"], model="claude-sonnet-4-5", effort="high")
        self.assertTrue(claude_result["supported"])
        self.assertTrue(claude_result["modelApplied"])
        self.assertTrue(claude_result["effortApplied"])
        self.assertEqual(claude_result["ignored"], {})
        self.assertIn("--model claude-sonnet-4-5", claude_result["command"])
        self.assertIn("--effort high", claude_result["command"])
        self.assertIn('"$AGENT_OFFICE_PROMPT"', claude_result["command"])
        self.assertEqual(
            local_agents.apply_model_effort(
                claude_result["command"],
                model="claude-sonnet-4-5", effort="high")["command"],
            claude_result["command"])

        codex_result = local_agents.apply_model_effort(
            codex["command"], model="gpt-5-codex", effort="xhigh")
        self.assertTrue(codex_result["supported"])
        self.assertTrue(codex_result["modelApplied"])
        self.assertTrue(codex_result["effortApplied"])
        self.assertEqual(codex_result["ignored"], {})
        self.assertIn("codex exec", codex_result["command"])
        self.assertIn("--model gpt-5-codex", codex_result["command"])
        self.assertIn(
            """-c 'model_reasoning_effort="xhigh"'""",
            codex_result["command"])
        self.assertEqual(
            local_agents.apply_model_effort(
                codex_result["command"],
                model="gpt-5-codex", effort="xhigh")["command"],
            codex_result["command"])

        # Permission rewriting must preserve the runtime options that were
        # actually inserted into the command.
        claude_permission = local_agents.permission_command(
            claude_result["command"], "supervised")
        self.assertIn("--model claude-sonnet-4-5", claude_permission)
        self.assertIn("--effort high", claude_permission)
        self.assertIn("--permission-mode manual", claude_permission)
        codex_permission = local_agents.permission_command(
            codex_result["command"], "full")
        self.assertIn("--model gpt-5-codex", codex_permission)
        self.assertIn('model_reasoning_effort="xhigh"', codex_permission)
        self.assertIn("--sandbox danger-full-access", codex_permission)

    def test_model_effort_records_ignored_options_and_rejects_invalid_values(self):
        custom = "python3 /tmp/worker.py --model existing-model"
        result = local_agents.apply_model_effort(
            custom, model="gpt-5", effort="high")
        self.assertFalse(result["supported"])
        self.assertFalse(result["modelApplied"])
        self.assertFalse(result["effortApplied"])
        self.assertEqual(result["command"], custom)
        self.assertEqual(result["ignored"],
                         {"model": "gpt-5", "effort": "high"})
        self.assertIn("ignored", result["reason"])

        native = local_agents.apply_model_effort(
            "native", model="gpt-5", effort="high", executor="native")
        self.assertFalse(native["modelApplied"])
        self.assertFalse(native["effortApplied"])
        self.assertIn("native", native["reason"])

        claude_cmd = (
            "claude -p \"$AGENT_OFFICE_PROMPT\" --permission-mode acceptEdits "
            "--output-format text"
        )
        minimal = local_agents.apply_model_effort(
            claude_cmd, model="sonnet", effort="minimal")
        self.assertTrue(minimal["modelApplied"])
        self.assertFalse(minimal["effortApplied"])
        self.assertNotIn("--effort", minimal["command"])
        self.assertEqual(minimal["ignored"].get("effort"), "minimal")
        self.assertIn("Claude Code effort", minimal["reason"])

        with self.assertRaises(ValueError):
            local_agents.apply_model_effort(claude_cmd, model="bad model;rm")
        with self.assertRaises(ValueError):
            local_agents.apply_model_effort(
                claude_cmd, effort="impossible")

    def test_model_effort_on_new_declared_agent_templates(self):
        gemini_cmd = local_agents._command(
            local_agents._CANDIDATES[2]["command"], "/tmp/bin/gemini")
        gemini = local_agents.apply_model_effort(
            gemini_cmd, model="gemini-2.5-pro", effort="high")
        self.assertTrue(gemini["supported"])
        self.assertTrue(gemini["modelApplied"])
        self.assertFalse(gemini["effortApplied"])
        self.assertIn("--model gemini-2.5-pro", gemini["command"])
        self.assertEqual(gemini["ignored"].get("effort"), "high")
        self.assertEqual(
            local_agents.permission_command(gemini["command"], "full"),
            gemini["command"])

        opencode_cmd = local_agents._command(
            local_agents._CANDIDATES[3]["command"], "/tmp/bin/opencode")
        opencode = local_agents.apply_model_effort(
            opencode_cmd, model="openai/gpt-5")
        self.assertTrue(opencode["modelApplied"])
        self.assertIn("opencode run --model openai/gpt-5", opencode["command"])

    def test_detect_skips_missing_binaries(self):
        original = local_agents._search_path
        try:
            local_agents._search_path = lambda binary: ""
            self.assertEqual(local_agents.detect(force=True), [])
        finally:
            local_agents._search_path = original

    def test_pick_folder_unsupported_off_macos(self):
        original = local_agents.sys.platform
        try:
            local_agents.sys.platform = "linux"
            result = local_agents.pick_folder()
        finally:
            local_agents.sys.platform = original
        self.assertFalse(result["supported"])
        self.assertNotIn("path", result)

    def test_pick_folder_success_and_cancel(self):
        original_platform = local_agents.sys.platform
        original_run = local_agents.subprocess.run
        try:
            local_agents.sys.platform = "darwin"
            local_agents.subprocess.run = lambda *a, **k: SimpleNamespace(
                returncode=0, stdout="/tmp/demo/\n", stderr="")
            self.assertEqual(local_agents.pick_folder()["path"], "/tmp/demo/")
            local_agents.subprocess.run = lambda *a, **k: SimpleNamespace(
                returncode=1, stdout="", stderr="execution error: User canceled. (-128)")
            self.assertTrue(local_agents.pick_folder()["cancelled"])
        finally:
            local_agents.sys.platform = original_platform
            local_agents.subprocess.run = original_run

    def test_provider_switch_rewrites_claude_codex_and_rejects_unsupported(self):
        claude_cmd = local_agents._command(
            local_agents._CANDIDATES[0]["command"], "/tmp/agents/claude")
        to_codex = local_agents.configure_agent_command(
            claude_cmd, provider_id="openai", model="gpt-5-codex",
            effort="xhigh", permission_mode="auto-edits",
            strict=True, provider_switch=True)
        self.assertEqual(to_codex["agentKind"], "codex")
        self.assertEqual(to_codex["previousAgentKind"], "claude")
        self.assertTrue(to_codex["providerSwitched"])
        self.assertTrue(to_codex["providerApplied"])
        self.assertTrue(to_codex["modelApplied"])
        self.assertTrue(to_codex["effortApplied"])
        self.assertIn("/tmp/agents/codex exec", to_codex["command"])
        self.assertIn("--model gpt-5-codex", to_codex["command"])
        self.assertIn('model_reasoning_effort="xhigh"', to_codex["command"])

        back_to_claude = local_agents.configure_agent_command(
            to_codex["command"], provider_id="anthropic",
            model="claude-opus-4-1", effort="max", permission_mode="supervised",
            strict=True, provider_switch=True)
        self.assertEqual(back_to_claude["agentKind"], "claude")
        self.assertTrue(back_to_claude["providerSwitched"])
        self.assertIn("/tmp/agents/claude", back_to_claude["command"])
        self.assertIn("--model claude-opus-4-1", back_to_claude["command"])
        self.assertIn("--effort max", back_to_claude["command"])
        self.assertIn("--permission-mode manual", back_to_claude["command"])

        with self.assertRaises(ValueError) as unsupported_provider:
            local_agents.configure_agent_command(
                claude_cmd, provider_id="not-a-provider",
                model="x", strict=True, provider_switch=True)
        self.assertIn("no built-in local agent", str(unsupported_provider.exception))

        with self.assertRaises(ValueError) as unsupported_effort:
            local_agents.configure_agent_command(
                claude_cmd, provider_id="openai", model="gpt-5-codex",
                effort="max", strict=True, provider_switch=True)
        self.assertIn("not supported", str(unsupported_effort.exception))

        with self.assertRaises(ValueError) as custom_switch:
            local_agents.configure_agent_command(
                "python3 /tmp/custom-worker.py", provider_id="codex",
                model="gpt-5-codex", strict=True, provider_switch=True)
        self.assertIn("custom agent command", str(custom_switch.exception))
        caps = local_agents.provider_capabilities("openai")
        self.assertTrue(caps["known"])
        self.assertEqual(caps["agent"], "codex")

    def test_provider_command_builder_supports_coordinator_role(self):
        built = local_agents.command_for_provider(
            "anthropic", model="claude-sonnet-4-5", effort="high",
            role="coordinator", executable="/tmp/agents/claude")
        self.assertIn("/tmp/agents/claude", built["command"])
        self.assertIn("--output-format stream-json", built["command"])
        self.assertIn("--model claude-sonnet-4-5", built["command"])
        self.assertIn("--effort high", built["command"])
        self.assertTrue(built["modelApplied"])
        codex = local_agents.command_for_provider(
            "openai", model="gpt-5-codex", effort="xhigh",
            role="coordinator", executable="/tmp/agents/codex")
        self.assertIn("codex exec", codex["command"])
        self.assertIn('model_reasoning_effort="xhigh"', codex["command"])


if __name__ == "__main__":
    unittest.main()
