import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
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
  runBuild,
  startBridge,
  startServe,
  stopProcess,
  stopTrackedRunners,
  waitForBridgeJson,
  waitForVisibleText,
  writeExecutable
} from './real-bridge-harness.mjs';

const FAKE_CLAUDE = `#!/usr/bin/env python3
import os
import sys

prompt = os.environ.get("AGENT_OFFICE_PROMPT", "")
print("EXTERNAL_AGENT_DONE", flush=True)
print("收到任务说明：" + prompt, flush=True)
print("秋风起处叶初黄", flush=True)
print("一雁南飞过短墙", flush=True)
print("莫道秋深无好景", flush=True)
print("霜林染尽胜春光", flush=True)
sys.exit(0)
`;

async function waitForText(locator, text, label, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  let last = '';
  while (Date.now() < deadline) {
    last = await locator
      .first()
      .innerText()
      .catch(() => '');
    if (last.includes(text)) return;
    await delay(120);
  }
  throw new Error(`等待文本「${text}」超时（${label}）；当前内容：${last.slice(0, 400)}`);
}

async function waitForCount(locator, expected, label, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  let last = -1;
  while (Date.now() < deadline) {
    last = await locator.count().catch(() => -1);
    if (last === expected) return;
    await delay(120);
  }
  throw new Error(`等待元素数量 ${expected} 超时（${label}）；当前数量：${last}`);
}

function stopConnectorProcess(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  const pid = child.pid;
  const sendSignal = (signal) => {
    try {
      if (process.platform !== 'win32' && pid) process.kill(-pid, signal);
      else child.kill(signal);
    } catch {
      try {
        child.kill(signal);
      } catch {
        // 进程已退出。
      }
    }
  };
  sendSignal('SIGTERM');
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timer);
      resolve();
    };
    const timer = globalThis.setTimeout(() => {
      sendSignal('SIGKILL');
      finish();
    }, 3000);
    child.once('exit', finish);
  });
}

async function main() {
  const chrome = findChromium();
  if (!chrome) {
    globalThis.console.log(
      'SKIP 真实 bridge 外部 Agent E2E：未找到可执行的 Chromium/chrome-headless-shell。'
    );
    return;
  }
  runBuild();

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-external-agent-e2e-'));
  const stateDir = path.join(tempRoot, 'state');
  const binDir = path.join(tempRoot, 'bin');
  const repoDir = path.join(tempRoot, 'repo');
  const connectorDir = path.join(tempRoot, 'connector');
  const providersFile = path.join(tempRoot, 'providers.empty.json');
  const artifactsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-external-agent-e2e-shots-'));
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(stateDir, 0o700);
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(connectorDir, { recursive: true });
  writeExecutable(path.join(binDir, 'claude'), FAKE_CLAUDE);
  fs.writeFileSync(providersFile, '{}\n', { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(providersFile, 0o600);
  makeGitRepo(repoDir);
  const sessionToken = randomBytes(32).toString('hex');
  const tokenFile = path.join(stateDir, 'browser-session.token');
  fs.writeFileSync(tokenFile, `${sessionToken}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(tokenFile, 0o600);

  const baseEnv = isolatedEnv(tempRoot, binDir);
  const servePort = await findServeOriginPort();
  const usedPorts = new Set([servePort]);
  async function pickPort() {
    for (;;) {
      const port = await findFreePort();
      if (!usedPorts.has(port)) {
        usedPorts.add(port);
        return port;
      }
    }
  }
  const bridgePort = await pickPort();
  const externalPort = await pickPort();
  const bridgeUrl = `http://127.0.0.1:${bridgePort}`;
  const serverUrl = `http://127.0.0.1:${servePort}/workspace/`;
  const externalBaseUrl = `http://127.0.0.1:${externalPort}`;
  const bridgeEnv = {
    ...baseEnv,
    BRIDGE_STATE_DIR: stateDir,
    BRIDGE_STATE: path.join(stateDir, 'bridge-state.json'),
    BRIDGE_PROVIDERS: providersFile,
    AGENT_OFFICE_UPDATE_API: 'http://127.0.0.1:1/disabled',
    AO_EXTERNAL_AGENTS_HOST: '127.0.0.1',
    AO_EXTERNAL_AGENTS_PORT: String(externalPort)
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
  let connector = null;
  let connectorLogs = '';
  let failureScreenshot = '';

  try {
    bridge = await startBridge({ port: bridgePort, env: bridgeEnv });
    server = await startServe({ port: servePort, env: serveEnv });

    const statusResult = await bridgeRequest(
      bridge.baseUrl,
      sessionToken,
      '/extensions/external-agents'
    );
    assert.equal(statusResult.status, 200, bridgeFailure('查询外部 Agent 状态', statusResult));
    assert.equal(statusResult.payload?.server?.running, true, '外部 Agent 服务未运行');
    assert.equal(statusResult.payload?.server?.port, externalPort, '外部 Agent 服务端口不匹配');

    const workspaceResult = await bridgeRequest(bridge.baseUrl, sessionToken, '/code/workspaces', {
      method: 'POST',
      body: { path: repoDir, name: '外部 Agent E2E 仓库' }
    });
    assert.equal(workspaceResult.status, 201, bridgeFailure('创建临时工作区', workspaceResult));

    browser = await launchBrowser(chrome);
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      locale: 'zh-CN'
    });
    page = await context.newPage();
    const pageErrors = [];
    const consoleErrors = [];
    const observed = [];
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
        observed.push({
          method: response.request().method(),
          pathname: parsed.pathname,
          status: response.status()
        });
      }
    });

    globalThis.console.log('打开工作台并进入「添加外部 Agent」面板');
    await page.goto(serverUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await waitForVisibleText(page.getByTestId('workspace-shell'), '工作区壳层');
    const openEntry = page.getByTestId('open-external-agents').first();
    await openEntry.waitFor({ state: 'visible', timeout: 20_000 });
    await openEntry.click();
    const modal = page.getByTestId('external-agents-modal');
    await modal.waitFor({ state: 'visible', timeout: 15_000 });
    await waitForVisibleText(page.getByTestId('external-base-url'), '接入地址输入框');
    await waitForCount(page.getByTestId('external-agents-stopped'), 0, '外部接入服务运行中');

    globalThis.console.log('生成接入码并校验接入指令');
    await page.getByTestId('external-base-url').fill(externalBaseUrl);
    await page.getByTestId('external-generate-invite').click();
    const instructionBox = page.getByTestId('external-agents-instruction');
    await instructionBox.waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForFunction(
      (testId) => {
        const node = globalThis.document.querySelector(`[data-testid="${testId}"]`);
        return Boolean(node && String(node.textContent || '').includes('curl -fsSL'));
      },
      'external-agents-instruction',
      { timeout: 10_000 }
    );
    const instruction = await instructionBox.innerText();
    const expectedPattern = new RegExp(
      `curl -fsSL "${externalBaseUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/join/[A-Z0-9]{8}" \\| python3 - --name`
    );
    assert.match(instruction, expectedPattern, `接入指令不符合契约：${instruction}`);
    const inviteStatus = page.getByTestId('external-invite-status-badge');
    await waitForText(inviteStatus, '等待接入', '新邀请等待接入');

    const curlLine = instruction
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.startsWith('curl -fsSL'));
    assert.ok(curlLine, `接入指令缺少 curl 行：${instruction}`);
    const joinCommand = curlLine.replace('<朋友Agent>', 'E2E 外部 Agent');

    globalThis.console.log('在临时目录后台运行连接器指令（fake claude）');
    connector = spawn('bash', ['-c', joinCommand], {
      cwd: connectorDir,
      env: baseEnv,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const appendConnectorLogs = (chunk) => {
      connectorLogs = (connectorLogs + String(chunk)).slice(-20_000);
    };
    connector.stdout?.on('data', appendConnectorLogs);
    connector.stderr?.on('data', appendConnectorLogs);

    await waitForText(inviteStatus, '已接入', '邀请状态变为已接入', 25_000);
    await waitForCount(
      page.getByTestId('external-agent-row'),
      1,
      '外部 Agent 列表出现 1 个',
      20_000
    );
    await waitForText(
      page.getByTestId('external-agent-status'),
      '在线',
      '外部 Agent 在线状态',
      20_000
    );

    globalThis.console.log('派发任务并等待外部 Agent 完成');
    await waitForVisibleText(page.getByTestId('external-agent-select'), '外部 Agent 选择框');
    await page.getByTestId('external-task-title').fill('写一首秋天的诗');
    await page.getByTestId('external-task-prompt').fill('请回复一首关于秋天的四行短诗');
    await page.getByTestId('external-dispatch-task').click();
    const taskRow = page.getByTestId('external-task-row').first();
    await taskRow.waitFor({ state: 'visible', timeout: 15_000 });
    const taskId = await taskRow.getAttribute('data-task-id');
    assert.ok(taskId, '任务行缺少 data-task-id');
    await waitForText(taskRow, '写一首秋天的诗', '任务标题');
    await waitForText(
      taskRow.getByTestId('external-task-status'),
      '已完成',
      '任务收敛为已完成',
      25_000
    );
    const taskOutput = await taskRow.getByTestId('external-task-output').innerText();
    assert.match(
      taskOutput,
      /EXTERNAL_AGENT_DONE/,
      `任务输出缺少 EXTERNAL_AGENT_DONE：${taskOutput}`
    );
    assert.match(taskOutput, /请回复一首关于秋天的四行短诗/, `任务输出缺少任务说明：${taskOutput}`);
    const unackedBadge = taskRow.getByTestId('external-task-unacked');
    await waitForText(unackedBadge, '未确认', '任务未确认徽标', 10_000);
    const ackButton = taskRow.getByTestId('external-ack-task');
    await waitForText(ackButton, '知道了', '任务确认按钮', 10_000);

    globalThis.console.log('等待顶栏 Needs You 计数增加并校验收件箱分组与跳转');
    await page.getByTestId('external-agents-close').click();
    await modal.waitFor({ state: 'hidden', timeout: 10_000 });
    const headerNeedsYou1 = page
      .locator('[data-testid="open-needsyou"][aria-label="需要你处理（1 项）"]')
      .first();
    await headerNeedsYou1.waitFor({ state: 'visible', timeout: 15_000 });
    await waitForVisibleText(page.getByTestId('needsyou-badge'), '顶栏 Needs You 徽标');
    assert.equal((await page.getByTestId('needsyou-badge').first().innerText()).trim(), '1');

    await page.getByTestId('open-needsyou').first().click();
    const inbox = page.getByTestId('needsyou-modal');
    await inbox.waitFor({ state: 'visible', timeout: 10_000 });
    const externalGroup = page.getByTestId('needs-you-group-external_result');
    await externalGroup.waitFor({ state: 'visible', timeout: 10_000 });
    await waitForText(externalGroup, '外部 Agent 结果', '外部结果分组');
    const itemId = `external_result:${taskId}`;
    const itemRow = page.getByTestId(`needs-you-item-${itemId}`);
    await itemRow.waitFor({ state: 'visible', timeout: 10_000 });
    await waitForText(itemRow, '外部 Agent 完成：写一首秋天的诗', '外部结果条目');
    assert.match(await itemRow.getByTestId('needs-you-item-badge').innerText(), /外部/);
    const itemAction = page.getByTestId(`needs-you-item-action-${itemId}`);
    await waitForText(itemAction, '查看结果', '查看结果动作');

    await itemAction.click();
    await inbox.waitFor({ state: 'hidden', timeout: 8_000 });
    await modal.waitFor({ state: 'visible', timeout: 15_000 });
    const jumpedTaskRow = page.locator(
      `[data-testid="external-task-row"][data-task-id="${taskId}"]`
    );
    await jumpedTaskRow.waitFor({ state: 'visible', timeout: 15_000 });
    const jumpedAckButton = jumpedTaskRow.getByTestId('external-ack-task');
    await jumpedAckButton.waitFor({ state: 'visible', timeout: 15_000 });
    await jumpedAckButton.click();
    await jumpedTaskRow
      .getByTestId('external-task-unacked')
      .waitFor({ state: 'hidden', timeout: 15_000 });
    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      '/extensions/needs-you',
      (payload) => ((payload.counts?.total ?? -1) === 0 ? payload : null),
      '确认结果后 Needs You 归零',
      15_000
    );
    const headerNeedsYou0 = page
      .locator('[data-testid="open-needsyou"][aria-label="需要你处理"]')
      .first();
    await headerNeedsYou0.waitFor({ state: 'visible', timeout: 15_000 });
    assert.equal(await page.getByTestId('needsyou-badge').count(), 0);

    globalThis.console.log('390px 下面板无横向溢出');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    const narrowLayout = await page.evaluate(() => {
      const doc = globalThis.document;
      const dialog = doc.querySelector('[data-testid="external-agents-modal"]');
      const rect = dialog ? dialog.getBoundingClientRect() : null;
      const body = doc.querySelector('.ao-external-body');
      return {
        innerWidth: globalThis.window.innerWidth,
        scrollWidth: doc.documentElement.scrollWidth,
        bodyScrollWidth: body ? body.scrollWidth : 0,
        bodyClientWidth: body ? body.clientWidth : 0,
        left: rect ? rect.left : -1,
        right: rect ? rect.right : -1
      };
    });
    assert.ok(
      narrowLayout.scrollWidth <= narrowLayout.innerWidth + 1,
      `390px 面板横向溢出：${JSON.stringify(narrowLayout)}`
    );
    assert.ok(
      narrowLayout.bodyScrollWidth <= narrowLayout.bodyClientWidth + 1,
      `390px 面板内容横向溢出：${JSON.stringify(narrowLayout)}`
    );
    assert.ok(
      narrowLayout.left >= -1 && narrowLayout.right <= narrowLayout.innerWidth + 1,
      `390px 面板超出视口：${JSON.stringify(narrowLayout)}`
    );
    await page.screenshot({ path: path.join(artifactsDir, 'external-agent-panel-390.png') });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.waitForTimeout(300);

    globalThis.console.log('撤销新邀请并移除外部 Agent');
    await page.getByTestId('external-base-url').fill(externalBaseUrl);
    await page.getByTestId('external-generate-invite').click();
    await waitForText(inviteStatus, '等待接入', '第二次邀请等待接入', 15_000);
    const revokeButton = page.getByTestId('external-revoke-invite');
    await revokeButton.waitFor({ state: 'visible', timeout: 10_000 });
    await revokeButton.click();
    await waitForText(inviteStatus, '已撤销', '邀请已撤销', 15_000);
    await waitForCount(page.getByTestId('external-revoke-invite'), 0, '撤销后隐藏撤销按钮', 10_000);

    const removeButton = page.getByTestId('external-remove-agent').first();
    await removeButton.waitFor({ state: 'visible', timeout: 10_000 });
    await removeButton.click();
    await waitForCount(
      page.getByTestId('external-agent-row'),
      0,
      '移除后外部 Agent 列表为空',
      15_000
    );
    await waitForText(
      page.getByTestId('external-agents-empty'),
      '还没有外部 Agent 接入',
      '空列表文案'
    );

    const statusPolls = observed.filter(
      (item) =>
        item.method === 'GET' &&
        item.pathname === '/extensions/external-agents' &&
        item.status === 200
    );
    assert.ok(statusPolls.length >= 3, `面板未按 2s 轮询状态：${statusPolls.length}`);
    assert.ok(
      observed.some(
        (item) =>
          item.method === 'POST' &&
          item.pathname === '/extensions/external-agents/invites' &&
          item.status === 201
      ),
      '未通过真实 bridge 生成接入码'
    );
    assert.ok(
      observed.some(
        (item) =>
          item.method === 'POST' &&
          item.pathname === '/extensions/external-agents/tasks' &&
          item.status === 201
      ),
      '未通过真实 bridge 派发任务'
    );
    assert.ok(
      observed.some(
        (item) =>
          item.method === 'POST' &&
          item.pathname === `/extensions/external-agents/tasks/${encodeURIComponent(taskId)}/ack` &&
          item.status === 200
      ),
      '未通过真实 bridge 确认任务结果'
    );
    assert.ok(
      observed.some(
        (item) =>
          item.method === 'POST' &&
          /^\/extensions\/external-agents\/invites\/[^/]+\/revoke$/.test(item.pathname) &&
          item.status === 200
      ),
      '未通过真实 bridge 撤销邀请'
    );
    assert.ok(
      observed.some(
        (item) =>
          item.method === 'POST' &&
          /^\/extensions\/external-agents\/agents\/[^/]+\/remove$/.test(item.pathname) &&
          item.status === 200
      ),
      '未通过真实 bridge 移除外部 Agent'
    );

    assert.deepEqual(pageErrors, [], `页面未捕获错误：${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `控制台错误：${consoleErrors.join(' | ')}`);

    globalThis.console.log('真实 bridge 外部 Agent E2E 通过：');
    globalThis.console.log(
      '  - 顶栏「添加外部 Agent」入口 → 生成接入码 → 指令含 curl -fsSL /join/<code> | python3 - --name'
    );
    globalThis.console.log(
      '  - 连接器真实接入后邀请变「已接入」、列表出现在线 Agent；派发任务收敛为「已完成」并含 EXTERNAL_AGENT_DONE'
    );
    globalThis.console.log(
      '  - 顶栏 Needs You 计数增加、收件箱显示「外部 Agent 结果」分组、跳转面板「知道了」后未确认消失且计数归零'
    );
    globalThis.console.log(
      '  - 撤销邀请与移除 Agent 生效；390px 面板无横向溢出；零 console/page error'
    );
    globalThis.console.log(`截图目录：${artifactsDir}`);
  } catch (error) {
    if (page && !page.isClosed()) {
      failureScreenshot = path.join(artifactsDir, 'external-agent-failure.png');
      await page.screenshot({ path: failureScreenshot, fullPage: true }).catch(() => undefined);
    }
    if (connectorLogs.trim()) {
      globalThis.console.error(`连接器日志：\n${connectorLogs.trim()}`);
    }
    if (bridge?.capture) {
      const logs = bridge.capture.read().trim();
      if (logs) globalThis.console.error(`bridge.py 日志：\n${logs}`);
    }
    if (server?.capture) {
      const logs = server.capture.read().trim();
      if (logs) globalThis.console.error(`serve.py 日志：\n${logs}`);
    }
    if (failureScreenshot) globalThis.console.error(`失败截图：${failureScreenshot}`);
    throw error;
  } finally {
    await stopConnectorProcess(connector);
    if (browser) await browser.close().catch(() => undefined);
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
    `真实 bridge 外部 Agent E2E 失败：${error instanceof Error ? error.stack : String(error)}`
  );
  process.exitCode = 1;
}
