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

const FAKE_CLOUDFLARED = `#!/bin/sh
trap 'if [ -n "\${child:-}" ]; then kill "$child" 2>/dev/null; fi; exit 0' TERM INT
printf '%s\\n' 'INF |  https://fake-tunnel-test.trycloudflare.com  |' >&2
sleep 120 &
child=$!
if [ -n "\${AGENT_OFFICE_E2E_CLOUDFLARED_PID_FILE:-}" ]; then
  printf '%s\\n%s\\n' "$$" "$child" >> "$AGENT_OFFICE_E2E_CLOUDFLARED_PID_FILE"
fi
wait "$child"
`;

const FAKE_TUNNEL_URL = 'https://fake-tunnel-test.trycloudflare.com';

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

async function fetchJson(url, options = {}) {
  const response = await globalThis.fetch(url, {
    method: options.method || 'GET',
    headers: options.headers,
    body: options.body,
    signal: globalThis.AbortSignal.timeout(options.timeoutMs || 10_000)
  });
  const raw = await response.text();
  let payload = {};
  try {
    payload = raw ? JSON.parse(raw) : {};
  } catch {
    payload = { raw: raw.slice(0, 1000) };
  }
  return { status: response.status, payload };
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function stopFakeCloudflared(pidFile) {
  let raw = '';
  try {
    raw = fs.readFileSync(pidFile, 'utf8');
  } catch {
    return;
  }
  const pids = [
    ...new Set(
      raw
        .split(/\s+/)
        .map((value) => Number(value))
        .filter((pid) => Number.isInteger(pid) && pid > 1)
    )
  ];
  if (pids.length === 0) return;
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // 进程已退出。
    }
  }
  const deadline = Date.now() + 1500;
  while (Date.now() < deadline) {
    if (!pids.some(isPidAlive)) return;
    await delay(80);
  }
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // 进程已退出。
    }
  }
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
  const fakeCloudflaredBin = path.join(binDir, 'cloudflared');
  const fakeCloudflaredPidFile = path.join(tempRoot, 'fake-cloudflared.pids');
  writeExecutable(fakeCloudflaredBin, FAKE_CLOUDFLARED);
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
    AO_EXTERNAL_AGENTS_PORT: String(externalPort),
    AGENT_OFFICE_CLOUDFLARED_BIN: fakeCloudflaredBin,
    AGENT_OFFICE_TUNNEL_NO_DOWNLOAD: '1',
    AGENT_OFFICE_TUNNEL_URL_TIMEOUT: '8',
    AGENT_OFFICE_E2E_CLOUDFLARED_PID_FILE: fakeCloudflaredPidFile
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
    assert.equal(statusResult.payload?.tunnel?.running, false, '初始公网入口应处于未开启状态');
    assert.equal(statusResult.payload?.a2a?.enabled, true, 'A2A 兼容端点应默认启用');
    const directBaseUrl = String(statusResult.payload?.server?.directBaseUrl ?? '')
      .trim()
      .replace(/\/+$/, '');
    assert.match(directBaseUrl, /^https?:\/\//, `直连 base 地址无效：${directBaseUrl}`);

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

    globalThis.console.log('校验公网入口启停 UI 与 A2A 信息地址切换');
    const tunnelStatus = page.getByTestId('external-tunnel-status');
    await waitForText(tunnelStatus, '未开启', '初始公网入口状态', 10_000);
    await page.getByTestId('external-tunnel-start').click();
    await waitForText(tunnelStatus, '已开启', '公网入口开启状态', 10_000);
    await waitForText(tunnelStatus, FAKE_TUNNEL_URL, '公网入口地址', 10_000);
    const a2aInfo = page.getByTestId('external-a2a-info');
    await a2aInfo.waitFor({ state: 'visible', timeout: 10_000 });
    await waitForText(
      a2aInfo,
      `${FAKE_TUNNEL_URL}/.well-known/agent-card.json`,
      '隧道 Agent Card 地址',
      10_000
    );
    await waitForText(a2aInfo, `${FAKE_TUNNEL_URL}/a2a?key=`, '隧道 A2A 端点地址', 10_000);
    const tunnelA2ACodes = (await a2aInfo.locator('code').allInnerTexts()).map((text) =>
      text.trim()
    );
    assert.ok(
      tunnelA2ACodes.includes(`${FAKE_TUNNEL_URL}/.well-known/agent-card.json`),
      `A2A Card 地址未以隧道 URL 开头：${JSON.stringify(tunnelA2ACodes)}`
    );
    assert.ok(
      tunnelA2ACodes.some(
        (text) =>
          text.startsWith(`${FAKE_TUNNEL_URL}/a2a?key=`) &&
          text.length > `${FAKE_TUNNEL_URL}/a2a?key=`.length
      ),
      `A2A 端点地址未指向隧道：${JSON.stringify(tunnelA2ACodes)}`
    );
    await page.screenshot({ path: path.join(artifactsDir, 'external-agent-tunnel.png') });

    await page.getByTestId('external-tunnel-stop').click();
    await waitForText(tunnelStatus, '未开启', '关闭公网入口后状态', 10_000);
    await waitForText(
      a2aInfo,
      `${directBaseUrl}/.well-known/agent-card.json`,
      '关闭后 A2A Card 回到直连 base',
      10_000
    );
    await waitForText(a2aInfo, `${directBaseUrl}/a2a?key=`, '关闭后 A2A 端点回到直连 base', 10_000);
    const directA2ACodes = (await a2aInfo.locator('code').allInnerTexts()).map((text) =>
      text.trim()
    );
    assert.ok(
      directA2ACodes.includes(`${directBaseUrl}/.well-known/agent-card.json`),
      `关闭后 A2A Card 未回到直连 base：${JSON.stringify(directA2ACodes)}`
    );
    assert.ok(
      directA2ACodes.every((text) => !text.includes('trycloudflare.com')),
      `关闭后 A2A 信息仍残留隧道地址：${JSON.stringify(directA2ACodes)}`
    );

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

    globalThis.console.log('通过 A2A 兼容端点走通 Agent Card、鉴权与 message/send 全链路');
    const cardResult = await fetchJson(`${externalBaseUrl}/.well-known/agent-card.json`);
    assert.equal(cardResult.status, 200, `获取 A2A Agent Card 失败：HTTP ${cardResult.status}`);
    const card = cardResult.payload;
    assert.equal(card?.name, 'Agent Office External Agent', `Agent Card name 不符：${card?.name}`);
    const cardUrl = String(card?.url ?? '');
    assert.match(cardUrl, /\/a2a\?key=/, `Agent Card url 缺少 /a2a?key=：${cardUrl}`);
    assert.equal(
      card?.skills?.[0]?.id,
      'external-agent-task',
      `Agent Card skills[0].id 不符：${JSON.stringify(card?.skills)}`
    );
    const a2aKey = new URL(cardUrl).searchParams.get('key') || '';
    assert.ok(a2aKey, `Agent Card url 缺少 key：${cardUrl}`);

    const a2aEndpoints = `${externalBaseUrl}/a2a?key=${encodeURIComponent(a2aKey)}`;
    const unauthorizedResult = await fetchJson(`${externalBaseUrl}/a2a`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'a2a-no-key',
        method: 'tasks/get',
        params: { id: 'ext-task-missing' }
      })
    });
    assert.equal(
      unauthorizedResult.status,
      401,
      `无 key 调用 /a2a 应返回 401：HTTP ${unauthorizedResult.status}`
    );
    assert.equal(
      unauthorizedResult.payload?.error?.code,
      -32001,
      `无 key 调用 /a2a 的 JSON-RPC 错误码不符：${JSON.stringify(unauthorizedResult.payload)}`
    );

    const agentRow = page.getByTestId('external-agent-row').first();
    const agentId = String((await agentRow.getAttribute('data-agent-id')) ?? '').trim();
    assert.ok(agentId, '外部 Agent 行缺少 data-agent-id');

    const a2aPrompt = 'A2A 测试：请回复 A2A_OK';
    const sendResult = await fetchJson(a2aEndpoints, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'a2a-send-1',
        method: 'message/send',
        params: {
          message: {
            role: 'user',
            messageId: 'a2a-msg-1',
            parts: [{ kind: 'text', text: a2aPrompt }]
          },
          metadata: { agentId }
        }
      })
    });
    assert.equal(sendResult.status, 200, `A2A message/send 失败：HTTP ${sendResult.status}`);
    assert.ok(
      !sendResult.payload?.error,
      `A2A message/send 返回错误：${JSON.stringify(sendResult.payload?.error)}`
    );
    const sentTask = sendResult.payload?.result;
    assert.equal(sentTask?.kind, 'task', `message/send result.kind 不符：${sentTask?.kind}`);
    assert.equal(
      sentTask?.status?.state,
      'submitted',
      `message/send 初始状态应为 submitted：${JSON.stringify(sentTask?.status)}`
    );
    const a2aTaskId = String(sentTask?.id ?? '').trim();
    assert.ok(a2aTaskId, 'A2A message/send 未返回任务 id');
    const a2aContextId = String(sentTask?.contextId ?? '').trim();
    assert.ok(a2aContextId, 'A2A message/send 未返回 contextId');

    const pollDeadline = Date.now() + 20_000;
    const observedStates = [];
    let pollIndex = 0;
    let completedTask = null;
    let lastPollPayload = null;
    while (Date.now() < pollDeadline) {
      pollIndex += 1;
      const pollResult = await fetchJson(a2aEndpoints, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: `a2a-get-${pollIndex}`,
          method: 'tasks/get',
          params: { id: a2aTaskId }
        })
      });
      assert.equal(pollResult.status, 200, `A2A tasks/get 失败：HTTP ${pollResult.status}`);
      assert.ok(
        !pollResult.payload?.error,
        `A2A tasks/get 返回错误：${JSON.stringify(pollResult.payload?.error)}`
      );
      const polledTask = pollResult.payload?.result;
      assert.equal(polledTask?.id, a2aTaskId, `tasks/get 返回的任务 id 不符：${polledTask?.id}`);
      const state = String(polledTask?.status?.state ?? '');
      if (observedStates[observedStates.length - 1] !== state) observedStates.push(state);
      lastPollPayload = polledTask;
      if (state === 'completed') {
        completedTask = polledTask;
        break;
      }
      assert.ok(
        state === 'submitted' || state === 'working',
        `A2A 任务进入意外状态：${state}；${JSON.stringify(polledTask?.status)}`
      );
      await delay(300);
    }
    assert.ok(
      completedTask,
      `A2A 任务未在 20s 内完成；观察状态：${observedStates.join(' -> ')}；最后响应：${JSON.stringify(
        lastPollPayload?.status
      )}`
    );
    assert.equal(
      completedTask.contextId,
      a2aContextId,
      `tasks/get contextId 与 message/send 不一致：${completedTask.contextId} vs ${a2aContextId}`
    );
    const artifactText = completedTask?.artifacts?.[0]?.parts?.[0]?.text;
    assert.equal(typeof artifactText, 'string', 'A2A 完成结果缺少 artifacts 文本');
    assert.match(
      artifactText,
      /EXTERNAL_AGENT_DONE/,
      `A2A artifacts 缺少 EXTERNAL_AGENT_DONE：${artifactText}`
    );
    assert.match(artifactText, /A2A 测试/, `A2A artifacts 缺少任务说明：${artifactText}`);

    const a2aTaskRow = page.locator(
      `[data-testid="external-task-row"][data-task-id="${a2aTaskId}"]`
    );
    await a2aTaskRow.waitFor({ state: 'visible', timeout: 10_000 });
    await waitForText(
      a2aTaskRow.getByTestId('external-task-status'),
      '已完成',
      'A2A 任务在面板任务列表完成',
      10_000
    );
    const a2aTaskOutput = await a2aTaskRow.getByTestId('external-task-output').innerText();
    assert.match(
      a2aTaskOutput,
      /EXTERNAL_AGENT_DONE/,
      `A2A 任务面板输出缺少 EXTERNAL_AGENT_DONE：${a2aTaskOutput}`
    );

    globalThis.console.log('390px 下面板无横向溢出');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    const narrowLayout = await page.evaluate(() => {
      const doc = globalThis.document;
      const dialog = doc.querySelector('[data-testid="external-agents-modal"]');
      const rect = dialog ? dialog.getBoundingClientRect() : null;
      const body = doc.querySelector('.ao-external-body');
      const tunnel = doc.querySelector('[data-testid="external-tunnel-status"]');
      const a2a = doc.querySelector('[data-testid="external-a2a-info"]');
      return {
        innerWidth: globalThis.window.innerWidth,
        scrollWidth: doc.documentElement.scrollWidth,
        bodyScrollWidth: body ? body.scrollWidth : 0,
        bodyClientWidth: body ? body.clientWidth : 0,
        left: rect ? rect.left : -1,
        right: rect ? rect.right : -1,
        hasTunnel: Boolean(tunnel),
        hasA2A: Boolean(a2a)
      };
    });
    assert.ok(narrowLayout.hasTunnel, `390px 面板缺少公网入口区：${JSON.stringify(narrowLayout)}`);
    assert.ok(narrowLayout.hasA2A, `390px 面板缺少 A2A 信息区：${JSON.stringify(narrowLayout)}`);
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
          item.pathname === '/extensions/external-agents/tunnel/start' &&
          item.status === 200
      ),
      '未通过真实 bridge 开启公网入口'
    );
    assert.ok(
      observed.some(
        (item) =>
          item.method === 'POST' &&
          item.pathname === '/extensions/external-agents/tunnel/stop' &&
          item.status === 200
      ),
      '未通过真实 bridge 关闭公网入口'
    );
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
      '  - 公网入口经假 cloudflared 开启后显示隧道地址与 A2A Card/端点，关闭后回到直连 base'
    );
    globalThis.console.log(
      '  - A2A Agent Card 200、无 key 401(-32001)、message/send → 连接器执行 → tasks/get completed 且 artifacts 含 EXTERNAL_AGENT_DONE'
    );
    globalThis.console.log(
      '  - 撤销邀请与移除 Agent 生效；390px 面板（含公网入口与 A2A 区）无横向溢出；零 console/page error'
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
    await stopFakeCloudflared(fakeCloudflaredPidFile);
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
