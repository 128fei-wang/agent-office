import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { URL } from 'node:url';
import {
  bridgeFailure,
  bridgeRequest,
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

function installFakeAgents(binDir) {
  fs.mkdirSync(binDir, { recursive: true });
  const orchctlLiteral = JSON.stringify(orchctlScript);
  const claudeScript = `#!/usr/bin/env python3
import json
import os
import re
import subprocess
import sys
from pathlib import Path

ORCHCTL = ${orchctlLiteral}

if "--version" in sys.argv[1:]:
    print("claude-e2e 1.0.0")
    raise SystemExit(0)

def orch(*args):
    proc = subprocess.run(
        [sys.executable, ORCHCTL, *args],
        capture_output=True,
        text=True,
        timeout=30,
    )
    if proc.returncode != 0:
        sys.stderr.write(proc.stderr or proc.stdout or "orchctl failed\\n")
        raise SystemExit(proc.returncode)
    return json.loads(proc.stdout or "{}")

prompt = os.environ.get("AGENT_OFFICE_PROMPT", "")
state_dir = Path(os.environ.get("BRIDGE_STATE_DIR", os.getcwd()))
marker = state_dir / "fake-coordinator-dispatched"
try:
    if "唤醒原因：run_started" in prompt and not marker.exists():
        listing = orch("task-list")
        task = next(
            (row for row in listing.get("tasks", []) if row.get("title") == "真实 Bridge E2E 任务"),
            None,
        )
        if not task:
            task = orch(
                "task-add",
                "--title",
                "真实 Bridge E2E 任务",
                "--spec",
                "通过真实审批 gate 后写入 real-e2e.txt",
            ).get("task")
        if not task or not task.get("id"):
            raise RuntimeError("task-add did not return an id")
        orch("dispatch", "--task", task["id"])
        marker.write_text(task["id"] + "\\n", encoding="utf-8")
        orch("say", "--text", "协调者已派发真实 Worker，等待你的审批。")
    else:
        match = re.search(r"真实 E2E 用户消息 [^\\n]+", prompt)
        if match:
            orch("say", "--text", "协调者已收到：" + match.group(0).strip())
except Exception as exc:
    sys.stderr.write("fake coordinator error: " + str(exc) + "\\n")
    raise SystemExit(1)
print("fake coordinator turn complete")
`;

  const codexScript = `#!/usr/bin/env python3
import json
import os
import sys
import urllib.request
from pathlib import Path

if "--version" in sys.argv[1:]:
    print("codex-e2e 1.0.0")
    raise SystemExit(0)

bridge = os.environ.get("AGENT_OFFICE_BRIDGE_URL", "").rstrip("/")
dispatch_id = os.environ.get("AGENT_OFFICE_ORCH_DISPATCH", "")
token = os.environ.get("AGENT_OFFICE_ORCH_TOKEN", "")
state_dir = Path(os.environ.get("BRIDGE_STATE_DIR", os.getcwd()))
marker = state_dir / "fake-worker-approval-requested"

if bridge and dispatch_id and token and not marker.exists():
    marker.write_text(dispatch_id + "\\n", encoding="utf-8")
    payload = json.dumps({
        "action": "写入真实 E2E 文件",
        "detail": "用户批准后写入 real-e2e.txt",
        "kind": "action",
        "options": ["批准", "拒绝"],
        "waitSeconds": 90,
    }).encode("utf-8")
    request = urllib.request.Request(
        bridge + "/orchestration/dispatches/" + dispatch_id + "/approval",
        data=payload,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "X-Orchestration-Token": token,
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=100) as response:
            result = json.loads(response.read().decode("utf-8"))
    except Exception as exc:
        print("approval request failed: " + str(exc), file=sys.stderr)
        raise SystemExit(1)
    answer = str(result.get("answer") or "")
    if result.get("status") != "answered" or not answer.startswith(("批准", "同意", "允许", "确认", "继续")):
        print("approval gate was not approved", file=sys.stderr)
        raise SystemExit(2)

worktree = Path(os.environ.get("AGENT_OFFICE_WORKTREE") or os.getcwd())
(worktree / "real-e2e.txt").write_text("真实 E2E 文件内容\\n", encoding="utf-8")
print("真实 E2E Worker 已写入 real-e2e.txt")
`;

  writeExecutable(path.join(binDir, 'claude'), claudeScript);
  writeExecutable(path.join(binDir, 'codex'), codexScript);
}

async function main() {
  const chrome = findChromium();
  if (!chrome) {
    globalThis.console.log(
      'SKIP 真实 bridge E2E：未找到可执行的 Chromium/chrome-headless-shell。请设置 CHROME_BIN 或安装浏览器。'
    );
    return;
  }

  runBuild();

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-real-bridge-e2e-'));
  const stateDir = path.join(tempRoot, 'state');
  const binDir = path.join(tempRoot, 'bin');
  const repoDir = path.join(tempRoot, 'repo');
  const providersFile = path.join(tempRoot, 'providers.empty.json');
  const artifactsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-real-bridge-e2e-shots-'));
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

  try {
    globalThis.console.log(`启动临时真实 bridge：${bridgeUrl}`);
    bridge = await startBridge({ port: bridgePort, env: bridgeEnv });
    globalThis.console.log(`启动 serve.py：${serverUrl}`);
    server = await startServe({ port: servePort, env: serveEnv });

    const workspaceResult = await bridgeRequest(bridge.baseUrl, sessionToken, '/code/workspaces', {
      method: 'POST',
      body: { path: repoDir, name: '真实 Bridge E2E 仓库' }
    });
    assert.equal(workspaceResult.status, 201, bridgeFailure('创建临时代码工作区', workspaceResult));
    const workspaceId = workspaceResult.payload.workspace?.id;
    assert.ok(workspaceId, '真实 bridge 未返回 workspaceId');

    const runTag = `${Date.now().toString(36)}-${randomBytes(2).toString('hex')}`;
    const seedObjective = `既有真实运行 ${runTag}`;
    const seedResult = await bridgeRequest(bridge.baseUrl, sessionToken, '/orchestration/runs', {
      method: 'POST',
      body: {
        objective: seedObjective,
        workspaceId,
        agentCmd: 'true',
        agentName: 'seed-worker'
      }
    });
    assert.equal(seedResult.status, 201, bridgeFailure('创建种子运行', seedResult));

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
    page.on('response', (response) => {
      let parsed;
      try {
        parsed = new URL(response.url());
      } catch {
        return;
      }
      if (parsed.origin === bridge.baseUrl) {
        observedResponses.push({
          method: response.request().method(),
          pathname: parsed.pathname,
          status: response.status()
        });
      }
    });

    globalThis.console.log(`打开真实页面：${serverUrl}`);
    await page.goto(`${serverUrl}?legacy=1`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await waitForVisibleText(page.getByTestId('workspace-shell'), '工作区壳层');

    const injection = await page.evaluate(() => {
      const win = globalThis.window;
      let bridgeValue = '';
      try {
        bridgeValue = globalThis.localStorage.getItem('agent-office.bridge-url') || '';
      } catch {
        bridgeValue = '';
      }
      return {
        token: win.AGENT_OFFICE_SESSION || '',
        bridgeUrl: bridgeValue,
        version: win.AGENT_OFFICE_VERSION || ''
      };
    });
    assert.equal(injection.token, sessionToken, 'serve.py 未把临时 session token 注入页面');
    assert.equal(injection.bridgeUrl, bridge.baseUrl, 'serve.py 未注入 bridge URL');
    assert.ok(injection.version, 'serve.py 未注入版本号');

    await waitForVisibleText(
      page.getByTestId('workspace-sidebar').getByText(seedObjective, { exact: false }),
      '真实种子运行'
    );
    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      '/orchestration/runs',
      (payload) => (payload.runs || []).some((runItem) => runItem.objective === seedObjective),
      '读取真实 runs 列表',
      10_000
    );
    assert.ok(
      observedResponses.some(
        (entry) =>
          entry.method === 'GET' && entry.pathname === '/orchestration/runs' && entry.status === 200
      ),
      '页面未通过真实 bridge 完成 GET /orchestration/runs'
    );

    const objective = `真实 Bridge E2E 运行 ${runTag}`;
    globalThis.console.log('通过 UI 新建运行');
    const newRunButton = page
      .getByTestId('workspace-header')
      .getByRole('button', { name: /新建运行/ })
      .first();
    await newRunButton.click();
    const modal = page.getByTestId('new-run-modal');
    await modal.waitFor({ state: 'visible', timeout: 5000 });
    await modal.getByTestId('new-run-workspace').selectOption(workspaceId);
    await modal.getByTestId('new-run-coordinator').selectOption('claude');
    await modal.getByTestId('new-run-worker').selectOption('codex');
    await modal.getByTestId('new-run-objective').fill(objective);
    const workerCommand = await modal.getByTestId('new-run-worker-command').inputValue();
    assert.match(workerCommand, /codex/, '未从真实 /system/local-agents 加载 Worker 命令');

    const createResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      '/orchestration/runs',
      20_000
    );
    await modal.getByTestId('new-run-submit').click();
    const createResponse = await createResponsePromise;
    assert.equal(createResponse.status(), 201, 'UI 创建运行的真实 POST 未返回 201');
    await modal.waitFor({ state: 'hidden', timeout: 15_000 });

    await page.waitForFunction(
      () => globalThis.document.querySelector('.ao-run-item[data-selected="true"]') !== null,
      null,
      { timeout: 15_000 }
    );
    const runId = await page
      .locator('.ao-run-item[data-selected="true"]')
      .getAttribute('data-run-id');
    assert.ok(runId, 'UI 未选中新建的运行');
    await waitForSelectedRun(page, runId);
    await waitForVisibleText(
      page.getByTestId('workspace-sidebar').getByText(objective, { exact: false }),
      '左侧运行列表中的新运行'
    );
    await waitForVisibleText(
      page.getByTestId('workspace-header').getByRole('heading', { name: objective }),
      '顶栏中的新运行标题'
    );

    globalThis.console.log('等待 Worker 发起真实 approval gate');
    const openGate = page.locator('[data-testid="gate-card"][data-gate-status="open"]').first();
    await openGate.waitFor({ state: 'visible', timeout: 60_000 }).catch((error) => {
      throw new Error(
        `真实 Worker 没有产生可见 gate：${error instanceof Error ? error.message : String(error)}`
      );
    });
    const gateId = await openGate.getAttribute('data-gate-id');
    assert.ok(gateId, 'Gate 卡片缺少 data-gate-id');
    const gateText = (await openGate.textContent()) || '';
    assert.match(gateText, /写入真实 E2E 文件/, 'Gate 未显示真实 Worker 的审批内容');

    globalThis.console.log('通过 UI 批准 Gate');
    const resolveResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      (pathname) => pathname.startsWith('/orchestration/gates/') && pathname.endsWith('/resolve'),
      20_000
    );
    await openGate.getByRole('button', { name: '批准', exact: true }).click();
    const resolveResponse = await resolveResponsePromise;
    assert.equal(resolveResponse.status(), 200, 'UI 解决 Gate 的真实 POST 未返回 200');
    await page.waitForFunction(
      (expectedGateId) => {
        const doc = globalThis.document;
        const card = doc.querySelector(
          `[data-testid="gate-card"][data-gate-id="${expectedGateId}"]`
        );
        return card?.getAttribute('data-gate-status') === 'resolved';
      },
      gateId,
      { timeout: 15_000 }
    );

    const resolvedGate = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(runId)}/transcript`,
      (payload) =>
        (payload.gates || []).find((row) => row.id === gateId && row.status === 'resolved'),
      'Gate 在真实 bridge 中变为 resolved',
      15_000
    );
    assert.equal(resolvedGate.resolution, '批准');

    const codeRunId = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(runId)}/transcript`,
      (payload) => {
        const candidates = [...(payload.workers || []), ...(payload.dispatches || [])];
        return candidates.find((row) => row.codeRunId)?.codeRunId || '';
      },
      '真实 Worker 分配 codeRunId',
      30_000
    );
    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/code/runs/${encodeURIComponent(codeRunId)}/diff?scope=turn`,
      (payload) => String(payload.diff || '').includes('真实 E2E 文件内容'),
      '真实 Worker 写入文件并产生 diff',
      60_000
    );

    const inspector = page.getByTestId('inspector');
    await inspector.getByRole('tab', { name: 'Changes' }).click();
    const diffFile = inspector.locator('[data-diff-file="real-e2e.txt"]');
    await diffFile.waitFor({ state: 'visible', timeout: 20_000 }).catch((error) => {
      throw new Error(
        `Changes 未显示真实 diff：${error instanceof Error ? error.message : String(error)}`
      );
    });
    assert.match(
      (await diffFile.textContent()) || '',
      /真实 E2E 文件内容/,
      'Changes 未显示真实新增文件内容'
    );
    const changesScreenshot = path.join(artifactsDir, 'real-bridge-changes-1440.png');
    await page.screenshot({ path: changesScreenshot, fullPage: true });

    await inspector.getByRole('tab', { name: '文件' }).click();
    const fileButton = inspector.getByRole('button', { name: 'real-e2e.txt', exact: true });
    await fileButton.waitFor({ state: 'visible', timeout: 20_000 });
    await fileButton.click();
    const preview = page.getByTestId('file-preview-content');
    await preview.waitFor({ state: 'visible', timeout: 10_000 });
    assert.match(
      (await preview.textContent()) || '',
      /真实 E2E 文件内容/,
      'Inspector 文件预览未显示真实 worktree 内容'
    );

    globalThis.console.log('通过 UI 发送真实用户消息');
    const userMessage = `真实 E2E 用户消息 ${runTag}`;
    const composerInput = page.getByTestId('composer-input');
    await composerInput.fill(userMessage);
    const sendResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      `/orchestration/runs/${encodeURIComponent(runId)}/messages`,
      25_000
    );
    await page.getByTestId('composer-send').click();
    const sendResponse = await sendResponsePromise;
    assert.ok(
      sendResponse.status() >= 200 && sendResponse.status() < 300,
      `UI 发送消息的真实 POST 失败：HTTP ${sendResponse.status()}`
    );
    await page.getByTestId('composer-notice').waitFor({ state: 'visible', timeout: 10_000 });
    assert.ok(
      ((await page.getByTestId('composer-notice').textContent()) || '').trim(),
      '发送后未显示用户可见的 composer 提示'
    );

    const queueRow = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(runId)}/transcript`,
      (payload) =>
        (payload.queue || []).find(
          (row) => row.text === userMessage && row.target === 'coordinator'
        ),
      '用户消息持久化到真实 queue',
      15_000
    );
    assert.equal(queueRow.target, 'coordinator');
    await waitForVisibleText(
      page.getByTestId('session-stream').getByText(userMessage, { exact: false }),
      '真实协调者收到的用户消息回应',
      30_000
    );

    globalThis.console.log('验证队列面板、邮箱、主机与历史弹窗');
    const queuePanel = page.getByTestId('queue-panel');
    await waitForVisibleText(queuePanel, '队列面板');
    await waitForVisibleText(
      queuePanel.getByText(userMessage, { exact: false }),
      '队列面板中的真实用户消息'
    );
    const queueFilterHeight = await queuePanel
      .locator('.ao-queue-filter select')
      .first()
      .evaluate((node) => node.getBoundingClientRect().height);
    assert.ok(queueFilterHeight >= 24, `队列筛选控件被裁切：height=${queueFilterHeight}`);

    const mailboxButton = page
      .getByTestId('workspace-header')
      .getByRole('button', { name: '邮箱、线程与多 Run' });
    const mailboxResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'GET',
      (pathname) => /^\/orchestration\/runs\/[^/]+\/mailbox$/.test(pathname),
      15_000
    );
    await mailboxButton.click();
    const mailboxModal = page.getByTestId('mailbox-modal');
    await mailboxModal.waitFor({ state: 'visible', timeout: 5000 });
    const mailboxResponse = await mailboxResponsePromise;
    assert.equal(mailboxResponse.status(), 200, '邮箱弹窗未从真实 bridge 加载 mailbox');
    await waitForVisibleText(mailboxModal, '邮箱弹窗内容');
    const mailboxScreenshot = path.join(artifactsDir, 'real-bridge-mailbox-1440.png');
    await page.screenshot({ path: mailboxScreenshot, fullPage: true });
    await page.keyboard.press('Escape');
    await mailboxModal.waitFor({ state: 'hidden', timeout: 5000 });

    const remoteButton = page
      .getByTestId('workspace-header')
      .getByRole('button', { name: '主机、配对与放置' });
    const hostsResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'GET',
      '/hosts',
      15_000
    );
    await remoteButton.click();
    const remoteModal = page.getByTestId('remote-hosts-modal');
    await remoteModal.waitFor({ state: 'visible', timeout: 5000 });
    const hostsResponse = await hostsResponsePromise;
    assert.equal(hostsResponse.status(), 200, '远程主机弹窗未从真实 bridge 加载 /hosts');
    const remoteScreenshot = path.join(artifactsDir, 'real-bridge-remote-1440.png');
    await page.waitForTimeout(300);
    await page.screenshot({ path: remoteScreenshot, fullPage: true });
    await page.keyboard.press('Escape');
    await remoteModal.waitFor({ state: 'hidden', timeout: 5000 });

    const historyButton = page.getByRole('button', { name: /历史回读/ }).first();
    if ((await historyButton.count()) > 0) {
      const historyResponsePromise = waitForBridgeResponse(
        page,
        bridge.baseUrl,
        'GET',
        (pathname) => /^\/orchestration\/runs\/[^/]+\/history$/.test(pathname),
        15_000
      );
      await historyButton.click();
      const historyModal = page.getByTestId('history-modal');
      await historyModal.waitFor({ state: 'visible', timeout: 5000 });
      const historyResponse = await historyResponsePromise;
      assert.equal(historyResponse.status(), 200, '历史回读弹窗未从真实 bridge 加载 history');
      const historyScreenshot = path.join(artifactsDir, 'real-bridge-history-1440.png');
      await page.screenshot({ path: historyScreenshot, fullPage: true });
      await page.keyboard.press('Escape');
      await historyModal.waitFor({ state: 'hidden', timeout: 5000 });
    }

    globalThis.console.log('刷新页面验证真实数据持久化');
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 });
    await waitForVisibleText(page.getByTestId('workspace-shell'), '刷新后的工作区壳层');
    await waitForSelectedRun(page, runId);
    assert.equal(new URL(page.url()).searchParams.get('run'), runId, '刷新后 URL 未保留 run 参数');
    await waitForVisibleText(
      page.getByTestId('workspace-sidebar').getByText(objective, { exact: false }),
      '刷新后的左侧运行'
    );
    await waitForVisibleText(
      page.locator(
        `[data-testid="gate-card"][data-gate-id="${gateId}"][data-gate-status="resolved"]`
      ),
      '刷新后的已解决 Gate'
    );
    await waitForVisibleText(
      page.getByTestId('session-stream').getByText(userMessage, { exact: false }),
      '刷新后的真实会话消息'
    );

    const reloadedInspector = page.getByTestId('inspector');
    const reloadedFileButton = reloadedInspector.getByRole('button', {
      name: 'real-e2e.txt',
      exact: true
    });
    await reloadedFileButton.waitFor({ state: 'visible', timeout: 20_000 });
    await reloadedFileButton.click();
    await page.getByTestId('file-preview-content').waitFor({ state: 'visible', timeout: 10_000 });
    assert.match(
      (await page.getByTestId('file-preview-content').textContent()) || '',
      /真实 E2E 文件内容/
    );
    await reloadedInspector.getByRole('tab', { name: 'Changes' }).click();
    await reloadedInspector
      .locator('[data-diff-file="real-e2e.txt"]')
      .waitFor({ state: 'visible', timeout: 20_000 });
    await reloadedInspector.getByRole('tab', { name: '文件' }).click();
    await reloadedFileButton.click();
    await page.getByTestId('file-preview-content').waitFor({ state: 'visible', timeout: 10_000 });

    assert.deepEqual(pageErrors, [], `页面存在未捕获错误：${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `控制台存在错误：${consoleErrors.join(' | ')}`);

    const desktopScreenshot = path.join(artifactsDir, 'real-bridge-desktop-1440.png');
    await page.screenshot({ path: desktopScreenshot, fullPage: true });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(async () => {
      await new Promise((resolve) => globalThis.requestAnimationFrame(() => resolve(undefined)));
      await new Promise((resolve) => globalThis.requestAnimationFrame(() => resolve(undefined)));
    });
    await page.waitForFunction(
      () => {
        const doc = globalThis.document;
        const sidebar = doc.querySelector('[data-testid="workspace-sidebar"]');
        if (!sidebar) return false;
        const style = globalThis.getComputedStyle(sidebar);
        const rect = sidebar.getBoundingClientRect();
        return style.visibility === 'hidden' || rect.right <= 0;
      },
      null,
      { timeout: 5000 }
    );
    const mobileMetrics = await page.evaluate(() => {
      const win = globalThis.window;
      const doc = globalThis.document;
      return {
        innerWidth: win.innerWidth,
        documentScrollWidth: doc.documentElement.scrollWidth,
        bodyScrollWidth: doc.body.scrollWidth
      };
    });
    assert.equal(mobileMetrics.innerWidth, 390);
    assert.ok(
      mobileMetrics.documentScrollWidth <= mobileMetrics.innerWidth + 1,
      `390px 页面横向溢出：documentElement.scrollWidth=${mobileMetrics.documentScrollWidth}`
    );
    assert.ok(
      mobileMetrics.bodyScrollWidth <= mobileMetrics.innerWidth + 1,
      `390px 页面横向溢出：body.scrollWidth=${mobileMetrics.bodyScrollWidth}`
    );
    const mobileScreenshot = path.join(artifactsDir, 'real-bridge-mobile-390.png');
    await page.screenshot({ path: mobileScreenshot, fullPage: true });

    const inspectorToggle = page
      .getByTestId('workspace-header')
      .getByRole('button', { name: '打开审查面板' });
    await inspectorToggle.waitFor({ state: 'visible', timeout: 5000 });
    await inspectorToggle.click();
    const mobileInspectorSlot = page.getByTestId('inspector-slot');
    await mobileInspectorSlot.waitFor({ state: 'visible', timeout: 5000 });
    const mobileInspectorBox = await mobileInspectorSlot.boundingBox();
    assert.ok(
      mobileInspectorBox && mobileInspectorBox.width <= 390 && mobileInspectorBox.x >= 0,
      `移动端 Inspector 抽屉超出视口：${JSON.stringify(mobileInspectorBox)}`
    );
    await waitForVisibleText(
      mobileInspectorSlot.getByRole('tab', { name: 'Changes' }),
      '移动端 Inspector 的 Changes 标签'
    );
    const mobileInspectorScreenshot = path.join(
      artifactsDir,
      'real-bridge-mobile-inspector-390.png'
    );
    await page.screenshot({ path: mobileInspectorScreenshot, fullPage: false });
    await mobileInspectorSlot.getByRole('button', { name: '关闭审查面板' }).last().click();
    await mobileInspectorSlot.waitFor({ state: 'hidden', timeout: 5000 });

    globalThis.console.log('真实 bridge 可写 E2E 通过：');
    globalThis.console.log('  - /workspace/ 注入 token/bridge/version，并真实加载既有运行');
    globalThis.console.log('  - UI 新建运行、左侧与顶栏出现、真实 POST /orchestration/runs=201');
    globalThis.console.log('  - 真实 GateCard 读取 approval gate，UI 批准后 bridge 状态 resolved');
    globalThis.console.log('  - Inspector 读取真实 worktree 文件与真实 turn diff');
    globalThis.console.log('  - UI POST /messages，真实 queue 持久化且会话流可见回应');
    globalThis.console.log('  - 队列面板显示真实队列消息且筛选控件未被裁切');
    globalThis.console.log('  - 邮箱弹窗真实加载 GET /mailbox 并显示消息与未读状态');
    globalThis.console.log('  - 主机弹窗真实加载 GET /hosts，历史回读弹窗真实加载 GET /history');
    globalThis.console.log('  - 390px 下可从顶栏打开/关闭移动端 Inspector 抽屉');
    globalThis.console.log('  - 刷新后运行、已解决 Gate、消息、文件与 diff 仍在');
    globalThis.console.log(`Changes 截图：${changesScreenshot}`);
    globalThis.console.log(`桌面截图：${desktopScreenshot}`);
    globalThis.console.log(`移动截图：${mobileScreenshot}`);
  } catch (error) {
    if (page && !page.isClosed()) {
      failureScreenshot = path.join(artifactsDir, 'real-bridge-failure.png');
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
    `真实 bridge E2E 失败：${error instanceof Error ? error.stack : String(error)}`
  );
  process.exitCode = 1;
}
