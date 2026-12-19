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
  isPortAvailable,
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
    print("claude-w40-e2e 1.0.0")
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
setup_file = state_dir / ("w40-setup-" + run_id + ".json")
gate_b_file = state_dir / ("w40-gate-b-" + run_id + ".json")
hold_started = state_dir / ("w40-hold-started-" + run_id + ".json")
hold_release = state_dir / ("w40-release-hold-" + run_id + ".json")

try:
    with (state_dir / "w40-coordinator-turns.jsonl").open("a", encoding="utf-8") as handle:
        handle.write(json.dumps({
            "runId": run_id,
            "reason": reason,
            "at": time.time(),
        }) + "\\n")

    if "W40_HOLD_TURN" in prompt:
        hold_started.write_text(
            json.dumps({"runId": run_id, "at": time.time()}),
            encoding="utf-8",
        )
        deadline = time.time() + 25
        while time.time() < deadline and not hold_release.exists():
            time.sleep(0.05)
        if not hold_release.exists():
            raise RuntimeError("timed out waiting for W40 hold release")
    elif (
        "W40_NEWFEATURES" in prompt
        and reason == "run_started"
        and not setup_file.exists()
    ):
        worker_task = orch(
            "task-add",
            "--title",
            "W40 真实 Worktree Worker",
            "--spec",
            "在当前隔离 worktree 写入就绪文件并正常结束，用于检查点验证。",
        )["task"]
        worker = orch(
            "dispatch",
            "--task",
            worker_task["id"],
            "--agent-name",
            "w40-worktree-worker",
        )["dispatch"]
        gate_task = orch(
            "task-add",
            "--title",
            "W40 人工问题 A",
            "--spec",
            "等待用户在 Needs You 中提交回答。",
        )["task"]
        gate = orch(
            "gate-create",
            "--task",
            gate_task["id"],
            "--question",
            "W40 Gate A：是否允许继续本轮工作？",
            "--options",
            "允许继续,暂缓处理",
        )["gate"]
        setup_file.write_text(
            json.dumps({
                "runId": run_id,
                "workerTaskId": worker_task["id"],
                "workerDispatchId": worker["id"],
                "gateATaskId": gate_task["id"],
                "gateAId": gate["id"],
            }),
            encoding="utf-8",
        )
        orch("say", "--text", "W40 已创建真实 Worktree Worker 与 Gate A")
    elif "W40_CREATE_GATE_B" in prompt and not gate_b_file.exists():
        gate_task = orch(
            "task-add",
            "--title",
            "W40 人工问题 B",
            "--spec",
            "等待用户在 Needs You 中拒绝。",
        )["task"]
        gate = orch(
            "gate-create",
            "--task",
            gate_task["id"],
            "--question",
            "W40 Gate B：是否确认继续这项请求？",
            "--options",
            "批准执行",
        )["gate"]
        gate_b_file.write_text(
            json.dumps({
                "runId": run_id,
                "gateBTaskId": gate_task["id"],
                "gateBId": gate["id"],
            }),
            encoding="utf-8",
        )
        orch("say", "--text", "W40 已创建 Gate B 供拒绝路径验证")
    elif "W40_NEWFEATURES" in prompt:
        orch("say", "--text", "W40 协调者完成本轮：" + (reason or "wake"))
except Exception as exc:
    sys.stderr.write("fake W40 coordinator error: " + str(exc) + "\\n")
    raise SystemExit(1)

print("fake goal coordinator turn complete", flush=True)
`;

  const codexScript = `#!/usr/bin/env python3
import json
import os
import sys
import time
from pathlib import Path

if "--version" in sys.argv[1:]:
    print("codex-w40-e2e 1.0.0")
    raise SystemExit(0)

prompt = os.environ.get("AGENT_OFFICE_PROMPT", "")
dispatch_id = os.environ.get("AGENT_OFFICE_ORCH_DISPATCH", "unknown")
state_dir = Path(os.environ.get("BRIDGE_STATE_DIR", os.getcwd()))
worktree = Path(os.environ.get("AGENT_OFFICE_WORKTREE") or os.getcwd())
fail_marker = state_dir / "w40-retry-failed-once"

if "W40_WAIT_STOP" in prompt:
    (state_dir / ("w40-wait-started-" + dispatch_id + ".json")).write_text(
        json.dumps({"dispatchId": dispatch_id}),
        encoding="utf-8",
    )
    print("waiting for human approval requested by W40_WAIT_STOP", flush=True)
    time.sleep(90)
    print("W40 wait worker reached timeout", flush=True)
elif "W40_FAIL_RETRY" in prompt:
    if not fail_marker.exists():
        fail_marker.write_text(dispatch_id + "\\n", encoding="utf-8")
        print("W40 first failed worker exits non-zero intentionally", file=sys.stderr, flush=True)
        raise SystemExit(9)
    (state_dir / ("w40-retry-worker-" + dispatch_id + ".json")).write_text(
        json.dumps({
            "dispatchId": dispatch_id,
            "worktree": str(worktree),
        }),
        encoding="utf-8",
    )
    (worktree / "w40-retry-worker.txt").write_text(
        "W40 retry worker completed after Needs You retry\\n",
        encoding="utf-8",
    )
    print("W40 retry worker completed", flush=True)
elif "W40" in prompt:
    (worktree / "w40-worker-ready.txt").write_text(
        "W40 worker ready\\n",
        encoding="utf-8",
    )
    (state_dir / ("w40-worker-" + dispatch_id + ".json")).write_text(
        json.dumps({
            "dispatchId": dispatch_id,
            "worktree": str(worktree),
        }),
        encoding="utf-8",
    )
    print("W40 worktree worker completed", flush=True)
else:
    print("W40 worker no-op", flush=True)
`;

  writeExecutable(path.join(binDir, 'claude'), claudeScript);
  writeExecutable(path.join(binDir, 'codex'), codexScript);
}

function pathMatches(pathname, matcher) {
  if (typeof matcher === 'string') return pathname === matcher;
  matcher.lastIndex = 0;
  return matcher.test(pathname);
}

async function assertBridgeOk(result, label, expectedStatus = null) {
  assert.ok(result.status >= 200 && result.status < 300, bridgeFailure(label, result));
  if (expectedStatus !== null) {
    assert.equal(result.status, expectedStatus, bridgeFailure(label, result));
  }
  return result.payload;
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

function observeBridgeRequests(page, bridgeBase, observedRequests) {
  page.on('request', (request) => {
    let parsed;
    try {
      parsed = new URL(request.url());
    } catch {
      return;
    }
    if (parsed.origin !== bridgeBase) return;
    let body = null;
    const raw = request.postData();
    if (raw) {
      try {
        body = JSON.parse(raw);
      } catch {
        body = null;
      }
    }
    observedRequests.push({
      method: request.method(),
      pathname: parsed.pathname,
      body
    });
  });
}

function countRequests(observedRequests, method, pathname) {
  return observedRequests.filter(
    (entry) =>
      entry.method === method &&
      (typeof pathname === 'string'
        ? entry.pathname === pathname
        : pathMatches(entry.pathname, pathname))
  ).length;
}

function checkpointItem(page, checkpointId) {
  return page.locator(`[data-testid="checkpoint-item"][data-checkpoint-id="${checkpointId}"]`);
}

function gateItem(modal, gateId) {
  return modal.locator(`[data-testid="needsyou-gate-item"][data-gate-id="${gateId}"]`);
}

function workerItem(modal, workerId) {
  return modal.locator(`[data-testid="needsyou-worker-item"][data-worker-id="${workerId}"]`);
}

function failureItem(modal, dispatchId) {
  return modal.locator(`[data-testid="needsyou-failure-item"][data-worker-id="${dispatchId}"]`);
}

function pageWidthMetrics(page) {
  return page.evaluate(() => ({
    innerWidth: globalThis.window.innerWidth,
    documentScrollWidth: globalThis.document.documentElement.scrollWidth,
    bodyScrollWidth: globalThis.document.body.scrollWidth
  }));
}

async function assertNoHorizontalOverflow(page, label, expectedWidth = null) {
  const metrics = await pageWidthMetrics(page);
  if (expectedWidth !== null) {
    assert.equal(metrics.innerWidth, expectedWidth, `${label}视口宽度异常`);
  }
  assert.ok(
    metrics.documentScrollWidth <= metrics.innerWidth + 1,
    `${label}页面横向溢出：documentElement.scrollWidth=${metrics.documentScrollWidth}, innerWidth=${metrics.innerWidth}`
  );
  assert.ok(
    metrics.bodyScrollWidth <= metrics.innerWidth + 1,
    `${label}页面横向溢出：body.scrollWidth=${metrics.bodyScrollWidth}, innerWidth=${metrics.innerWidth}`
  );
  return metrics;
}

async function assertLocatorWithinViewport(locator, label, width, height = null) {
  await locator.scrollIntoViewIfNeeded().catch(() => undefined);
  const box = await locator.boundingBox();
  assert.ok(box, `${label}缺少可测量边界框`);
  assert.ok(box.x >= -1, `${label}左侧越界：${JSON.stringify(box)}`);
  assert.ok(box.x + box.width <= width + 1, `${label}右侧越界：${JSON.stringify(box)}`);
  if (height !== null) {
    assert.ok(box.y >= -1, `${label}顶部越界：${JSON.stringify(box)}`);
    assert.ok(box.y + box.height <= height + 1, `${label}底部越界：${JSON.stringify(box)}`);
  }
  return box;
}

async function waitForJsonFile(file, label, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  let lastError = '';
  while (Date.now() < deadline) {
    if (fs.existsSync(file)) {
      try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
    }
    await delay(100);
  }
  throw new Error(`等待 ${label} JSON 超时：${file}${lastError ? `；${lastError}` : ''}`);
}

async function findServePortWithWait(timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if ((await isPortAvailable(5173)) || (await isPortAvailable(5174))) {
      return findServeOriginPort();
    }
    await delay(150);
  }
  return findServeOriginPort();
}

async function openRun(page, serverUrl, bridgeBase, runId, label = 'Run') {
  const streamPath = `/orchestration/runs/${encodeURIComponent(runId)}/stream`;
  const startedAt = Date.now();
  let streamResponseAt = 0;
  const streamResponsePromise = waitForBridgeResponse(
    page,
    bridgeBase,
    'GET',
    streamPath,
    15_000
  ).then((response) => {
    streamResponseAt = Date.now();
    return response;
  });
  streamResponsePromise.catch(() => undefined);
  await page.goto(`${serverUrl}?run=${encodeURIComponent(runId)}&legacy=1`, {
    waitUntil: 'domcontentloaded',
    timeout: 30_000
  });
  await waitForVisibleText(page.getByTestId('workspace-shell'), '工作区壳层');
  await waitForSelectedRun(page, runId);
  const streamResponse = await streamResponsePromise;
  assertResponseStatus(streamResponse, `${label} SSE 事件流`, 200);
  const streamHeaders = await streamResponse.allHeaders();
  const contentType = String(streamHeaders['content-type'] || '');
  assert.match(
    contentType,
    /text\/event-stream/i,
    `${label} SSE 响应 content-type 异常：${contentType || '(缺失)'}`
  );
  const elapsedMs = streamResponseAt - startedAt;
  assert.ok(
    elapsedMs >= 0 && elapsedMs <= 10_000,
    `${label} 打开后 SSE 建立时机异常：${elapsedMs}ms`
  );
  return {
    status: streamResponse.status(),
    contentType,
    elapsedMs,
    streamPath
  };
}

async function waitForCoordinatorIdle(bridgeBase, sessionToken, runId, label, timeout = 30_000) {
  return waitForBridgeJson(
    bridgeBase,
    sessionToken,
    `/orchestration/runs/${encodeURIComponent(runId)}/transcript`,
    (payload) => {
      const run = payload.run;
      if (!run) return null;
      if (run.coordinatorSessionActive) return null;
      if (run.coordinatorStatus !== 'idle') return null;
      return run;
    },
    label,
    timeout
  );
}

async function waitForGoalUi(page, status, label, timeout = 15_000) {
  try {
    await page.waitForFunction(
      (expected) => {
        const node = globalThis.document.querySelector('[data-testid="goal-status"]');
        return node?.getAttribute('data-status') === expected;
      },
      status,
      { timeout }
    );
  } catch (error) {
    throw new Error(
      `${label} 未进入 goal-status=${status}：${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }
}

async function sendComposerMessage({ page, bridgeBase, runId, text, label, observedRequests }) {
  const composer = page.getByTestId('composer');
  const input = composer.getByTestId('composer-input');
  const sendButton = composer.getByTestId('composer-send');
  await waitForVisibleText(input, `${label}输入框`);
  await input.fill(text);
  await page.waitForFunction(
    () => {
      const button = globalThis.document.querySelector('[data-testid="composer-send"]');
      return button?.disabled === false;
    },
    null,
    { timeout: 5000 }
  );
  const pathname = `/orchestration/runs/${runId}/messages`;
  const before = countRequests(observedRequests, 'POST', pathname);
  const responsePromise = waitForBridgeResponse(page, bridgeBase, 'POST', pathname, 20_000);
  const response = await holdBridgeRequest(
    page,
    bridgeBase,
    'POST',
    pathname,
    label,
    async () => {
      await sendButton.click();
      return responsePromise;
    },
    async () => {
      await waitForVisibleText(composer.getByText('发送中…', { exact: true }), `${label}处理中态`);
      assert.equal(await composer.getAttribute('aria-busy'), 'true', `${label}未标记 busy`);
      assert.equal(await sendButton.isDisabled(), true, `${label}发送中按钮未禁用`);
      assert.equal(await sendButton.getAttribute('aria-busy'), 'true');
      assert.equal(await input.isDisabled(), true, `${label}发送中输入框未禁用`);
      await composer.evaluate((form) => {
        form.dispatchEvent(new globalThis.Event('submit', { bubbles: true, cancelable: true }));
      });
      await delay(80);
    }
  );
  assertResponseStatus(response, label);
  await page.waitForFunction(
    () => {
      const form = globalThis.document.querySelector('[data-testid="composer"]');
      const textarea = globalThis.document.querySelector('[data-testid="composer-input"]');
      return form?.getAttribute('aria-busy') !== 'true' && textarea?.value === '';
    },
    null,
    { timeout: 10_000 }
  );
  assert.equal(
    countRequests(observedRequests, 'POST', pathname),
    before + 1,
    `${label}发生了重复提交`
  );
  return response;
}

function gitState(worktree) {
  return {
    head: runChecked('git', ['-C', worktree, 'rev-parse', 'HEAD']).trim(),
    branch: runChecked('git', ['-C', worktree, 'symbolic-ref', '--short', 'HEAD']).trim(),
    indexTree: runChecked('git', ['-C', worktree, 'write-tree']).trim(),
    indexEntries: runChecked('git', ['-C', worktree, 'ls-files', '--stage']),
    status: runChecked('git', ['-C', worktree, 'status', '--porcelain=v1', '--untracked-files=all'])
  };
}

async function cleanupSessionHost(stateDir) {
  const daemonPath = path.join(stateDir, 'session-host', 'daemon.json');
  let pid = 0;
  try {
    const daemon = JSON.parse(fs.readFileSync(daemonPath, 'utf8'));
    pid = Number(daemon.pid);
  } catch {
    return;
  }
  if (!Number.isInteger(pid) || pid <= 1) return;

  function isSessionHost() {
    const info = spawnSync('ps', ['-p', String(pid), '-o', 'command='], {
      encoding: 'utf8'
    });
    return info.status === 0 && /session_host\.py/.test(String(info.stdout || ''));
  }

  const deadline = Date.now() + 4500;
  while (Date.now() < deadline && isSessionHost()) {
    await delay(100);
  }
  if (!isSessionHost()) return;
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    return;
  }
  const stopDeadline = Date.now() + 2000;
  while (Date.now() < stopDeadline && isSessionHost()) {
    await delay(100);
  }
  if (isSessionHost()) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // 进程已退出。
    }
  }
}

function releaseHoldMarkers(stateDir) {
  let names = [];
  try {
    names = fs.readdirSync(stateDir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.startsWith('w40-hold-started-') || !name.endsWith('.json')) continue;
    const runId = name.slice('w40-hold-started-'.length, -'.json'.length);
    try {
      fs.writeFileSync(
        path.join(stateDir, `w40-release-hold-${runId}.json`),
        '{"release":true}\n',
        'utf8'
      );
    } catch {
      // 临时状态目录不可写时交由进程超时退出。
    }
  }
}

async function main() {
  const chrome = findChromium();
  if (!chrome) {
    globalThis.console.log(
      'SKIP 真实 bridge 新功能 E2E：未找到可执行的 Chromium/chrome-headless-shell。请设置 CHROME_BIN 或安装浏览器。'
    );
    return;
  }
  globalThis.console.log(`真实 bridge 新功能 E2E 使用浏览器：${chrome}`);

  runBuild();

  const runTag = `${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-real-bridge-newfeatures-'));
  const stateDir = path.join(tempRoot, 'state');
  const binDir = path.join(tempRoot, 'bin');
  const repoDir = path.join(tempRoot, 'repo');
  const providersFile = path.join(tempRoot, 'providers.empty.json');
  const artifactsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-real-bridge-newfeatures-shots-'));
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

  const baseEnv = isolatedEnv(tempRoot, binDir);
  const [bridgePort, servePort] = await Promise.all([findFreePort(), findServePortWithWait()]);
  const bridgeUrl = `http://127.0.0.1:${bridgePort}`;
  const serverUrl = `http://127.0.0.1:${servePort}/workspace/`;
  const bridgeEnv = {
    ...baseEnv,
    BRIDGE_STATE_DIR: stateDir,
    BRIDGE_STATE: path.join(stateDir, 'bridge-state.json'),
    BRIDGE_PROVIDERS: providersFile,
    AGENT_OFFICE_UPDATE_API: 'http://127.0.0.1:1/disabled',
    AO_RUNNER_HEARTBEAT_SEC: '0.2',
    AO_SESSION_HOST_IDLE_EXIT: '1',
    AGENT_OFFICE_SESSION_STOP_GRACE: '0.25'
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
  let sseEvidence = null;
  const screenshotPaths = [];

  globalThis.console.log(`新功能 E2E 截图目录：${artifactsDir}`);

  try {
    globalThis.console.log(`启动临时真实 bridge：${bridgeUrl}`);
    bridge = await startBridge({ port: bridgePort, env: bridgeEnv });
    globalThis.console.log(`启动 serve.py：${serverUrl}`);
    server = await startServe({ port: servePort, env: serveEnv });

    const workspace = (
      await assertBridgeOk(
        await bridgeRequest(bridge.baseUrl, sessionToken, '/code/workspaces', {
          method: 'POST',
          body: { path: repoDir, name: 'W40 新功能真实仓库' }
        }),
        '创建新功能临时工作区',
        201
      )
    ).workspace;
    assert.ok(workspace?.id, '工作区缺少 id');

    const claudeBin = path.join(binDir, 'claude');
    const codexBin = path.join(binDir, 'codex');
    const coordinatorCmd = `${shellQuote(claudeBin)} -p "$AGENT_OFFICE_PROMPT" --permission-mode acceptEdits --output-format stream-json`;
    const workerCmd = `${shellQuote(codexBin)} exec --sandbox workspace-write "$AGENT_OFFICE_PROMPT"`;
    const mainObjective = `W40_NEWFEATURES 真实新功能 ${runTag}`;
    const mainRun = (
      await assertBridgeOk(
        await bridgeRequest(bridge.baseUrl, sessionToken, '/orchestration/runs', {
          method: 'POST',
          body: {
            objective: mainObjective,
            workspaceId: workspace.id,
            coordinatorCmd,
            coordinatorAgent: 'w40-newfeatures-coordinator',
            agentCmd: workerCmd,
            agentName: 'w40-newfeatures-worker',
            permissionMode: 'auto-edits',
            concurrency: 2,
            autoReleaseSeconds: 3600
          }
        }),
        '创建新功能主 Run',
        201
      )
    ).run;
    assert.ok(mainRun?.id, '主 Run 缺少 id');
    const runId = mainRun.id;

    const setup = await waitForJsonFile(
      path.join(stateDir, `w40-setup-${runId}.json`),
      '假协调者创建 Worker 与 Gate A',
      60_000
    );
    assert.equal(setup.runId, runId, '初始 setup 不属于主 Run');
    const workerDispatchId = setup.workerDispatchId;
    const gateAId = setup.gateAId;
    assert.ok(workerDispatchId && gateAId, '初始 setup 缺少 Worker 或 Gate');

    const secondaryObjective = `W40_SWITCH 另一真实运行 ${runTag}`;
    const secondaryRun = (
      await assertBridgeOk(
        await bridgeRequest(bridge.baseUrl, sessionToken, '/orchestration/runs', {
          method: 'POST',
          body: {
            objective: secondaryObjective,
            workspaceId: workspace.id,
            agentCmd: workerCmd,
            agentName: 'w40-secondary-worker',
            permissionMode: 'auto-edits',
            concurrency: 1
          }
        }),
        '创建 Quick Open 切换用 Run',
        201
      )
    ).run;
    assert.ok(secondaryRun?.id && secondaryRun.id !== runId, '切换用 Run 创建失败');

    const sseObjective = `W40_SSE_IDLE 空闲事件流 ${runTag}`;
    const sseRun = (
      await assertBridgeOk(
        await bridgeRequest(bridge.baseUrl, sessionToken, '/orchestration/runs', {
          method: 'POST',
          body: {
            objective: sseObjective,
            workspaceId: workspace.id,
            agentCmd: workerCmd,
            agentName: 'w40-sse-idle-worker',
            permissionMode: 'auto-edits',
            concurrency: 1
          }
        }),
        '创建 SSE 空闲验证 Run',
        201
      )
    ).run;
    assert.ok(
      sseRun?.id && sseRun.id !== runId && sseRun.id !== secondaryRun.id,
      'SSE 空闲验证 Run 创建失败'
    );

    await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/runs/${encodeURIComponent(runId)}/use`,
        { method: 'POST', body: {} }
      ),
      '预绑定主 Run',
      200
    );
    await waitForCoordinatorIdle(bridge.baseUrl, sessionToken, runId, '初始协调者轮次结束');
    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(runId)}/transcript`,
      (payload) => (payload.gates || []).find((gate) => gate.id === gateAId) || null,
      'Gate A 真实落库',
      15_000
    );

    browser = await launchBrowser(chrome);
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      locale: 'zh-CN'
    });
    page = await context.newPage();

    const pageErrors = [];
    const consoleErrors = [];
    const httpErrors = [];
    const observedRequests = [];
    page.on('pageerror', (error) => {
      pageErrors.push(error instanceof Error ? error.message : String(error));
    });
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      const text = message.text();
      const url = message.location().url || '';
      if (/favicon\.ico/i.test(`${text} ${url}`)) return;
      consoleErrors.push(url ? `${text} (${url})` : text);
    });
    page.on('response', (response) => {
      if (response.status() < 400) return;
      const url = response.url();
      if (/favicon\.ico/i.test(url)) return;
      httpErrors.push(`${response.status()} ${response.request().method()} ${url}`);
    });
    observeBridgeRequests(page, bridge.baseUrl, observedRequests);

    globalThis.console.log('1/7 打开真实页面并验证 Quick Open 命令面板');
    const mainOpen = await openRun(page, serverUrl, bridge.baseUrl, runId, '主 Run');
    globalThis.console.log(
      `  主 Run SSE：GET ${mainOpen.streamPath} ${mainOpen.status}（${mainOpen.contentType}，打开后 ${mainOpen.elapsedMs} ms）`
    );
    const injection = await page.evaluate(() => ({
      token: globalThis.window.AGENT_OFFICE_SESSION || '',
      bridgeUrl: globalThis.localStorage.getItem('agent-office.bridge-url') || ''
    }));
    assert.equal(injection.token, sessionToken, 'serve.py 未注入临时 session token');
    assert.equal(injection.bridgeUrl, bridge.baseUrl, 'serve.py 未注入临时 bridge URL');
    await assertNoHorizontalOverflow(page, '1440px 初始页面', 1440);

    const liveBand = page.getByTestId('live-workspace-band');
    await liveBand.waitFor({ state: 'visible', timeout: 5000 });
    await page.getByTestId('stream-toolbar').waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForFunction(
      () =>
        (
          globalThis.document.querySelector('[data-testid="live-sync-label"]')?.textContent || ''
        ).trim() === '实时同步',
      null,
      { timeout: 8000 }
    );
    const timerBefore = (
      (await page.getByTestId('live-session-timer-value').textContent()) || ''
    ).trim();
    assert.match(
      timerBefore,
      /^(?:\d+天 )?(?:\d{2}:){1,2}\d{2}$/,
      `会话计时格式异常：${timerBefore}`
    );
    await page.waitForFunction(
      (previous) =>
        ((
          globalThis.document.querySelector('[data-testid="live-session-timer-value"]')
            ?.textContent || ''
        ).trim() || '') !== previous,
      timerBefore,
      { timeout: 5000 }
    );
    const progressText = (await page.getByTestId('live-progress-percent').textContent()) || '0%';
    const progressPercent = Number(progressText.replace('%', '').trim());
    assert.ok(
      Number.isFinite(progressPercent) && progressPercent >= 0 && progressPercent <= 100,
      `任务进度百分比异常：${progressText}`
    );
    const progressBar = page.getByRole('progressbar', { name: '任务进度' });
    assert.equal(await progressBar.getAttribute('aria-valuenow'), String(progressPercent));
    assert.ok(
      ((await progressBar.getAttribute('aria-valuetext')) || '').startsWith('任务进度'),
      '任务进度缺少 aria-valuetext'
    );
    assert.ok(
      ((await page.getByTestId('live-progress-counts').textContent()) || '').length > 0,
      '任务进度计数缺失'
    );
    assert.equal(await page.getByTestId('live-current-work').isVisible(), true);
    assert.equal(await page.getByTestId('live-latest-activity').isVisible(), true);
    const activityToggle = page.getByTestId('live-activity-toggle');
    await activityToggle.click();
    const activityPanel = page.getByTestId('live-activity-panel');
    await waitForVisibleText(activityPanel, '任务动态面板');
    await page.waitForFunction(
      () => globalThis.document.querySelectorAll('[data-testid="live-activity-item"]').length > 0,
      null,
      { timeout: 15_000 }
    );
    const activityItemCount = await page.getByTestId('live-activity-item').count();
    assert.ok(activityItemCount > 0, '任务动态面板应显示真实任务/Worker/Gate 事件');
    assert.ok(
      /共 \d+ 条 · 实时更新/.test((await activityPanel.textContent()) || ''),
      '任务动态面板缺少来源说明'
    );
    await activityToggle.click();
    await activityPanel.waitFor({ state: 'hidden', timeout: 5000 });

    await page.waitForFunction(
      (id) => Boolean(globalThis.document.querySelector(`.ao-run-item[data-run-id="${id}"]`)),
      secondaryRun.id,
      { timeout: 15_000 }
    );

    await page.keyboard.press('Control+K');
    let palette = page.getByTestId('command-palette');
    await waitForVisibleText(palette, 'Control+K 命令面板');
    assert.equal(
      await page
        .getByTestId('command-palette-input')
        .evaluate((node) => node === globalThis.document.activeElement),
      true,
      '命令面板输入框未自动聚焦'
    );
    const groupTexts = await page.getByTestId('command-palette-group').allTextContents();
    assert.ok(groupTexts.includes('运行'), `命令面板缺少“运行”分组：${groupTexts.join(',')}`);
    assert.ok(groupTexts.includes('操作'), `命令面板缺少“操作”分组：${groupTexts.join(',')}`);
    const activeBefore = await page
      .locator('[data-testid="command-palette-item"][aria-selected="true"]')
      .getAttribute('data-command-id');
    await page.keyboard.press('ArrowDown');
    const activeAfter = await page
      .locator('[data-testid="command-palette-item"][aria-selected="true"]')
      .getAttribute('data-command-id');
    assert.ok(
      activeBefore && activeAfter && activeAfter !== activeBefore,
      'ArrowDown 未切换活动项'
    );
    const paletteShot = path.join(artifactsDir, 'w40-quick-open-1440.png');
    await page.screenshot({ path: paletteShot, fullPage: true });
    screenshotPaths.push(paletteShot);

    const paletteInput = page.getByTestId('command-palette-input');
    await paletteInput.fill(`__W40_NO_MATCH_${runTag}__`);
    await waitForVisibleText(page.getByTestId('command-palette-empty'), '命令面板无结果空态');
    await paletteInput.fill('W40_SWITCH');
    await page.waitForFunction(
      () =>
        globalThis.document.querySelectorAll('[data-testid="command-palette-item"]').length === 1,
      null,
      { timeout: 5000 }
    );
    assert.match(
      (await page.getByTestId('command-palette-item').textContent()) || '',
      /W40_SWITCH/
    );
    await paletteInput.press('Enter');
    await palette.waitFor({ state: 'hidden', timeout: 5000 });
    await waitForSelectedRun(page, secondaryRun.id);
    await waitForVisibleText(
      page.getByTestId('workspace-header').getByRole('heading', { name: secondaryObjective }),
      'Quick Open 选中另一个 Run 的标题'
    );

    const headerPaletteButton = page
      .getByTestId('workspace-header')
      .getByTestId('open-command-palette');
    await waitForVisibleText(headerPaletteButton, 'Header 快速打开命令面板按钮');
    await headerPaletteButton.click();
    await waitForVisibleText(palette, 'Header 打开的 Command Palette');
    await page.keyboard.press('Escape');
    await palette.waitFor({ state: 'hidden', timeout: 5000 });

    await page.keyboard.press('Control+K');
    await waitForVisibleText(palette, '再次打开的命令面板');
    await page.getByTestId('command-palette-input').fill('打开审查面板');
    await page.waitForFunction(
      () => {
        const items = Array.from(
          globalThis.document.querySelectorAll('[data-testid="command-palette-item"]')
        );
        return items.length === 1 && (items[0].textContent || '').includes('打开审查面板');
      },
      null,
      { timeout: 5000 }
    );
    await page.getByTestId('command-palette-item').click();
    await palette.waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal(
      await page.getByTestId('inspector').isVisible(),
      true,
      '执行“打开审查面板”后 Inspector 不可见'
    );
    assert.match(
      (await page.getByTestId('inspector-slot').getAttribute('class')) || '',
      /\bis-mobile-open\b/,
      '执行“打开审查面板”后未打开 Inspector 抽屉状态'
    );

    await page.keyboard.press('Control+K');
    await waitForVisibleText(palette, '返回主 Run 的命令面板');
    await page.getByTestId('command-palette-input').fill('W40_NEWFEATURES');
    await page.waitForFunction(
      () =>
        globalThis.document.querySelectorAll('[data-testid="command-palette-item"]').length === 1,
      null,
      { timeout: 5000 }
    );
    await page.getByTestId('command-palette-input').press('Enter');
    await palette.waitFor({ state: 'hidden', timeout: 5000 });
    await waitForSelectedRun(page, runId);
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 });
    await waitForVisibleText(page.getByTestId('workspace-shell'), '重载后的工作区壳层');
    await waitForSelectedRun(page, runId);

    const idleOpen = await openRun(page, serverUrl, bridge.baseUrl, sseRun.id, 'SSE 空闲 Run');
    const idleTranscriptPath = `/orchestration/runs/${encodeURIComponent(sseRun.id)}/transcript`;
    const idleTranscript = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      idleTranscriptPath,
      (payload) => {
        const idleRun = payload.run;
        if (idleRun?.coordinatorStatus !== 'idle') return null;
        if (idleRun.coordinatorSessionActive) return null;
        const activeWorkerStatuses = new Set(['queued', 'starting', 'running', 'dispatched']);
        const activeWorkers = (payload.workers || []).filter((worker) =>
          activeWorkerStatuses.has(String(worker?.status || '').toLowerCase())
        );
        return activeWorkers.length === 0 ? payload : null;
      },
      'SSE 空闲 Run 协调者 idle 且无活跃 Worker',
      15_000
    );
    assert.equal(idleTranscript.run.auto, false, 'SSE 验证 Run 应保持自动调度关闭');
    await waitForVisibleText(
      page.getByTestId('stream-message').filter({ hasText: sseObjective }),
      'SSE 空闲 Run 初始创建消息',
      15_000
    );

    // 等一次真实的 4s 空闲轮询完成后再变更，下一笔 transcript 请求不可能是空闲轮询。
    const idlePollResponse = await waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'GET',
      idleTranscriptPath,
      10_000
    );
    assertResponseStatus(idlePollResponse, 'SSE 空闲 Run 轮询基线', 200);
    assert.equal(await idlePollResponse.finished(), null, 'SSE 空闲 Run 轮询响应未完整返回');
    await page.evaluate(
      () =>
        new Promise((resolve) => {
          globalThis.requestAnimationFrame(() => resolve(undefined));
        })
    );

    const sseMutationText = `W40 SSE 空闲 Run 状态变更 ${runTag}`;
    let transcriptRequestAt = 0;
    const transcriptRequestPromise = page
      .waitForRequest(
        (request) => {
          if (request.method() !== 'GET') return false;
          try {
            const parsed = new URL(request.url());
            return parsed.origin === bridge.baseUrl && parsed.pathname === idleTranscriptPath;
          } catch {
            return false;
          }
        },
        { timeout: 5_000 }
      )
      .then((request) => {
        transcriptRequestAt = Date.now();
        return request;
      });
    transcriptRequestPromise.catch(() => undefined);
    const transcriptResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'GET',
      idleTranscriptPath,
      5_000
    );
    transcriptResponsePromise.catch(() => undefined);

    const mutationResult = await bridgeRequest(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(sseRun.id)}/messages`,
      {
        method: 'POST',
        body: {
          type: 'user',
          subject: 'SSE 状态变更',
          body: sseMutationText,
          source: 'browser'
        }
      }
    );
    const mutationReturnedAt = Date.now();
    await assertBridgeOk(mutationResult, 'SSE 空闲 Run 外部状态变更', 201);

    await transcriptRequestPromise;
    const transcriptLatencyMs = transcriptRequestAt - mutationReturnedAt;
    assert.ok(
      transcriptLatencyMs >= 0 && transcriptLatencyMs <= 1500,
      `SSE 空闲 Run 状态变更后 ${transcriptLatencyMs} ms 才请求 transcript，超过 1500ms（空闲轮询为 4000ms）`
    );
    const transcriptResponse = await transcriptResponsePromise;
    assertResponseStatus(transcriptResponse, 'SSE 触发 transcript 刷新', 200);
    await waitForVisibleText(
      page.getByTestId('stream-message').filter({ hasText: sseMutationText }),
      'SSE 空闲 Run 状态变更消息',
      10_000
    );
    const domLatencyMs = Date.now() - mutationReturnedAt;
    assert.ok(
      domLatencyMs >= 0 && domLatencyMs <= 1500,
      `SSE 空闲 Run 状态变更后 ${domLatencyMs} ms 才在 DOM 可见，超过 1500ms`
    );
    assert.equal(
      countRequests(observedRequests, 'GET', idleOpen.streamPath),
      1,
      'SSE 空闲 Run 页面生命周期内发生异常重连或重复建流'
    );
    const sseShot = path.join(artifactsDir, 'w40-sse-idle-refresh-1440.png');
    await page.screenshot({ path: sseShot, fullPage: true });
    screenshotPaths.push(sseShot);
    sseEvidence = {
      streamStatus: mainOpen.status,
      streamContentType: mainOpen.contentType,
      streamOpenedAfterMs: mainOpen.elapsedMs,
      transcriptLatencyMs,
      domLatencyMs
    };
    globalThis.console.log(
      `  空闲 Run SSE：状态变更后 ${transcriptLatencyMs} ms 发出 transcript 请求，${domLatencyMs} ms DOM 可见`
    );
    await openRun(page, serverUrl, bridge.baseUrl, runId, '返回主 Run');

    globalThis.console.log('2/7 Needs You 回答、拒绝、轮询刷新与重复提交防护');
    const needsYouButton = page.getByTestId('open-needsyou');
    await page.waitForFunction(
      () => {
        const button = globalThis.document.querySelector('[data-testid="open-needsyou"]');
        const badge = globalThis.document.querySelector('[data-testid="needsyou-badge"]');
        return (
          button?.getAttribute('aria-label') === '需要你处理（1 项）' &&
          badge?.textContent?.trim() === '1'
        );
      },
      null,
      { timeout: 15_000 }
    );
    await needsYouButton.click();
    let needsYouModal = page.getByTestId('needsyou-modal');
    await waitForVisibleText(needsYouModal, 'Needs You 弹窗');
    let gateAItem = gateItem(needsYouModal, gateAId);
    await waitForVisibleText(gateAItem, 'Gate A 条目');
    assert.match((await gateAItem.textContent()) || '', /W40 Gate A：是否允许继续本轮工作？/);
    const optionTexts = await gateAItem.getByTestId('needsyou-option').allTextContents();
    assert.deepEqual(optionTexts, ['允许继续', '暂缓处理']);
    const needsYouShot = path.join(artifactsDir, 'w40-needsyou-1440.png');
    await page.screenshot({ path: needsYouShot, fullPage: true });
    screenshotPaths.push(needsYouShot);

    const gateAResolvePath = `/orchestration/gates/${gateAId}/resolve`;
    const gateResolveCountBefore = countRequests(observedRequests, 'POST', gateAResolvePath);
    await gateAItem.getByTestId('needsyou-resolve').click();
    const needsYouError = needsYouModal.getByTestId('needsyou-error');
    await waitForVisibleText(needsYouError, 'Needs You 空回答校验');
    assert.match((await needsYouError.textContent()) || '', /请先填写回答后再提交/);
    assert.equal(
      countRequests(observedRequests, 'POST', gateAResolvePath),
      gateResolveCountBefore,
      '空回答校验仍发送了 resolve 请求'
    );
    const gateAAnswer = `W40 Gate A 已由浏览器确认 ${runTag}`;
    await gateAItem.getByTestId('needsyou-answer-input').fill(gateAAnswer);
    const gateAResolvePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      gateAResolvePath,
      15_000
    );
    const gateAResolveResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      gateAResolvePath,
      'Needs You 提交 Gate A 回答',
      async () => {
        await gateAItem.getByTestId('needsyou-resolve').click();
        return gateAResolvePromise;
      },
      async () => {
        await waitForVisibleText(
          gateAItem.getByTestId('needsyou-resolve').getByText('提交中…', { exact: true }),
          'Gate A 提交中态'
        );
        assert.equal(await gateAItem.getByTestId('needsyou-resolve').isDisabled(), true);
        assert.equal(
          await gateAItem.getByTestId('needsyou-resolve').getAttribute('aria-busy'),
          'true'
        );
        assert.equal(await gateAItem.getAttribute('aria-busy'), 'true');
        await gateAItem.locator('form').evaluate((form) => {
          form.requestSubmit();
        });
        await delay(80);
      }
    );
    assertResponseStatus(gateAResolveResponse, 'UI 提交 Gate A 回答', 200);
    assert.equal(
      countRequests(observedRequests, 'POST', gateAResolvePath),
      gateResolveCountBefore + 1,
      'Gate A 提交发生重复请求'
    );
    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(runId)}/transcript`,
      (payload) => {
        const gate = (payload.gates || []).find((row) => row.id === gateAId);
        return gate?.status === 'resolved' &&
          gate.resolution === gateAAnswer &&
          gate.resolvedBy === 'user'
          ? gate
          : null;
      },
      'Gate A 真实 resolved 与 resolution',
      15_000
    );
    await page.waitForFunction(
      (id) => {
        const badge = globalThis.document.querySelector('[data-testid="needsyou-badge"]');
        const button = globalThis.document.querySelector('[data-testid="open-needsyou"]');
        const gate = globalThis.document.querySelector(
          `[data-testid="needsyou-gate-item"][data-gate-id="${id}"]`
        );
        return !gate && !badge && button?.getAttribute('aria-label') === '需要你处理';
      },
      gateAId,
      { timeout: 15_000 }
    );
    await needsYouModal.getByTestId('needsyou-close').click();
    await needsYouModal.waitFor({ state: 'hidden', timeout: 5000 });

    await waitForCoordinatorIdle(
      bridge.baseUrl,
      sessionToken,
      runId,
      'Gate A resolved 后协调者空闲'
    );
    await sendComposerMessage({
      page,
      bridgeBase: bridge.baseUrl,
      runId,
      text: `W40_CREATE_GATE_B ${runTag}`,
      label: 'Composer 触发 Gate B',
      observedRequests
    });
    const gateBSetup = await waitForJsonFile(
      path.join(stateDir, `w40-gate-b-${runId}.json`),
      '假协调者创建 Gate B',
      30_000
    );
    assert.ok(gateBSetup.gateBId, 'Gate B 缺少 id');
    const gateBId = gateBSetup.gateBId;
    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(runId)}/transcript`,
      (payload) => {
        const gate = (payload.gates || []).find((row) => row.id === gateBId);
        return gate?.status === 'open' ? gate : null;
      },
      'Gate B 真实 open',
      15_000
    );
    await page.waitForFunction(
      () => {
        const badge = globalThis.document.querySelector('[data-testid="needsyou-badge"]');
        const button = globalThis.document.querySelector('[data-testid="open-needsyou"]');
        return (
          badge?.textContent?.trim() === '1' &&
          button?.getAttribute('aria-label') === '需要你处理（1 项）'
        );
      },
      null,
      { timeout: 15_000 }
    );
    await needsYouButton.click();
    await waitForVisibleText(needsYouModal, 'Gate B Needs You 弹窗');
    const gateBItem = gateItem(needsYouModal, gateBId);
    await waitForVisibleText(gateBItem, 'Gate B 条目');
    assert.match((await gateBItem.textContent()) || '', /W40 Gate B：是否确认继续这项请求？/);
    const gateBResolvePath = `/orchestration/gates/${gateBId}/resolve`;
    const gateBResolvePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      gateBResolvePath,
      15_000
    );
    const gateBResolveResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      gateBResolvePath,
      'Needs You 拒绝 Gate B',
      async () => {
        await gateBItem.getByTestId('needsyou-reject').click();
        return gateBResolvePromise;
      },
      async () => {
        await waitForVisibleText(
          gateBItem.locator('.ao-needsyou-state').getByText('提交中…', { exact: true }),
          'Gate B 拒绝提交中态'
        );
        assert.equal(await gateBItem.getByTestId('needsyou-reject').isDisabled(), true);
        assert.equal(
          await gateBItem.getByTestId('needsyou-reject').getAttribute('aria-busy'),
          'true'
        );
        assert.equal(await gateBItem.getAttribute('aria-busy'), 'true');
        await gateBItem.getByTestId('needsyou-reject').evaluate((button) => button.click());
        await delay(80);
      }
    );
    assertResponseStatus(gateBResolveResponse, 'UI 拒绝 Gate B', 200);
    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(runId)}/transcript`,
      (payload) => {
        const gate = (payload.gates || []).find((row) => row.id === gateBId);
        return gate?.status === 'resolved' &&
          gate.resolution === '拒绝' &&
          gate.resolvedBy === 'user'
          ? gate
          : null;
      },
      'Gate B 真实拒绝 resolved',
      15_000
    );
    await page.waitForFunction(
      (id) => {
        const badge = globalThis.document.querySelector('[data-testid="needsyou-badge"]');
        const gate = globalThis.document.querySelector(
          `[data-testid="needsyou-gate-item"][data-gate-id="${id}"]`
        );
        return !badge && !gate;
      },
      gateBId,
      { timeout: 15_000 }
    );
    await waitForVisibleText(needsYouModal.getByTestId('needsyou-empty'), 'Needs You 清空态');
    await needsYouModal.getByTestId('needsyou-close').click();
    await needsYouModal.waitFor({ state: 'hidden', timeout: 5000 });
    await waitForCoordinatorIdle(bridge.baseUrl, sessionToken, runId, 'Gate B 后协调者空闲');

    globalThis.console.log('2b/7 Needs You 动作：真实失败 Worker 重试与等待 Worker 停止');
    const actionRun = (
      await assertBridgeOk(
        await bridgeRequest(bridge.baseUrl, sessionToken, '/orchestration/runs', {
          method: 'POST',
          body: {
            objective: `W40 Needs You 可执行动作 ${runTag}`,
            workspaceId: workspace.id,
            agentCmd: workerCmd,
            agentName: 'w40-action-worker',
            permissionMode: 'auto-edits',
            concurrency: 2,
            autoReleaseSeconds: 3600
          }
        }),
        '创建 Needs You 动作 Run',
        201
      )
    ).run;
    assert.ok(actionRun?.id, 'Needs You 动作 Run 缺少 id');
    const actionRunId = actionRun.id;

    const failedTask = (
      await assertBridgeOk(
        await bridgeRequest(
          bridge.baseUrl,
          sessionToken,
          `/orchestration/runs/${encodeURIComponent(actionRunId)}/tasks`,
          {
            method: 'POST',
            body: {
              title: 'W40 失败 Worker 重试',
              spec: 'W40_FAIL_RETRY 首次故意失败，通过 Needs You 重试后正常完成。'
            }
          }
        ),
        '创建失败 Worker 任务',
        201
      )
    ).task;
    assert.ok(failedTask?.id, '失败 Worker 任务缺少 id');
    const failedDispatchPayload = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/tasks/${encodeURIComponent(failedTask.id)}/dispatch`,
        { method: 'POST', body: { agentName: 'w40-failed-once-worker' } }
      ),
      '派发失败一次 Worker',
      201
    );
    const failedDispatchId = failedDispatchPayload.dispatch?.id;
    assert.ok(failedDispatchId, '失败 Worker 缺少 dispatch.id');
    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(actionRunId)}/transcript`,
      (payload) => {
        const dispatch = (payload.dispatches || []).find(
          (row) => row.id === failedDispatchId && row.status === 'failed'
        );
        return dispatch?.error ? dispatch : null;
      },
      '失败 Worker 真实落库',
      40_000
    );

    await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/runs/${encodeURIComponent(actionRunId)}/use`,
        { method: 'POST', body: {} }
      ),
      '绑定 Needs You 动作 Run',
      200
    );
    await openRun(page, serverUrl, bridge.baseUrl, actionRunId, 'Needs You 动作 Run');
    await page.waitForFunction(
      () => {
        const button = globalThis.document.querySelector('[data-testid="open-needsyou"]');
        const badge = globalThis.document.querySelector('[data-testid="needsyou-badge"]');
        return (
          button?.getAttribute('aria-label') === '需要你处理（1 项）' &&
          badge?.textContent?.trim() === '1'
        );
      },
      null,
      { timeout: 15_000 }
    );
    await page.getByTestId('open-needsyou').click();
    needsYouModal = page.getByTestId('needsyou-modal');
    await waitForVisibleText(needsYouModal, 'Needs You 可执行动作弹窗');
    const actionFailureItem = failureItem(needsYouModal, failedDispatchId);
    await waitForVisibleText(actionFailureItem, '失败 Worker 动作条目');

    const retryButton = actionFailureItem.getByTestId('needsyou-retry');
    await waitForVisibleText(retryButton, 'Needs You 重试 Worker 按钮');
    const retryPath = `/orchestration/dispatches/${encodeURIComponent(failedDispatchId)}/retry`;
    const retryCountBefore = countRequests(observedRequests, 'POST', retryPath);
    const retryResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      retryPath,
      15_000
    );
    const retryResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      retryPath,
      'Needs You 重试失败 Worker',
      async () => {
        await retryButton.click();
        return retryResponsePromise;
      },
      async () => {
        await waitForVisibleText(
          retryButton.getByText('重试中…', { exact: true }),
          'Needs You 重试中态'
        );
        assert.equal(await retryButton.isDisabled(), true, '重试处理中按钮未禁用');
        assert.equal(await retryButton.getAttribute('aria-busy'), 'true');
        assert.equal(await actionFailureItem.getAttribute('aria-busy'), 'true');
        await retryButton.evaluate((button) => button.click());
        await delay(80);
      }
    );
    assertResponseStatus(retryResponse, 'UI 重试失败 Worker', 201);
    const retryPayload = await retryResponse.json();
    const retriedDispatchId = retryPayload.dispatch?.id;
    assert.ok(
      retriedDispatchId && retriedDispatchId !== failedDispatchId,
      'Retry 未创建新 dispatch'
    );
    assert.equal(retryPayload.dispatch?.retryOf, failedDispatchId);
    assert.equal(
      countRequests(observedRequests, 'POST', retryPath),
      retryCountBefore + 1,
      'Needs You 重试发生重复请求'
    );
    await waitForVisibleText(
      retryButton.getByText('已重试', { exact: true }),
      'Needs You 重试成功态'
    );
    assert.equal(await retryButton.isDisabled(), true, '重试成功后按钮未禁用');
    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(actionRunId)}/transcript`,
      (payload) => {
        const dispatch = (payload.dispatches || []).find((row) => row.id === retriedDispatchId);
        return dispatch?.retryOf === failedDispatchId && dispatch?.status === 'completed'
          ? dispatch
          : null;
      },
      'Retry 新 dispatch 真实完成',
      30_000
    );

    await needsYouModal.getByTestId('needsyou-close').click();
    await needsYouModal.waitFor({ state: 'hidden', timeout: 5000 });

    const waitingTask = (
      await assertBridgeOk(
        await bridgeRequest(
          bridge.baseUrl,
          sessionToken,
          `/orchestration/runs/${encodeURIComponent(actionRunId)}/tasks`,
          {
            method: 'POST',
            body: {
              title: 'W40 等待 Worker 停止',
              spec: 'W40_WAIT_STOP 保持运行并等待人工处理，通过 Needs You 停止。'
            }
          }
        ),
        '创建等待 Worker 任务',
        201
      )
    ).task;
    assert.ok(waitingTask?.id, '等待 Worker 任务缺少 id');
    const waitingDispatchPayload = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/tasks/${encodeURIComponent(waitingTask.id)}/dispatch`,
        { method: 'POST', body: { agentName: 'w40-waiting-stop-worker' } }
      ),
      '派发等待停止 Worker',
      201
    );
    const waitingDispatchId = waitingDispatchPayload.dispatch?.id;
    assert.ok(waitingDispatchId, '等待 Worker 缺少 dispatch.id');
    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(actionRunId)}/transcript`,
      (payload) => {
        const worker = (payload.workers || []).find(
          (row) =>
            row.id === waitingDispatchId &&
            row.status === 'running' &&
            row.observation?.waitingOnHuman === true
        );
        return worker || null;
      },
      '等待 Worker 观测为 waitingOnHuman',
      30_000
    );
    await page.waitForFunction(
      () => {
        const button = globalThis.document.querySelector('[data-testid="open-needsyou"]');
        const badge = globalThis.document.querySelector('[data-testid="needsyou-badge"]');
        return (
          button?.getAttribute('aria-label') === '需要你处理（2 项）' &&
          badge?.textContent?.trim() === '2'
        );
      },
      null,
      { timeout: 15_000 }
    );
    await page.getByTestId('open-needsyou').click();
    needsYouModal = page.getByTestId('needsyou-modal');
    await waitForVisibleText(needsYouModal, 'Needs You 重试与停止动作弹窗');
    const actionWaitingItem = workerItem(needsYouModal, waitingDispatchId);
    await waitForVisibleText(actionWaitingItem, '等待 Worker 动作条目');
    assert.equal(
      await failureItem(needsYouModal, failedDispatchId).getByTestId('needsyou-retry').isDisabled(),
      true,
      '关闭再打开收件箱后重试完成态丢失'
    );
    const actionsShot = path.join(artifactsDir, 'w40-needsyou-actions-1440.png');
    await page.screenshot({ path: actionsShot, fullPage: false });
    screenshotPaths.push(actionsShot);

    await page.setViewportSize({ width: 390, height: 844 });
    await assertLocatorWithinViewport(needsYouModal, '390px Needs You 动作弹窗', 390, 844);
    await assertNoHorizontalOverflow(page, '390px Needs You 动作弹窗', 390);
    const mobileStopButton = actionWaitingItem.getByTestId('needsyou-stop-worker');
    await mobileStopButton.scrollIntoViewIfNeeded();
    const mobileStopBox = await assertLocatorWithinViewport(
      mobileStopButton,
      '390px Needs You 停止 Worker 按钮',
      390
    );
    assert.ok(mobileStopBox.height >= 40, '390px 停止 Worker 按钮高度不足 40px');
    const mobileRetryButton = failureItem(needsYouModal, failedDispatchId).getByTestId(
      'needsyou-retry'
    );
    await mobileRetryButton.scrollIntoViewIfNeeded();
    const mobileRetryBox = await assertLocatorWithinViewport(
      mobileRetryButton,
      '390px Needs You 重试 Worker 按钮',
      390,
      844
    );
    assert.ok(mobileRetryBox.height >= 40, '390px 重试 Worker 按钮高度不足 40px');
    await mobileStopButton.scrollIntoViewIfNeeded();
    const mobileActionsShot = path.join(artifactsDir, 'w40-needsyou-actions-390.png');
    await page.screenshot({ path: mobileActionsShot, fullPage: false });
    screenshotPaths.push(mobileActionsShot);
    await page.setViewportSize({ width: 1440, height: 1000 });

    const stopButton = actionWaitingItem.getByTestId('needsyou-stop-worker');
    await waitForVisibleText(stopButton, 'Needs You 停止 Worker 按钮');
    await stopButton.click();
    const stopConfirm = actionWaitingItem.getByTestId('needsyou-stop-confirm');
    await waitForVisibleText(stopConfirm, 'Needs You 停止 Worker 确认态');
    assert.match(
      (await actionWaitingItem.textContent()) || '',
      /停止后无法恢复，将等待真实停止证明/
    );
    await actionWaitingItem.getByTestId('needsyou-stop-cancel').click();
    await stopConfirm.waitFor({ state: 'detached', timeout: 5000 });
    assert.equal(await stopButton.isEnabled(), true, '取消停止后按钮未恢复');

    await stopButton.click();
    await waitForVisibleText(stopConfirm, 'Needs You 再次确认停止');
    const stopConfirmShot = path.join(artifactsDir, 'w40-needsyou-stop-confirm-1440.png');
    await page.screenshot({ path: stopConfirmShot, fullPage: false });
    screenshotPaths.push(stopConfirmShot);

    const stopPath = `/orchestration/dispatches/${encodeURIComponent(waitingDispatchId)}/stop`;
    const stopCountBefore = countRequests(observedRequests, 'POST', stopPath);
    const stopResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      stopPath,
      30_000
    );
    const stopResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      stopPath,
      'Needs You 停止等待 Worker',
      async () => {
        await stopConfirm.click();
        return stopResponsePromise;
      },
      async () => {
        await waitForVisibleText(
          stopConfirm.getByText('停止中…', { exact: true }),
          'Needs You 停止中态'
        );
        assert.equal(await stopConfirm.isDisabled(), true, '停止处理中按钮未禁用');
        assert.equal(await stopConfirm.getAttribute('aria-busy'), 'true');
        assert.equal(
          await actionWaitingItem.getByTestId('needsyou-stop-cancel').isDisabled(),
          true,
          '停止处理中取消按钮未禁用'
        );
        assert.equal(await actionWaitingItem.getAttribute('aria-busy'), 'true');
        assert.equal(await needsYouModal.getAttribute('aria-busy'), 'true');
        await stopConfirm.evaluate((button) => button.click());
        await delay(80);
      }
    );
    assertResponseStatus(stopResponse, 'UI 停止等待 Worker', 200);
    const stopPayload = await stopResponse.json();
    assert.equal(stopPayload.dispatch?.status, 'stopped', '停止响应 dispatch.status 非 stopped');
    assert.equal(stopPayload.stopProof?.confirmed, true, '停止响应缺少 confirmed=true');
    assert.equal(
      countRequests(observedRequests, 'POST', stopPath),
      stopCountBefore + 1,
      'Needs You 停止发生重复请求'
    );
    await actionWaitingItem.waitFor({ state: 'detached', timeout: 15_000 });
    const stoppedDispatch = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(actionRunId)}/transcript`,
      (payload) => {
        const dispatch = (payload.dispatches || []).find((row) => row.id === waitingDispatchId);
        return dispatch?.status === 'stopped' && dispatch?.stopProof?.confirmed === true
          ? dispatch
          : null;
      },
      '停止 Worker 真实落库并保留证明',
      15_000
    );
    assert.equal(stoppedDispatch.stopProof.confirmed, true);
    await needsYouModal.getByTestId('needsyou-close').click();
    await needsYouModal.waitFor({ state: 'hidden', timeout: 5000 });

    await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/runs/${encodeURIComponent(runId)}/use`,
        { method: 'POST', body: {} }
      ),
      '返回新功能主 Run',
      200
    );
    await openRun(page, serverUrl, bridge.baseUrl, runId, '动作后返回主 Run');
    await waitForCoordinatorIdle(bridge.baseUrl, sessionToken, runId, '动作 Run 后返回主 Run');

    globalThis.console.log('3/7 Goals 校验、命令评估、暂停/继续、max_reached 与清除');
    await page.locator('#inspector-tab-goal').click();
    const goalPanel = page.getByTestId('goal-panel');
    await waitForVisibleText(goalPanel.getByTestId('goal-criteria-input'), 'Goal 表单');
    const goalPath = `/orchestration/runs/${runId}/goal`;
    const goalPostCountBefore = countRequests(observedRequests, 'POST', goalPath);
    await goalPanel.getByTestId('goal-save').click();
    const goalValidationError = goalPanel.getByTestId('goal-error');
    await waitForVisibleText(goalValidationError, 'Goal 空标准校验');
    assert.equal((await goalValidationError.textContent())?.trim(), '请填写完成标准。');
    assert.equal(
      countRequests(observedRequests, 'POST', goalPath),
      goalPostCountBefore,
      'Goal 空标准校验仍发出了 POST'
    );

    const successCriteria = 'W40 完成标准：验证命令必须成功';
    await goalPanel.getByTestId('goal-criteria-input').fill(successCriteria);
    await goalPanel.getByTestId('goal-verify-input').fill('true');
    await goalPanel.getByTestId('goal-max-iterations').fill('1');
    const saveSuccessPromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      goalPath,
      15_000
    );
    const saveSuccessResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      goalPath,
      'Goal 保存成功标准',
      async () => {
        await goalPanel.getByTestId('goal-save').click();
        return saveSuccessPromise;
      },
      async () => {
        await waitForVisibleText(
          goalPanel.getByTestId('goal-save').getByText('保存中…', { exact: true }),
          'Goal 保存中态'
        );
        assert.equal(await goalPanel.getByTestId('goal-save').isDisabled(), true);
        assert.equal(await goalPanel.getByTestId('goal-save').getAttribute('aria-busy'), 'true');
        await goalPanel.locator('form').evaluate((form) => form.requestSubmit());
        await delay(80);
      }
    );
    assertResponseStatus(saveSuccessResponse, 'UI 保存成功标准 Goal', 200);
    assert.equal(
      countRequests(observedRequests, 'POST', goalPath),
      goalPostCountBefore + 1,
      'Goal 保存发生重复请求'
    );
    await waitForGoalUi(page, 'active', '成功标准 Goal 保存后 UI');
    assert.equal((await goalPanel.getByTestId('goal-status').textContent())?.trim(), '进行中');
    const persistedActiveGoal = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${runId}/goal`,
      (payload) => {
        const goal = payload.goal;
        return goal?.status === 'active' &&
          goal.criteria === successCriteria &&
          goal.verifyCommand === 'true' &&
          goal.maxIterations === 1
          ? goal
          : null;
      },
      '成功标准 Goal 后端持久化',
      15_000
    );
    assert.equal(persistedActiveGoal.iterations, 0);

    await waitForCoordinatorIdle(bridge.baseUrl, sessionToken, runId, '触发成功验证前协调者空闲');
    await sendComposerMessage({
      page,
      bridgeBase: bridge.baseUrl,
      runId,
      text: `W40_GOAL_VERIFY_SUCCESS ${runTag}`,
      label: 'Composer 触发成功 Goal 评估',
      observedRequests
    });
    const metGoal = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${runId}/goal`,
      (payload) => {
        const goal = payload.goal;
        return goal?.status === 'met' &&
          goal.lastCheck?.source === 'command' &&
          goal.lastCheck?.exitCode === 0
          ? goal
          : null;
      },
      'Goal 命令验证 met',
      45_000
    );
    assert.equal(metGoal.lastCheck.met, true);
    assert.equal(metGoal.iterations, 0);
    await waitForGoalUi(page, 'met', 'Goal met 后 UI');
    assert.equal((await goalPanel.getByTestId('goal-status').textContent())?.trim(), '已满足');
    const metCheckText = (await goalPanel.getByTestId('goal-last-check').textContent()) || '';
    assert.match(metCheckText, /命令验证/);
    assert.match(metCheckText, /exitCode：0/);
    assert.match(
      (await goalPanel.getByTestId('goal-iteration').textContent()) || '',
      /已自动继续 0 \/ 1/
    );
    const goalsShot = path.join(artifactsDir, 'w40-goals-met-1440.png');
    await page.screenshot({ path: goalsShot, fullPage: true });
    screenshotPaths.push(goalsShot);

    await goalPanel.getByTestId('goal-edit').click();
    await waitForVisibleText(goalPanel.getByTestId('goal-criteria-input'), 'Goal 编辑表单');
    const failCriteria = 'W40 失败目标：false 验证必须达到上限';
    await goalPanel.getByTestId('goal-criteria-input').fill(failCriteria);
    await goalPanel.getByTestId('goal-verify-input').fill('false');
    await goalPanel.getByTestId('goal-max-iterations').fill('1');
    const saveFailGoalPromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      goalPath,
      15_000
    );
    await goalPanel.getByTestId('goal-save').click();
    assertResponseStatus(await saveFailGoalPromise, 'UI 保存失败验证 Goal', 200);
    await waitForGoalUi(page, 'active', '失败验证 Goal 保存后 UI');
    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${runId}/goal`,
      (payload) =>
        payload.goal?.status === 'active' &&
        payload.goal.verifyCommand === 'false' &&
        payload.goal.criteria === failCriteria
          ? payload.goal
          : null,
      '失败验证 Goal 后端 active',
      15_000
    );

    const pausePath = `/orchestration/runs/${runId}/goal/pause`;
    const pausePromise = waitForBridgeResponse(page, bridge.baseUrl, 'POST', pausePath, 15_000);
    const pauseResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      pausePath,
      'Goal 暂停',
      async () => {
        await goalPanel.getByTestId('goal-pause').click();
        return pausePromise;
      },
      async () => {
        await waitForVisibleText(
          goalPanel.getByTestId('goal-pause').getByText('暂停中…', { exact: true }),
          'Goal 暂停中态'
        );
        assert.equal(await goalPanel.getByTestId('goal-pause').isDisabled(), true);
        assert.equal(await goalPanel.getByTestId('goal-pause').getAttribute('aria-busy'), 'true');
      }
    );
    assertResponseStatus(pauseResponse, 'UI 暂停 Goal', 200);
    await waitForGoalUi(page, 'paused', 'Goal paused 后 UI');
    assert.equal((await goalPanel.getByTestId('goal-status').textContent())?.trim(), '已暂停');
    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${runId}/goal`,
      (payload) => (payload.goal?.status === 'paused' ? payload.goal : null),
      'Goal 后端 paused',
      15_000
    );

    const resumePromise = waitForBridgeResponse(page, bridge.baseUrl, 'POST', pausePath, 15_000);
    const resumeResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      pausePath,
      'Goal 继续',
      async () => {
        await goalPanel.getByTestId('goal-resume').click();
        return resumePromise;
      },
      async () => {
        await waitForVisibleText(
          goalPanel.getByTestId('goal-resume').getByText('继续中…', { exact: true }),
          'Goal 继续中态'
        );
        assert.equal(await goalPanel.getByTestId('goal-resume').isDisabled(), true);
        assert.equal(await goalPanel.getByTestId('goal-resume').getAttribute('aria-busy'), 'true');
      }
    );
    assertResponseStatus(resumeResponse, 'UI 继续 Goal', 200);
    await waitForGoalUi(page, 'active', 'Goal resume 后 UI');
    assert.equal((await goalPanel.getByTestId('goal-status').textContent())?.trim(), '进行中');
    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${runId}/goal`,
      (payload) => (payload.goal?.status === 'active' ? payload.goal : null),
      'Goal 后端 resume active',
      15_000
    );

    await waitForCoordinatorIdle(bridge.baseUrl, sessionToken, runId, '触发失败验证前协调者空闲');
    await sendComposerMessage({
      page,
      bridgeBase: bridge.baseUrl,
      runId,
      text: `W40_GOAL_VERIFY_FAIL ${runTag}`,
      label: 'Composer 触发失败 Goal 评估',
      observedRequests
    });
    const maxReachedGoal = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${runId}/goal`,
      (payload) => {
        const goal = payload.goal;
        return goal?.status === 'max_reached' &&
          goal.iterations === 1 &&
          goal.lastCheck?.met === false &&
          goal.lastCheck?.source === 'command' &&
          goal.lastCheck?.exitCode === 1 &&
          goal.history?.length === 2
          ? goal
          : null;
      },
      'Goal false 自动继续并达到 max_reached',
      45_000
    );
    assert.equal(maxReachedGoal.maxIterations, 1);
    await waitForCoordinatorIdle(
      bridge.baseUrl,
      sessionToken,
      runId,
      'Goal max_reached 后协调者空闲'
    );
    await waitForGoalUi(page, 'max_reached', 'Goal max_reached 后 UI');
    assert.equal((await goalPanel.getByTestId('goal-status').textContent())?.trim(), '已达上限');
    const failedCheckText = (await goalPanel.getByTestId('goal-last-check').textContent()) || '';
    assert.match(failedCheckText, /未满足/);
    assert.match(failedCheckText, /命令验证/);
    assert.match(failedCheckText, /exitCode：1/);
    assert.match(
      (await goalPanel.getByTestId('goal-iteration').textContent()) || '',
      /已自动继续 1 \/ 1/
    );

    await goalPanel.getByTestId('goal-clear').click();
    const goalClearModal = page.getByTestId('goal-clear-modal');
    await waitForVisibleText(goalClearModal, 'Goal 清除确认弹窗');
    const clearPromise = waitForBridgeResponse(page, bridge.baseUrl, 'DELETE', goalPath, 15_000);
    const clearResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'DELETE',
      goalPath,
      'Goal 清除',
      async () => {
        await goalClearModal.getByTestId('goal-clear-confirm').click();
        return clearPromise;
      },
      async () => {
        await waitForVisibleText(
          goalClearModal.getByTestId('goal-clear-confirm').getByText('清除中…', { exact: true }),
          'Goal 清除中态'
        );
        assert.equal(await goalClearModal.getByTestId('goal-clear-confirm').isDisabled(), true);
        assert.equal(
          await goalClearModal.getByTestId('goal-clear-confirm').getAttribute('aria-busy'),
          'true'
        );
      }
    );
    assertResponseStatus(clearResponse, 'UI 清除 Goal', 200);
    await goalClearModal.waitFor({ state: 'hidden', timeout: 5000 });
    await waitForGoalUi(page, 'cleared', 'Goal cleared 后 UI');
    assert.equal((await goalPanel.getByTestId('goal-status').textContent())?.trim(), '已清除');
    assert.equal(await goalPanel.getByTestId('goal-clear').count(), 0, '清除后仍显示清除按钮');
    const clearedGoal = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${runId}/goal`,
      (payload) =>
        payload.goal?.status === 'cleared' && payload.goal.history?.length === 2
          ? payload.goal
          : null,
      'Goal 后端 cleared 且保留历史',
      15_000
    );
    assert.equal(clearedGoal.iterations, 1);

    globalThis.console.log('4/7 检查点创建、run_busy 失败重试、恢复、safety 往返与系统健康');
    const workerDispatch = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(runId)}/transcript`,
      (payload) => {
        const dispatch = (payload.dispatches || []).find((row) => row.id === workerDispatchId);
        return dispatch?.status === 'completed' && dispatch.codeRunId ? dispatch : null;
      },
      '真实 Worker dispatch 完成并保留 worktree',
      45_000
    );
    let worktree = String(workerDispatch.worktree || '').trim();
    if (!worktree) {
      const codeRun = (
        await assertBridgeOk(
          await bridgeRequest(
            bridge.baseUrl,
            sessionToken,
            `/code/runs/${encodeURIComponent(workerDispatch.codeRunId)}`
          ),
          '读取 Worker code run worktree',
          200
        )
      ).run;
      worktree = String(codeRun?.worktree || '').trim();
    }
    assert.ok(worktree && fs.existsSync(worktree), 'Worker worktree 不存在');
    assert.ok(
      fs.existsSync(path.join(worktree, 'w40-worker-ready.txt')),
      'Worker 未在真实 worktree 写入就绪文件'
    );

    await waitForCoordinatorIdle(bridge.baseUrl, sessionToken, runId, '检查点流程开始前协调者空闲');
    await sendComposerMessage({
      page,
      bridgeBase: bridge.baseUrl,
      runId,
      text: `W40_HOLD_TURN ${runTag}`,
      label: 'Composer 启动 busy 失败验证轮次',
      observedRequests
    });
    await waitForJsonFile(
      path.join(stateDir, `w40-hold-started-${runId}.json`),
      '假协调者进入 hold turn',
      15_000
    );

    await page.locator('#inspector-tab-checkpoints').click();
    const checkpointsPanel = page.getByTestId('checkpoints-panel');
    await waitForVisibleText(checkpointsPanel.getByTestId('checkpoints-empty'), '检查点初始空态');
    const checkpointPath = `/orchestration/runs/${runId}/checkpoints`;
    const checkpointLabelInput = checkpointsPanel.getByTestId('checkpoint-label-input');
    const checkpointCreate = checkpointsPanel.getByTestId('checkpoint-create');
    await checkpointLabelInput.fill('W40 忙碌失败');
    const consoleCountBeforeBusy = consoleErrors.length;
    const httpCountBeforeBusy = httpErrors.length;
    const busyFailurePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      checkpointPath,
      15_000
    );
    await checkpointCreate.click();
    const busyFailureResponse = await busyFailurePromise;
    assert.equal(busyFailureResponse.status(), 409, '协调者运行中创建检查点未返回 409');
    const busyFailurePayload = await busyFailureResponse.json();
    assert.equal(busyFailurePayload.code, 'run_busy');
    const checkpointError = checkpointsPanel.getByTestId('checkpoint-error');
    await waitForVisibleText(checkpointError, '检查点 run_busy 失败提示');
    assert.match((await checkpointError.textContent()) || '', /当前运行仍有活动 Worker 或协调者/);
    assert.equal(await checkpointCreate.isDisabled(), false, '检查点失败后创建按钮未恢复');
    assert.equal(await checkpointLabelInput.inputValue(), 'W40 忙碌失败', '检查点失败后标签未保留');
    const consoleBusyDeadline = Date.now() + 2000;
    while (consoleErrors.length <= consoleCountBeforeBusy && Date.now() < consoleBusyDeadline) {
      await delay(50);
    }
    const busyConsoleWindow = consoleErrors.splice(consoleCountBeforeBusy);
    const expectedBusyConsole = busyConsoleWindow.filter((text) =>
      /Failed to load resource: the server responded with a status of 409/.test(text)
    );
    const unexpectedBusyConsole = busyConsoleWindow.filter(
      (text) => !expectedBusyConsole.includes(text)
    );
    consoleErrors.push(...unexpectedBusyConsole);
    assert.equal(
      expectedBusyConsole.length,
      1,
      '真实检查点 409 未产生且仅产生一条预期控制台网络错误'
    );
    const busyHttpWindow = httpErrors.splice(httpCountBeforeBusy);
    const expectedBusyHttp = busyHttpWindow.filter(
      (text) =>
        text.startsWith('409 POST ') && text.includes(`/orchestration/runs/${runId}/checkpoints`)
    );
    const unexpectedBusyHttp = busyHttpWindow.filter((text) => !expectedBusyHttp.includes(text));
    httpErrors.push(...unexpectedBusyHttp);
    assert.equal(expectedBusyHttp.length, 1, '未捕获到唯一预期检查点 409 响应');

    fs.writeFileSync(
      path.join(stateDir, `w40-release-hold-${runId}.json`),
      '{"release":true}\n',
      'utf8'
    );
    await waitForCoordinatorIdle(bridge.baseUrl, sessionToken, runId, 'hold turn 释放后协调者空闲');
    const checkpointsAfterFailure = await assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, checkpointPath),
      '失败后读取检查点列表',
      200
    );
    assert.deepEqual(checkpointsAfterFailure.checkpoints, [], 'run_busy 失败仍创建了检查点');

    const readmePath = path.join(worktree, 'README.md');
    const contentA = `W40 checkpoint A content ${runTag}\n`;
    const contentB = `W40 checkpoint B content ${runTag}\n`;
    const contentAfterB = `W40 after B lost content ${runTag}\n`;
    const postBPath = path.join(worktree, 'post-b.txt');
    fs.writeFileSync(readmePath, contentA, 'utf8');
    const stateBeforeA = gitState(worktree);

    await checkpointLabelInput.fill('W40 检查点 A');
    const createAPromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      checkpointPath,
      20_000
    );
    const createAResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      checkpointPath,
      '创建检查点 A',
      async () => {
        await checkpointCreate.click();
        return createAPromise;
      },
      async () => {
        await waitForVisibleText(
          checkpointCreate.getByText('创建中…', { exact: true }),
          '检查点 A 创建中态'
        );
        assert.equal(await checkpointCreate.isDisabled(), true);
        assert.equal(await checkpointCreate.getAttribute('aria-busy'), 'true');
        await checkpointsPanel.locator('form.ao-checkpoint-create').evaluate((form) => {
          form.requestSubmit();
        });
        await delay(80);
      }
    );
    assertResponseStatus(createAResponse, 'UI 创建检查点 A', 201);
    const checkpointA = (await createAResponse.json()).checkpoint;
    assert.ok(checkpointA?.id, '检查点 A 响应缺少 id');
    assert.equal(checkpointA.kind, 'manual');
    assert.equal(checkpointA.label, 'W40 检查点 A');
    await waitForVisibleText(checkpointItem(page, checkpointA.id), '检查点 A UI 条目');
    assert.match((await checkpointItem(page, checkpointA.id).textContent()) || '', /W40 检查点 A/);
    const stateAfterA = gitState(worktree);
    assert.deepEqual(
      stateAfterA,
      stateBeforeA,
      '创建检查点改变了 worktree 的 HEAD、分支、index 或 status'
    );
    const listWithA = await assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, checkpointPath),
      '读取检查点 A 后端列表',
      200
    );
    assert.ok(
      listWithA.checkpoints.some((row) => row.id === checkpointA.id && row.kind === 'manual'),
      '检查点 A 未在真实 bridge 列表出现'
    );

    fs.writeFileSync(readmePath, contentB, 'utf8');
    await checkpointLabelInput.fill('W40 检查点 B');
    const createBPromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      checkpointPath,
      20_000
    );
    await checkpointCreate.click();
    const createBResponse = await createBPromise;
    assertResponseStatus(createBResponse, 'UI 创建检查点 B', 201);
    const checkpointB = (await createBResponse.json()).checkpoint;
    assert.ok(checkpointB?.id && checkpointB.id !== checkpointA.id, '检查点 B 未创建');
    await waitForVisibleText(checkpointItem(page, checkpointB.id), '检查点 B UI 条目');
    const listWithB = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      checkpointPath,
      (payload) => {
        const row = (payload.checkpoints || []).find((item) => item.id === checkpointB.id);
        return row?.files?.some((file) => file.path === 'README.md') ? payload : null;
      },
      '检查点 B 后端列表包含 README 修改',
      15_000
    );
    assert.ok(
      listWithB.checkpoints
        .find((row) => row.id === checkpointB.id)
        .files.some((file) => file.path === 'README.md')
    );

    fs.writeFileSync(readmePath, contentAfterB, 'utf8');
    fs.writeFileSync(postBPath, `post B untracked ${runTag}\n`, 'utf8');
    const restoreAPath = `${checkpointPath}/${checkpointA.id}/restore`;
    const restoreAPromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      restoreAPath,
      20_000
    );
    await checkpointItem(page, checkpointA.id).getByTestId('checkpoint-restore').click();
    const checkpointModal = page.getByTestId('checkpoint-confirm-modal');
    await waitForVisibleText(checkpointModal, '恢复检查点 A 确认弹窗');
    assert.match(
      (await checkpointModal.textContent()) || '',
      /恢复后当前改动会先自动保存为安全检查点/
    );
    const restoreAResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      restoreAPath,
      '恢复检查点 A',
      async () => {
        await checkpointModal.getByTestId('checkpoint-restore-confirm').click();
        return restoreAPromise;
      },
      async () => {
        await waitForVisibleText(
          checkpointModal
            .getByTestId('checkpoint-restore-confirm')
            .getByText('恢复中…', { exact: true }),
          '检查点 A 恢复中态'
        );
        assert.equal(
          await checkpointModal.getByTestId('checkpoint-restore-confirm').isDisabled(),
          true
        );
        assert.equal(
          await checkpointModal.getByTestId('checkpoint-restore-confirm').getAttribute('aria-busy'),
          'true'
        );
        assert.equal(await checkpointItem(page, checkpointA.id).getAttribute('aria-busy'), 'true');
      }
    );
    assertResponseStatus(restoreAResponse, 'UI 恢复检查点 A', 200);
    const restoreAResult = await restoreAResponse.json();
    assert.equal(restoreAResult.restored?.id, checkpointA.id);
    assert.equal(restoreAResult.safetyCheckpoint?.kind, 'safety');
    assert.equal(restoreAResult.safetyCheckpoint?.label, '恢复前自动保存');
    const safetyId = restoreAResult.safetyCheckpoint.id;
    assert.ok(safetyId && safetyId !== checkpointA.id && safetyId !== checkpointB.id);
    await checkpointModal.waitFor({ state: 'hidden', timeout: 5000 });
    const checkpointNotice = checkpointsPanel.getByTestId('checkpoint-notice');
    await waitForVisibleText(checkpointNotice, '检查点 A 恢复成功提示');
    assert.match((await checkpointNotice.textContent()) || '', /已恢复到「W40 检查点 A」/);
    assert.match(
      (await checkpointNotice.textContent()) || '',
      /已生成安全检查点「恢复前自动保存」/
    );

    assert.equal(fs.readFileSync(readmePath, 'utf8'), contentA, '恢复到 A 后 README 内容不符');
    assert.equal(fs.existsSync(postBPath), false, '恢复到 A 后新增文件 post-b.txt 未清理');
    assert.equal(
      fs.existsSync(path.join(worktree, 'w40-worker-ready.txt')),
      true,
      '恢复到 A 后快照内 worktree 就绪文件丢失'
    );
    const stateAfterRestoreA = gitState(worktree);
    assert.equal(stateAfterRestoreA.head, stateBeforeA.head, '恢复 A 改变了 HEAD');
    assert.equal(stateAfterRestoreA.branch, stateBeforeA.branch, '恢复 A 改变了分支');
    assert.equal(
      stateAfterRestoreA.indexTree,
      runChecked('git', ['-C', worktree, 'rev-parse', `${checkpointA.commit}^{tree}`]).trim(),
      '恢复 A 后真实 index tree 与目标检查点树不一致'
    );
    const safetyItem = checkpointItem(page, safetyId);
    await waitForVisibleText(safetyItem, '恢复前自动保存检查点 UI 条目');
    assert.equal(
      await safetyItem.locator('.ao-checkpoint-kind').getAttribute('data-kind'),
      'safety'
    );
    const listAfterRestoreA = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      checkpointPath,
      (payload) => {
        const safety = (payload.checkpoints || []).find((row) => row.id === safetyId);
        const restoredA = (payload.checkpoints || []).find((row) => row.id === checkpointA.id);
        const audit = (payload.audit || []).find(
          (row) =>
            row.action === 'restore' &&
            row.checkpointId === checkpointA.id &&
            row.safetyCheckpointId === safetyId
        );
        return safety?.kind === 'safety' && restoredA?.restoredAt && audit ? payload : null;
      },
      '恢复 A 后安全检查点与审计落库',
      15_000
    );
    assert.ok(
      listAfterRestoreA.audit.some(
        (row) => row.action === 'create' && row.checkpointId === safetyId
      )
    );
    const checkpointsShot = path.join(artifactsDir, 'w40-checkpoints-1440.png');
    await page.screenshot({ path: checkpointsShot, fullPage: true });
    screenshotPaths.push(checkpointsShot);

    const restoreSafetyPath = `${checkpointPath}/${safetyId}/restore`;
    await checkpointItem(page, safetyId).getByTestId('checkpoint-restore').click();
    await waitForVisibleText(checkpointModal, '恢复安全检查点确认弹窗');
    const restoreSafetyPromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      restoreSafetyPath,
      20_000
    );
    await checkpointModal.getByTestId('checkpoint-restore-confirm').click();
    const restoreSafetyResponse = await restoreSafetyPromise;
    assertResponseStatus(restoreSafetyResponse, 'UI 恢复安全检查点', 200);
    const restoreSafetyResult = await restoreSafetyResponse.json();
    assert.equal(restoreSafetyResult.restored?.id, safetyId);
    assert.equal(restoreSafetyResult.safetyCheckpoint?.kind, 'safety');
    await checkpointModal.waitFor({ state: 'hidden', timeout: 5000 });
    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      checkpointPath,
      (payload) => {
        const safety = (payload.checkpoints || []).find((row) => row.id === safetyId);
        const audit = (payload.audit || []).find(
          (row) => row.action === 'restore' && row.checkpointId === safetyId
        );
        return safety?.restoredAt && audit ? payload : null;
      },
      '安全检查点恢复与审计落库',
      15_000
    );
    assert.equal(
      fs.readFileSync(readmePath, 'utf8'),
      contentAfterB,
      '恢复 safety 后最后内容未回来'
    );
    assert.equal(
      fs.readFileSync(postBPath, 'utf8'),
      `post B untracked ${runTag}\n`,
      '恢复 safety 后新增文件未回来'
    );
    const stateAfterRestoreSafety = gitState(worktree);
    assert.equal(stateAfterRestoreSafety.head, stateBeforeA.head, '恢复 safety 改变了 HEAD');
    assert.equal(stateAfterRestoreSafety.branch, stateBeforeA.branch, '恢复 safety 改变了分支');
    await waitForVisibleText(
      checkpointItem(page, safetyId).getByText(/最近恢复于/),
      '安全检查点 UI 最近恢复时间'
    );

    const deleteBPath = `${checkpointPath}/${checkpointB.id}`;
    await checkpointItem(page, checkpointB.id).getByTestId('checkpoint-delete').click();
    await waitForVisibleText(checkpointModal, '删除检查点 B 确认弹窗');
    const deleteBPromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'DELETE',
      deleteBPath,
      15_000
    );
    const deleteBResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'DELETE',
      deleteBPath,
      '删除检查点 B',
      async () => {
        await checkpointModal.getByTestId('checkpoint-delete-confirm').click();
        return deleteBPromise;
      },
      async () => {
        await waitForVisibleText(
          checkpointModal
            .getByTestId('checkpoint-delete-confirm')
            .getByText('删除中…', { exact: true }),
          '检查点 B 删除中态'
        );
        assert.equal(
          await checkpointModal.getByTestId('checkpoint-delete-confirm').isDisabled(),
          true
        );
        assert.equal(
          await checkpointModal.getByTestId('checkpoint-delete-confirm').getAttribute('aria-busy'),
          'true'
        );
        assert.equal(await checkpointItem(page, checkpointB.id).getAttribute('aria-busy'), 'true');
      }
    );
    assertResponseStatus(deleteBResponse, 'UI 删除检查点 B', 200);
    assert.equal((await deleteBResponse.json()).deleted, true);
    await checkpointModal.waitFor({ state: 'hidden', timeout: 5000 });
    await checkpointItem(page, checkpointB.id).waitFor({ state: 'detached', timeout: 10_000 });
    const listAfterDeleteB = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      checkpointPath,
      (payload) => {
        const removed = !(payload.checkpoints || []).some((row) => row.id === checkpointB.id);
        const audit = (payload.audit || []).some(
          (row) => row.action === 'delete' && row.checkpointId === checkpointB.id
        );
        return removed && audit ? payload : null;
      },
      '检查点 B 真实移除并审计',
      15_000
    );
    assert.ok(
      listAfterDeleteB.audit.some(
        (row) => row.action === 'create' && row.checkpointId === checkpointA.id
      )
    );
    assert.ok(
      listAfterDeleteB.audit.some(
        (row) => row.action === 'create' && row.checkpointId === checkpointB.id
      )
    );
    assert.notEqual(
      spawnSync('git', ['-C', worktree, 'show-ref', '--verify', '--quiet', checkpointB.ref]).status,
      0,
      '删除检查点 B 后私有 Git 引用仍存在'
    );

    const healthMenuButton = page
      .getByTestId('workspace-header')
      .getByRole('button', { name: '更多操作', exact: true });
    await healthMenuButton.click();
    const healthMenuItem = page.getByTestId('open-health');
    await waitForVisibleText(healthMenuItem, '系统健康菜单项');
    assert.equal(
      await healthMenuItem.getAttribute('role'),
      'menuitem',
      '系统健康入口不是 menuitem'
    );
    assert.match((await healthMenuItem.textContent()) || '', /系统健康…/);
    assert.equal(
      countRequests(observedRequests, 'GET', '/data/health'),
      0,
      '打开系统健康前已出现 /data/health 请求'
    );
    const healthOpenPromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'GET',
      '/data/health',
      20_000
    );
    const healthOpenResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'GET',
      '/data/health',
      '打开系统健康',
      async () => {
        await healthMenuItem.click();
        return healthOpenPromise;
      },
      async () => {
        const loadingPanel = page.getByTestId('health-panel');
        await waitForVisibleText(loadingPanel, '系统健康弹窗');
        await waitForVisibleText(loadingPanel.getByTestId('health-loading'), '系统健康加载态');
        assert.equal(
          await loadingPanel.getAttribute('aria-busy'),
          'true',
          '系统健康加载态缺少 aria-busy'
        );
        const loadingRefresh = loadingPanel.getByTestId('health-refresh');
        assert.equal(await loadingRefresh.isDisabled(), true, '系统健康加载态刷新按钮未禁用');
        assert.equal(await loadingRefresh.getAttribute('aria-busy'), 'true');
        assert.match((await loadingRefresh.textContent()) || '', /刷新中…/);
        assert.equal(
          await loadingPanel.getByTestId('health-overall').getAttribute('data-status'),
          'unknown',
          '系统健康首次加载总览状态异常'
        );
      }
    );
    assertResponseStatus(healthOpenResponse, '系统健康首次加载', 200);
    assert.equal(
      countRequests(observedRequests, 'GET', '/data/health'),
      1,
      '首次打开系统健康未发出恰好一次真实请求'
    );
    const healthPanel = page.getByTestId('health-panel');
    await waitForVisibleText(healthPanel, '系统健康弹窗加载完成');
    const healthPayload = await healthOpenResponse.json();
    assert.equal(healthPayload.ok, true, '系统健康响应 ok 不为 true');
    const healthReport = healthPayload.report;
    assert.ok(healthReport && typeof healthReport === 'object', '系统健康响应缺少 report');
    assert.ok(
      healthReport.overall === 'ok' || healthReport.overall === 'warn',
      `系统健康总览异常：${String(healthReport.overall)}`
    );
    const healthChecks = [
      ...(Array.isArray(healthReport.data?.checks) ? healthReport.data.checks : []),
      ...(Array.isArray(healthReport.sources?.checks) ? healthReport.sources.checks : [])
    ];
    const errorHealthChecks = healthChecks.filter((check) => check?.status === 'error');
    assert.deepEqual(
      errorHealthChecks.map((check) => check.id),
      [],
      '真实临时 state 下系统健康出现 error 检查项'
    );
    if (healthReport.overall === 'warn') {
      const warningIds = healthChecks
        .filter((check) => check?.status === 'warn')
        .map((check) => check.id);
      globalThis.console.log(`系统健康总览为 warn，提醒项：${warningIds.join(', ') || '未知'}`);
    } else {
      globalThis.console.log('系统健康总览为 ok');
    }
    await page.waitForFunction(
      (expected) =>
        globalThis.document
          .querySelector('[data-testid="health-overall"]')
          ?.getAttribute('data-status') === expected,
      healthReport.overall,
      { timeout: 10_000 }
    );
    const dataSection = healthPanel.locator('[data-testid="health-section"][data-section="data"]');
    const sourcesSection = healthPanel.locator(
      '[data-testid="health-section"][data-section="sources"]'
    );
    await waitForVisibleText(
      dataSection.getByRole('heading', { name: '数据验证', exact: true }),
      '系统健康数据验证分区'
    );
    await waitForVisibleText(
      sourcesSection.getByRole('heading', { name: '数据源验证', exact: true }),
      '系统健康数据源验证分区'
    );
    assert.ok(
      (await healthPanel.getByTestId('health-check-list').count()) >= 2,
      '系统健康缺少数据/数据源检查列表'
    );
    const healthCheckIds = await healthPanel
      .locator('[data-testid="health-check-item"]')
      .evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute('data-check-id')).filter(Boolean)
      );
    assert.ok(healthCheckIds.length >= 2, `系统健康检查项不足 2 个：${healthCheckIds.join(', ')}`);
    const healthCheckStatus = (id) => {
      const check = healthChecks.find((row) => row?.id === id);
      assert.ok(check, `真实 /data/health 响应缺少检查项 ${id}`);
      return check;
    };
    for (const id of [
      'data.orchestration.file',
      'data.orchestration.references',
      'sources.providers.file'
    ]) {
      const check = healthCheckStatus(id);
      assert.ok(
        healthCheckIds.includes(id),
        `系统健康 DOM 缺少检查项 ${id}：${healthCheckIds.join(', ')}`
      );
      const item = healthPanel.locator(`[data-testid="health-check-item"][data-check-id="${id}"]`);
      assert.equal(
        await item.getAttribute('data-status'),
        check.status,
        `系统健康 DOM 中 ${id} 状态与真实响应不一致`
      );
    }
    assert.equal(
      healthCheckStatus('data.orchestration.file').status,
      'ok',
      '临时 state 下 orchestration.json 应可解析'
    );
    assert.equal(
      healthCheckStatus('data.orchestration.references').status,
      'ok',
      '临时 state 下编排引用应完整'
    );
    assert.equal(
      healthCheckStatus('sources.providers.file').status,
      'skip',
      '隔离临时 state 未在默认路径放置 providers.json 时应跳过'
    );
    assert.match(
      healthCheckStatus('sources.providers.file').summary || '',
      /未发现 providers\.json/,
      '临时 state 的 providers.json 缺失说明异常'
    );
    const referencesItem = healthPanel.locator(
      '[data-testid="health-check-item"][data-check-id="data.orchestration.references"]'
    );
    const referencesSummary = (await referencesItem.textContent()) || '';
    assert.match(referencesSummary, /引用完整/, '编排引用检查摘要异常');
    assert.match(referencesSummary, /[\u4e00-\u9fff]/, '编排引用检查摘要缺少中文');
    assert.equal(
      await healthPanel.getByTestId('health-error').count(),
      0,
      '系统健康成功态仍显示错误'
    );

    const panelDomText = await healthPanel.evaluate((node) => node.textContent || '');
    const panelVisibleText = await healthPanel.innerText();
    const healthOverlayText = await page.getByTestId('health-overlay').innerText();
    const sensitiveValues = [
      ['临时根路径', tempRoot],
      ['临时 state 路径', stateDir],
      ['session token', sessionToken],
      ['/Users/ 路径', '/Users/'],
      ['/private/ 路径', '/private/'],
      ['file:// 地址', 'file://']
    ];
    for (const [label, value] of sensitiveValues) {
      assert.equal(panelDomText.includes(value), false, `系统健康弹窗 DOM 泄露${label}`);
      assert.equal(panelVisibleText.includes(value), false, `系统健康弹窗文本泄露${label}`);
      assert.equal(healthOverlayText.includes(value), false, `系统健康弹窗页面文本泄露${label}`);
    }

    const healthDesktopShot = path.join(artifactsDir, 'w47-health-1440.png');
    await page.screenshot({ path: healthDesktopShot, fullPage: true });
    screenshotPaths.push(healthDesktopShot);

    const healthRefresh = healthPanel.getByTestId('health-refresh');
    assert.equal(await healthRefresh.isEnabled(), true, '系统健康加载完成后刷新按钮未启用');
    const healthRefreshCountBefore = countRequests(observedRequests, 'GET', '/data/health');
    const healthRefreshPromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'GET',
      '/data/health',
      20_000
    );
    const healthRefreshResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'GET',
      '/data/health',
      '刷新系统健康',
      async () => {
        await healthRefresh.click();
        return healthRefreshPromise;
      },
      async () => {
        await page.waitForFunction(
          () => {
            const button = globalThis.document.querySelector('[data-testid="health-refresh"]');
            return button?.disabled === true && button.getAttribute('aria-busy') === 'true';
          },
          null,
          { timeout: 5000 }
        );
        assert.equal(await healthRefresh.isDisabled(), true, '系统健康刷新中按钮未禁用');
        assert.equal(await healthRefresh.getAttribute('aria-busy'), 'true');
        assert.match((await healthRefresh.textContent()) || '', /刷新中…/);
        assert.equal(
          await healthPanel.getAttribute('aria-busy'),
          'true',
          '系统健康刷新中弹窗未标记 aria-busy'
        );
        assert.ok(
          (await healthPanel.getByTestId('health-check-item').count()) >= 2,
          '系统健康刷新中丢失已有检查结果'
        );
        await healthRefresh.evaluate((button) => button.click());
        await page.evaluate(
          () =>
            new Promise((resolve) => {
              globalThis.requestAnimationFrame(() => resolve(undefined));
            })
        );
        assert.equal(
          countRequests(observedRequests, 'GET', '/data/health'),
          healthRefreshCountBefore + 1,
          '系统健康刷新处理中重复点击产生了额外请求'
        );
      }
    );
    assertResponseStatus(healthRefreshResponse, '系统健康刷新', 200);
    assert.equal(
      countRequests(observedRequests, 'GET', '/data/health'),
      healthRefreshCountBefore + 1,
      '系统健康刷新发出了重复请求'
    );
    const refreshedHealthPayload = await healthRefreshResponse.json();
    assert.equal(refreshedHealthPayload.ok, true, '系统健康刷新响应 ok 不为 true');
    const refreshedHealthReport = refreshedHealthPayload.report;
    assert.ok(
      refreshedHealthReport?.overall === 'ok' || refreshedHealthReport?.overall === 'warn',
      `系统健康刷新总览异常：${String(refreshedHealthReport?.overall)}`
    );
    await page.waitForFunction(
      (expected) => {
        const panel = globalThis.document.querySelector('[data-testid="health-panel"]');
        const overall = panel?.querySelector('[data-testid="health-overall"]');
        const refresh = panel?.querySelector('[data-testid="health-refresh"]');
        return (
          overall?.getAttribute('data-status') === expected &&
          refresh?.disabled === false &&
          !refresh?.hasAttribute('aria-busy') &&
          panel?.getAttribute('aria-busy') !== 'true'
        );
      },
      refreshedHealthReport.overall,
      { timeout: 10_000 }
    );
    assert.equal(await healthRefresh.isEnabled(), true, '系统健康刷新后按钮未恢复');
    assert.equal(await healthRefresh.getAttribute('aria-busy'), null, '系统健康刷新后仍标记 busy');
    assert.equal(
      await healthPanel.getByTestId('health-error').count(),
      0,
      '系统健康刷新成功态仍显示错误'
    );
    const refreshedChecks = [
      ...(Array.isArray(refreshedHealthReport.data?.checks)
        ? refreshedHealthReport.data.checks
        : []),
      ...(Array.isArray(refreshedHealthReport.sources?.checks)
        ? refreshedHealthReport.sources.checks
        : [])
    ];
    const refreshedReferences = refreshedChecks.find(
      (check) => check?.id === 'data.orchestration.references'
    );
    assert.ok(refreshedReferences, '系统健康刷新响应缺少编排引用检查');
    assert.equal(
      await referencesItem.getAttribute('data-status'),
      refreshedReferences.status,
      '系统健康刷新后编排引用状态未保持正常'
    );
    assert.ok(
      (await healthPanel.getByTestId('health-check-item').count()) >= 2,
      '系统健康刷新后检查项缺失'
    );

    const healthClose = healthPanel.getByTestId('health-close');
    assert.equal(
      await healthClose.getAttribute('aria-label'),
      '关闭系统健康面板',
      '系统健康关闭按钮缺少可访问名称'
    );
    await healthClose.click();
    await healthPanel.waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal(await page.getByTestId('health-panel').count(), 0, '关闭后系统健康弹窗仍存在');

    globalThis.console.log('5/7 390px 下逐项打开目标、检查点、Needs You、命令面板与系统健康');
    const mobileTask = (
      await assertBridgeOk(
        await bridgeRequest(bridge.baseUrl, sessionToken, `/orchestration/runs/${runId}/tasks`, {
          method: 'POST',
          body: {
            title: 'W40 移动端 Needs You 任务',
            spec: '验证 390px Needs You 可操作。'
          }
        }),
        '创建移动端 Gate 所属任务',
        201
      )
    ).task;
    assert.ok(mobileTask?.id, '移动端 Gate 任务缺少 id');
    const mobileGate = (
      await assertBridgeOk(
        await bridgeRequest(
          bridge.baseUrl,
          sessionToken,
          `/orchestration/tasks/${encodeURIComponent(mobileTask.id)}/gates`,
          {
            method: 'POST',
            body: {
              question: 'W40 移动端 Gate：是否继续？',
              options: ['允许继续', '暂缓处理']
            }
          }
        ),
        '创建移动端 Gate',
        201
      )
    ).gate;
    assert.ok(mobileGate?.id, '移动端 Gate 缺少 id');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${serverUrl}?run=${encodeURIComponent(runId)}&legacy=1`, {
      waitUntil: 'domcontentloaded',
      timeout: 30_000
    });
    await waitForVisibleText(page.getByTestId('workspace-shell'), '390px 工作区壳层');
    await waitForSelectedRun(page, runId);
    await assertNoHorizontalOverflow(page, '390px 初始页面', 390);
    await page.waitForFunction(
      () => {
        const button = globalThis.document.querySelector('[data-testid="open-needsyou"]');
        const badge = globalThis.document.querySelector('[data-testid="needsyou-badge"]');
        return (
          button?.getAttribute('aria-label') === '需要你处理（1 项）' &&
          badge?.textContent?.trim() === '1'
        );
      },
      null,
      { timeout: 15_000 }
    );

    const openInspector = page
      .getByTestId('workspace-header')
      .getByRole('button', { name: '打开审查面板', exact: true });
    await openInspector.click();
    const inspectorSlot = page.getByTestId('inspector-slot');
    await page.waitForFunction(
      () =>
        globalThis.document
          .querySelector('[data-testid="inspector-slot"]')
          ?.classList.contains('is-mobile-open'),
      null,
      { timeout: 5000 }
    );
    await waitForVisibleText(page.getByTestId('inspector'), '390px Inspector 抽屉');
    await assertLocatorWithinViewport(inspectorSlot, '390px Inspector 抽屉', 390, 844);
    await assertNoHorizontalOverflow(page, '390px 打开 Inspector 抽屉', 390);

    await page.locator('#inspector-tab-goal').click();
    const mobileGoalPanel = page.getByTestId('goal-panel');
    await waitForVisibleText(mobileGoalPanel.getByTestId('goal-edit'), '390px Goal 已清除视图');
    await waitForGoalUi(page, 'cleared', '390px Goal 已清除状态');
    assert.equal(await mobileGoalPanel.getByTestId('goal-edit').isEnabled(), true);
    await mobileGoalPanel.getByTestId('goal-edit').click();
    await waitForVisibleText(mobileGoalPanel.getByTestId('goal-save'), '390px Goal 编辑表单');
    assert.equal(await mobileGoalPanel.getByTestId('goal-save').isEnabled(), true);
    await assertLocatorWithinViewport(
      mobileGoalPanel.getByTestId('goal-criteria-input'),
      '390px Goal 完成标准输入',
      390
    );
    await assertLocatorWithinViewport(
      mobileGoalPanel.getByTestId('goal-save'),
      '390px Goal 保存按钮',
      390
    );
    await assertNoHorizontalOverflow(page, '390px 打开 Goal 编辑表单', 390);
    const mobileGoalsShot = path.join(artifactsDir, 'w40-goals-390.png');
    await page.screenshot({ path: mobileGoalsShot, fullPage: false });
    screenshotPaths.push(mobileGoalsShot);
    await mobileGoalPanel.getByRole('button', { name: '取消编辑', exact: true }).click();
    await waitForVisibleText(mobileGoalPanel.getByTestId('goal-edit'), '390px 取消 Goal 编辑');

    await page.locator('#inspector-tab-checkpoints').click();
    const mobileCheckpoints = page.getByTestId('checkpoints-panel');
    await waitForVisibleText(checkpointItem(page, checkpointA.id), '390px 检查点 A 条目');
    await waitForVisibleText(
      mobileCheckpoints.getByTestId('checkpoint-label-input'),
      '390px 检查点输入框'
    );
    await assertLocatorWithinViewport(
      mobileCheckpoints.getByTestId('checkpoint-label-input'),
      '390px 检查点标签输入',
      390
    );
    await assertLocatorWithinViewport(
      mobileCheckpoints.getByTestId('checkpoint-create'),
      '390px 创建检查点按钮',
      390
    );
    assert.equal(await mobileCheckpoints.getByTestId('checkpoint-create').isEnabled(), true);
    await assertNoHorizontalOverflow(page, '390px 检查点面板', 390);
    const mobileCheckpointsShot = path.join(artifactsDir, 'w40-checkpoints-390.png');
    await page.screenshot({ path: mobileCheckpointsShot, fullPage: false });
    screenshotPaths.push(mobileCheckpointsShot);

    const mobileRestoreA = checkpointItem(page, checkpointA.id).getByTestId('checkpoint-restore');
    await mobileRestoreA.scrollIntoViewIfNeeded();
    assert.equal(await mobileRestoreA.isEnabled(), true);
    await mobileRestoreA.click();
    const mobileCheckpointModal = page.getByTestId('checkpoint-confirm-modal');
    await waitForVisibleText(mobileCheckpointModal, '390px 检查点确认弹窗');
    await assertLocatorWithinViewport(mobileCheckpointModal, '390px 检查点确认弹窗', 390, 844);
    await assertNoHorizontalOverflow(page, '390px 检查点确认弹窗', 390);
    await mobileCheckpointModal.getByRole('button', { name: '取消', exact: true }).click();
    await mobileCheckpointModal.waitFor({ state: 'hidden', timeout: 5000 });
    await page.locator('.ao-inspector-mobile-close').click();
    await page.waitForFunction(
      () =>
        !globalThis.document
          .querySelector('[data-testid="inspector-slot"]')
          ?.classList.contains('is-mobile-open'),
      null,
      { timeout: 5000 }
    );
    await assertNoHorizontalOverflow(page, '390px 关闭 Inspector 后', 390);

    await page.getByTestId('open-needsyou').click();
    needsYouModal = page.getByTestId('needsyou-modal');
    await waitForVisibleText(needsYouModal, '390px Needs You 弹窗');
    const mobileGateItem = gateItem(needsYouModal, mobileGate.id);
    await waitForVisibleText(mobileGateItem, '390px Needs You Gate 条目');
    assert.match((await mobileGateItem.textContent()) || '', /W40 移动端 Gate：是否继续？/);
    await assertLocatorWithinViewport(needsYouModal, '390px Needs You 弹窗', 390, 844);
    await assertLocatorWithinViewport(
      mobileGateItem.getByTestId('needsyou-answer-input'),
      '390px Needs You 回答输入框',
      390
    );
    const mobileResolve = mobileGateItem.getByTestId('needsyou-resolve');
    const mobileReject = mobileGateItem.getByTestId('needsyou-reject');
    await mobileResolve.scrollIntoViewIfNeeded();
    await assertLocatorWithinViewport(mobileResolve, '390px Needs You 提交按钮', 390, 844);
    await mobileReject.scrollIntoViewIfNeeded();
    await assertLocatorWithinViewport(mobileReject, '390px Needs You 拒绝按钮', 390, 844);
    assert.equal(await mobileResolve.isEnabled(), true);
    assert.equal(await mobileReject.isEnabled(), true);
    const mobileOption = mobileGateItem.getByTestId('needsyou-option').first();
    await mobileOption.scrollIntoViewIfNeeded();
    await assertLocatorWithinViewport(mobileOption, '390px Needs You 选项按钮', 390, 844);
    assert.equal(await mobileOption.isEnabled(), true);
    await assertNoHorizontalOverflow(page, '390px 打开 Needs You 弹窗', 390);
    const mobileNeedsYouShot = path.join(artifactsDir, 'w40-needsyou-390.png');
    await page.screenshot({ path: mobileNeedsYouShot, fullPage: false });
    screenshotPaths.push(mobileNeedsYouShot);

    const mobileGateResolvePath = `/orchestration/gates/${mobileGate.id}/resolve`;
    const mobileGateResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      mobileGateResolvePath,
      15_000
    );
    const mobileGateResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      mobileGateResolvePath,
      '390px Needs You 选项提交',
      async () => {
        await mobileOption.click();
        return mobileGateResponsePromise;
      },
      async () => {
        await waitForVisibleText(
          mobileGateItem.locator('.ao-needsyou-state').getByText('提交中…', { exact: true }),
          '390px Needs You 提交中态'
        );
        assert.equal(await mobileGateItem.getAttribute('aria-busy'), 'true');
        assert.equal(await mobileOption.isDisabled(), true);
      }
    );
    assertResponseStatus(mobileGateResponse, '390px UI 提交 Needs You 选项', 200);
    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(runId)}/transcript`,
      (payload) => {
        const gate = (payload.gates || []).find((row) => row.id === mobileGate.id);
        return gate?.status === 'resolved' &&
          gate.resolution === '允许继续' &&
          gate.resolvedBy === 'user'
          ? gate
          : null;
      },
      '390px 移动 Gate 真实 resolved',
      15_000
    );
    await page.waitForFunction(
      (id) => {
        const gate = globalThis.document.querySelector(
          `[data-testid="needsyou-gate-item"][data-gate-id="${id}"]`
        );
        const badge = globalThis.document.querySelector('[data-testid="needsyou-badge"]');
        return !gate && !badge;
      },
      mobileGate.id,
      { timeout: 15_000 }
    );
    await waitForVisibleText(needsYouModal.getByTestId('needsyou-empty'), '390px Needs You 空态');
    await assertNoHorizontalOverflow(page, '390px Needs You 提交完成后', 390);
    await needsYouModal.getByTestId('needsyou-close').click();
    await needsYouModal.waitFor({ state: 'hidden', timeout: 5000 });

    await page.keyboard.press('Control+K');
    palette = page.getByTestId('command-palette');
    await waitForVisibleText(palette, '390px 命令面板');
    await assertLocatorWithinViewport(
      page.getByTestId('command-palette-dialog'),
      '390px 命令面板',
      390,
      844
    );
    assert.equal(
      await page
        .getByTestId('command-palette-input')
        .evaluate((node) => node === globalThis.document.activeElement),
      true,
      '390px 命令面板输入框未聚焦'
    );
    await assertNoHorizontalOverflow(page, '390px 打开命令面板', 390);
    const mobilePaletteShot = path.join(artifactsDir, 'w40-quick-open-390.png');
    await page.screenshot({ path: mobilePaletteShot, fullPage: false });
    screenshotPaths.push(mobilePaletteShot);
    await page.keyboard.press('Escape');
    await palette.waitFor({ state: 'hidden', timeout: 5000 });
    await assertNoHorizontalOverflow(page, '390px 最终页面', 390);

    const mobileHealthButton = page
      .getByTestId('workspace-header')
      .getByRole('button', { name: '更多操作', exact: true });
    await mobileHealthButton.click();
    const mobileHealthMenuItem = page.getByTestId('open-health');
    await waitForVisibleText(mobileHealthMenuItem, '390px 系统健康菜单项');
    assert.equal(
      await mobileHealthMenuItem.getAttribute('role'),
      'menuitem',
      '390px 系统健康入口不是 menuitem'
    );
    assert.match((await mobileHealthMenuItem.textContent()) || '', /系统健康…/);
    const mobileHealthRequestCountBefore = countRequests(observedRequests, 'GET', '/data/health');
    const mobileHealthResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'GET',
      '/data/health',
      20_000
    );
    await mobileHealthMenuItem.click();
    const mobileHealthPanel = page.getByTestId('health-panel');
    await waitForVisibleText(mobileHealthPanel, '390px 系统健康弹窗');
    const mobileHealthResponse = await mobileHealthResponsePromise;
    assertResponseStatus(mobileHealthResponse, '390px 系统健康重新加载', 200);
    assert.equal(
      countRequests(observedRequests, 'GET', '/data/health'),
      mobileHealthRequestCountBefore + 1,
      '390px 打开系统健康未发出恰好一次真实请求'
    );
    const mobileHealthPayload = await mobileHealthResponse.json();
    assert.equal(mobileHealthPayload.ok, true, '390px 系统健康响应 ok 不为 true');
    const mobileHealthReport = mobileHealthPayload.report;
    assert.ok(
      mobileHealthReport?.overall === 'ok' || mobileHealthReport?.overall === 'warn',
      `390px 系统健康总览异常：${String(mobileHealthReport?.overall)}`
    );
    await page.waitForFunction(
      (expected) => {
        const panel = globalThis.document.querySelector('[data-testid="health-panel"]');
        const overall = panel?.querySelector('[data-testid="health-overall"]');
        const refresh = panel?.querySelector('[data-testid="health-refresh"]');
        return (
          overall?.getAttribute('data-status') === expected &&
          refresh?.disabled === false &&
          panel?.getAttribute('aria-busy') !== 'true'
        );
      },
      mobileHealthReport.overall,
      { timeout: 10_000 }
    );
    await waitForVisibleText(
      mobileHealthPanel.getByRole('heading', { name: '数据验证', exact: true }),
      '390px 数据验证分区'
    );
    await waitForVisibleText(
      mobileHealthPanel.getByRole('heading', { name: '数据源验证', exact: true }),
      '390px 数据源验证分区'
    );
    await assertNoHorizontalOverflow(page, '390px 打开系统健康面板', 390);
    await assertLocatorWithinViewport(mobileHealthPanel, '390px 系统健康弹窗', 390, 844);
    const mobileHealthRefresh = mobileHealthPanel.getByTestId('health-refresh');
    const mobileHealthClose = mobileHealthPanel.getByTestId('health-close');
    await assertLocatorWithinViewport(mobileHealthRefresh, '390px 系统健康刷新按钮', 390, 844);
    await assertLocatorWithinViewport(mobileHealthClose, '390px 系统健康关闭按钮', 390, 844);
    assert.equal(await mobileHealthRefresh.isEnabled(), true, '390px 刷新按钮不可点击');
    assert.equal(await mobileHealthClose.isEnabled(), true, '390px 关闭按钮不可点击');
    const mobileHealthDialogOverflow = await mobileHealthPanel.evaluate((node) => ({
      scrollWidth: node.scrollWidth,
      clientWidth: node.clientWidth
    }));
    assert.ok(
      mobileHealthDialogOverflow.scrollWidth <= mobileHealthDialogOverflow.clientWidth + 1,
      `390px 系统健康弹窗内部横向溢出：${JSON.stringify(mobileHealthDialogOverflow)}`
    );
    const mobileHealthShot = path.join(artifactsDir, 'w47-health-390.png');
    await page.screenshot({ path: mobileHealthShot, fullPage: false });
    screenshotPaths.push(mobileHealthShot);
    await mobileHealthClose.click();
    await mobileHealthPanel.waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal(
      await page.getByTestId('health-panel').count(),
      0,
      '390px 关闭后系统健康弹窗仍存在'
    );
    await assertNoHorizontalOverflow(page, '390px 关闭系统健康面板后', 390);

    globalThis.console.log('6/7 核对页面异常、控制台错误与未预期失败请求');
    assert.deepEqual(pageErrors, [], `页面存在未捕获错误：${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `控制台存在错误：${consoleErrors.join(' | ')}`);
    assert.deepEqual(httpErrors, [], `页面存在未预期失败请求：${httpErrors.join(' | ')}`);

    globalThis.console.log('7/7 真实新功能 E2E 汇总');
    globalThis.console.log(
      '新功能真实 E2E 通过：Quick Open / Needs You / Goals / Checkpoints / SSE 事件流 / 系统健康 / 390px'
    );
    globalThis.console.log(
      '  - Quick Open：Control+K、Header 按钮、分组/搜索/无结果/ArrowDown/Enter、切换 Run、执行审查操作与 Escape'
    );
    globalThis.console.log(
      '  - Needs You：Gate A 回答、Gate B 拒绝、失败 Worker 重试、等待 Worker 二次确认停止、真实 stopProof、处理中态与防重复'
    );
    globalThis.console.log(
      '  - Goals：空标准校验、active 持久化、命令验证 met、false 自动继续至 max_reached、暂停/继续与 cleared'
    );
    globalThis.console.log(
      '  - Checkpoints：真实 worktree 快照不变性、run_busy 失败重试、A/B 恢复、safety 往返、审计与删除'
    );
    assert.ok(sseEvidence, 'SSE 事件流验证结果缺失');
    globalThis.console.log(
      `SSE 事件流：stream ${sseEvidence.streamStatus}（打开后 ${sseEvidence.streamOpenedAfterMs} ms 到达，${sseEvidence.streamContentType}），空闲 Run 状态变更后 ${sseEvidence.transcriptLatencyMs} ms 内刷新（DOM ${sseEvidence.domLatencyMs} ms 可见）`
    );
    globalThis.console.log(
      '  - 系统健康：Header 更多操作入口、真实 GET /data/health 200、数据/数据源分区与关键状态、脱敏、刷新处理中/防重复、关闭与 390px 无溢出'
    );
    globalThis.console.log(
      '  - 390px：Goal/Checkpoints/Needs You/Command Palette 无横向溢出、弹窗与抽屉不越界且关键操作可点击'
    );
    globalThis.console.log('  - 页面无未捕获错误、无未预期控制台错误或失败请求');
    for (const screenshot of screenshotPaths) {
      globalThis.console.log(`截图：${screenshot}`);
    }
  } catch (error) {
    if (page && !page.isClosed()) {
      failureScreenshot = path.join(artifactsDir, 'w40-real-bridge-newfeatures-failure.png');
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
    releaseHoldMarkers(stateDir);
    if (browser) {
      await browser.close().catch(() => undefined);
    }
    await stopProcess(server?.child);
    await stopProcess(bridge?.child);
    stopTrackedRunners(stateDir);
    await cleanupSessionHost(stateDir);
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

try {
  await main();
} catch (error) {
  globalThis.console.error(
    `真实 bridge 新功能 E2E 失败：${error instanceof Error ? error.stack : String(error)}`
  );
  process.exitCode = 1;
}
