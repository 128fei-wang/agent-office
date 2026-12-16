#!/usr/bin/env python3
"""Real bridge/fake-CLI tests for persistent coordinator agent sessions."""
from __future__ import annotations

import json
import os
import secrets
import shlex
import signal
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from urllib.request import ProxyHandler, build_opener


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import agent_sessions  # noqa: E402
import local_agents  # noqa: E402
import session_host as host  # noqa: E402


BRIDGE = ROOT / "bridge.py"
OPENER = build_opener(ProxyHandler({}))


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def wait_until(predicate, timeout=15.0, interval=0.1, message="condition"):
    deadline = time.monotonic() + timeout
    last_error = None
    while time.monotonic() < deadline:
        try:
            value = predicate()
            if value:
                return value
        except Exception as exc:  # noqa: BLE001 - preserve the failure cause
            last_error = exc
        time.sleep(interval)
    if last_error is not None:
        raise AssertionError("%s: %r" % (message, last_error))
    raise AssertionError("timed out waiting for " + message)


class AgentSessionsUnitTest(unittest.TestCase):
    CODEX_THREAD_ID = "12345678-1234-4234-9234-123456789abc"

    def _claude_command(self):
        return local_agents._command(
            local_agents._CANDIDATES[0]["coordinatorCommand"],
            "/tmp/agents/claude",
        )

    def _codex_command(self):
        return local_agents._command(
            local_agents._CANDIDATES[1]["coordinatorCommand"],
            "/tmp/agents/codex",
        )

    def test_detect_and_extract_claude_stream_json(self):
        command = self._claude_command()
        self.assertEqual(agent_sessions.detect_kind(command), "claude")
        self.assertEqual(
            agent_sessions.detect_kind(
                shlex.join([sys.executable, "custom.py"])),
            "",
        )
        output = "\n".join([
            "banner without json",
            '{"type":"system","subtype":"init","session_id":"SESS-ABC"}',
            '{"type":"assistant","message":{"content":[]}}',
            '{"type":"result","result":"done","session_id":"SESS-ABC"}',
            '{"type":"result","result":"truncated',
        ])
        self.assertEqual(
            agent_sessions.extract_session_id("claude", output),
            "SESS-ABC",
        )
        adapter = agent_sessions.get_adapter("claude")
        self.assertEqual(adapter.kind, "claude")
        self.assertEqual(adapter.extract_session_id(output), "SESS-ABC")

    def test_extract_prefers_new_id_and_rejects_bad_or_huge_output(self):
        output = (
            "{" + ("x" * 1_500_000) + "}\n"
            '{"session_id":"OLD-1234"}\n'
            '{"session_id":"NEW-5678"}\n'
        )
        self.assertEqual(
            agent_sessions.extract_session_id(
                "claude", output, old_session_id="OLD-1234"),
            "NEW-5678",
        )
        self.assertEqual(
            agent_sessions.extract_session_id(
                "claude", '{"session_id":"$(touch /tmp/pwned)"}'),
            "",
        )
        self.assertEqual(
            agent_sessions.extract_session_id(
                "claude", '{"session_id":"bad;rm -rf /"}'),
            "",
        )
        self.assertEqual(
            agent_sessions.extract_session_id("unknown", output),
            "",
        )

    def test_build_resume_command_is_shell_safe_and_keeps_template_shape(self):
        command = self._claude_command()
        resume = agent_sessions.build_resume_command(
            "claude", command, "SESS-ABC")
        self.assertTrue(resume)
        tokens = shlex.split(resume, posix=True)
        index = tokens.index("--resume")
        self.assertEqual(tokens[index + 1], "SESS-ABC")
        self.assertIn("$AGENT_OFFICE_PROMPT", tokens)
        self.assertEqual(
            local_agents.agent_kind(resume, allow_coordinator=True),
            "claude",
        )
        self.assertEqual(
            agent_sessions.build_resume_command(
                "claude", command, "$(touch /tmp/pwned);rm"),
            "",
        )
        custom = shlex.join([sys.executable, "custom.py"])
        self.assertEqual(
            agent_sessions.build_resume_command(
                "claude", custom, "SESS-ABC"),
            "",
        )

    def test_session_invalid_error_is_conservative(self):
        self.assertTrue(agent_sessions.session_invalid_error(
            "claude", "No conversation found with session ID: SESS-ABC"))
        self.assertTrue(agent_sessions.session_invalid_error(
            "claude", "ERROR: session not found"))
        self.assertTrue(agent_sessions.session_invalid_error(
            "claude", "Invalid session id provided"))
        self.assertTrue(agent_sessions.session_invalid_error(
            "claude", "claude --resume failed"))
        self.assertTrue(agent_sessions.session_invalid_error(
            "codex", "Error: thread not found: 12345678-1234"))
        self.assertTrue(agent_sessions.session_invalid_error(
            "codex", "Error: invalid thread id"))
        self.assertTrue(agent_sessions.session_invalid_error(
            "codex", "Error: no rollout found for thread id: 12345678-1234"))
        self.assertFalse(agent_sessions.session_invalid_error(
            "claude", "ordinary task failed: tests failed"))
        self.assertFalse(agent_sessions.session_invalid_error(
            "claude", "failed to resume upload after network outage"))
        self.assertFalse(agent_sessions.session_invalid_error(
            "claude", "permission denied for Bash"))
        self.assertFalse(agent_sessions.session_invalid_error(
            "codex", "ordinary task failed: tests failed"))
        self.assertFalse(agent_sessions.session_invalid_error(
            "unknown", "No conversation found"))

    def test_codex_and_template_capabilities_are_explicit(self):
        self.assertTrue(agent_sessions.resume_supported("claude"))
        self.assertTrue(agent_sessions.resume_supported("codex"))
        self.assertFalse(agent_sessions.resume_supported("gemini"))
        codex_cmd = self._codex_command()
        self.assertIn("--json", shlex.split(codex_cmd, posix=True))
        resume = agent_sessions.build_resume_command(
            "codex", codex_cmd, "thread-1234")
        self.assertTrue(resume)
        tokens = shlex.split(resume, posix=True)
        self.assertIn("resume", tokens)
        self.assertLess(
            tokens.index("resume"), tokens.index("thread-1234"))
        self.assertEqual(
            agent_sessions.extract_session_id(
                "codex",
                '{"type":"thread.started","thread_id":"thread-1234"}',
            ),
            "thread-1234",
        )
        claude = local_agents._CANDIDATES[0]
        codex = local_agents._CANDIDATES[1]
        self.assertNotIn(
            "--no-session-persistence", claude["coordinatorCommand"])
        self.assertIn(
            "--no-session-persistence", claude["command"])
        self.assertIn("--json", codex["coordinatorCommand"])
        self.assertNotIn("--no-session-persistence", codex["coordinatorCommand"])

    def test_extract_codex_thread_started_jsonl_is_bounded_and_strict(self):
        valid = self.CODEX_THREAD_ID
        other = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
        output = "\n".join([
            "OpenAI Codex banner",
            '{"type":"thread.started","thread_id":"truncated',
            "{" + ("x" * 600_000) + "}",
            '{"type":"thread.started","thread_id":"bad;rm -rf /"}',
            json.dumps({
                "type": "thread.started",
                "thread_id": valid,
            }),
            json.dumps({"type": "turn.started"}),
            json.dumps({
                "type": "item.completed",
                "item": {
                    "id": "item_1",
                    "type": "agent_message",
                    "text": "OK",
                },
            }),
            json.dumps({"type": "turn.completed"}),
        ])
        self.assertEqual(
            agent_sessions.extract_session_id("codex", output),
            valid,
        )
        adapter = agent_sessions.get_adapter("codex")
        self.assertEqual(adapter.extract_session_id(output), valid)
        rotated = (
            json.dumps({"type": "thread.started", "thread_id": valid}) +
            "\n" +
            json.dumps({"type": "thread.started", "thread_id": other})
        )
        self.assertEqual(
            agent_sessions.extract_session_id(
                "codex", rotated, old_session_id=valid),
            other,
        )
        for bad in (
                "$(touch /tmp/pwned)",
                "bad;rm -rf /",
                "A" * 201,
                "----",
                12345678):
            with self.subTest(session_id=bad):
                self.assertEqual(
                    agent_sessions.extract_session_id(
                        "codex",
                        json.dumps({
                            "type": "thread.started",
                            "thread_id": bad,
                        }),
                    ),
                    "",
                )

    def test_build_codex_resume_command_preserves_flags_and_order(self):
        session_id = self.CODEX_THREAD_ID
        base = local_agents.command_for_provider(
            "openai",
            model="gpt-5-codex",
            effort="low",
            role="coordinator",
            executable="/tmp/bin/codex",
        )["command"]
        base = base.replace(
            '"$AGENT_OFFICE_PROMPT"',
            '--skip-git-repo-check "$AGENT_OFFICE_PROMPT"',
        )
        resume = agent_sessions.build_resume_command(
            "codex", base, session_id)
        self.assertTrue(resume)
        tokens = shlex.split(resume, posix=True)
        self.assertEqual(tokens[:2], ["/tmp/bin/codex", "exec"])
        resume_index = tokens.index("resume")
        sandbox_index = tokens.index("--sandbox")
        session_index = tokens.index(session_id)
        prompt_index = tokens.index("$AGENT_OFFICE_PROMPT")
        self.assertLess(sandbox_index, resume_index)
        self.assertLess(resume_index, session_index)
        self.assertLess(session_index, prompt_index)
        self.assertEqual(tokens[session_index - 1], "--")
        self.assertEqual(prompt_index, len(tokens) - 1)
        self.assertEqual(tokens[sandbox_index + 1], "workspace-write")
        for required in (
                "--json",
                "--model",
                "gpt-5-codex",
                "-c",
                'model_reasoning_effort="low"',
                "sandbox_workspace_write.network_access=true",
                "--skip-git-repo-check"):
            self.assertIn(required, tokens)
            self.assertGreater(tokens.index(required), resume_index)
        self.assertEqual(
            local_agents.agent_kind(resume, allow_coordinator=True),
            "codex",
        )
        self.assertEqual(
            agent_sessions.build_resume_command("codex", resume, session_id),
            "",
        )
        bypass = base.replace(
            "--sandbox workspace-write",
            "--dangerously-bypass-approvals-and-sandbox",
        )
        bypass_resume = agent_sessions.build_resume_command(
            "codex", bypass, session_id)
        bypass_tokens = shlex.split(bypass_resume, posix=True)
        self.assertNotIn("--sandbox", bypass_tokens)
        bypass_index = bypass_tokens.index(
            "--dangerously-bypass-approvals-and-sandbox")
        self.assertLess(bypass_tokens.index("resume"), bypass_index)
        self.assertLess(bypass_index, bypass_tokens.index(session_id))
        for bad in (
                "$(touch /tmp/pwned);rm",
                "bad;rm -rf /",
                "A" * 201,
                "----"):
            self.assertEqual(
                agent_sessions.build_resume_command(
                    "codex", base, bad),
                "",
            )
        option_like = agent_sessions.build_resume_command(
            "codex", base, "--last")
        option_tokens = shlex.split(option_like, posix=True)
        self.assertEqual(option_tokens[option_tokens.index("--last") - 1], "--")
        self.assertEqual(
            agent_sessions.build_resume_command(
                "codex",
                shlex.join([sys.executable, "custom.py"]),
                session_id,
            ),
            "",
        )


class CoordinatorSessionResumeTest(unittest.TestCase):
    def setUp(self):
        self._temp = tempfile.TemporaryDirectory(
            prefix="ao-coord-session-resume-")
        self.root = Path(self._temp.name)
        self.state = self.root / "state"
        self.state.mkdir()
        self.session_state = self.state / "session-host"
        self.fake_bin = self.root / "bin"
        self.fake_bin.mkdir()
        self.fake_config = self.root / "fake-claude-config.json"
        self.fake_log = self.root / "fake-claude-calls.jsonl"
        self.fake_counter = self.root / "fake-claude-counter.txt"
        self.fake_lock = self.root / "fake-claude.lock"
        self.fake_codex_config = self.root / "fake-codex-config.json"
        self.fake_codex_log = self.root / "fake-codex-calls.jsonl"
        self.fake_codex_counter = self.root / "fake-codex-counter.txt"
        self.fake_codex_lock = self.root / "fake-codex.lock"
        self._write_fake_cli()
        self._write_fake_codex_cli()
        self._set_fake_calls([])
        self._set_fake_codex_calls([])
        self.browser_token = secrets.token_hex(32)
        token_path = self.state / "browser-session.token"
        token_path.write_text(self.browser_token + "\n", encoding="utf-8")
        token_path.chmod(0o600)
        (self.state / "providers.json").write_text("{}", encoding="utf-8")
        self.repo = self._make_repo()
        self.procs = []
        self.bridge_logs = []
        self.daemon_pids = set()

    def tearDown(self):
        cleanup_errors = []
        self._remember_daemon_pid()
        for proc in list(self.procs):
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    try:
                        proc.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        cleanup_errors.append(
                            RuntimeError("bridge process did not exit"))
        for handle in self.bridge_logs:
            try:
                handle.close()
            except OSError:
                pass
        self._remember_daemon_pid()
        try:
            listing = host.list_sessions(
                state_dir=self.session_state,
                include_released=True,
                autostart=False,
            )
        except Exception:
            listing = {"sessions": []}
        for session in listing.get("sessions") or []:
            liveness = session.get("liveness") or {}
            if (session.get("status") in host.ACTIVE_STATUSES or
                    liveness.get("groupAlive")):
                try:
                    host.stop_session(
                        session["id"],
                        reason="test_cleanup",
                        grace_seconds=0.25,
                        state_dir=self.session_state,
                        autostart=False,
                    )
                except host.SessionHostError:
                    pass
        try:
            host.shutdown_daemon(state_dir=self.session_state)
        except Exception:
            pass
        for pid in list(self.daemon_pids):
            if host._pid_alive(pid):
                try:
                    os.kill(pid, signal.SIGTERM)
                except OSError:
                    pass
        try:
            wait_until(
                lambda: not any(
                    host._pid_alive(pid) for pid in self.daemon_pids),
                timeout=4.0,
                interval=0.05,
                message="session host daemon cleanup",
            )
        except AssertionError as exc:
            cleanup_errors.append(exc)
        sessions_dir = self.session_state / "sessions"
        for metadata_path in (
                sessions_dir.glob("*.json")
                if sessions_dir.is_dir() else []):
            meta = host._read_json_file(metadata_path)
            if not isinstance(meta, dict):
                continue
            pgid = host._positive_int(meta.get("pgid"))
            if pgid and host._group_alive(pgid):
                try:
                    os.killpg(pgid, signal.SIGKILL)
                except OSError:
                    pass
                cleanup_errors.append(
                    RuntimeError("session process group survived cleanup"))
        self._temp.cleanup()
        if cleanup_errors:
            raise cleanup_errors[0]

    def _write_fake_cli(self):
        script = self.fake_bin / "claude"
        script.write_text(
            "#!/usr/bin/env python3\n"
            "import fcntl, json, os, signal, sys, time\n"
            "from pathlib import Path\n"
            "config_path = Path(%r)\n" % str(self.fake_config) +
            "log_path = Path(%r)\n" % str(self.fake_log) +
            "counter_path = Path(%r)\n" % str(self.fake_counter) +
            "lock_path = Path(%r)\n" % str(self.fake_lock) +
            "\n"
            "argv = sys.argv[1:]\n"
            "if '--version' in argv:\n"
            "    print('fake-claude 1.2.3')\n"
            "    raise SystemExit(0)\n"
            "\n"
            "def resume_value(items):\n"
            "    for index, value in enumerate(items):\n"
            "        if value in ('--resume', '-r') and index + 1 < len(items):\n"
            "            return value, items[index + 1]\n"
            "    return '', ''\n"
            "\n"
            "with lock_path.open('a+') as lock:\n"
            "    fcntl.flock(lock.fileno(), fcntl.LOCK_EX)\n"
            "    try:\n"
            "        index = int(counter_path.read_text() or '0') if counter_path.exists() else 0\n"
            "        counter_path.write_text(str(index + 1))\n"
            "        config = json.loads(config_path.read_text() or '{}')\n"
            "        calls = config.get('calls') or []\n"
            "        entry = calls[index] if index < len(calls) else {}\n"
            "        flag, resumed_id = resume_value(argv)\n"
            "        record = {\n"
            "            'index': index,\n"
            "            'argv': argv,\n"
            "            'resumeFlag': flag,\n"
            "            'resumeId': resumed_id,\n"
            "            'prompt': os.environ.get('AGENT_OFFICE_PROMPT', ''),\n"
            "        }\n"
            "        with log_path.open('a', encoding='utf-8') as handle:\n"
            "            handle.write(json.dumps(record, ensure_ascii=False) + '\\n')\n"
            "    finally:\n"
            "        fcntl.flock(lock.fileno(), fcntl.LOCK_UN)\n"
            "\n"
            "if entry.get('ignoreSigterm'):\n"
            "    signal.signal(signal.SIGTERM, signal.SIG_IGN)\n"
            "before = float(entry.get('sleepBefore') or 0)\n"
            "if before:\n"
            "    time.sleep(before)\n"
            "session_id = entry.get('sessionId') or resumed_id\n"
            "if entry.get('emitInit', True) and session_id:\n"
            "    print(json.dumps({\n"
            "        'type': 'system',\n"
            "        'subtype': 'init',\n"
            "        'session_id': session_id,\n"
            "    }), flush=True)\n"
            "extra = entry.get('stdout') or ''\n"
            "if extra:\n"
            "    print(extra, flush=True)\n"
            "sleep_after = float(entry.get('sleep') or 0)\n"
            "if sleep_after:\n"
            "    time.sleep(sleep_after)\n"
            "error = entry.get('error') or ''\n"
            "if error:\n"
            "    print(error, file=sys.stderr, flush=True)\n"
            "exit_code = int(entry.get('exit', 0))\n"
            "if 'result' in entry:\n"
            "    result = entry.get('result')\n"
            "    print(json.dumps({\n"
            "        'type': 'result',\n"
            "        'subtype': 'error' if exit_code else 'success',\n"
            "        'is_error': bool(exit_code),\n"
            "        'session_id': session_id,\n"
            "        'result': result,\n"
            "    }), flush=True)\n"
            "raise SystemExit(exit_code)\n",
            encoding="utf-8",
        )
        script.chmod(0o755)

    def _write_fake_codex_cli(self):
        script = self.fake_bin / "codex"
        script.write_text(
            "#!/usr/bin/env python3\n"
            "import fcntl, json, os, signal, sys, time\n"
            "from pathlib import Path\n"
            "config_path = Path(%r)\n" % str(self.fake_codex_config) +
            "log_path = Path(%r)\n" % str(self.fake_codex_log) +
            "counter_path = Path(%r)\n" % str(self.fake_codex_counter) +
            "lock_path = Path(%r)\n" % str(self.fake_codex_lock) +
            "\n"
            "argv = sys.argv[1:]\n"
            "if '--version' in argv:\n"
            "    print('fake-codex 0.177.4')\n"
            "    raise SystemExit(0)\n"
            "resume_index = argv.index('resume') if 'resume' in argv else -1\n"
            "if resume_index >= 0:\n"
            "    trailing = argv[resume_index + 1:]\n"
            "    if any(token == '--sandbox' or\n"
            "           token.startswith('--sandbox=') for token in trailing):\n"
            "        print(\"error: unexpected argument '--sandbox' found\",\n"
            "              file=sys.stderr, flush=True)\n"
            "        raise SystemExit(2)\n"
            "\n"
            "def resume_positionals(items):\n"
            "    values = {'-c', '--config', '-m', '--model', '--remote',\n"
            "              '--remote-auth-token-env', '--env', '--output-schema',\n"
            "              '--thread-source', '--cyber-access-program', '-o',\n"
            "              '--output-last-message', '-i', '--image'}\n"
            "    out = []\n"
            "    index = 0\n"
            "    while index < len(items):\n"
            "        token = items[index]\n"
            "        if token == '--':\n"
            "            out.extend(items[index + 1:])\n"
            "            break\n"
            "        if token.startswith('-'):\n"
            "            if '=' not in token and token in values:\n"
            "                index += 2\n"
            "            else:\n"
            "                index += 1\n"
            "            continue\n"
            "        out.append(token)\n"
            "        index += 1\n"
            "    return out\n"
            "\n"
            "resume_id = ''\n"
            "if resume_index >= 0:\n"
            "    positionals = resume_positionals(argv[resume_index + 1:])\n"
            "    resume_id = positionals[0] if positionals else ''\n"
            "prompt = argv[-1] if argv else ''\n"
            "with lock_path.open('a+') as lock:\n"
            "    fcntl.flock(lock.fileno(), fcntl.LOCK_EX)\n"
            "    try:\n"
            "        index = int(counter_path.read_text() or '0') if counter_path.exists() else 0\n"
            "        counter_path.write_text(str(index + 1))\n"
            "        config = json.loads(config_path.read_text() or '{}')\n"
            "        calls = config.get('calls') or []\n"
            "        entry = calls[index] if index < len(calls) else {}\n"
            "        record = {\n"
            "            'index': index,\n"
            "            'argv': argv,\n"
            "            'resumeIndex': resume_index,\n"
            "            'resumeId': resume_id,\n"
            "            'prompt': prompt,\n"
            "            'envPrompt': os.environ.get('AGENT_OFFICE_PROMPT', ''),\n"
            "        }\n"
            "        with log_path.open('a', encoding='utf-8') as handle:\n"
            "            handle.write(json.dumps(record, ensure_ascii=False) + '\\n')\n"
            "    finally:\n"
            "        fcntl.flock(lock.fileno(), fcntl.LOCK_UN)\n"
            "\n"
            "if entry.get('ignoreSigterm'):\n"
            "    signal.signal(signal.SIGTERM, signal.SIG_IGN)\n"
            "before = float(entry.get('sleepBefore') or 0)\n"
            "if before:\n"
            "    time.sleep(before)\n"
            "thread_id = entry.get('threadId') or resume_id\n"
            "if entry.get('emitThreadStarted', True) and thread_id:\n"
            "    print(json.dumps({\n"
            "        'type': 'thread.started',\n"
            "        'thread_id': thread_id,\n"
            "    }), flush=True)\n"
            "if entry.get('emitTurnStarted', True):\n"
            "    print(json.dumps({'type': 'turn.started'}), flush=True)\n"
            "extra = entry.get('stdout') or ''\n"
            "if extra:\n"
            "    print(extra, flush=True)\n"
            "message = entry.get('message')\n"
            "if message is not None:\n"
            "    print(json.dumps({\n"
            "        'type': 'item.completed',\n"
            "        'item': {\n"
            "            'id': 'item_1',\n"
            "            'type': 'agent_message',\n"
            "            'text': message,\n"
            "        },\n"
            "    }), flush=True)\n"
            "sleep_message = float(entry.get('sleepAfterMessage') or 0)\n"
            "if sleep_message:\n"
            "    time.sleep(sleep_message)\n"
            "if entry.get('emitTurnCompleted', True):\n"
            "    print(json.dumps({'type': 'turn.completed'}), flush=True)\n"
            "sleep_after = float(entry.get('sleep') or 0)\n"
            "if sleep_after:\n"
            "    time.sleep(sleep_after)\n"
            "error = entry.get('error') or ''\n"
            "if error:\n"
            "    print(error, file=sys.stderr, flush=True)\n"
            "raise SystemExit(int(entry.get('exit', 0)))\n",
            encoding="utf-8",
        )
        script.chmod(0o755)

    def _set_fake_calls(self, calls):
        self.fake_config.write_text(
            json.dumps({"calls": calls}, ensure_ascii=False),
            encoding="utf-8",
        )
        for path in (self.fake_log, self.fake_counter):
            try:
                path.unlink()
            except FileNotFoundError:
                pass

    def _set_fake_codex_calls(self, calls):
        self.fake_codex_config.write_text(
            json.dumps({"calls": calls}, ensure_ascii=False),
            encoding="utf-8",
        )
        for path in (self.fake_codex_log, self.fake_codex_counter):
            try:
                path.unlink()
            except FileNotFoundError:
                pass

    def _cli_calls(self):
        if not self.fake_log.exists():
            return []
        return [
            json.loads(line)
            for line in self.fake_log.read_text(
                encoding="utf-8").splitlines()
            if line.strip()
        ]

    def _codex_calls(self):
        if not self.fake_codex_log.exists():
            return []
        return [
            json.loads(line)
            for line in self.fake_codex_log.read_text(
                encoding="utf-8").splitlines()
            if line.strip()
        ]

    def _make_repo(self):
        repo = self.root / "repo"
        repo.mkdir()
        subprocess.run(["git", "init", "-q", str(repo)], check=True)
        subprocess.run(
            ["git", "-C", str(repo), "config", "user.name",
             "Coordinator Test"],
            check=True,
        )
        subprocess.run(
            ["git", "-C", str(repo), "config", "user.email",
             "coord@example.test"],
            check=True,
        )
        (repo / "README.md").write_text("base\n", encoding="utf-8")
        subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True)
        subprocess.run(
            ["git", "-C", str(repo), "commit", "-qm", "base"], check=True)
        return repo

    def _bridge_env(self, extra=None):
        env = dict(os.environ)
        for key in (
                "AGENT_OFFICE_SESSION_HOST_DIR",
                "AGENT_OFFICE_SESSION_HOST_NO_AUTOSTART",
                "BRIDGE_TOKEN",
                "AGENT_OFFICE_BRIDGE_URL"):
            env.pop(key, None)
        env.update({
            "PYTHONDONTWRITEBYTECODE": "1",
            "BRIDGE_STATE_DIR": str(self.state),
            "BRIDGE_STATE": str(self.state / "bridge-state.json"),
            "BRIDGE_PROVIDERS": str(self.state / "providers.json"),
            "AO_SESSION_HOST_IDLE_EXIT": "5",
            "AGENT_OFFICE_SESSION_STOP_GRACE": "0.25",
            "PATH": str(self.fake_bin) + os.pathsep +
                    str(env.get("PATH") or ""),
        })
        if extra:
            env.update(extra)
        return env

    def _start_bridge(self, extra_env=None, port=None):
        if port is None:
            port = free_port()
        base = "http://127.0.0.1:%d" % port
        env = self._bridge_env({
            "AGENT_OFFICE_BRIDGE_URL": base,
            **(extra_env or {}),
        })
        log_handle = (
            self.root / ("bridge-%d-%s.log" % (port, secrets.token_hex(3)))
        ).open("w", encoding="utf-8")
        self.bridge_logs.append(log_handle)
        proc = subprocess.Popen(
            [sys.executable, "-I", str(BRIDGE), "--port", str(port)],
            cwd=str(self.root),
            env=env,
            stdout=log_handle,
            stderr=subprocess.STDOUT,
        )
        self.procs.append(proc)

        def healthy():
            try:
                with OPENER.open(base + "/health", timeout=1.0) as response:
                    return response.status == 200
            except Exception:
                return False

        try:
            wait_until(healthy, timeout=30.0, message="bridge health")
        except Exception:
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=5)
            raise
        self.base = base
        self.port = port
        return proc, base

    def _request(self, base, path, method="GET", body=None, timeout=20.0):
        data = None if body is None else json.dumps(body).encode("utf-8")
        request = urllib.request.Request(
            base + path,
            data=data,
            method=method,
            headers={
                "Content-Type": "application/json",
                "Origin": "http://127.0.0.1:5173",
                "X-Agent-Office-Session": self.browser_token,
            },
        )
        try:
            with OPENER.open(request, timeout=timeout) as response:
                raw = response.read().decode("utf-8")
                return response.status, (
                    json.loads(raw) if raw.startswith(("{", "[")) else raw)
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode("utf-8")
            return exc.code, (
                json.loads(raw) if raw.startswith(("{", "[")) else raw)

    def _create_run(
            self, base, objective="session resume", provider="claude",
            model="claude-sonnet-test", effort="low", coordinator_cmd=""):
        status, workspace = self._request(
            base,
            "/code/workspaces",
            "POST",
            {"path": str(self.repo), "name": objective},
        )
        self.assertEqual(status, 201, workspace)
        body = {
            "objective": objective,
            "workspaceId": workspace["workspace"]["id"],
            "coordinatorAgent": "coordinator",
            "workerCmd": "true",
        }
        if coordinator_cmd:
            body["coordinatorCmd"] = coordinator_cmd
        else:
            body.update({
                "coordinatorProviderId": provider,
                "coordinatorModel": model,
                "coordinatorEffort": effort,
            })
        status, created = self._request(
            base, "/orchestration/runs", "POST", body)
        self.assertEqual(status, 201, created)
        return created["run"]["id"]

    def _snapshot(self, base, run_id):
        status, snapshot = self._request(
            base, "/orchestration/runs/%s?diff=0" % run_id)
        self.assertEqual(status, 200, snapshot)
        return snapshot

    def _wait_turns(self, base, run_id, turns, timeout=20.0):
        def settled():
            snapshot = self._snapshot(base, run_id)
            run = snapshot["run"]
            if (run.get("coordinatorStatus") == "idle" and
                    run.get("coordinatorTurns") == turns and
                    not run.get("coordinatorSessionActive")):
                return snapshot
            return None

        return wait_until(
            settled, timeout=timeout,
            message="coordinator turns=%s" % turns,
        )

    def _send(self, base, run_id, text, mode="immediate"):
        status, sent = self._request(
            base,
            "/orchestration/runs/%s/send" % run_id,
            "POST",
            {
                "target": "coordinator",
                "mode": mode,
                "text": text,
            },
        )
        self.assertIn(status, (200, 202), sent)
        return sent["message"]["id"]

    def _wait_delivered(self, base, run_id, message_id, turns, timeout=20.0):
        def delivered():
            snapshot = self._wait_turns(base, run_id, turns, timeout=timeout)
            row = next(
                (item for item in snapshot.get("queue") or []
                 if item.get("id") == message_id),
                None,
            )
            if row and row.get("status") == "delivered":
                return snapshot
            return None

        return wait_until(
            delivered, timeout=timeout,
            message="delivered coordinator message",
        )

    def _patch_run(self, base, run_id, body):
        status, updated = self._request(
            base,
            "/orchestration/runs/%s" % run_id,
            "PATCH",
            body,
        )
        self.assertEqual(status, 200, updated)
        return updated

    def _log_text(self, run_id, suffix=".log"):
        return (
            self.state / "orchestration-coordinator" /
            (run_id + suffix)
        ).read_text(encoding="utf-8")

    def _remember_daemon_pid(self):
        info = host._load_daemon_info(self.session_state)
        if info and host._pid_alive(info["pid"]):
            self.daemon_pids.add(int(info["pid"]))

    def test_first_turn_fresh_then_second_turn_resumes_same_session(self):
        self._set_fake_calls([
            {"sessionId": "SESS-ABC", "result": "first done"},
            {"sessionId": "SESS-ABC", "result": "second done"},
        ])
        _, base = self._start_bridge()
        run_id = self._create_run(base)
        snapshot = self._wait_turns(base, run_id, 1)
        first = snapshot["run"]
        self.assertEqual(first.get("coordinatorError"), "")
        self.assertEqual(first.get("coordinatorAgentSessionId"), "SESS-ABC")
        self.assertEqual(first.get("coordinatorAgentSessionKind"), "claude")
        self.assertEqual(
            first.get("coordinatorAgentSessionProviderId"), "claude")
        self.assertEqual(
            first.get("coordinatorAgentSessionModel"),
            "claude-sonnet-test",
        )
        self.assertEqual(
            first.get("coordinatorAgentSessionEffort"), "low")
        self.assertTrue(first.get("coordinatorAgentSessionUpdatedAt"))
        self.assertFalse(first.get("coordinatorAgentSessionResumed"))
        self.assertNotIn("coordinatorToken", first)
        self.assertIn("resumed=no", self._log_text(run_id))
        calls = self._cli_calls()
        self.assertEqual(len(calls), 1, calls)
        self.assertNotIn("--resume", calls[0]["argv"])
        self.assertIn("first done", self._log_text(run_id, "-thread.md"))

        message_id = self._send(base, run_id, "continue once")
        snapshot = self._wait_delivered(base, run_id, message_id, 2)
        second = snapshot["run"]
        self.assertEqual(second.get("coordinatorError"), "")
        self.assertEqual(second.get("coordinatorTurns"), 2)
        self.assertEqual(
            second.get("coordinatorAgentSessionId"), "SESS-ABC")
        self.assertTrue(second.get("coordinatorAgentSessionResumed"))
        self.assertIn("resumed=yes", self._log_text(run_id))
        calls = self._cli_calls()
        self.assertEqual(len(calls), 2, calls)
        argv = calls[1]["argv"]
        self.assertIn("--resume", argv)
        resume_index = argv.index("--resume")
        self.assertEqual(argv[resume_index + 1], "SESS-ABC")
        self.assertIn("second done", self._log_text(run_id, "-thread.md"))

    def test_provider_model_or_effort_change_starts_fresh_session(self):
        self._set_fake_calls([
            {"sessionId": "SESS-A", "result": "one"},
            {"sessionId": "SESS-B", "result": "two"},
            {"sessionId": "SESS-C", "result": "three"},
            {"sessionId": "SESS-D", "result": "four"},
        ])
        _, base = self._start_bridge()
        run_id = self._create_run(
            base,
            model="claude-sonnet-test",
            effort="low",
        )
        first = self._wait_turns(base, run_id, 1)["run"]
        self.assertEqual(first.get("coordinatorAgentSessionId"), "SESS-A")

        self._patch_run(base, run_id, {
            "coordinatorModel": "claude-opus-test",
        })
        message_id = self._send(base, run_id, "model changed")
        second = self._wait_delivered(base, run_id, message_id, 2)["run"]
        self.assertEqual(second.get("coordinatorAgentSessionId"), "SESS-B")
        self.assertEqual(
            second.get("coordinatorAgentSessionModel"),
            "claude-opus-test",
        )
        self.assertFalse(second.get("coordinatorAgentSessionResumed"))

        self._patch_run(base, run_id, {
            "coordinatorModel": "claude-opus-test",
            "coordinatorEffort": "high",
        })
        message_id = self._send(base, run_id, "effort changed")
        third = self._wait_delivered(base, run_id, message_id, 3)["run"]
        self.assertEqual(third.get("coordinatorAgentSessionId"), "SESS-C")
        self.assertEqual(
            third.get("coordinatorAgentSessionEffort"), "high")

        self._patch_run(base, run_id, {
            "coordinatorProviderId": "anthropic",
            "coordinatorModel": "claude-opus-test",
            "coordinatorEffort": "high",
        })
        message_id = self._send(base, run_id, "provider changed")
        fourth = self._wait_delivered(base, run_id, message_id, 4)["run"]
        self.assertEqual(fourth.get("coordinatorAgentSessionId"), "SESS-D")
        self.assertEqual(
            fourth.get("coordinatorAgentSessionProviderId"),
            "anthropic",
        )
        calls = self._cli_calls()
        self.assertEqual(len(calls), 4, calls)
        for call in calls[1:]:
            self.assertNotIn("--resume", call["argv"], call)

    def test_invalid_resume_falls_back_fresh_once_without_extra_turn(self):
        self._set_fake_calls([
            {"sessionId": "SESS-ABC", "result": "bootstrap"},
            {
                "emitInit": False,
                "exit": 2,
                "error": "No conversation found with session ID: SESS-ABC",
                "result": "No conversation found with session ID: SESS-ABC",
            },
            {"sessionId": "SESS-NEW", "result": "recovered fresh"},
        ])
        _, base = self._start_bridge()
        run_id = self._create_run(base)
        self._wait_turns(base, run_id, 1)
        message_id = self._send(base, run_id, "resume should fail")
        snapshot = self._wait_delivered(base, run_id, message_id, 2)
        run = snapshot["run"]
        self.assertEqual(run.get("coordinatorError"), "")
        self.assertEqual(run.get("coordinatorTurns"), 2)
        self.assertEqual(run.get("coordinatorAgentSessionId"), "SESS-NEW")
        self.assertEqual(run.get("coordinatorAgentSessionKind"), "claude")
        self.assertFalse(run.get("coordinatorAgentSessionResumed"))
        wait_until(
            lambda: len(self._cli_calls()) == 3,
            timeout=5.0,
            message="fresh fallback CLI call",
        )
        calls = self._cli_calls()
        self.assertEqual(len(calls), 3, calls)
        self.assertIn("--resume", calls[1]["argv"])
        self.assertEqual(calls[1]["resumeId"], "SESS-ABC")
        self.assertNotIn("--resume", calls[2]["argv"])
        log_text = self._log_text(run_id)
        self.assertIn("session_invalid", log_text)
        self.assertIn("recovered fresh", self._log_text(run_id, "-thread.md"))

    def test_ordinary_failure_does_not_retry_or_clear_session(self):
        self._set_fake_calls([
            {
                "sessionId": "SESS-FAIL",
                "exit": 7,
                "error": "ordinary task failure",
                "result": "task failed",
            },
            {"sessionId": "SESS-OK", "result": "bootstrap two"},
            {
                "sessionId": "SESS-OK",
                "exit": 7,
                "error": "ordinary resumed failure",
                "result": "task failed",
            },
        ])
        _, base = self._start_bridge()
        fresh_run_id = self._create_run(base, objective="fresh failure")
        run = self._wait_turns(base, fresh_run_id, 1)["run"]
        self.assertEqual(
            run.get("coordinatorError"),
            "coordinator exited with code 7",
        )
        self.assertEqual(run.get("coordinatorTurns"), 1)
        self.assertEqual(run.get("coordinatorAgentSessionId"), "SESS-FAIL")
        calls = self._cli_calls()
        self.assertEqual(len(calls), 1, calls)
        self.assertNotIn("--resume", calls[0]["argv"])

        resumed_run_id = self._create_run(base, objective="resumed failure")
        second = self._wait_turns(base, resumed_run_id, 1)["run"]
        self.assertEqual(second.get("coordinatorError"), "")
        self.assertEqual(second.get("coordinatorAgentSessionId"), "SESS-OK")
        message_id = self._send(base, resumed_run_id, "fails normally")
        self._wait_turns(base, resumed_run_id, 2)
        snapshot = self._snapshot(base, resumed_run_id)
        run = snapshot["run"]
        self.assertEqual(
            run.get("coordinatorError"),
            "coordinator exited with code 7",
        )
        self.assertEqual(run.get("coordinatorTurns"), 2)
        self.assertEqual(run.get("coordinatorAgentSessionId"), "SESS-OK")
        self.assertEqual(run.get("coordinatorAgentSessionKind"), "claude")
        self.assertTrue(run.get("coordinatorAgentSessionResumed"))
        calls = self._cli_calls()
        self.assertEqual(len(calls), 3, calls)
        self.assertEqual(calls[2]["resumeId"], "SESS-OK")
        self.assertNotIn("fallback=fresh", self._log_text(resumed_run_id))
        row = next(
            (item for item in snapshot.get("queue") or []
             if item.get("id") == message_id),
            None,
        )
        self.assertIsNotNone(row)
        self.assertEqual(row.get("status"), "failed")

    def test_malicious_stored_session_id_is_rejected_without_shell_exec(self):
        marker = self.root / "pwned-by-session-id"
        malicious = "$(touch %s);SESSBAD" % marker
        self._set_fake_calls([
            {"sessionId": "SESS-BASE", "result": "first"},
            {"sessionId": "SESS-SAFE", "result": "second"},
        ])
        proc_a, base = self._start_bridge()
        run_id = self._create_run(base)
        self._wait_turns(base, run_id, 1)
        proc_a.terminate()
        proc_a.wait(timeout=5)

        state_path = self.state / "orchestration.json"
        data = json.loads(state_path.read_text(encoding="utf-8"))
        raw_run = next(row for row in data["runs"] if row["id"] == run_id)
        raw_run.update({
            "coordinatorAgentSessionId": malicious,
            "coordinatorAgentSessionKind": "claude",
            "coordinatorAgentSessionProviderId": "claude",
            "coordinatorAgentSessionModel": "claude-sonnet-test",
            "coordinatorAgentSessionEffort": "low",
            "coordinatorAgentSessionUpdatedAt": "2026-01-01T00:00:00Z",
        })
        state_path.write_text(
            json.dumps(data, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

        _, base_b = self._start_bridge(port=self.port)
        message_id = self._send(base_b, run_id, "must stay fresh")
        run = self._wait_delivered(base_b, run_id, message_id, 2)["run"]
        self.assertFalse(marker.exists())
        self.assertEqual(run.get("coordinatorError"), "")
        self.assertEqual(run.get("coordinatorAgentSessionId"), "SESS-SAFE")
        calls = self._cli_calls()
        self.assertEqual(len(calls), 2, calls)
        self.assertNotIn("--resume", calls[1]["argv"])
        self.assertNotIn(malicious, json.dumps(calls[1], ensure_ascii=False))

    def test_bridge_sigkill_then_new_bridge_resumes_saved_session(self):
        self._set_fake_calls([
            {"sessionId": "SESS-ABC", "result": "first"},
            {"sessionId": "SESS-ABC", "result": "second"},
        ])
        proc_a, base = self._start_bridge()
        run_id = self._create_run(base)
        first = self._wait_turns(base, run_id, 1)["run"]
        self.assertEqual(first.get("coordinatorAgentSessionId"), "SESS-ABC")
        proc_a.kill()
        proc_a.wait(timeout=5)

        _, base_b = self._start_bridge(port=self.port)
        message_id = self._send(base_b, run_id, "after restart")
        run = self._wait_delivered(base_b, run_id, message_id, 2)["run"]
        self.assertEqual(run.get("coordinatorError"), "")
        self.assertEqual(run.get("coordinatorAgentSessionId"), "SESS-ABC")
        self.assertTrue(run.get("coordinatorAgentSessionResumed"))
        calls = self._cli_calls()
        self.assertEqual(len(calls), 2, calls)
        self.assertIn("--resume", calls[1]["argv"])
        self.assertEqual(calls[1]["resumeId"], "SESS-ABC")

    def test_resumed_timeout_preserves_session_without_retry(self):
        self._set_fake_calls([
            {"sessionId": "SESS-ABC", "result": "first"},
            {
                "emitInit": False,
                "sleep": 10,
                "ignoreSigterm": True,
            },
        ])
        _, base = self._start_bridge(extra_env={
            "AO_COORDINATOR_TIMEOUT": "1",
        })
        run_id = self._create_run(base)
        self._wait_turns(base, run_id, 1)
        message_id = self._send(base, run_id, "hang while resuming")
        snapshot = self._wait_turns(
            base, run_id, 2, timeout=20.0)
        run = snapshot["run"]
        self.assertEqual(run.get("coordinatorError"), "coordinator timed out")
        self.assertEqual(run.get("coordinatorTurns"), 2)
        self.assertEqual(run.get("coordinatorAgentSessionId"), "SESS-ABC")
        self.assertEqual(run.get("coordinatorAgentSessionKind"), "claude")
        self.assertEqual(
            run.get("coordinatorAgentSessionModel"),
            "claude-sonnet-test",
        )
        row = next(
            (item for item in snapshot.get("queue") or []
             if item.get("id") == message_id),
            None,
        )
        self.assertIsNotNone(row)
        self.assertEqual(row.get("status"), "failed")
        calls = self._cli_calls()
        self.assertEqual(len(calls), 2, calls)
        self.assertIn("--resume", calls[1]["argv"])

    def test_interrupted_resume_preserves_session_for_replacement(self):
        self._set_fake_calls([
            {"sessionId": "SESS-ABC", "result": "first"},
            {
                "sessionId": "SESS-ABC",
                "sleep": 30,
                "ignoreSigterm": True,
            },
            {"sessionId": "SESS-ABC", "result": "replacement"},
        ])
        _, base = self._start_bridge()
        run_id = self._create_run(base)
        self._wait_turns(base, run_id, 1)
        self._send(base, run_id, "long resumed turn")

        def resumed_running():
            if len(self._cli_calls()) < 2:
                return None
            snapshot = self._snapshot(base, run_id)
            run = snapshot["run"]
            if (run.get("coordinatorTurns") == 1 and
                    run.get("coordinatorStatus") == "working" and
                    run.get("coordinatorSessionId")):
                return snapshot
            return None

        wait_until(
            resumed_running, timeout=15.0,
            message="resumed coordinator running before interrupt",
        )
        status, interrupted = self._request(
            base,
            "/orchestration/runs/%s/send" % run_id,
            "POST",
            {
                "target": "coordinator",
                "mode": "interrupt",
                "text": "replace interrupted turn",
            },
            timeout=25.0,
        )
        self.assertIn(status, (200, 202), interrupted)
        self.assertTrue(interrupted.get("interrupted"), interrupted)
        message_id = interrupted["message"]["id"]
        snapshot = self._wait_delivered(
            base, run_id, message_id, 3, timeout=25.0)
        run = snapshot["run"]
        self.assertEqual(run.get("coordinatorError"), "")
        self.assertEqual(run.get("coordinatorTurns"), 3)
        self.assertEqual(run.get("coordinatorAgentSessionId"), "SESS-ABC")
        self.assertEqual(run.get("coordinatorAgentSessionKind"), "claude")
        calls = self._cli_calls()
        self.assertEqual(len(calls), 3, calls)
        self.assertEqual(calls[1]["resumeId"], "SESS-ABC")
        self.assertEqual(calls[2]["resumeId"], "SESS-ABC")

    def test_custom_command_is_never_rewritten_for_resume(self):
        calls_file = self.root / "custom-calls.jsonl"
        script = self.root / "custom-coordinator.py"
        script.write_text(
            "import json, sys, time\n"
            "from pathlib import Path\n"
            "with Path(%r).open('a', encoding='utf-8') as handle:\n" %
            str(calls_file) +
            "    handle.write(json.dumps(sys.argv[1:]) + '\\n')\n"
            "print('CUSTOM_COORDINATOR_OK', flush=True)\n",
            encoding="utf-8",
        )
        command = shlex.join([sys.executable, "-u", str(script)])
        _, base = self._start_bridge()
        run_id = self._create_run(base, coordinator_cmd=command)
        first = self._wait_turns(base, run_id, 1)["run"]
        self.assertEqual(first.get("coordinatorAgentSessionId"), "")
        message_id = self._send(base, run_id, "custom second turn")
        second = self._wait_delivered(base, run_id, message_id, 2)["run"]
        self.assertEqual(second.get("coordinatorError"), "")
        self.assertEqual(second.get("coordinatorAgentSessionId"), "")
        calls = [
            json.loads(line)
            for line in calls_file.read_text(
                encoding="utf-8").splitlines()
            if line.strip()
        ]
        self.assertEqual(len(calls), 2, calls)
        self.assertTrue(all("--resume" not in argv for argv in calls))
        self.assertTrue(all(argv == [] for argv in calls))

    def test_codex_first_turn_fresh_then_resume_and_restart(self):
        first_id = "11111111-1111-4111-8111-111111111111"
        self._set_fake_codex_calls([
            {
                "threadId": first_id,
                "message": "codex first done",
                "sleepAfterMessage": 3,
            },
            {"message": "codex second done"},
            {"message": "codex third done"},
        ])
        proc_a, base = self._start_bridge()
        run_id = self._create_run(
            base,
            objective="codex persistent resume",
            provider="openai",
            model="gpt-5-codex",
            effort="low",
        )
        def first_turn_running():
            if not self._codex_calls():
                return None
            snapshot = self._snapshot(base, run_id)
            run = snapshot["run"]
            session_id = run.get("coordinatorSessionId")
            if (run.get("coordinatorStatus") != "working" or
                    not session_id):
                return None
            log_path = (
                self.state / "orchestration-coordinator" /
                (run_id + ".log"))
            if (not log_path.exists() or
                    first_id not in log_path.read_text(encoding="utf-8")):
                return None
            return snapshot

        running = wait_until(
            first_turn_running,
            timeout=15.0,
            message="codex first turn running before bridge crash",
        )
        self.assertEqual(running["run"].get("coordinatorTurns"), 0)
        active_session_id = running["run"]["coordinatorSessionId"]
        live = host.get_session(
            active_session_id,
            state_dir=self.session_state,
            autostart=False,
        )
        self.assertIn(
            live.get("status"), ("running", "running_unverified"), live)
        self._remember_daemon_pid()
        proc_a.kill()
        proc_a.wait(timeout=5)

        proc_b, base_b = self._start_bridge(port=self.port)
        first = self._wait_turns(base_b, run_id, 1)["run"]
        self.assertEqual(first.get("coordinatorError"), "")
        self.assertEqual(first.get("coordinatorAgentSessionId"), first_id)
        self.assertEqual(first.get("coordinatorAgentSessionKind"), "codex")
        self.assertEqual(
            first.get("coordinatorAgentSessionProviderId"), "openai")
        self.assertEqual(
            first.get("coordinatorAgentSessionModel"), "gpt-5-codex")
        self.assertEqual(
            first.get("coordinatorAgentSessionEffort"), "low")
        self.assertTrue(first.get("coordinatorAgentSessionUpdatedAt"))
        self.assertFalse(first.get("coordinatorAgentSessionResumed"))
        self.assertIn("codex first done", self._log_text(run_id, "-thread.md"))
        calls = self._codex_calls()
        self.assertEqual(len(calls), 1, calls)
        first_argv = calls[0]["argv"]
        self.assertNotIn("resume", first_argv)
        self.assertIn("--json", first_argv)
        self.assertIn("--sandbox", first_argv)
        self.assertEqual(
            first_argv[first_argv.index("--sandbox") + 1],
            "workspace-write",
        )
        self.assertIn(
            "sandbox_workspace_write.network_access=true", first_argv)

        message_id = self._send(base_b, run_id, "continue codex once")
        snapshot = self._wait_delivered(base_b, run_id, message_id, 2)
        second = snapshot["run"]
        self.assertEqual(second.get("coordinatorError"), "")
        self.assertEqual(second.get("coordinatorTurns"), 2)
        self.assertEqual(
            second.get("coordinatorAgentSessionId"), first_id)
        self.assertEqual(second.get("coordinatorAgentSessionKind"), "codex")
        self.assertTrue(second.get("coordinatorAgentSessionResumed"))
        self.assertIn("resumed=yes", self._log_text(run_id))
        self.assertIn("codex second done", self._log_text(run_id, "-thread.md"))
        calls = self._codex_calls()
        self.assertEqual(len(calls), 2, calls)
        argv = calls[1]["argv"]
        resume_index = argv.index("resume")
        session_index = argv.index(first_id)
        prompt_index = len(argv) - 1
        sandbox_index = argv.index("--sandbox")
        self.assertEqual(argv[0], "exec")
        self.assertLess(sandbox_index, resume_index)
        self.assertLess(resume_index, session_index)
        self.assertLess(session_index, prompt_index)
        self.assertEqual(argv[prompt_index], calls[1]["envPrompt"])
        for required in (
                "--json",
                "--model",
                "gpt-5-codex",
                "-c",
                'model_reasoning_effort="low"',
                "sandbox_workspace_write.network_access=true"):
            self.assertIn(required, argv)
            self.assertGreater(argv.index(required), resume_index)

        proc_b.kill()
        proc_b.wait(timeout=5)
        _, base_c = self._start_bridge(port=self.port)
        message_id = self._send(base_c, run_id, "continue after restart")
        third = self._wait_delivered(base_c, run_id, message_id, 3)["run"]
        self.assertEqual(third.get("coordinatorError"), "")
        self.assertEqual(third.get("coordinatorAgentSessionId"), first_id)
        self.assertTrue(third.get("coordinatorAgentSessionResumed"))
        calls = self._codex_calls()
        self.assertEqual(len(calls), 3, calls)
        self.assertEqual(calls[2]["resumeId"], first_id)
        self.assertIn("codex third done", self._log_text(run_id, "-thread.md"))

    def test_codex_model_or_effort_change_starts_fresh_session(self):
        first_id = "22222222-2222-4222-8222-222222222222"
        second_id = "33333333-3333-4333-8333-333333333333"
        third_id = "44444444-4444-4444-8444-444444444444"
        self._set_fake_codex_calls([
            {"threadId": first_id, "message": "one"},
            {"threadId": second_id, "message": "two"},
            {"threadId": third_id, "message": "three"},
        ])
        _, base = self._start_bridge()
        run_id = self._create_run(
            base,
            objective="codex config switch",
            provider="openai",
            model="gpt-5-codex",
            effort="low",
        )
        first = self._wait_turns(base, run_id, 1)["run"]
        self.assertEqual(first.get("coordinatorAgentSessionId"), first_id)

        self._patch_run(base, run_id, {"coordinatorModel": "gpt-5"})
        message_id = self._send(base, run_id, "model changed")
        second = self._wait_delivered(base, run_id, message_id, 2)["run"]
        self.assertEqual(second.get("coordinatorAgentSessionId"), second_id)
        self.assertEqual(second.get("coordinatorAgentSessionModel"), "gpt-5")
        self.assertFalse(second.get("coordinatorAgentSessionResumed"))

        self._patch_run(base, run_id, {"coordinatorEffort": "high"})
        message_id = self._send(base, run_id, "effort changed")
        third = self._wait_delivered(base, run_id, message_id, 3)["run"]
        self.assertEqual(third.get("coordinatorAgentSessionId"), third_id)
        self.assertEqual(
            third.get("coordinatorAgentSessionEffort"), "high")
        self.assertFalse(third.get("coordinatorAgentSessionResumed"))
        calls = self._codex_calls()
        self.assertEqual(len(calls), 3, calls)
        for call in calls[1:]:
            self.assertNotIn("resume", call["argv"], call)
        self.assertIn("--model", calls[1]["argv"])
        self.assertIn("gpt-5", calls[1]["argv"])
        self.assertIn('model_reasoning_effort="high"', calls[2]["argv"])

    def test_codex_invalid_resume_falls_back_fresh_once(self):
        first_id = "55555555-5555-4555-8555-555555555555"
        fresh_id = "66666666-6666-4666-8666-666666666666"
        self._set_fake_codex_calls([
            {"threadId": first_id, "message": "bootstrap"},
            {
                "emitThreadStarted": False,
                "emitTurnStarted": False,
                "emitTurnCompleted": False,
                "exit": 1,
                "error": "Error: no rollout found for thread id: missing-session",
            },
            {"threadId": fresh_id, "message": "fresh recovery"},
        ])
        _, base = self._start_bridge()
        run_id = self._create_run(
            base,
            objective="codex invalid resume",
            provider="openai",
            model="gpt-5-codex",
            effort="low",
        )
        self._wait_turns(base, run_id, 1)
        message_id = self._send(base, run_id, "resume should fail")
        snapshot = self._wait_delivered(base, run_id, message_id, 2)
        run = snapshot["run"]
        self.assertEqual(run.get("coordinatorError"), "")
        self.assertEqual(run.get("coordinatorTurns"), 2)
        self.assertEqual(run.get("coordinatorAgentSessionId"), fresh_id)
        self.assertEqual(run.get("coordinatorAgentSessionKind"), "codex")
        self.assertFalse(run.get("coordinatorAgentSessionResumed"))
        calls = self._codex_calls()
        self.assertEqual(len(calls), 3, calls)
        self.assertEqual(calls[1]["resumeId"], first_id)
        self.assertNotIn("resume", calls[2]["argv"])
        self.assertIn("session_invalid", self._log_text(run_id))
        self.assertIn("fresh recovery", self._log_text(run_id, "-thread.md"))

    def test_codex_ordinary_failure_preserves_session_for_next_resume(self):
        first_id = "77777777-7777-4777-8777-777777777777"
        self._set_fake_codex_calls([
            {"threadId": first_id, "message": "bootstrap"},
            {
                "emitTurnCompleted": False,
                "exit": 7,
                "message": "task failed",
                "error": "ordinary resumed failure",
            },
        ])
        _, base = self._start_bridge()
        run_id = self._create_run(
            base,
            objective="codex ordinary failure",
            provider="openai",
            model="gpt-5-codex",
            effort="low",
        )
        self._wait_turns(base, run_id, 1)
        message_id = self._send(base, run_id, "fails normally")
        snapshot = self._wait_turns(base, run_id, 2)
        run = snapshot["run"]
        self.assertEqual(
            run.get("coordinatorError"),
            "coordinator exited with code 7",
        )
        self.assertEqual(run.get("coordinatorTurns"), 2)
        self.assertEqual(run.get("coordinatorAgentSessionId"), first_id)
        self.assertEqual(run.get("coordinatorAgentSessionKind"), "codex")
        self.assertTrue(run.get("coordinatorAgentSessionResumed"))
        calls = self._codex_calls()
        self.assertEqual(len(calls), 2, calls)
        self.assertEqual(calls[1]["resumeId"], first_id)
        self.assertNotIn("fallback=fresh", self._log_text(run_id))
        row = next(
            (item for item in snapshot.get("queue") or []
             if item.get("id") == message_id),
            None,
        )
        self.assertIsNotNone(row)
        self.assertEqual(row.get("status"), "failed")

    def test_codex_malicious_stored_session_id_is_rejected(self):
        first_id = "88888888-8888-4888-8888-888888888888"
        safe_id = "99999999-9999-4999-8999-999999999999"
        marker = self.root / "codex-pwned-by-session-id"
        malicious = "$(touch %s);CODEXBAD" % marker
        self._set_fake_codex_calls([
            {"threadId": first_id, "message": "first"},
            {"threadId": safe_id, "message": "safe"},
        ])
        proc_a, base = self._start_bridge()
        run_id = self._create_run(
            base,
            objective="codex malicious session id",
            provider="openai",
            model="gpt-5-codex",
            effort="low",
        )
        self._wait_turns(base, run_id, 1)
        proc_a.terminate()
        proc_a.wait(timeout=5)

        state_path = self.state / "orchestration.json"
        data = json.loads(state_path.read_text(encoding="utf-8"))
        raw_run = next(row for row in data["runs"] if row["id"] == run_id)
        raw_run.update({
            "coordinatorAgentSessionId": malicious,
            "coordinatorAgentSessionKind": "codex",
            "coordinatorAgentSessionProviderId": "openai",
            "coordinatorAgentSessionModel": "gpt-5-codex",
            "coordinatorAgentSessionEffort": "low",
            "coordinatorAgentSessionUpdatedAt": "2026-01-01T00:00:00Z",
        })
        state_path.write_text(
            json.dumps(data, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

        _, base_b = self._start_bridge(port=self.port)
        message_id = self._send(base_b, run_id, "must stay fresh")
        run = self._wait_delivered(base_b, run_id, message_id, 2)["run"]
        self.assertFalse(marker.exists())
        self.assertEqual(run.get("coordinatorError"), "")
        self.assertEqual(run.get("coordinatorAgentSessionId"), safe_id)
        calls = self._codex_calls()
        self.assertEqual(len(calls), 2, calls)
        self.assertNotIn("resume", calls[1]["argv"])
        self.assertNotIn(malicious, json.dumps(calls[1], ensure_ascii=False))


if __name__ == "__main__":
    unittest.main()
