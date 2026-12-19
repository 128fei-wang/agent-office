import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { URL } from 'node:url';
import {
  bridgeFailure,
  bridgeRequest,
  delay,
  findChromium,
  findFreePort,
  findServeOriginPort,
  isolatedEnv,
  launchBrowser,
  makeGitRepo,
  orchctlScript,
  runBuild,
  runChecked,
  startBridge,
  startServe,
  stopProcess,
  stopTrackedRunners,
  waitForBridgeJson,
  waitForBridgeResponse,
  waitForSelectedRun,
  waitForVisibleText,
  writeExecutable
} from './real-bridge-harness.mjs';

function shellQuote(value) {
  return `'${String(value).replace(/'/g, "'\"'\"'")}'`;
}

function installFakeAgents(binDir) {
  fs.mkdirSync(binDir, { recursive: true });
  const orchctlLiteral = JSON.stringify(orchctlScript);
  const claudeScript = `#!/usr/bin/env python3
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

ORCHCTL = ${orchctlLiteral}

if "--version" in sys.argv[1:]:
    print("claude-w16-e2e 1.0.0")
    raise SystemExit(0)

def orch(*args):
    proc = subprocess.run(
        [sys.executable, ORCHCTL, *args],
        capture_output=True,
        text=True,
        timeout=60,
    )
    if proc.returncode != 0:
        sys.stderr.write(proc.stderr or proc.stdout or "orchctl failed\\n")
        raise SystemExit(proc.returncode)
    return json.loads(proc.stdout or "{}")

prompt = os.environ.get("AGENT_OFFICE_PROMPT", "")
run_id = os.environ.get("AGENT_OFFICE_ORCH_RUN", "")
state_dir = Path(os.environ.get("BRIDGE_STATE_DIR", os.getcwd()))
match = re.search(r"唤醒原因：([^\\n]+)", prompt)
reason = match.group(1).strip() if match else ""

try:
    with (state_dir / "w16-coordinator-turns.jsonl").open("a", encoding="utf-8") as handle:
        handle.write(json.dumps({
            "runId": run_id,
            "reason": reason,
            "at": time.time(),
        }) + "\\n")
    if "W16_CONTROL_PAUSE" in prompt:
        if reason == "user_resume":
            orch("say", "--text", "W16 调度已恢复")
        else:
            orch("say", "--text", "W16 调度控制协调者已就绪")
    elif "W16_CHILD_STOP" in prompt:
        marker = state_dir / ("w16-child-run-" + run_id + ".json")
        if reason == "run_started" and not marker.exists():
            parent_task = orch(
                "task-add",
                "--title",
                "W16 父 Worker",
                "--spec",
                "保持运行，作为真实子线程的父级。",
            )["task"]
            parent = orch(
                "dispatch",
                "--task",
                parent_task["id"],
                "--agent-name",
                "w16-parent-worker",
            )["dispatch"]
            child_task = orch(
                "task-add",
                "--title",
                "W16 子线程",
                "--spec",
                "保持运行，直到真实 UI 停止并验证退出证明。",
            )["task"]
            child = orch(
                "dispatch",
                "--task",
                child_task["id"],
                "--parent-dispatch",
                parent["id"],
                "--agent-name",
                "w16-child-worker",
            )["dispatch"]
            marker.write_text(
                json.dumps({
                    "runId": run_id,
                    "parentDispatchId": parent["id"],
                    "childDispatchId": child["id"],
                }),
                encoding="utf-8",
            )
            orch("say", "--text", "W16 已派发父线程与真实子线程")
        elif reason == "worker_stopped":
            orch("say", "--text", "W16 协调者已收到子线程停止事件")
        else:
            orch("say", "--text", "W16 子线程协调者已处理：" + reason)
except Exception as exc:
    sys.stderr.write("fake coordinator error: " + str(exc) + "\\n")
    raise SystemExit(1)

print("fake coordinator turn complete")
`;

  const codexScript = `#!/usr/bin/env python3
import json
import os
import subprocess
import sys
import time
from pathlib import Path

if "--version" in sys.argv[1:]:
    print("codex-w16-e2e 1.0.0")
    raise SystemExit(0)

prompt = os.environ.get("AGENT_OFFICE_PROMPT", "")
dispatch_id = os.environ.get("AGENT_OFFICE_ORCH_DISPATCH", "unknown")
state_dir = Path(os.environ.get("BRIDGE_STATE_DIR", os.getcwd()))
worktree = Path(os.environ.get("AGENT_OFFICE_WORKTREE") or os.getcwd())

if "行内审阅评论" in prompt or "W16_REVIEW_COMMENT" in prompt:
    (worktree / "w16-review-followup.txt").write_text(
        "W16 review feedback handled\\n",
        encoding="utf-8",
    )
    print("W16 review follow-up completed", flush=True)
    raise SystemExit(0)

if "W16_CHILD_STOP" in prompt:
    sleeper = subprocess.Popen(
        [sys.executable, "-c", "import time; time.sleep(120)"]
    )
    record = {
        "pid": os.getpid(),
        "childPid": sleeper.pid,
        "pgid": os.getpgrp(),
        "dispatchId": dispatch_id,
    }
    (state_dir / ("w16-worker-" + dispatch_id + ".json")).write_text(
        json.dumps(record),
        encoding="utf-8",
    )
    print("W16 long-running worker ready", flush=True)
    while True:
        time.sleep(1)

if "W16_PUSH_TARGET" in prompt:
    (worktree / "w16-push.txt").write_text(
        "W16 真实 Push 内容\\n",
        encoding="utf-8",
    )
    print("W16 push target file written", flush=True)
    raise SystemExit(0)

print("W16 worker no-op completed")
`;

  writeExecutable(path.join(binDir, 'claude'), claudeScript);
  writeExecutable(path.join(binDir, 'codex'), codexScript);
}

function pathMatches(pathname, matcher) {
  if (typeof matcher === 'string') return pathname === matcher;
  if (matcher instanceof RegExp) {
    matcher.lastIndex = 0;
    return matcher.test(pathname);
  }
  return matcher(pathname);
}

function assertResponseStatus(response, label, expected = null) {
  assert.ok(
    response.status() >= 200 && response.status() < 300,
    `${label} 失败：HTTP ${response.status()}`
  );
  if (typeof expected === 'number') {
    assert.equal(response.status(), expected, `${label} 期望 HTTP ${expected}`);
  }
}

async function assertBridgeOk(result, label, expectedStatus = null) {
  assert.ok(result.status >= 200 && result.status < 300, bridgeFailure(label, result));
  if (expectedStatus !== null) {
    assert.equal(result.status, expectedStatus, bridgeFailure(label, result));
  }
  return result.payload;
}

async function holdBridgeRequest(page, bridgeBase, method, matcher, label, action, onPending) {
  let notifyHit;
  let release;
  const hit = new Promise((resolve) => {
    notifyHit = resolve;
  });
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let intercepted = false;
  let actionPromise = null;
  const handler = async (route) => {
    const request = route.request();
    let parsed;
    try {
      parsed = new URL(request.url());
    } catch {
      await route.continue();
      return;
    }
    if (
      !intercepted &&
      parsed.origin === bridgeBase &&
      request.method() === method &&
      pathMatches(parsed.pathname, matcher)
    ) {
      intercepted = true;
      notifyHit();
      await gate;
    }
    await route.continue();
  };

  await page.route('**/*', handler);
  try {
    actionPromise = Promise.resolve().then(action);
    const first = await Promise.race([
      hit.then(() => 'hit'),
      actionPromise.then(
        () => 'done',
        (error) => {
          throw error;
        }
      )
    ]);
    if (first !== 'hit') {
      throw new Error(`${label} 未发出预期请求：${method} ${String(matcher)}`);
    }
    try {
      await onPending?.();
    } finally {
      release();
    }
    return await actionPromise;
  } catch (error) {
    release();
    if (actionPromise) await actionPromise.catch(() => undefined);
    throw error;
  } finally {
    await page.unroute('**/*', handler).catch(() => undefined);
  }
}

function observeBridgeResponses(page, bridgeBase, observedResponses) {
  page.on('response', (response) => {
    let parsed;
    try {
      parsed = new URL(response.url());
    } catch {
      return;
    }
    if (parsed.origin !== bridgeBase) return;
    observedResponses.push({
      method: response.request().method(),
      pathname: parsed.pathname,
      status: response.status()
    });
  });
}

function countObserved(observedResponses, method, matcher) {
  return observedResponses.filter(
    (entry) =>
      entry.method === method &&
      pathMatches(entry.pathname, matcher) &&
      entry.status >= 200 &&
      entry.status < 300
  ).length;
}

async function openRun(page, serverUrl, runId) {
  await page.goto(`${serverUrl}?run=${encodeURIComponent(runId)}&legacy=1`, {
    waitUntil: 'domcontentloaded',
    timeout: 30_000
  });
  await waitForVisibleText(page.getByTestId('workspace-shell'), '工作区壳层');
  await waitForSelectedRun(page, runId);
}

async function waitForHeaderButton(page, name, disabled = false, timeout = 15_000) {
  await page.waitForFunction(
    ({ label, wantedDisabled }) => {
      const button = Array.from(
        globalThis.document.querySelectorAll('[data-testid="workspace-header"] button')
      ).find((node) => node.getAttribute('aria-label') === label);
      if (!button || button.disabled !== wantedDisabled) return false;
      return wantedDisabled
        ? button.getAttribute('aria-busy') === 'true'
        : button.getAttribute('aria-busy') === null;
    },
    { label: name, wantedDisabled: disabled },
    { timeout }
  );
}

function readCoordinatorTurns(stateDir, runId, reason = '') {
  const logPath = path.join(stateDir, 'w16-coordinator-turns.jsonl');
  if (!fs.existsSync(logPath)) return [];
  return fs
    .readFileSync(logPath, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(
      (row) => row && row.runId === runId && (!reason || String(row.reason || '') === reason)
    );
}

async function waitForCoordinatorReason(stateDir, runId, reason, minimum, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const rows = readCoordinatorTurns(stateDir, runId, reason);
    if (rows.length >= minimum) return rows;
    await delay(150);
  }
  throw new Error(`等待假协调者唤醒原因超时：run=${runId}, reason=${reason}`);
}

function readPidRecord(file, label) {
  assert.ok(fs.existsSync(file), `${label} 缺少 PID 记录：${file}`);
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(Number.isInteger(record.pid) && record.pid > 1, `${label} PID 非法`);
  assert.ok(Number.isInteger(record.childPid) && record.childPid > 1, `${label} childPid 非法`);
  assert.ok(Number.isInteger(record.pgid) && record.pgid > 1, `${label} pgid 非法`);
  return record;
}

async function waitForPidRecord(file, label, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (fs.existsSync(file)) return readPidRecord(file, label);
    await delay(120);
  }
  throw new Error(`等待 ${label} PID 记录超时：${file}`);
}

function isProcessTargetAlive(target) {
  try {
    process.kill(target, 0);
    return true;
  } catch (error) {
    return error && error.code === 'EPERM';
  }
}

async function waitForProcessExit(pid, label, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (!isProcessTargetAlive(pid)) return;
    await delay(100);
  }
  throw new Error(`${label} 进程仍在运行：pid=${pid}`);
}

async function waitForProcessGroupExit(pgid, label, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (!isProcessTargetAlive(-pgid)) return;
    await delay(100);
  }
  throw new Error(`${label} 进程组仍存活：pgid=${pgid}`);
}

function runGit(args) {
  return spawnSync('git', args, { encoding: 'utf8' });
}

function cleanupTemporaryWorkers(stateDir, tempRoot) {
  let names = [];
  try {
    names = fs.readdirSync(stateDir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.startsWith('w16-worker-') || !name.endsWith('.json')) continue;
    try {
      const record = JSON.parse(fs.readFileSync(path.join(stateDir, name), 'utf8'));
      const pid = Number(record.pid);
      if (!Number.isInteger(pid) || pid <= 1) continue;
      const info = spawnSync('ps', ['-p', String(pid), '-o', 'command='], {
        encoding: 'utf8'
      });
      if (info.status !== 0 || !String(info.stdout || '').includes(tempRoot)) continue;
      const pgid = Number(record.pgid);
      if (Number.isInteger(pgid) && pgid > 1) {
        try {
          process.kill(-pgid, 'SIGKILL');
        } catch {
          // 进程组已退出。
        }
      }
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // 进程已退出。
      }
      const childPid = Number(record.childPid);
      if (Number.isInteger(childPid) && childPid > 1) {
        try {
          process.kill(childPid, 'SIGKILL');
        } catch {
          // 子进程已退出。
        }
      }
    } catch {
      // 忽略已损坏的临时状态文件。
    }
  }
}

async function main() {
  const chrome = findChromium();
  if (!chrome) {
    globalThis.console.log(
      'SKIP 真实 bridge 控制面 E2E：未找到可执行的 Chromium/chrome-headless-shell。请设置 CHROME_BIN 或安装浏览器。'
    );
    return;
  }

  runBuild();

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-real-bridge-controls-'));
  const stateDir = path.join(tempRoot, 'state');
  const binDir = path.join(tempRoot, 'bin');
  const repoDir = path.join(tempRoot, 'repo');
  const bareRemoteDir = path.join(tempRoot, 'remote.git');
  const providersFile = path.join(tempRoot, 'providers.empty.json');
  const artifactsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-real-bridge-controls-shots-'));
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(stateDir, 0o700);
  fs.writeFileSync(providersFile, '{}\n', { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(providersFile, 0o600);
  const sessionToken = randomBytes(32).toString('hex');
  const tokenFile = path.join(stateDir, 'browser-session.token');
  fs.writeFileSync(tokenFile, `${sessionToken}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(tokenFile, 0o600);
  installFakeAgents(binDir);
  makeGitRepo(repoDir);
  runChecked('git', ['init', '--bare', '-q', bareRemoteDir]);
  runChecked('git', ['-C', repoDir, 'remote', 'add', 'origin', bareRemoteDir]);

  const baseEnv = isolatedEnv(tempRoot, binDir);
  const [bridgePort, servePort] = await Promise.all([findFreePort(), findServeOriginPort()]);
  const bridgeUrl = `http://127.0.0.1:${bridgePort}`;
  const serverUrl = `http://127.0.0.1:${servePort}/workspace/`;
  const bridgeEnv = {
    ...baseEnv,
    BRIDGE_STATE_DIR: stateDir,
    BRIDGE_STATE: path.join(stateDir, 'bridge-state.json'),
    BRIDGE_PROVIDERS: providersFile,
    AGENT_OFFICE_UPDATE_API: 'http://127.0.0.1:1/disabled'
  };
  const serveEnv = {
    ...baseEnv,
    BRIDGE_STATE_DIR: stateDir,
    AGENT_OFFICE_BRIDGE_URL: bridgeUrl,
    AGENT_OFFICE_DEV: '0'
  };

  let bridge = null;
  let server = null;
  let browser = null;
  let page = null;
  let failureScreenshot = '';

  globalThis.console.log(`控制面 E2E 截图目录：${artifactsDir}`);

  try {
    globalThis.console.log(`启动临时真实 bridge：${bridgeUrl}`);
    bridge = await startBridge({ port: bridgePort, env: bridgeEnv });
    globalThis.console.log(`启动 serve.py：${serverUrl}`);
    server = await startServe({ port: servePort, env: serveEnv });

    const workspacePayload = await assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, '/code/workspaces', {
        method: 'POST',
        body: { path: repoDir, name: 'W16 控制面真实仓库' }
      }),
      '创建临时代码工作区',
      201
    );
    const workspaceId = workspacePayload.workspace?.id;
    assert.ok(workspaceId, '真实 bridge 未返回 workspaceId');

    const runTag = `${Date.now().toString(36)}-${randomBytes(2).toString('hex')}`;
    const claudeBin = path.join(binDir, 'claude');
    const codexBin = path.join(binDir, 'codex');
    const coordinatorCmd = `${shellQuote(claudeBin)} -p "$AGENT_OFFICE_PROMPT" --permission-mode acceptEdits --output-format stream-json`;
    const workerCmd = `${shellQuote(codexBin)} exec --sandbox workspace-write "$AGENT_OFFICE_PROMPT"`;

    browser = await launchBrowser(chrome);
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      locale: 'zh-CN'
    });
    page = await context.newPage();

    const pageErrors = [];
    const consoleErrors = [];
    const observedResponses = [];
    page.on('pageerror', (error) => {
      pageErrors.push(error instanceof Error ? error.message : String(error));
    });
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      const text = message.text();
      if (/favicon\.ico/i.test(text)) return;
      consoleErrors.push(text);
    });
    observeBridgeResponses(page, bridge.baseUrl, observedResponses);

    globalThis.console.log('A/4 暂停与继续真实协调者调度');
    const pauseObjective = `W16_CONTROL_PAUSE 暂停继续调度 ${runTag}`;
    const pauseRunPayload = await assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, '/orchestration/runs', {
        method: 'POST',
        body: {
          objective: pauseObjective,
          workspaceId,
          coordinatorCmd,
          coordinatorAgent: 'w16-control-coordinator',
          agentCmd: workerCmd,
          agentName: 'w16-control-worker',
          permissionMode: 'auto-edits',
          concurrency: 2
        }
      }),
      '创建暂停控制协调者运行',
      201
    );
    const pauseRunId = pauseRunPayload.run?.id;
    assert.ok(pauseRunId, '创建暂停控制运行未返回 run.id');
    await waitForCoordinatorReason(stateDir, pauseRunId, 'run_started', 1);
    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(pauseRunId)}/transcript`,
      (payload) =>
        payload.run?.coordinatorStatus === 'idle' && Number(payload.run?.coordinatorTurns || 0) >= 1
          ? payload.run
          : null,
      '初始协调者轮次结束',
      30_000
    );

    await openRun(page, serverUrl, pauseRunId);
    const header = page.getByTestId('workspace-header');
    await waitForVisibleText(header.getByRole('heading', { name: pauseObjective }), '暂停运行标题');
    await waitForHeaderButton(page, '暂停调度', false);
    const pauseButton = header.getByRole('button', { name: '暂停调度', exact: true });
    assert.equal(await pauseButton.isDisabled(), false, '暂停调度按钮初始被禁用');

    const pauseResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      `/orchestration/runs/${pauseRunId}/pause`,
      15_000
    );
    const pauseResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      `/orchestration/runs/${pauseRunId}/pause`,
      '暂停调度',
      async () => {
        await pauseButton.click();
        return pauseResponsePromise;
      },
      async () => {
        const busyButton = header.locator('button.ao-header-pause');
        await waitForVisibleText(busyButton.getByText('处理中…', { exact: true }), '暂停处理中态');
        assert.equal(await busyButton.isDisabled(), true, '暂停处理中按钮未禁用');
        assert.equal(await busyButton.getAttribute('aria-busy'), 'true');
      }
    );
    assertResponseStatus(pauseResponse, 'UI 暂停调度', 200);
    const pausePayload = await pauseResponse.json();
    assert.equal(pausePayload.run?.status, 'paused', '暂停响应 status 非 paused');
    assert.equal(pausePayload.run?.auto, false, '暂停响应 auto 非 false');
    await waitForHeaderButton(page, '继续调度', false);
    const pausedRun = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(pauseRunId)}/transcript`,
      (payload) =>
        payload.run?.status === 'paused' && payload.run?.auto === false ? payload.run : null,
      'bridge 持久化 paused/auto=false',
      15_000
    );
    assert.equal(pausedRun.status, 'paused');
    assert.equal(pausedRun.auto, false);

    const pausedTurns = readCoordinatorTurns(stateDir, pauseRunId).length;
    await delay(1200);
    assert.equal(
      readCoordinatorTurns(stateDir, pauseRunId).length,
      pausedTurns,
      '暂停期间假协调者仍被唤醒'
    );

    const resumeButton = header.getByRole('button', { name: '继续调度', exact: true });
    const resumeResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      `/orchestration/runs/${pauseRunId}/start`,
      15_000
    );
    const resumeResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      `/orchestration/runs/${pauseRunId}/start`,
      '继续调度',
      async () => {
        await resumeButton.click();
        return resumeResponsePromise;
      },
      async () => {
        const busyButton = header.locator('button.ao-header-pause');
        await waitForVisibleText(busyButton.getByText('处理中…', { exact: true }), '继续处理中态');
        assert.equal(await busyButton.isDisabled(), true, '继续处理中按钮未禁用');
        assert.equal(await busyButton.getAttribute('aria-busy'), 'true');
      }
    );
    assertResponseStatus(resumeResponse, 'UI 继续调度', 200);
    const resumePayload = await resumeResponse.json();
    assert.equal(resumePayload.run?.status, 'running', '继续响应 status 非 running');
    assert.equal(resumePayload.run?.auto, true, '继续响应 auto 非 true');
    await waitForHeaderButton(page, '暂停调度', false);
    const resumedRun = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(pauseRunId)}/transcript`,
      (payload) =>
        payload.run?.status === 'running' &&
        payload.run?.auto === true &&
        Number(payload.run?.coordinatorTurns || 0) > Number(pausedRun.coordinatorTurns || 0) &&
        payload.run?.coordinatorStatus === 'idle'
          ? payload.run
          : null,
      'bridge 持久化 running/auto=true 并完成恢复轮次',
      30_000
    );
    assert.equal(resumedRun.status, 'running');
    assert.equal(resumedRun.auto, true);
    await waitForCoordinatorReason(stateDir, pauseRunId, 'user_resume', 1);
    await waitForVisibleText(
      page.getByTestId('session-stream').getByText('W16 调度已恢复', { exact: false }),
      '协调者继续调度后的可见消息',
      20_000
    );
    const pauseScreenshot = path.join(artifactsDir, 'w16-pause-resume-1440.png');
    await page.screenshot({ path: pauseScreenshot, fullPage: true });

    globalThis.console.log('B/4 停止真实运行中的子线程并验证进程退出');
    const stopObjective = `W16_CHILD_STOP 真实停止子线程 ${runTag}`;
    const stopRunPayload = await assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, '/orchestration/runs', {
        method: 'POST',
        body: {
          objective: stopObjective,
          workspaceId,
          coordinatorCmd,
          coordinatorAgent: 'w16-child-coordinator',
          agentCmd: workerCmd,
          agentName: 'w16-child-run-worker',
          permissionMode: 'auto-edits',
          concurrency: 2
        }
      }),
      '创建子线程停止运行',
      201
    );
    const stopRunId = stopRunPayload.run?.id;
    assert.ok(stopRunId, '创建子线程运行未返回 run.id');
    const childDispatch = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(stopRunId)}/transcript`,
      (payload) => {
        const tasks = payload.tasks || [];
        const dispatches = payload.dispatches || [];
        const parentTask = tasks.find((row) => row.title === 'W16 父 Worker');
        const childTask = tasks.find((row) => row.title === 'W16 子线程');
        const parent = parentTask
          ? dispatches.find((row) => row.taskId === parentTask.id && row.codeRunId)
          : null;
        const child = childTask
          ? dispatches.find(
              (row) => row.taskId === childTask.id && row.parentDispatchId === parent?.id
            )
          : null;
        return parent && child && child.codeRunId
          ? {
              parentId: parent.id,
              childId: child.id,
              parentStatus: parent.status,
              childStatus: child.status
            }
          : null;
      },
      '真实父线程与子线程派发',
      60_000
    );
    const { parentId, childId } = childDispatch;
    const parentPidFile = path.join(stateDir, `w16-worker-${parentId}.json`);
    const childPidFile = path.join(stateDir, `w16-worker-${childId}.json`);
    const parentRecord = await waitForPidRecord(parentPidFile, '父 Worker');
    const childRecord = await waitForPidRecord(childPidFile, '子 Worker');
    assert.equal(isProcessTargetAlive(parentRecord.pid), true, '父 Worker 初始未存活');
    assert.equal(isProcessTargetAlive(childRecord.pid), true, '子 Worker 初始未存活');
    assert.equal(isProcessTargetAlive(childRecord.childPid), true, '子 Worker 子进程初始未存活');
    assert.equal(isProcessTargetAlive(-childRecord.pgid), true, '子 Worker 进程组初始未存活');

    await openRun(page, serverUrl, stopRunId);
    await waitForVisibleText(
      page.getByTestId('workspace-header').getByRole('heading', { name: stopObjective }),
      '子线程运行标题'
    );
    const childCard = page.locator(`[data-testid="worker-card"][data-worker-id="${childId}"]`);
    await waitForVisibleText(childCard, '真实子 Worker 卡片', 30_000);
    const openThreadButton = childCard.getByRole('button', { name: /查看子线程/ });
    await waitForVisibleText(openThreadButton, '查看子线程按钮', 15_000);
    await openThreadButton.click();
    const childPanel = page.locator(
      `[data-testid="child-thread-panel"][data-worker-id="${childId}"]`
    );
    await waitForVisibleText(childPanel, '子线程面板');
    await waitForVisibleText(childPanel.getByTestId('stop-thread-button'), '停止子树按钮');

    await childPanel.getByTestId('stop-thread-button').click();
    await waitForVisibleText(childPanel.getByTestId('confirm-stop-thread'), '停止子线程二次确认');
    await childPanel.getByTestId('cancel-stop-thread').click();
    await waitForVisibleText(childPanel.getByTestId('stop-thread-button'), '取消后恢复停止按钮');
    await delay(250);
    assert.equal(
      countObserved(observedResponses, 'POST', `/orchestration/dispatches/${childId}/stop`),
      0,
      '取消停止确认仍发送了 stop 请求'
    );

    await childPanel.getByTestId('stop-thread-button').click();
    const confirmStop = childPanel.getByTestId('confirm-stop-thread');
    await waitForVisibleText(confirmStop, '确认停止子线程按钮');
    const stopResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      `/orchestration/dispatches/${childId}/stop`,
      30_000
    );
    const stopResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      `/orchestration/dispatches/${childId}/stop`,
      '停止真实子线程',
      async () => {
        await confirmStop.click();
        return stopResponsePromise;
      },
      async () => {
        await waitForVisibleText(confirmStop.getByText('停止中…', { exact: true }), '停止处理中态');
        assert.equal(await confirmStop.isDisabled(), true, '停止处理中按钮未禁用');
        assert.equal(await confirmStop.getAttribute('aria-busy'), 'true');
        assert.equal(
          await childPanel.getByTestId('cancel-stop-thread').isDisabled(),
          true,
          '停止处理中取消按钮未禁用'
        );
      }
    );
    assertResponseStatus(stopResponse, 'UI 停止子线程', 200);
    const stopPayload = await stopResponse.json();
    assert.equal(stopPayload.dispatch?.status, 'stopped', 'stop 响应 dispatch.status 非 stopped');
    assert.equal(stopPayload.stopProof?.confirmed, true, 'stop 响应缺少 confirmed=true');

    const stopFeedback = childPanel.getByTestId('stop-thread-feedback');
    await waitForVisibleText(stopFeedback, '子线程停止成功反馈');
    assert.match(
      (await stopFeedback.textContent()) || '',
      /已停止子线程/,
      '子线程面板未显示停止成功文案'
    );
    const stopProof = stopFeedback.getByTestId('stop-proof');
    await waitForVisibleText(stopProof, '子线程停止证明');
    assert.equal(await stopProof.getAttribute('data-confirmed'), 'true');
    assert.match((await stopProof.textContent()) || '', /confirmed/);
    await waitForVisibleText(
      childPanel.locator('.ao-thread-chip').filter({ hasText: '已停止' }),
      '子线程面板状态变为已停止'
    );

    const stoppedBridgeChild = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(stopRunId)}/transcript`,
      (payload) => {
        const child = (payload.dispatches || []).find((row) => row.id === childId);
        const parent = (payload.dispatches || []).find((row) => row.id === parentId);
        return child?.status === 'stopped' &&
          child?.stopProof?.confirmed === true &&
          parent?.status === 'running'
          ? { child, parent }
          : null;
      },
      'bridge 持久化子线程 stopped 与 stopProof.confirmed=true',
      20_000
    );
    assert.equal(stoppedBridgeChild.child.stopProof.confirmed, true);
    assert.equal(stoppedBridgeChild.child.stopReason, 'stop_requested');
    assert.notEqual(stoppedBridgeChild.parent.status, 'stopped', '停止子线程时误停了父 Worker');

    await waitForProcessExit(childRecord.pid, '子 Worker 主进程');
    await waitForProcessExit(childRecord.childPid, '子 Worker 子进程');
    await waitForProcessGroupExit(childRecord.pgid, '子 Worker 进程组');
    assert.equal(isProcessTargetAlive(parentRecord.pid), true, '停止子线程时父 Worker 也退出');
    const stopScreenshot = path.join(artifactsDir, 'w16-child-stopped-1440.png');
    await page.screenshot({ path: stopScreenshot, fullPage: true });

    const cleanupParent = await bridgeRequest(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/dispatches/${parentId}/stop`,
      { method: 'POST', body: {} }
    );
    await assertBridgeOk(cleanupParent, '清理父 Worker', 200);
    await waitForProcessExit(parentRecord.pid, '父 Worker 主进程');
    await waitForProcessExit(parentRecord.childPid, '父 Worker 子进程');
    await waitForProcessGroupExit(parentRecord.pgid, '父 Worker 进程组');

    globalThis.console.log('C/4 通过 PushConfirm 推送到临时裸远端');
    const pushObjective = `W16_PUSH_TARGET 真实 Push ${runTag}`;
    const pushRunPayload = await assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, '/orchestration/runs', {
        method: 'POST',
        body: {
          objective: pushObjective,
          workspaceId,
          agentCmd: workerCmd,
          agentName: 'w16-push-worker',
          permissionMode: 'auto-edits',
          concurrency: 1
        }
      }),
      '创建 Push 运行',
      201
    );
    const pushRunId = pushRunPayload.run?.id;
    assert.ok(pushRunId, '创建 Push 运行未返回 run.id');
    const pushTaskPayload = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/runs/${encodeURIComponent(pushRunId)}/tasks`,
        {
          method: 'POST',
          body: {
            title: 'W16 生成待推送提交',
            spec: '在 worktree 中写入 w16-push.txt 后正常退出。'
          }
        }
      ),
      '创建 Push 任务',
      201
    );
    const pushTaskId = pushTaskPayload.task?.id;
    assert.ok(pushTaskId, '创建 Push 任务未返回 task.id');
    const pushDispatchPayload = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/tasks/${encodeURIComponent(pushTaskId)}/dispatch`,
        { method: 'POST', body: {} }
      ),
      '派发 Push Worker',
      201
    );
    const pushDispatchId = pushDispatchPayload.dispatch?.id;
    const codeRunId =
      pushDispatchPayload.dispatch?.codeRunId || pushDispatchPayload.codeRun?.id || '';
    assert.ok(pushDispatchId && codeRunId, 'Push Worker 未返回 dispatch/codeRunId');
    const waitingCodeRun = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/code/runs/${encodeURIComponent(codeRunId)}`,
      (payload) => (payload.run?.status === 'waiting_approval' ? payload.run : null),
      'Push Worker 产生待审提交',
      40_000
    );
    const branch = waitingCodeRun.branch;
    assert.ok(branch, 'Push code run 缺少 branch');
    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/code/runs/${encodeURIComponent(codeRunId)}/diff?scope=turn`,
      (payload) => String(payload.diff || '').includes('W16 真实 Push 内容'),
      'Push Worker 文件改动进入 diff',
      30_000
    );
    const commitPayload = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/code/runs/${encodeURIComponent(codeRunId)}/commit`,
        { method: 'POST', body: {} }
      ),
      '提交待推送 code run',
      200
    );
    const mergeCommit = commitPayload.mergeCommit;
    assert.ok(mergeCommit, 'commit 响应缺少 mergeCommit');
    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(pushRunId)}/transcript`,
      (payload) => {
        const dispatch = (payload.dispatches || []).find((row) => row.id === pushDispatchId);
        return dispatch?.status === 'completed' ? dispatch : null;
      },
      'Push Worker 在 bridge 中完成',
      20_000
    );

    await openRun(page, serverUrl, pushRunId);
    await waitForVisibleText(
      page.getByTestId('workspace-header').getByRole('heading', { name: pushObjective }),
      'Push 运行标题'
    );
    const inspector = page.getByTestId('inspector');
    await inspector.getByRole('tab', { name: 'Changes' }).click();
    const changes = inspector.getByTestId('changes-pane');
    await waitForVisibleText(changes, 'Changes 面板');

    const commitsResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'GET',
      `/code/runs/${codeRunId}/commits`,
      15_000
    );
    await changes.getByRole('button', { name: 'Commits', exact: true }).click();
    assertResponseStatus(await commitsResponsePromise, '加载真实 commits', 200);
    await waitForVisibleText(changes.getByTestId('commit-list'), 'Commits 列表');
    const commitItem = changes.getByTestId(`commit-${mergeCommit}`);
    await waitForVisibleText(commitItem, '真实提交条目', 20_000);
    assert.match((await commitItem.textContent()) || '', /agent-office merge/);

    const commitDiffResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'GET',
      `/code/runs/${codeRunId}/diff`,
      15_000
    );
    await commitItem.click();
    const commitDiffResponse = await commitDiffResponsePromise;
    assertResponseStatus(commitDiffResponse, '加载 commit diff', 200);
    const commitDiffUrl = new URL(commitDiffResponse.url());
    assert.equal(commitDiffUrl.searchParams.get('scope'), 'commit');
    assert.equal(commitDiffUrl.searchParams.get('commit'), mergeCommit);
    const commitDiffFile = changes.locator('[data-diff-file="w16-push.txt"]');
    await waitForVisibleText(commitDiffFile, 'Commit diff 中的 w16-push.txt', 20_000);
    assert.match((await commitDiffFile.textContent()) || '', /W16 真实 Push 内容/);

    const refName = `refs/heads/${branch}`;
    assert.notEqual(
      runGit(['--git-dir', bareRemoteDir, 'show-ref', '--verify', refName]).status,
      0,
      'Push 前裸远端已存在目标分支'
    );

    await changes.getByTestId('open-push').click();
    let pushModal = page.getByTestId('push-confirm');
    await waitForVisibleText(pushModal, 'PushConfirm 弹窗');
    assert.match((await pushModal.textContent()) || '', /origin/);
    assert.match(
      (await pushModal.textContent()) || '',
      new RegExp(branch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    );
    await pushModal.getByRole('button', { name: '取消', exact: true }).click();
    await pushModal.waitFor({ state: 'hidden', timeout: 5000 });
    await delay(300);
    assert.equal(
      countObserved(observedResponses, 'POST', `/code/runs/${codeRunId}/push`),
      0,
      '取消 PushConfirm 后仍发送了 push 请求'
    );
    assert.notEqual(
      runGit(['--git-dir', bareRemoteDir, 'show-ref', '--verify', refName]).status,
      0,
      '取消 PushConfirm 后裸远端出现了分支'
    );

    const missingRemote = path.join(tempRoot, 'missing-origin.git');
    runChecked('git', ['-C', repoDir, 'remote', 'set-url', 'origin', missingRemote]);
    await changes.getByTestId('open-push').click();
    pushModal = page.getByTestId('push-confirm');
    await waitForVisibleText(pushModal, 'PushConfirm 失败验证弹窗');
    const consoleCountBeforePushFailure = consoleErrors.length;
    const pushFailurePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      `/code/runs/${codeRunId}/push`,
      20_000
    );
    await pushModal.getByTestId('confirm-push').click();
    const pushFailureResponse = await pushFailurePromise;
    assert.equal(pushFailureResponse.status(), 409, '无效远端 Push 未返回 409');
    const pushFailureError = pushModal.getByTestId('push-error');
    await waitForVisibleText(pushFailureError, 'Push 失败提示');
    assert.match((await pushFailureError.textContent()) || '', /推送失败/);
    assert.equal(await pushModal.getByTestId('push-success').count(), 0);
    assert.equal(
      await pushModal.getByTestId('confirm-push').isDisabled(),
      false,
      'Push 失败后未恢复重试'
    );
    assert.match((await pushModal.getByTestId('confirm-push').textContent()) || '', /确认推送/);
    const consoleFailureDeadline = Date.now() + 2000;
    while (
      consoleErrors.length <= consoleCountBeforePushFailure &&
      Date.now() < consoleFailureDeadline
    ) {
      await delay(50);
    }
    const failureWindowErrors = consoleErrors.splice(consoleCountBeforePushFailure);
    const expectedPushNetworkErrors = failureWindowErrors.filter((text) =>
      /Failed to load resource: the server responded with a status of 409/.test(text)
    );
    const unexpectedFailureWindowErrors = failureWindowErrors.filter(
      (text) => !expectedPushNetworkErrors.includes(text)
    );
    consoleErrors.push(...unexpectedFailureWindowErrors);
    assert.equal(
      expectedPushNetworkErrors.length,
      1,
      '真实 Push 409 未产生且仅产生一条预期控制台网络错误'
    );
    runChecked('git', ['-C', repoDir, 'remote', 'set-url', 'origin', bareRemoteDir]);

    const pushSuccessPromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      `/code/runs/${codeRunId}/push`,
      20_000
    );
    const pushSuccessResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      `/code/runs/${codeRunId}/push`,
      '确认 Push',
      async () => {
        await pushModal.getByTestId('confirm-push').click();
        return pushSuccessPromise;
      },
      async () => {
        const confirmPush = pushModal.getByTestId('confirm-push');
        await waitForVisibleText(
          confirmPush.getByText('推送中…', { exact: true }),
          'Push 处理中态'
        );
        assert.equal(await confirmPush.isDisabled(), true, 'Push 处理中按钮未禁用');
        assert.equal(await confirmPush.getAttribute('aria-busy'), 'true');
        assert.equal(
          await pushModal.getByRole('button', { name: '取消', exact: true }).isDisabled(),
          true,
          'Push 处理中取消按钮未禁用'
        );
      }
    );
    assertResponseStatus(pushSuccessResponse, 'UI 确认 Push', 200);
    const pushSuccessPayload = await pushSuccessResponse.json();
    assert.equal(pushSuccessPayload.ok, true);
    assert.ok(pushSuccessPayload.run?.pushConfirmedAt, 'Push 响应缺少 pushConfirmedAt');
    assert.equal(pushSuccessPayload.run?.pushedRemote, 'origin');
    assert.equal(pushSuccessPayload.run?.pushedBranch, branch);
    const pushSuccessNotice = pushModal.getByTestId('push-success');
    await waitForVisibleText(pushSuccessNotice, 'Push 成功回执');
    assert.match((await pushSuccessNotice.textContent()) || '', /推送成功/);
    assert.match((await pushSuccessNotice.textContent()) || '', /pushConfirmedAt：/);
    const pushedConfirm = pushModal.getByTestId('confirm-push');
    assert.equal(await pushedConfirm.isDisabled(), true, 'Push 成功后确认按钮未禁用');
    assert.match((await pushedConfirm.textContent()) || '', /已推送/);

    const persistedPushRun = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/code/runs/${encodeURIComponent(codeRunId)}`,
      (payload) =>
        payload.run?.pushConfirmedAt &&
        payload.run?.pushedBranch === branch &&
        payload.run?.pushedRemote === 'origin'
          ? payload.run
          : null,
      'bridge 持久化 pushConfirmedAt',
      15_000
    );
    assert.ok(persistedPushRun.committedAt, 'bridge Push run 缺少 committedAt');
    const remoteSha = runChecked('git', ['--git-dir', bareRemoteDir, 'rev-parse', refName]).trim();
    assert.equal(remoteSha, mergeCommit, '裸远端分支未指向已提交的 mergeCommit');
    const remoteSubject = runChecked('git', [
      '--git-dir',
      bareRemoteDir,
      'log',
      '-1',
      '--pretty=%s',
      refName
    ]).trim();
    assert.match(remoteSubject, /agent-office merge/);
    const remoteFile = runChecked('git', [
      '--git-dir',
      bareRemoteDir,
      'show',
      `${refName}:w16-push.txt`
    ]);
    assert.match(remoteFile, /W16 真实 Push 内容/);
    const pushScreenshot = path.join(artifactsDir, 'w16-push-success-1440.png');
    await page.screenshot({ path: pushScreenshot, fullPage: true });

    globalThis.console.log('D/4 UI 行内审阅评论真实落库并投递到 Worker');
    await pushModal.getByRole('button', { name: '关闭推送确认' }).click();
    await pushModal.waitFor({ state: 'hidden', timeout: 5000 });
    const branchScopeResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'GET',
      `/code/runs/${codeRunId}/diff`,
      15_000
    );
    await changes.getByRole('button', { name: '分支', exact: true }).click();
    const branchScopeResponse = await branchScopeResponsePromise;
    assertResponseStatus(branchScopeResponse, '加载分支 diff', 200);
    assert.equal(new URL(branchScopeResponse.url()).searchParams.get('scope'), 'branch');
    const diffFile = changes.locator('[data-diff-file="w16-push.txt"]');
    await waitForVisibleText(diffFile, '分支 diff 中的 w16-push.txt', 20_000);
    const diffRow = diffFile.locator('[role="option"][data-line="1"]').first();
    await waitForVisibleText(diffRow, '可选择 diff 行', 10_000);
    await diffRow.click();
    const commentComposer = changes.getByTestId('comment-composer');
    await waitForVisibleText(commentComposer, '行内评论编辑器');
    const commentBody = `W16_REVIEW_COMMENT 请保留此内容并补充验证 ${runTag}`;
    await commentComposer.getByLabel('行内评论内容').fill(commentBody);

    const commentResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      `/code/runs/${codeRunId}/comments`,
      30_000
    );
    const commentResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      `/code/runs/${codeRunId}/comments`,
      '提交行内审阅评论',
      async () => {
        await changes.getByTestId('send-comment').click();
        return commentResponsePromise;
      },
      async () => {
        const sendComment = changes.getByTestId('send-comment');
        await waitForVisibleText(sendComment.getByText('发送中…', { exact: true }), '评论发送中态');
        assert.equal(await sendComment.isDisabled(), true, '评论发送中按钮未禁用');
        assert.equal(await sendComment.getAttribute('aria-busy'), 'true');
        assert.equal(await commentComposer.getAttribute('aria-busy'), 'true');
      }
    );
    assertResponseStatus(commentResponse, 'UI 提交审阅评论', 201);
    const commentPayload = await commentResponse.json();
    const commentId = commentPayload.comment?.id;
    assert.ok(commentId, '评论响应缺少 comment.id');
    assert.equal(commentPayload.comment?.body, commentBody);
    assert.equal(commentPayload.comment?.file, 'w16-push.txt');
    assert.equal(commentPayload.comment?.line, 1);
    assert.equal(commentPayload.comment?.deliveryStatus, 'delivered');
    assert.ok(commentPayload.comment?.deliveredToDispatchId, '评论未投递到跟进 dispatch');
    assert.equal(commentPayload.comment?.targetType, 'worker');

    const commentNotice = changes.getByTestId('comment-submit-notice');
    await waitForVisibleText(commentNotice, '评论提交成功提示');
    assert.match((await commentNotice.textContent()) || '', /评论已提交.*已投递/);
    const commentCard = changes.getByTestId(`review-comment-${commentId}`);
    await waitForVisibleText(commentCard, '新评论卡片');
    assert.match((await commentCard.textContent()) || '', new RegExp(commentBody));
    assert.match((await commentCard.textContent()) || '', /已投递/);

    const persistedComment = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/code/runs/${encodeURIComponent(codeRunId)}/comments`,
      (payload) => {
        const comment = (payload.comments || []).find((row) => row.id === commentId);
        return comment?.body === commentBody && comment?.replyStatus === 'replied' ? comment : null;
      },
      'bridge 评论落库并收到 Worker 回复',
      30_000
    );
    assert.equal(persistedComment.deliveryStatus, 'delivered');
    assert.equal(persistedComment.deliveryAction, 'followup');
    assert.equal(persistedComment.replyStatus, 'replied');
    assert.ok(persistedComment.replySummary, '已回复评论缺少 replySummary');
    const queuePayload = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/runs/${encodeURIComponent(pushRunId)}/queue`
      ),
      '读取评论投递队列',
      200
    );
    const queueComment = (queuePayload.queue || []).find(
      (row) => row.id === persistedComment.messageId
    );
    assert.ok(queueComment, '评论对应队列消息不存在');
    assert.equal(queueComment.status, 'delivered');
    assert.equal(queueComment.target, pushDispatchId);
    assert.match(queueComment.text || '', new RegExp(commentBody));

    const followDispatch = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(pushRunId)}/transcript`,
      (payload) =>
        (payload.dispatches || []).find(
          (row) =>
            row.id === persistedComment.deliveredToDispatchId &&
            row.status === 'completed' &&
            row.codeRunId
        ) || null,
      '评论跟进 dispatch 完成',
      30_000
    );
    const followCodeRun = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/code/runs/${encodeURIComponent(followDispatch.codeRunId)}`
      ),
      '读取评论跟进 code run',
      200
    );
    const followWorktree = followCodeRun.run?.worktree;
    assert.ok(followWorktree, '评论跟进 code run 缺少 worktree');
    assert.equal(
      fs.readFileSync(path.join(followWorktree, 'w16-review-followup.txt'), 'utf8'),
      'W16 review feedback handled\n',
      '评论跟进 Worker 未执行修改'
    );

    await inspector.getByRole('tab', { name: '文件' }).click();
    await inspector.getByRole('tab', { name: 'Changes' }).click();
    const reloadedComment = inspector.getByTestId(`review-comment-${commentId}`);
    await waitForVisibleText(reloadedComment, '刷新后的评论卡片', 20_000);
    await waitForVisibleText(
      reloadedComment.locator('[data-reply-status="replied"]'),
      'UI 评论已回复状态'
    );
    const commentScreenshot = path.join(artifactsDir, 'w16-review-comment-1440.png');
    await page.screenshot({ path: commentScreenshot, fullPage: true });

    assert.ok(
      countObserved(observedResponses, 'POST', `/orchestration/runs/${pauseRunId}/pause`) >= 1,
      '未观察到真实暂停调度响应'
    );
    assert.ok(
      countObserved(observedResponses, 'POST', `/orchestration/runs/${pauseRunId}/start`) >= 1,
      '未观察到真实继续调度响应'
    );
    assert.ok(
      countObserved(observedResponses, 'POST', `/orchestration/dispatches/${childId}/stop`) === 1,
      '停止子线程成功请求次数不是 1'
    );
    assert.ok(
      countObserved(observedResponses, 'POST', `/code/runs/${codeRunId}/push`) === 1,
      'Push 成功请求次数不是 1'
    );
    assert.ok(
      countObserved(observedResponses, 'POST', `/code/runs/${codeRunId}/comments`) === 1,
      '审阅评论成功请求次数不是 1'
    );

    assert.deepEqual(pageErrors, [], `页面存在未捕获错误：${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `控制台存在错误：${consoleErrors.join(' | ')}`);

    globalThis.console.log('真实 bridge 控制面 E2E 通过：');
    globalThis.console.log(
      '  - A：UI 暂停/继续 POST 均 200，bridge 持久化 paused/auto=false 与 running/auto=true，恢复后协调者真实再唤醒'
    );
    globalThis.console.log(
      '  - B：UI 确认停止子线程 POST 200，bridge stopped + stopProof.confirmed=true，主进程/子进程/进程组全部退出'
    );
    globalThis.console.log(
      '  - C：PushConfirm 取消不请求；真实失败 409 后可重试；确认后 POST 200，裸远端 refs 指向提交且包含文件内容'
    );
    globalThis.console.log(
      '  - D：UI 行内评论 POST 201，bridge comments/queue 真实持久化，跟进 Worker 完成并回复'
    );
    globalThis.console.log('  - 页面无未捕获异常、无控制台错误');
    globalThis.console.log(`暂停/继续截图：${pauseScreenshot}`);
    globalThis.console.log(`子线程停止截图：${stopScreenshot}`);
    globalThis.console.log(`Push 成功截图：${pushScreenshot}`);
    globalThis.console.log(`审阅评论截图：${commentScreenshot}`);
  } catch (error) {
    if (page && !page.isClosed()) {
      failureScreenshot = path.join(artifactsDir, 'w16-real-bridge-controls-failure.png');
      await page.screenshot({ path: failureScreenshot, fullPage: true }).catch(() => undefined);
    }
    if (bridge?.capture) {
      const logs = bridge.capture.read().trim();
      if (logs) globalThis.console.error(`bridge.py 日志：\n${logs}`);
    }
    if (server?.capture) {
      const logs = server.capture.read().trim();
      if (logs) globalThis.console.error(`serve.py 日志：\n${logs}`);
    }
    if (failureScreenshot) {
      globalThis.console.error(`失败截图：${failureScreenshot}`);
    }
    throw error;
  } finally {
    if (browser) {
      await browser.close().catch(() => undefined);
    }
    cleanupTemporaryWorkers(stateDir, tempRoot);
    await stopProcess(server?.child);
    await stopProcess(bridge?.child);
    stopTrackedRunners(stateDir);
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

try {
  await main();
} catch (error) {
  globalThis.console.error(
    `真实 bridge 控制面 E2E 失败：${error instanceof Error ? error.stack : String(error)}`
  );
  process.exitCode = 1;
}
