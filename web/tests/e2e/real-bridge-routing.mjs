import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { URL } from 'node:url';
import {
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
    print("claude-w28-e2e 1.0.0")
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
setup_file = state_dir / "w28-routing-setup.json"

try:
    with (state_dir / "w28-coordinator-turns.jsonl").open("a", encoding="utf-8") as handle:
        handle.write(json.dumps({
            "runId": run_id,
            "reason": reason,
            "at": time.time(),
        }) + "\\n")
    if "W28_ROUTING_E2E" in prompt and not setup_file.exists():
        alpha_task = orch(
            "task-add",
            "--title",
            "W28 路由 Worker Alpha",
            "--spec",
            "保持运行，验证 @all、@agent 与 @worktree 真实路由。",
        )["task"]
        alpha = orch(
            "dispatch",
            "--task",
            alpha_task["id"],
            "--agent-name",
            "worker-alpha",
        )["dispatch"]
        beta_task = orch(
            "task-add",
            "--title",
            "W28 路由 Worker Beta",
            "--spec",
            "保持运行并打开 Gate，验证 live 且 idle 的 @idle 路由。",
        )["task"]
        beta = orch(
            "dispatch",
            "--task",
            beta_task["id"],
            "--agent-name",
            "worker-beta",
        )["dispatch"]
        gate = orch(
            "gate-create",
            "--task",
            beta_task["id"],
            "--question",
            "W28 等待人工输入以验证 @idle 路由",
        )["gate"]
        setup_file.write_text(
            json.dumps({
                "runId": run_id,
                "alpha": {
                    "taskId": alpha_task["id"],
                    "dispatchId": alpha["id"],
                },
                "beta": {
                    "taskId": beta_task["id"],
                    "dispatchId": beta["id"],
                },
                "gateId": gate["id"],
            }),
            encoding="utf-8",
        )
        orch("say", "--text", "W28 已创建两个真实路由 Worker，其中 worker-beta 等待 Gate")
except Exception as exc:
    sys.stderr.write("fake routing coordinator error: " + str(exc) + "\\n")
    raise SystemExit(1)

print("fake routing coordinator turn complete")
`;

  const codexScript = `#!/usr/bin/env python3
import json
import os
import sys
import time
from pathlib import Path

if "--version" in sys.argv[1:]:
    print("codex-w28-e2e 1.0.0")
    raise SystemExit(0)

prompt = os.environ.get("AGENT_OFFICE_PROMPT", "")
dispatch_id = os.environ.get("AGENT_OFFICE_ORCH_DISPATCH", "unknown")
state_dir = Path(os.environ.get("BRIDGE_STATE_DIR", os.getcwd()))
worktree = Path(os.environ.get("AGENT_OFFICE_WORKTREE") or os.getcwd())

if "W28_ROUTING_E2E" in prompt:
    record = {
        "pid": os.getpid(),
        "pgid": os.getpgrp(),
        "dispatchId": dispatch_id,
        "worktree": str(worktree),
    }
    (state_dir / ("w28-worker-" + dispatch_id + ".json")).write_text(
        json.dumps(record),
        encoding="utf-8",
    )
    print("W28 routing worker ready", flush=True)
    deadline = time.time() + 180
    while time.time() < deadline and not (state_dir / "w28-stop-workers").exists():
        time.sleep(0.25)
    print("W28 routing worker stopped", flush=True)
    raise SystemExit(0)

print("W28 fake worker no-op")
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
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${label} 失败：HTTP ${result.status}${result.payload?.code ? ` · ${result.payload.code}` : ''}`
  );
  if (expectedStatus !== null) {
    assert.equal(result.status, expectedStatus, `${label} 期望 HTTP ${expectedStatus}`);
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

function responseRequestJson(response, label) {
  const raw = response.request().postData();
  assert.ok(raw, `${label} 未捕获到 HTTP 请求体`);
  try {
    return JSON.parse(raw);
  } catch {
    assert.fail(`${label} 的 HTTP 请求体不是合法 JSON：${raw.slice(0, 200)}`);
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

function countMessagePosts(observedRequests, runId, text) {
  const pathname = `/orchestration/runs/${runId}/messages`;
  return observedRequests.filter(
    (entry) =>
      entry.method === 'POST' &&
      entry.pathname === pathname &&
      entry.body &&
      entry.body.text === text
  ).length;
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
    await delay(120);
  }
  throw new Error(`等待 ${label} JSON 超时：${file}${lastError ? `；${lastError}` : ''}`);
}

function cleanupTemporaryWorkers(stateDir, tempRoot) {
  let names = [];
  try {
    names = fs.readdirSync(stateDir);
  } catch {
    return;
  }
  try {
    fs.writeFileSync(path.join(stateDir, 'w28-stop-workers'), 'stop\n', 'utf8');
  } catch {
    // 临时状态目录不可写时仍继续按 PID 清理。
  }
  for (const name of names) {
    if (!name.startsWith('w28-worker-') || !name.endsWith('.json')) continue;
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
    } catch {
      // 忽略已损坏的临时状态文件。
    }
  }
}

async function openRun(page, serverUrl, runId) {
  await page.goto(`${serverUrl}?run=${encodeURIComponent(runId)}&legacy=1`, {
    waitUntil: 'domcontentloaded',
    timeout: 30_000
  });
  await waitForVisibleText(page.getByTestId('workspace-shell'), '工作区壳层');
  await waitForSelectedRun(page, runId);
}

async function ensureRoutingPanelOpen(composer) {
  const routing = composer.getByTestId('composer-routing');
  const toggle = composer.getByTestId('composer-route-toggle');
  await waitForVisibleText(toggle, 'Composer 路由开关');
  if (!(await routing.isVisible())) {
    await toggle.click();
  }
  await waitForVisibleText(composer.getByTestId('composer-route-picker'), 'Composer 路由选择面板');
  assert.equal(
    await toggle.getAttribute('aria-expanded'),
    'true',
    'Composer 路由面板展开后 aria-expanded 不为 true'
  );
  return { routing, toggle };
}

async function waitForRoutingTargets(page, agentNames) {
  await page.waitForFunction(
    (wanted) => {
      const select = globalThis.document.querySelector('[data-testid="composer-target"]');
      if (!select) return false;
      const options = Array.from(select.options).map((option) => option.textContent || '');
      return wanted.every((name) => options.some((text) => text.includes(name)));
    },
    agentNames,
    { timeout: 20_000 }
  );
}

async function selectRoute(composer, routeKind) {
  const select = composer.getByTestId('composer-route-select');
  await waitForVisibleText(select, `Composer 路由 ${routeKind}`);
  await select.selectOption(routeKind);
  assert.equal(await select.inputValue(), routeKind, `Composer 路由未切换到 ${routeKind}`);
}

async function sendRoutedComposerMessage({
  page,
  bridgeBase,
  runId,
  text,
  label,
  observedRequests
}) {
  const composer = page.getByTestId('composer');
  const input = composer.getByTestId('composer-input');
  const sendButton = composer.getByTestId('composer-send');
  await waitForVisibleText(input, `${label}输入框`);
  assert.equal(await input.isEnabled(), true, `${label}输入框不可编辑`);
  await input.fill(text);
  await page.waitForFunction(
    () => {
      const button = globalThis.document.querySelector('[data-testid="composer-send"]');
      return button?.disabled === false;
    },
    null,
    { timeout: 5000 }
  );
  const requestsBefore = countMessagePosts(observedRequests, runId, text);
  const responsePromise = waitForBridgeResponse(
    page,
    bridgeBase,
    'POST',
    `/orchestration/runs/${runId}/messages`,
    20_000
  );
  const response = await holdBridgeRequest(
    page,
    bridgeBase,
    'POST',
    `/orchestration/runs/${runId}/messages`,
    label,
    async () => {
      await sendButton.click();
      return responsePromise;
    },
    async () => {
      await waitForVisibleText(
        composer.getByText('发送中…', { exact: true }),
        `${label}处理中文案`
      );
      assert.equal(await composer.getAttribute('aria-busy'), 'true', `${label}表单未标记 busy`);
      assert.equal(await sendButton.isDisabled(), true, `${label}发送中按钮未禁用`);
      assert.equal(await sendButton.getAttribute('aria-busy'), 'true');
      assert.equal(await input.isDisabled(), true, `${label}发送中输入框未禁用`);
      assert.equal(
        await composer.getByTestId('composer-route-select').isDisabled(),
        true,
        `${label}发送中路由选择未禁用`
      );
      assert.equal(
        await composer.getByTestId('composer-route-toggle').isDisabled(),
        true,
        `${label}发送中路由开关未禁用`
      );
      assert.equal(
        await composer.getByTestId('composer-target').isDisabled(),
        true,
        `${label}显式路由下目标选择未禁用`
      );

      await composer.evaluate((form) => {
        form.dispatchEvent(new globalThis.Event('submit', { bubbles: true, cancelable: true }));
      });
      await delay(120);
    }
  );
  const requestPayload = responseRequestJson(response, label);
  const payload = await response.json();
  await delay(180);
  assert.equal(
    countMessagePosts(observedRequests, runId, text),
    requestsBefore + 1,
    `${label}发生了重复提交`
  );
  return { response, payload, requestPayload };
}

async function assertComposerRouteReset(page, composer, label) {
  await page.waitForFunction(
    () => {
      const select = globalThis.document.querySelector('[data-testid="composer-route-select"]');
      const input = globalThis.document.querySelector('[data-testid="composer-input"]');
      return select?.value === '' && input?.value === '';
    },
    null,
    { timeout: 10_000 }
  );
  assert.equal(
    await composer.getByTestId('composer-route-agent').count(),
    0,
    `${label}后 Agent 输入未重置`
  );
  assert.equal(
    await composer.getByTestId('composer-route-worktree').count(),
    0,
    `${label}后 Worktree 输入未重置`
  );
  assert.equal(
    await composer.getByTestId('composer-route-broadcast-hint').count(),
    0,
    `${label}后广播提示未清除`
  );
  assert.equal(
    await composer.getByTestId('composer-route-error').count(),
    0,
    `${label}后路由错误未清除`
  );
  assert.equal(
    await composer.getByTestId('composer-target').isEnabled(),
    true,
    `${label}后发送目标未恢复`
  );
  assert.equal(
    await composer.getByTestId('composer-send').isDisabled(),
    true,
    `${label}后草稿未清空`
  );
}

function assertNoTargetOrDispatchId(payload, label) {
  assert.equal(Object.hasOwn(payload, 'target'), false, `${label}请求体不应包含 target`);
  assert.equal(Object.hasOwn(payload, 'dispatchId'), false, `${label}请求体不应包含 dispatchId`);
}

function deliveryTargets(payload) {
  return (payload.deliveries || []).map((row) => row.target || row.dispatchId).sort();
}

function sortedTargets(rows) {
  return rows.map((row) => row.target).sort();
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

async function assertWithinViewportWidth(locator, label, width) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  assert.ok(box, `${label}缺少可测量边界框`);
  assert.ok(box.x >= -1, `${label}左侧越界：${JSON.stringify(box)}`);
  assert.ok(box.x + box.width <= width + 1, `${label}右侧越界：${JSON.stringify(box)}`);
}

async function main() {
  const chrome = findChromium();
  if (!chrome) {
    globalThis.console.log(
      'SKIP 真实 bridge 路由 E2E：未找到可执行的 Chromium/chrome-headless-shell。请设置 CHROME_BIN 或安装浏览器。'
    );
    return;
  }

  runBuild();

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-real-bridge-routing-'));
  const stateDir = path.join(tempRoot, 'state');
  const binDir = path.join(tempRoot, 'bin');
  const repoDir = path.join(tempRoot, 'repo');
  const providersFile = path.join(tempRoot, 'providers.empty.json');
  const artifactsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-real-bridge-routing-shots-'));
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
  const screenshotPaths = [];

  globalThis.console.log(`路由 E2E 截图目录：${artifactsDir}`);

  try {
    globalThis.console.log(`启动临时真实 bridge：${bridgeUrl}`);
    bridge = await startBridge({ port: bridgePort, env: bridgeEnv });
    globalThis.console.log(`启动 serve.py：${serverUrl}`);
    server = await startServe({ port: servePort, env: serveEnv });

    const workspacePayload = await assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, '/code/workspaces', {
        method: 'POST',
        body: { path: repoDir, name: 'W28 路由真实仓库' }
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
    const objective = `W28_ROUTING_E2E 真实显式路由群发 ${runTag}`;

    const runPayload = await assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, '/orchestration/runs', {
        method: 'POST',
        body: {
          objective,
          workspaceId,
          coordinatorCmd,
          coordinatorAgent: 'w28-routing-coordinator',
          agentCmd: workerCmd,
          agentName: 'w28-routing-worker',
          permissionMode: 'auto-edits',
          concurrency: 4
        }
      }),
      '创建真实路由运行',
      201
    );
    const runId = runPayload.run?.id;
    assert.ok(runId, '创建真实路由运行未返回 run.id');

    const setup = await waitForJsonFile(
      path.join(stateDir, 'w28-routing-setup.json'),
      '假协调者创建路由 Worker',
      60_000
    );
    assert.equal(setup.runId, runId, '路由 Worker 不属于目标 Run');
    const alphaId = setup.alpha?.dispatchId;
    const betaId = setup.beta?.dispatchId;
    assert.ok(alphaId && betaId, '假协调者未返回两个 Worker dispatchId');
    assert.notEqual(alphaId, betaId, '两个路由 Worker dispatchId 重复');

    const alphaMarker = await waitForJsonFile(
      path.join(stateDir, `w28-worker-${alphaId}.json`),
      'worker-alpha 进程启动',
      60_000
    );
    const betaMarker = await waitForJsonFile(
      path.join(stateDir, `w28-worker-${betaId}.json`),
      'worker-beta 进程启动',
      60_000
    );
    assert.ok(Number.isInteger(alphaMarker.pid) && alphaMarker.pid > 1);
    assert.ok(Number.isInteger(betaMarker.pid) && betaMarker.pid > 1);

    const routingState = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(runId)}/transcript`,
      (payload) => {
        const workers = payload.workers || [];
        const alpha = workers.find((row) => row.id === alphaId);
        const beta = workers.find((row) => row.id === betaId);
        const gate = (payload.gates || []).find((row) => row.id === setup.gateId);
        if (!alpha || !beta || !gate) return null;
        if (alpha.status !== 'running' || beta.status !== 'running') return null;
        if (alpha.liveness?.state !== 'live' || beta.liveness?.state !== 'live') return null;
        if (alpha.agentName !== 'worker-alpha' || beta.agentName !== 'worker-beta') return null;
        if (!alpha.branch || !beta.branch || !alpha.worktree || !beta.worktree) return null;
        if (alpha.branch === beta.branch || alpha.worktree === beta.worktree) return null;
        if (gate.status !== 'open' || gate.taskId !== setup.beta.taskId) return null;
        return { alpha, beta, gate };
      },
      '两个 live Worker 与 worker-beta open gate',
      60_000
    );
    assert.equal(
      routingState.alpha.worktree,
      alphaMarker.worktree,
      'worker-alpha worktree 与 bridge 不一致'
    );
    assert.equal(
      routingState.beta.worktree,
      betaMarker.worktree,
      'worker-beta worktree 与 bridge 不一致'
    );
    assert.equal(
      routingState.alpha.liveness.pidAlive,
      true,
      'worker-alpha liveness.pidAlive 非 true'
    );
    assert.equal(
      routingState.beta.liveness.pidAlive,
      true,
      'worker-beta liveness.pidAlive 非 true'
    );
    const alphaBranch = routingState.alpha.branch;
    assert.ok(alphaBranch, 'worker-alpha 缺少可路由 branch');

    const secondaryPayload = await assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, '/orchestration/runs', {
        method: 'POST',
        body: {
          objective: `W28_ROUTING_SWITCH ${runTag}`,
          workspaceId,
          coordinatorCmd: '',
          agentCmd: workerCmd,
          agentName: 'w28-unused-worker',
          permissionMode: 'auto-edits',
          concurrency: 1
        }
      }),
      '创建切换 Run 重置验证用运行',
      201
    );
    const secondaryRunId = secondaryPayload.run?.id;
    assert.ok(secondaryRunId && secondaryRunId !== runId, '切换验证用 Run 未创建');

    browser = await launchBrowser(chrome);
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      locale: 'zh-CN'
    });
    page = await context.newPage();

    const pageErrors = [];
    const consoleErrors = [];
    const failedResponses = [];
    const observedRequests = [];
    page.on('pageerror', (error) => {
      pageErrors.push(error instanceof Error ? error.message : String(error));
    });
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      const text = message.text();
      if (/favicon\.ico/i.test(text)) return;
      consoleErrors.push(text);
    });
    page.on('response', (response) => {
      if (response.status() < 400) return;
      let pathname = '';
      try {
        pathname = new URL(response.url()).pathname;
      } catch {
        // 保留空路径以暴露异常 URL。
      }
      failedResponses.push({
        status: response.status(),
        method: response.request().method(),
        pathname
      });
    });
    observeBridgeRequests(page, bridge.baseUrl, observedRequests);

    globalThis.console.log('1/8 打开真实 Run，验证两个 Worker 可被 Composer 识别');
    await openRun(page, serverUrl, runId);
    const composer = page.getByTestId('composer');
    await waitForVisibleText(composer, 'Composer');
    await ensureRoutingPanelOpen(composer);
    await waitForRoutingTargets(page, ['worker-alpha', 'worker-beta']);
    assert.equal(await composer.getByTestId('composer-route-select').inputValue(), '');
    assert.equal(await composer.getByTestId('composer-target').isEnabled(), true);
    assert.equal(await composer.getByTestId('composer-route-broadcast-hint').count(), 0);
    assert.deepEqual((await pageWidthMetrics(page)).innerWidth, 1440, '桌面视口宽度异常');

    globalThis.console.log('2/8 @all 群发真实投递并核对回执');
    await selectRoute(composer, '@all');
    assert.equal(
      await composer.getByTestId('composer-target').isDisabled(),
      true,
      '@all 下发送目标未禁用'
    );
    const broadcastHint = composer.getByTestId('composer-route-broadcast-hint');
    await waitForVisibleText(broadcastHint, '@all 广播提示');
    assert.equal(
      (await broadcastHint.textContent())?.trim(),
      '将按路由投递给多个 Worker（忽略单个发送目标）'
    );
    const allText = `W28_ALL_${runTag}`;
    await composer.getByTestId('composer-input').fill(allText);
    const allSelectedShot = path.join(artifactsDir, 'w28-routing-all-selected-1440.png');
    await page.screenshot({ path: allSelectedShot, fullPage: true });
    screenshotPaths.push(allSelectedShot);

    const allSend = await sendRoutedComposerMessage({
      page,
      bridgeBase: bridge.baseUrl,
      runId,
      text: allText,
      label: 'Composer @all 群发',
      observedRequests
    });
    assertResponseStatus(allSend.response, 'UI @all 群发', 202);
    assert.equal(allSend.requestPayload.route, '@all');
    assertNoTargetOrDispatchId(allSend.requestPayload, '@all');
    assert.equal(allSend.requestPayload.text, allText);
    assert.equal(allSend.requestPayload.mode, 'immediate');
    assert.equal(allSend.requestPayload.priority, 'normal');
    assert.match(String(allSend.requestPayload.requestId || ''), /^web-/);
    assert.equal(allSend.payload.ok, true);
    assert.equal(allSend.payload.route?.selector, '@all');
    assert.equal(allSend.payload.count, 2);
    assert.equal(allSend.payload.deliveries?.length, 2);
    assert.deepEqual(deliveryTargets(allSend.payload), [alphaId, betaId].sort());
    for (const delivery of allSend.payload.deliveries || []) {
      assert.equal(delivery.ok, true);
      assert.equal(delivery.status, 'queued');
      assert.equal(delivery.action, 'queued');
      assert.ok(Number(delivery.httpStatus) >= 200 && Number(delivery.httpStatus) < 300);
    }
    const allNotice = composer.getByTestId('composer-notice');
    await waitForVisibleText(allNotice, '@all 群发回执');
    assert.equal((await allNotice.textContent())?.trim(), '已群发 @all：2 个目标（2 排队）');
    await assertComposerRouteReset(page, composer, '@all');
    assert.equal(await composer.getByTestId('composer-error').count(), 0);

    const allQueueRows = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(runId)}/queue`,
      (payload) => {
        const rows = (payload.queue || []).filter((row) => row.text === allText);
        return rows.length === 2 ? rows : null;
      },
      '@all 两条队列消息落库',
      15_000
    );
    assert.deepEqual(sortedTargets(allQueueRows), [alphaId, betaId].sort());
    assert.ok(allQueueRows[0].broadcastId, '@all 队列缺少 broadcastId');
    assert.equal(allQueueRows[0].broadcastId, allQueueRows[1].broadcastId);
    assert.equal(allQueueRows[0].threadId, allQueueRows[1].threadId);
    for (const row of allQueueRows) {
      assert.equal(row.routeKind, 'all');
      assert.equal(row.routeSelector, '@all');
      assert.equal(row.status, 'queued');
      assert.equal(row.mode, 'immediate');
      assert.equal(row.priority, 'normal');
      assert.equal(row.requestId, allSend.requestPayload.requestId);
    }
    const allSuccessShot = path.join(artifactsDir, 'w28-routing-all-success-1440.png');
    await page.screenshot({ path: allSuccessShot, fullPage: true });
    screenshotPaths.push(allSuccessShot);

    globalThis.console.log('3/8 @agent 空值校验、成功路由与重置');
    await selectRoute(composer, '@agent');
    const agentInput = composer.getByTestId('composer-route-agent');
    await waitForVisibleText(agentInput, 'Agent 名称输入');
    assert.equal(await agentInput.inputValue(), '');
    assert.equal(
      await composer.getByTestId('composer-target').isDisabled(),
      true,
      '@agent 下发送目标未禁用'
    );
    const agentText = `W28_AGENT_${runTag}`;
    await composer.getByTestId('composer-input').fill(agentText);
    const postCountBeforeValidation = countMessagePosts(observedRequests, runId, agentText);
    await composer.getByTestId('composer-send').click();
    const routeError = composer.getByTestId('composer-route-error');
    await waitForVisibleText(routeError, '@agent 空值校验错误');
    assert.equal(await routeError.getAttribute('role'), 'alert');
    assert.equal((await routeError.textContent())?.trim(), '请填写目标 Agent 名称，不能为空。');
    assert.equal(await agentInput.getAttribute('aria-invalid'), 'true');
    assert.equal(
      await agentInput.evaluate((element) => element === globalThis.document.activeElement),
      true,
      '@agent 空值校验后未聚焦输入框'
    );
    assert.equal(await composer.getByTestId('composer-input').inputValue(), agentText);
    await delay(200);
    assert.equal(
      countMessagePosts(observedRequests, runId, agentText),
      postCountBeforeValidation,
      '@agent 空值校验仍发出了 POST /messages'
    );
    assert.equal(await composer.getByTestId('composer-error').count(), 0);

    await agentInput.fill('worker-alpha');
    await routeError.waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal(await agentInput.getAttribute('aria-invalid'), null);
    assert.equal(await composer.getByTestId('composer-send').isEnabled(), true);

    const agentSend = await sendRoutedComposerMessage({
      page,
      bridgeBase: bridge.baseUrl,
      runId,
      text: agentText,
      label: 'Composer @agent 指定 Worker',
      observedRequests
    });
    assertResponseStatus(agentSend.response, 'UI @agent 指定 Worker', 202);
    assert.equal(agentSend.requestPayload.route, '@agent:worker-alpha');
    assertNoTargetOrDispatchId(agentSend.requestPayload, '@agent');
    assert.equal(agentSend.requestPayload.mode, 'immediate');
    assert.equal(agentSend.requestPayload.priority, 'normal');
    assert.match(String(agentSend.requestPayload.requestId || ''), /^web-/);
    assert.equal(agentSend.payload.route?.selector, '@agent:worker-alpha');
    assert.deepEqual(agentSend.payload.route?.targetIds, [alphaId]);
    assert.equal(agentSend.payload.deliveries?.length, 1);
    assert.equal(agentSend.payload.deliveries[0].target, alphaId);
    assert.equal(agentSend.payload.deliveries[0].status, 'queued');
    const agentNotice = composer.getByTestId('composer-notice');
    await waitForVisibleText(agentNotice, '@agent 成功回执');
    assert.equal((await agentNotice.textContent())?.trim(), '已加入队列');
    await assertComposerRouteReset(page, composer, '@agent');

    const agentQueueRows = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(runId)}/queue`,
      (payload) => {
        const rows = (payload.queue || []).filter((row) => row.text === agentText);
        return rows.length === 1 ? rows : null;
      },
      '@agent 队列消息落库',
      15_000
    );
    assert.equal(agentQueueRows[0].target, alphaId);
    assert.notEqual(agentQueueRows[0].target, betaId);
    assert.equal(agentQueueRows[0].broadcastId, '');
    assert.equal(agentQueueRows[0].routeKind, 'agent');
    assert.equal(agentQueueRows[0].routeSelector, '@agent:worker-alpha');
    assert.equal(agentQueueRows[0].mode, 'immediate');
    assert.equal(agentQueueRows[0].priority, 'normal');

    globalThis.console.log('4/8 @idle 只匹配 live 且 open-gate 的 worker-beta');
    await selectRoute(composer, '@idle');
    assert.equal(await composer.getByTestId('composer-target').isDisabled(), true);
    await waitForVisibleText(
      composer.getByTestId('composer-route-broadcast-hint'),
      '@idle 广播提示'
    );
    await composer.getByTestId('composer-priority').selectOption('high');
    const idleText = `W28_IDLE_${runTag}`;
    const idleSend = await sendRoutedComposerMessage({
      page,
      bridgeBase: bridge.baseUrl,
      runId,
      text: idleText,
      label: 'Composer @idle 空闲 Worker',
      observedRequests
    });
    assertResponseStatus(idleSend.response, 'UI @idle 空闲 Worker', 202);
    assert.equal(idleSend.requestPayload.route, '@idle');
    assertNoTargetOrDispatchId(idleSend.requestPayload, '@idle');
    assert.equal(idleSend.requestPayload.mode, 'immediate');
    assert.equal(idleSend.requestPayload.priority, 'high');
    assert.match(String(idleSend.requestPayload.requestId || ''), /^web-/);
    assert.equal(idleSend.payload.route?.selector, '@idle');
    assert.deepEqual(idleSend.payload.route?.targetIds, [betaId]);
    assert.equal(idleSend.payload.deliveries?.length, 1);
    assert.equal(idleSend.payload.deliveries[0].target, betaId);
    assert.equal(idleSend.payload.deliveries[0].status, 'queued');
    await waitForVisibleText(composer.getByTestId('composer-notice'), '@idle 成功回执');
    assert.equal(
      (await composer.getByTestId('composer-notice').textContent())?.trim(),
      '已加入队列'
    );
    await assertComposerRouteReset(page, composer, '@idle');
    assert.equal(await composer.getByTestId('composer-priority').inputValue(), 'high');

    const idleQueueRows = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(runId)}/queue`,
      (payload) => {
        const rows = (payload.queue || []).filter((row) => row.text === idleText);
        return rows.length === 1 ? rows : null;
      },
      '@idle 队列消息落库',
      15_000
    );
    assert.equal(idleQueueRows[0].target, betaId);
    assert.equal(idleQueueRows[0].broadcastId, '');
    assert.equal(idleQueueRows[0].routeKind, 'idle');
    assert.equal(idleQueueRows[0].routeSelector, '@idle');
    assert.equal(idleQueueRows[0].priority, 'high');
    await composer.getByTestId('composer-priority').selectOption('normal');

    globalThis.console.log('5/8 @worktree 按真实 branch 只匹配 worker-alpha');
    await selectRoute(composer, '@worktree');
    const worktreeInput = composer.getByTestId('composer-route-worktree');
    await waitForVisibleText(worktreeInput, 'Worktree 选择器输入');
    assert.equal(await worktreeInput.inputValue(), '');
    await worktreeInput.fill(alphaBranch);
    assert.equal(await composer.getByTestId('composer-target').isDisabled(), true);
    const worktreeText = `W28_WORKTREE_${runTag}`;
    const worktreeSend = await sendRoutedComposerMessage({
      page,
      bridgeBase: bridge.baseUrl,
      runId,
      text: worktreeText,
      label: 'Composer @worktree 分支路由',
      observedRequests
    });
    assertResponseStatus(worktreeSend.response, 'UI @worktree 分支路由', 202);
    assert.equal(worktreeSend.requestPayload.route, `@worktree:${alphaBranch}`);
    assertNoTargetOrDispatchId(worktreeSend.requestPayload, '@worktree');
    assert.equal(worktreeSend.requestPayload.mode, 'immediate');
    assert.equal(worktreeSend.requestPayload.priority, 'normal');
    assert.match(String(worktreeSend.requestPayload.requestId || ''), /^web-/);
    assert.equal(worktreeSend.payload.route?.selector, `@worktree:${alphaBranch}`);
    assert.deepEqual(worktreeSend.payload.route?.targetIds, [alphaId]);
    assert.equal(worktreeSend.payload.deliveries?.length, 1);
    assert.equal(worktreeSend.payload.deliveries[0].target, alphaId);
    assert.equal(worktreeSend.payload.deliveries[0].status, 'queued');
    await waitForVisibleText(composer.getByTestId('composer-notice'), '@worktree 成功回执');
    assert.equal(
      (await composer.getByTestId('composer-notice').textContent())?.trim(),
      '已加入队列'
    );
    await assertComposerRouteReset(page, composer, '@worktree');

    const worktreeQueueRows = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(runId)}/queue`,
      (payload) => {
        const rows = (payload.queue || []).filter((row) => row.text === worktreeText);
        return rows.length === 1 ? rows : null;
      },
      '@worktree 队列消息落库',
      15_000
    );
    assert.equal(worktreeQueueRows[0].target, alphaId);
    assert.notEqual(worktreeQueueRows[0].target, betaId);
    assert.equal(worktreeQueueRows[0].broadcastId, '');
    assert.equal(worktreeQueueRows[0].routeKind, 'worktree');
    assert.equal(worktreeQueueRows[0].routeSelector, `@worktree:${alphaBranch}`);

    globalThis.console.log('6/8 切换 Run 清除路由与校验错误');
    await selectRoute(composer, '@agent');
    const switchDraft = `W28_SWITCH_${runTag}`;
    await composer.getByTestId('composer-input').fill(switchDraft);
    await composer.getByTestId('composer-send').click();
    await waitForVisibleText(
      composer.getByTestId('composer-route-error'),
      '切换 Run 前的路由校验错误'
    );
    const secondaryItem = page.locator(`.ao-run-item[data-run-id="${secondaryRunId}"]`);
    await waitForVisibleText(secondaryItem, '第二个 Run 侧栏项');
    await secondaryItem.click();
    await waitForSelectedRun(page, secondaryRunId);
    await page.waitForFunction(
      () =>
        globalThis.document.querySelector('[data-testid="composer-route-select"]')?.value === '',
      null,
      { timeout: 15_000 }
    );
    assert.equal(await composer.getByTestId('composer-route-agent').count(), 0);
    assert.equal(await composer.getByTestId('composer-route-error').count(), 0);
    assert.equal(await composer.getByTestId('composer-target').isEnabled(), true);
    const primaryItem = page.locator(`.ao-run-item[data-run-id="${runId}"]`);
    await primaryItem.click();
    await waitForSelectedRun(page, runId);
    await waitForRoutingTargets(page, ['worker-alpha', 'worker-beta']);
    await page.waitForFunction(
      () =>
        globalThis.document.querySelector('[data-testid="composer-route-select"]')?.value === '',
      null,
      { timeout: 15_000 }
    );
    assert.equal(await composer.getByTestId('composer-route-select').inputValue(), '');
    assert.equal(await composer.getByTestId('composer-route-agent').count(), 0);
    assert.equal(await composer.getByTestId('composer-route-error').count(), 0);
    await composer.getByTestId('composer-input').fill('');

    globalThis.console.log('7/8 无匹配真实 404 提示、草稿保留与重试成功');
    const noMatchText = `W28_MISSING_${runTag}`;
    await selectRoute(composer, '@agent');
    await composer.getByTestId('composer-route-agent').fill('no-such-worker');
    await composer.getByTestId('composer-input').fill(noMatchText);
    const consoleCountBeforeNoMatch = consoleErrors.length;
    const failedCountBeforeNoMatch = failedResponses.length;
    const noMatchSend = await sendRoutedComposerMessage({
      page,
      bridgeBase: bridge.baseUrl,
      runId,
      text: noMatchText,
      label: 'Composer 无匹配失败',
      observedRequests
    });
    assert.equal(noMatchSend.response.status(), 404, '无匹配路由未返回 404');
    assert.equal(noMatchSend.requestPayload.route, '@agent:no-such-worker');
    assertNoTargetOrDispatchId(noMatchSend.requestPayload, '@agent 无匹配');
    assert.equal(noMatchSend.payload.code, 'route_no_match');
    assert.equal(noMatchSend.payload.error, 'no live worker matches @agent:no-such-worker');
    assert.equal(noMatchSend.payload.route?.selector, '@agent:no-such-worker');
    assert.equal(noMatchSend.payload.route?.matched, 0);
    assert.deepEqual(noMatchSend.payload.route?.targetIds, []);

    const composerError = composer.getByTestId('composer-error');
    await waitForVisibleText(composerError, '无匹配路由错误提示');
    assert.equal(await composerError.getAttribute('role'), 'alert');
    const composerErrorText = (await composerError.textContent()) || '';
    assert.match(composerErrorText, /route_no_match/);
    assert.match(composerErrorText, /no live worker matches @agent:no-such-worker/);
    assert.equal(await composer.getByTestId('composer-notice').count(), 0);
    assert.equal(await composer.getByTestId('composer-route-select').inputValue(), '@agent');
    assert.equal(await composer.getByTestId('composer-route-agent').inputValue(), 'no-such-worker');
    assert.equal(await composer.getByTestId('composer-input').inputValue(), noMatchText);
    assert.equal(await composer.getByTestId('composer-route-error').count(), 0);
    assert.equal(await composer.getByTestId('composer-send').isEnabled(), true);
    assert.equal(await composer.getByTestId('composer-target').isDisabled(), true);

    const consoleFailureDeadline = Date.now() + 2000;
    while (
      consoleErrors.length <= consoleCountBeforeNoMatch &&
      Date.now() < consoleFailureDeadline
    ) {
      await delay(50);
    }
    const noMatchConsoleErrors = consoleErrors.splice(consoleCountBeforeNoMatch);
    const expectedNoMatchConsoleErrors = noMatchConsoleErrors.filter((text) =>
      /Failed to load resource: the server responded with a status of 404/.test(text)
    );
    const unexpectedNoMatchConsoleErrors = noMatchConsoleErrors.filter(
      (text) => !expectedNoMatchConsoleErrors.includes(text)
    );
    consoleErrors.push(...unexpectedNoMatchConsoleErrors);
    assert.equal(
      expectedNoMatchConsoleErrors.length,
      1,
      '真实 route_no_match 404 未产生且仅产生一条预期控制台网络错误'
    );

    const responseFailureDeadline = Date.now() + 2000;
    while (
      failedResponses.length <= failedCountBeforeNoMatch &&
      Date.now() < responseFailureDeadline
    ) {
      await delay(50);
    }
    const noMatchFailedResponses = failedResponses.splice(failedCountBeforeNoMatch);
    const expectedNoMatchResponses = noMatchFailedResponses.filter(
      (entry) =>
        entry.status === 404 &&
        entry.method === 'POST' &&
        entry.pathname === `/orchestration/runs/${runId}/messages`
    );
    const unexpectedNoMatchResponses = noMatchFailedResponses.filter(
      (entry) => !expectedNoMatchResponses.includes(entry)
    );
    failedResponses.push(...unexpectedNoMatchResponses);
    assert.equal(expectedNoMatchResponses.length, 1, '未捕获到唯一预期 404 响应');

    const noMatchShot = path.join(artifactsDir, 'w28-routing-no-match-error-1440.png');
    await page.screenshot({ path: noMatchShot, fullPage: true });
    screenshotPaths.push(noMatchShot);

    const queueBeforeRetry = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/runs/${encodeURIComponent(runId)}/queue`
      ),
      '读取无匹配失败后的队列',
      200
    );
    assert.equal(
      (queueBeforeRetry.queue || []).filter((row) => row.text === noMatchText).length,
      0,
      '无匹配失败仍在队列产生记录'
    );

    await composer.getByTestId('composer-route-agent').fill('worker-alpha');
    assert.equal(await composer.getByTestId('composer-route-error').count(), 0);
    assert.equal(await composer.getByTestId('composer-send').isEnabled(), true);
    const retrySend = await sendRoutedComposerMessage({
      page,
      bridgeBase: bridge.baseUrl,
      runId,
      text: noMatchText,
      label: 'Composer 无匹配修正后重试',
      observedRequests
    });
    assertResponseStatus(retrySend.response, 'UI 修正 @agent 后重试', 202);
    assert.equal(retrySend.requestPayload.route, '@agent:worker-alpha');
    assert.notEqual(
      retrySend.requestPayload.requestId,
      noMatchSend.requestPayload.requestId,
      '失败重试复用了旧 requestId'
    );
    assert.deepEqual(retrySend.payload.route?.targetIds, [alphaId]);
    assert.equal(retrySend.payload.deliveries?.length, 1);
    assert.equal(retrySend.payload.deliveries[0].target, alphaId);
    await waitForVisibleText(composer.getByTestId('composer-notice'), '重试成功回执');
    assert.equal(
      (await composer.getByTestId('composer-notice').textContent())?.trim(),
      '已加入队列'
    );
    await assertComposerRouteReset(page, composer, '无匹配重试');
    assert.equal(await composer.getByTestId('composer-error').count(), 0);
    assert.equal(countMessagePosts(observedRequests, runId, noMatchText), 2);
    const retryQueueRows = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(runId)}/queue`,
      (payload) => {
        const rows = (payload.queue || []).filter((row) => row.text === noMatchText);
        return rows.length === 1 ? rows : null;
      },
      '修正后重试仅产生一条队列消息',
      15_000
    );
    assert.equal(retryQueueRows[0].target, alphaId);
    assert.equal(retryQueueRows[0].status, 'queued');
    assert.equal(retryQueueRows[0].requestId, retrySend.requestPayload.requestId);

    globalThis.console.log('8/8 390×844 展开路由、@all/@agent 可操作且无横向溢出');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 });
    await waitForVisibleText(page.getByTestId('workspace-shell'), '390px 工作区壳层');
    await waitForSelectedRun(page, runId);
    await waitForVisibleText(composer, '390px Composer');
    await waitForRoutingTargets(page, ['worker-alpha', 'worker-beta']);
    const mobileToggle = composer.getByTestId('composer-route-toggle');
    await waitForVisibleText(mobileToggle, '390px 路由开关');
    assert.equal(await mobileToggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await composer.getByTestId('composer-routing').isVisible(), false);
    await assertNoHorizontalOverflow(page, '390px 路由折叠初始态', 390);

    await mobileToggle.click();
    await waitForVisibleText(
      composer.getByTestId('composer-route-picker'),
      '390px 展开后的路由面板'
    );
    assert.equal(await mobileToggle.getAttribute('aria-expanded'), 'true');
    await assertNoHorizontalOverflow(page, '390px 展开路由面板', 390);

    await selectRoute(composer, '@all');
    const mobileBroadcastHint = composer.getByTestId('composer-route-broadcast-hint');
    await waitForVisibleText(mobileBroadcastHint, '390px @all 广播提示');
    assert.equal(await composer.getByTestId('composer-target').isDisabled(), true);
    await assertWithinViewportWidth(
      composer.getByTestId('composer-route-select'),
      '390px 路由选择',
      390
    );
    await assertWithinViewportWidth(mobileBroadcastHint, '390px 广播提示', 390);
    await assertNoHorizontalOverflow(page, '390px @all 路由', 390);
    await composer.scrollIntoViewIfNeeded();
    const mobileAllShot = path.join(artifactsDir, 'w28-routing-mobile-all-390.png');
    await page.screenshot({ path: mobileAllShot, fullPage: false });
    screenshotPaths.push(mobileAllShot);

    await selectRoute(composer, '@agent');
    const mobileAgentInput = composer.getByTestId('composer-route-agent');
    await waitForVisibleText(mobileAgentInput, '390px Agent 名称输入');
    await mobileAgentInput.fill('worker-alpha');
    assert.equal(await mobileBroadcastHint.count(), 0);
    await assertWithinViewportWidth(mobileAgentInput, '390px Agent 名称输入', 390);
    const mobileSendButton = composer.getByTestId('composer-send');
    const mobileInput = composer.getByTestId('composer-input');
    const mobileText = `W28_MOBILE_${runTag}`;
    await mobileInput.fill(mobileText);
    await mobileSendButton.scrollIntoViewIfNeeded();
    await assertWithinViewportWidth(
      composer.getByTestId('composer-route-select'),
      '390px Agent 路由选择',
      390
    );
    await assertWithinViewportWidth(mobileInput, '390px 消息输入框', 390);
    await assertWithinViewportWidth(mobileSendButton, '390px 发送按钮', 390);
    await assertNoHorizontalOverflow(page, '390px @agent 发送前', 390);

    const mobileSend = await sendRoutedComposerMessage({
      page,
      bridgeBase: bridge.baseUrl,
      runId,
      text: mobileText,
      label: '390px Composer @agent 发送',
      observedRequests
    });
    assertResponseStatus(mobileSend.response, '390px UI @agent 发送', 202);
    assert.equal(mobileSend.requestPayload.route, '@agent:worker-alpha');
    assertNoTargetOrDispatchId(mobileSend.requestPayload, '390px @agent');
    assert.equal(mobileSend.requestPayload.priority, 'normal');
    assert.deepEqual(mobileSend.payload.route?.targetIds, [alphaId]);
    assert.equal(mobileSend.payload.deliveries?.length, 1);
    assert.equal(mobileSend.payload.deliveries[0].target, alphaId);
    await waitForVisibleText(composer.getByTestId('composer-notice'), '390px 发送成功回执');
    assert.equal(
      (await composer.getByTestId('composer-notice').textContent())?.trim(),
      '已加入队列'
    );
    await assertComposerRouteReset(page, composer, '390px @agent');
    await assertNoHorizontalOverflow(page, '390px @agent 发送完成', 390);
    const mobileQueueRows = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(runId)}/queue`,
      (payload) => {
        const rows = (payload.queue || []).filter((row) => row.text === mobileText);
        return rows.length === 1 ? rows : null;
      },
      '390px 移动端路由消息落库',
      15_000
    );
    assert.equal(mobileQueueRows[0].target, alphaId);
    assert.equal(mobileQueueRows[0].routeSelector, '@agent:worker-alpha');
    await composer.scrollIntoViewIfNeeded();
    const mobileSuccessShot = path.join(artifactsDir, 'w28-routing-mobile-agent-390.png');
    await page.screenshot({ path: mobileSuccessShot, fullPage: false });
    screenshotPaths.push(mobileSuccessShot);

    assert.deepEqual(pageErrors, [], `页面存在未捕获错误：${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `控制台存在错误：${consoleErrors.join(' | ')}`);
    assert.deepEqual(failedResponses, [], `存在未预期失败响应：${JSON.stringify(failedResponses)}`);

    globalThis.console.log('真实 bridge 路由/群发 E2E 通过：');
    globalThis.console.log(
      '  - 假协调者经 orchctl 创建 worker-alpha 与 worker-beta，均真实 live；worker-beta open gate 为 idle'
    );
    globalThis.console.log(
      '  - @all 请求无 target/dispatchId，真实响应 2 个 queued delivery 与同一 broadcastId，UI 回执正确并重置'
    );
    globalThis.console.log(
      '  - @agent 空值不发 POST 且草稿保留；@agent:worker-alpha 仅投递 alpha，成功后重置'
    );
    globalThis.console.log('  - @idle 仅投递 beta；@worktree 按真实 branch 仅投递 alpha');
    globalThis.console.log(
      '  - 切换 Run 清除路由与校验错误；无匹配 404 展示 alert、保留草稿，修正后重试成功'
    );
    globalThis.console.log('  - 390×844 展开路由并真实 @agent 发送，控件在视口内且页面无横向溢出');
    globalThis.console.log('  - 无未捕获页面异常、无未预期控制台错误或失败响应');
    for (const screenshot of screenshotPaths) {
      globalThis.console.log(`截图：${screenshot}`);
    }
  } catch (error) {
    if (page && !page.isClosed()) {
      failureScreenshot = path.join(artifactsDir, 'w28-real-bridge-routing-failure.png');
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
    `真实 bridge 路由 E2E 失败：${error instanceof Error ? error.stack : String(error)}`
  );
  process.exitCode = 1;
}
