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

ORCHCTL = ${orchctlLiteral}

if "--version" in sys.argv[1:]:
    print("claude-w11-e2e 1.0.0")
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
try:
    names = sorted(
        set(re.findall(r"W11_QUEUE_[A-Za-z0-9_-]+", prompt)),
        key=len,
        reverse=True,
    )
    if names:
        orch("say", "--text", "协调者已读取：" + names[0])
except Exception as exc:
    sys.stderr.write("fake coordinator error: " + str(exc) + "\\n")
    raise SystemExit(1)
print("fake coordinator turn complete")
`;

  const codexScript = `#!/usr/bin/env python3
import os
import sys
from pathlib import Path

if "--version" in sys.argv[1:]:
    print("codex-w11-e2e 1.0.0")
    raise SystemExit(0)

prompt = os.environ.get("AGENT_OFFICE_PROMPT", "")
state_dir = Path(os.environ.get("BRIDGE_STATE_DIR", os.getcwd()))
marker = state_dir / "w11-retry-failed-once"

if "FAIL_ONCE_E2E" in prompt and not marker.exists():
    marker.write_text(
        os.environ.get("AGENT_OFFICE_ORCH_DISPATCH", "unknown") + "\\n",
        encoding="utf-8",
    )
    print("W11 首次 Worker 预期失败：用于验证真实 Retry", file=sys.stderr)
    raise SystemExit(9)

print("W11 Worker 正常完成")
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

function countObserved(observedResponses, method, pathname) {
  return observedResponses.filter(
    (entry) =>
      entry.method === method &&
      (typeof pathname === 'string'
        ? entry.pathname === pathname
        : pathMatches(entry.pathname, pathname)) &&
      entry.status >= 200 &&
      entry.status < 300
  ).length;
}

function queueRow(page, messageId) {
  return page
    .getByTestId('queue-panel')
    .locator(`[data-testid="queue-item"][data-queue-id="${messageId}"]`);
}

async function waitForQueueStatus(page, messageId, status, timeout = 20_000) {
  await page.waitForFunction(
    ({ id, wanted }) => {
      const row = Array.from(
        globalThis.document.querySelectorAll('[data-testid="queue-item"]')
      ).find((node) => node.getAttribute('data-queue-id') === id);
      return row?.getAttribute('data-queue-status') === wanted;
    },
    { id: messageId, wanted: status },
    { timeout }
  );
}

async function waitForDeviceStatus(page, deviceId, expectedLabel, label, timeout = 15_000) {
  try {
    await page.waitForFunction(
      ({ id, text }) => {
        const rows = Array.from(
          globalThis.document.querySelectorAll(
            '[data-testid="remote-panel-pairing"] [data-device-id]'
          )
        );
        const row = rows.find((node) => node.getAttribute('data-device-id') === id);
        if (!row || row.getAttribute('aria-busy') === 'true') return false;
        const chip = row.querySelector('.ao-remote-row-head .ao-remote-chip');
        if (!chip || chip.textContent?.trim() !== text) return false;
        return chip.getClientRects().length > 0;
      },
      { id: deviceId, text: expectedLabel },
      { timeout }
    );
  } catch (error) {
    throw new Error(
      `${label} 未进入“${expectedLabel}”终态：${error instanceof Error ? error.message : String(error)}`
    );
  }
}

async function sendQueuedComposerMessage(page, bridgeBase, runId, text) {
  const composer = page.getByTestId('composer');
  await composer.getByTestId('composer-mode-queue').click();
  assert.equal(
    await composer.getByTestId('composer-mode-queue').getAttribute('aria-pressed'),
    'true',
    'Composer 未切换到排队投递'
  );
  await composer.getByTestId('composer-input').fill(text);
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
    'Composer 排队发送',
    async () => {
      await composer.getByTestId('composer-send').click();
      return responsePromise;
    },
    async () => {
      await waitForVisibleText(composer.getByText('发送中…', { exact: true }), 'Composer 处理中态');
      const sendButton = composer.getByTestId('composer-send');
      assert.equal(await sendButton.isDisabled(), true, 'Composer 发送中按钮未禁用');
      assert.equal(await sendButton.getAttribute('aria-busy'), 'true');
    }
  );
  assertResponseStatus(response, 'UI 排队发送消息', 202);
  const payload = await response.json();
  const message = payload.message || payload.queueMessage || {};
  assert.ok(message.id, 'UI 排队发送响应缺少 message.id');
  assert.equal(message.status, 'queued', '暂停状态下排队消息未保持 queued');
  await waitForVisibleText(composer.getByTestId('composer-notice'), 'Composer 排队提示');
  assert.match(
    (await composer.getByTestId('composer-notice').textContent()) || '',
    /已加入队列|已提交/
  );
  return message.id;
}

async function openRun(page, serverUrl, runId) {
  await page.goto(`${serverUrl}?run=${encodeURIComponent(runId)}&legacy=1`, {
    waitUntil: 'domcontentloaded',
    timeout: 30_000
  });
  await waitForVisibleText(page.getByTestId('workspace-shell'), '工作区壳层');
  await waitForSelectedRun(page, runId);
}

async function main() {
  const chrome = findChromium();
  if (!chrome) {
    globalThis.console.log(
      'SKIP 真实 bridge 写操作 E2E：未找到可执行的 Chromium/chrome-headless-shell。请设置 CHROME_BIN 或安装浏览器。'
    );
    return;
  }

  runBuild();

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-real-bridge-writes-'));
  const stateDir = path.join(tempRoot, 'state');
  const binDir = path.join(tempRoot, 'bin');
  const repoDir = path.join(tempRoot, 'repo');
  const providersFile = path.join(tempRoot, 'providers.empty.json');
  const artifactsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-real-bridge-writes-shots-'));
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
    AGENT_OFFICE_UPDATE_API: 'http://127.0.0.1:1/disabled',
    AGENT_OFFICE_REMOTE_HOST_NAME: 'W11 Local Host',
    AGENT_OFFICE_REMOTE_HOST_ID: 'w11-local-host'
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

    const workspacePayload = await assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, '/code/workspaces', {
        method: 'POST',
        body: { path: repoDir, name: 'W11 真实 Bridge 仓库' }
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

    const queueRunPayload = await assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, '/orchestration/runs', {
        method: 'POST',
        body: {
          objective: `W11 队列与邮箱运行 ${runTag}`,
          workspaceId,
          coordinatorCmd,
          coordinatorAgent: 'w11-coordinator',
          agentCmd: workerCmd,
          agentName: 'w11-worker',
          permissionMode: 'auto-edits',
          concurrency: 2
        }
      }),
      '创建队列协调者运行',
      201
    );
    const queueRunId = queueRunPayload.run?.id;
    assert.ok(queueRunId, '创建队列运行未返回 run.id');
    await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/runs/${encodeURIComponent(queueRunId)}/pause`,
        { method: 'POST', body: {} }
      ),
      '暂停队列协调者运行',
      200
    );

    const retryObjective = `W11 失败重试运行 ${runTag}`;
    const retryRunPayload = await assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, '/orchestration/runs', {
        method: 'POST',
        body: {
          objective: retryObjective,
          workspaceId,
          agentCmd: workerCmd,
          agentName: 'w11-retry-worker',
          permissionMode: 'auto-edits',
          concurrency: 2
        }
      }),
      '创建 Retry 运行',
      201
    );
    const retryRunId = retryRunPayload.run?.id;
    assert.ok(retryRunId, '创建 Retry 运行未返回 run.id');

    const retryTaskPayload = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/runs/${encodeURIComponent(retryRunId)}/tasks`,
        {
          method: 'POST',
          body: {
            title: 'W11 可重试 Worker 任务 FAIL_ONCE_E2E',
            spec: '首次运行故意失败，通过真实 Retry 切换模型后继续。FAIL_ONCE_E2E'
          }
        }
      ),
      '创建 Retry 任务',
      201
    );
    const retryTaskId = retryTaskPayload.task?.id;
    assert.ok(retryTaskId, '创建 Retry 任务未返回 task.id');

    const firstDispatchPayload = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/tasks/${encodeURIComponent(retryTaskId)}/dispatch`,
        { method: 'POST', body: {} }
      ),
      '派发首次失败 Worker',
      201
    );
    const firstDispatchId = firstDispatchPayload.dispatch?.id;
    assert.ok(firstDispatchId, '首次派发未返回 dispatch.id');

    const failedDispatch = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(retryRunId)}/transcript`,
      (payload) => {
        const dispatch = (payload.dispatches || []).find(
          (row) => row.id === firstDispatchId && row.status === 'failed'
        );
        const task = (payload.tasks || []).find(
          (row) => row.id === retryTaskId && row.status === 'failed'
        );
        return dispatch && task ? dispatch : null;
      },
      '首次 Worker 真实失败',
      40_000
    );
    assert.ok(failedDispatch.error, '失败 Worker 缺少 error 信息');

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

    await openRun(page, serverUrl, queueRunId);
    await waitForVisibleText(
      page
        .getByTestId('workspace-header')
        .getByRole('heading', { name: `W11 队列与邮箱运行 ${runTag}` }),
      '队列运行标题'
    );

    globalThis.console.log('1/4 队列编辑、立即发送与取消');
    const originalQueueText = `W11_QUEUE_ORIGINAL_${runTag}`;
    const editedQueueText = `W11_QUEUE_EDITED_WITH_DETAILS_${runTag}`;
    const editedMessageId = await sendQueuedComposerMessage(
      page,
      bridge.baseUrl,
      queueRunId,
      originalQueueText
    );
    await waitForQueueStatus(page, editedMessageId, 'queued');
    const editedRow = queueRow(page, editedMessageId);
    await waitForVisibleText(
      editedRow.getByText(originalQueueText, { exact: false }),
      '队列中的首条 queued 消息'
    );
    assert.ok(
      (await editedRow.getByRole('button', { name: /^编辑第 / }).count()) >= 1,
      'queued 消息缺少编辑操作'
    );
    assert.ok(
      (await editedRow.getByRole('button', { name: /^取消第 / }).count()) >= 1,
      'queued 消息缺少取消操作'
    );
    assert.ok(
      (await editedRow.getByRole('button', { name: /^立即发送第 / }).count()) >= 1,
      'queued 消息缺少立即发送操作'
    );

    await editedRow.getByRole('button', { name: /^编辑第 / }).click();
    const editBox = editedRow.getByRole('textbox', { name: /^编辑第 / });
    await editBox.waitFor({ state: 'visible', timeout: 5000 });
    await editedRow.getByRole('button', { name: /^保存第 / }).click();
    await waitForVisibleText(
      editedRow.getByRole('alert').filter({ hasText: '消息内容未变化' }),
      '队列编辑空变更校验'
    );
    await editBox.fill(editedQueueText);

    const editResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'PATCH',
      `/orchestration/runs/${queueRunId}/queue/${editedMessageId}`,
      15_000
    );
    const editResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'PATCH',
      `/orchestration/runs/${queueRunId}/queue/${editedMessageId}`,
      '队列编辑保存',
      async () => {
        await editedRow.getByRole('button', { name: /^保存第 / }).click();
        return editResponsePromise;
      },
      async () => {
        await waitForVisibleText(editedRow.getByText('保存中…', { exact: true }), '队列保存中态');
        assert.equal(await editedRow.getAttribute('aria-busy'), 'true');
        assert.equal(await editedRow.getByRole('button', { name: /^保存第 / }).isDisabled(), true);
      }
    );
    assertResponseStatus(editResponse, 'UI 保存队列编辑', 200);
    await waitForVisibleText(
      editedRow.getByText(editedQueueText, { exact: false }),
      '编辑后的队列文本'
    );
    await waitForVisibleText(
      editedRow.getByRole('status').filter({ hasText: '已保存修改' }),
      '队列编辑成功提示'
    );
    assert.equal(await editedRow.getByRole('alert').count(), 0, '队列编辑后出现错误提示');
    const editedBridgeRow = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(queueRunId)}/queue`,
      (payload) =>
        (payload.queue || []).find(
          (row) =>
            row.id === editedMessageId && row.status === 'queued' && row.text === editedQueueText
        ),
      '队列编辑在 bridge 持久化',
      15_000
    );
    assert.equal(editedBridgeRow.text, editedQueueText);

    await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/runs/${encodeURIComponent(queueRunId)}/start`,
        { method: 'POST', body: {} }
      ),
      '恢复队列协调者运行',
      200
    );
    const sendNowResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      `/orchestration/runs/${queueRunId}/queue/${editedMessageId}/send-now`,
      15_000
    );
    const sendNowResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      `/orchestration/runs/${queueRunId}/queue/${editedMessageId}/send-now`,
      '队列立即发送',
      async () => {
        await editedRow.getByRole('button', { name: /^立即发送第 / }).click();
        return sendNowResponsePromise;
      },
      async () => {
        await waitForVisibleText(editedRow.getByText('发送中…', { exact: true }), '队列发送中态');
        assert.equal(await editedRow.getAttribute('aria-busy'), 'true');
        assert.equal(
          await editedRow.getByRole('button', { name: /^立即发送第 / }).isDisabled(),
          true
        );
      }
    );
    assertResponseStatus(sendNowResponse, 'UI 队列立即发送', 202);
    await waitForVisibleText(
      editedRow.getByRole('status').filter({ hasText: /已请求立即发送|已投递/ }),
      '队列立即发送回执'
    );
    const deliveredBridgeRow = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(queueRunId)}/queue`,
      (payload) =>
        (payload.queue || []).find(
          (row) => row.id === editedMessageId && row.status === 'delivered'
        ),
      '立即发送后消息 delivered',
      30_000
    );
    assert.ok(deliveredBridgeRow.deliveredAt, 'delivered 消息缺少 deliveredAt');
    await waitForQueueStatus(page, editedMessageId, 'delivered');
    assert.equal(
      await editedRow.getByRole('button', { name: /^编辑第 |^立即发送第 |^取消第 / }).count(),
      0,
      '已投递消息仍提供编辑/立即发送/取消操作'
    );
    await waitForVisibleText(
      page
        .getByTestId('session-stream')
        .getByText(`协调者已读取：${editedQueueText}`, { exact: false }),
      '协调者读取立即发送的消息'
    );

    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(queueRunId)}/transcript`,
      (payload) => (payload.run?.coordinatorStatus === 'idle' ? payload.run : null),
      '协调者首轮结束',
      20_000
    );
    await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/runs/${encodeURIComponent(queueRunId)}/pause`,
        { method: 'POST', body: {} }
      ),
      '再次暂停队列协调者运行',
      200
    );
    const cancelledText = `W11_QUEUE_CANCEL_${runTag}`;
    const cancelledMessageId = await sendQueuedComposerMessage(
      page,
      bridge.baseUrl,
      queueRunId,
      cancelledText
    );
    await waitForQueueStatus(page, cancelledMessageId, 'queued');
    const cancelledRow = queueRow(page, cancelledMessageId);
    await cancelledRow.getByRole('button', { name: /^取消第 / }).click();
    await waitForVisibleText(
      cancelledRow.getByRole('button', { name: /^确认取消第 / }),
      '取消二次确认'
    );
    await cancelledRow.getByRole('button', { name: /^暂不取消第 / }).click();
    await waitForVisibleText(
      cancelledRow.getByRole('button', { name: /^编辑第 / }),
      '返回后恢复 queued 操作'
    );
    await cancelledRow.getByRole('button', { name: /^取消第 / }).click();

    const cancelResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'DELETE',
      `/orchestration/runs/${queueRunId}/queue/${cancelledMessageId}`,
      15_000
    );
    const cancelResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'DELETE',
      `/orchestration/runs/${queueRunId}/queue/${cancelledMessageId}`,
      '队列取消',
      async () => {
        await cancelledRow.getByRole('button', { name: /^确认取消第 / }).click();
        return cancelResponsePromise;
      },
      async () => {
        await waitForVisibleText(
          cancelledRow.getByText('取消中…', { exact: true }),
          '队列取消中态'
        );
        assert.equal(await cancelledRow.getAttribute('aria-busy'), 'true');
        assert.equal(
          await cancelledRow.getByRole('button', { name: /^确认取消第 / }).isDisabled(),
          true
        );
      }
    );
    assertResponseStatus(cancelResponse, 'UI 取消队列消息', 200);
    await waitForQueueStatus(page, cancelledMessageId, 'cancelled');
    await waitForVisibleText(
      cancelledRow.getByRole('status').filter({ hasText: '已取消消息' }),
      '队列取消成功提示'
    );
    assert.equal(
      await cancelledRow.getByRole('button', { name: /^编辑第 |^立即发送第 |^取消第 / }).count(),
      0,
      '已取消消息仍提供编辑/立即发送/取消操作'
    );
    const cancelledBridgeRow = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(queueRunId)}/queue`,
      (payload) =>
        (payload.queue || []).find(
          (row) => row.id === cancelledMessageId && row.status === 'cancelled'
        ),
      '取消消息在 bridge 持久化',
      15_000
    );
    assert.ok(cancelledBridgeRow.cancelledAt, 'cancelled 消息缺少 cancelledAt');
    const queueScreenshot = path.join(artifactsDir, 'w11-queue-writes-1440.png');
    await page.screenshot({ path: queueScreenshot, fullPage: true });

    globalThis.console.log('2/4 RetryDialog 真实重试与模型切换');
    await openRun(page, serverUrl, retryRunId);
    await waitForVisibleText(
      page.getByTestId('workspace-header').getByRole('heading', { name: retryObjective }),
      'Retry 运行标题'
    );
    const failedWorkerCard = page.locator(
      `[data-testid="worker-card"][data-worker-id="${firstDispatchId}"]`
    );
    await waitForVisibleText(failedWorkerCard, '失败 Worker 卡片', 30_000);
    const retryButton = failedWorkerCard.getByTestId('retry-dispatch-button');
    await waitForVisibleText(retryButton, '重试 / 换模型按钮', 15_000);
    await retryButton.click();

    const retryDialog = page.getByTestId('retry-dialog');
    await waitForVisibleText(retryDialog, 'RetryDialog');
    const retryInstruction = `W11_RETRY_NEW_INSTRUCTION_${runTag}`;
    await retryDialog.getByLabel('新指令（可选）').fill(retryInstruction);
    await retryDialog.getByLabel('Model').fill('gpt-5.1');
    const retryBudget = retryDialog.getByLabel('Handoff Token 预算（可选）');
    await retryBudget.fill('1');
    await retryDialog.getByTestId('retry-submit').click();
    await waitForVisibleText(
      retryDialog.getByRole('alert').filter({ hasText: 'Handoff Token 预算需在' }),
      'Retry 预算校验错误'
    );
    await retryBudget.fill('');
    const retryDialogScreenshot = path.join(artifactsDir, 'w11-retry-dialog-1440.png');
    await page.screenshot({ path: retryDialogScreenshot, fullPage: true });

    const retryResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      `/orchestration/dispatches/${firstDispatchId}/retry`,
      20_000
    );
    const retryResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      `/orchestration/dispatches/${firstDispatchId}/retry`,
      'Retry 提交',
      async () => {
        await retryDialog.getByTestId('retry-submit').click();
        return retryResponsePromise;
      },
      async () => {
        await waitForVisibleText(
          retryDialog.getByRole('button', { name: '正在重试…' }),
          'Retry 处理中态'
        );
        assert.equal(await retryDialog.getAttribute('aria-busy'), 'true');
        assert.equal(await retryDialog.getByTestId('retry-submit').isDisabled(), true);
      }
    );
    assertResponseStatus(retryResponse, 'UI 提交真实 Retry', 201);
    const retryResponsePayload = await retryResponse.json();
    const newDispatchId = retryResponsePayload.dispatch?.id;
    assert.ok(newDispatchId, 'Retry 响应缺少新 dispatch.id');
    assert.notEqual(newDispatchId, firstDispatchId, 'Retry 未创建新的 dispatch');
    await retryDialog.waitFor({ state: 'hidden', timeout: 10_000 });
    const retrySuccessNotice = page.getByTestId('retry-success-notice');
    await waitForVisibleText(retrySuccessNotice, 'Retry 成功提示');
    assert.match(
      (await retrySuccessNotice.textContent()) || '',
      new RegExp(`重试已启动.*${newDispatchId}`)
    );
    assert.equal(await page.getByTestId('retry-error').count(), 0, 'Retry 成功后仍显示错误');

    const retriedDispatch = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(retryRunId)}/transcript`,
      (payload) =>
        (payload.dispatches || []).find(
          (row) =>
            row.id === newDispatchId &&
            row.retryOf === firstDispatchId &&
            row.handoffId &&
            row.newInstruction === retryInstruction &&
            row.model === 'gpt-5.1'
        ),
      'Retry 新 dispatch 持久化并切换模型',
      20_000
    );
    assert.equal(retriedDispatch.retryOf, firstDispatchId);
    assert.equal(retriedDispatch.handoffReason, 'retry');
    assert.equal(retriedDispatch.newInstruction, retryInstruction);
    assert.equal(retriedDispatch.model, 'gpt-5.1');
    assert.ok(retriedDispatch.handoffId, 'Retry dispatch 缺少 handoffId');
    const handoffPayload = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/runs/${encodeURIComponent(retryRunId)}/handoffs/${encodeURIComponent(retriedDispatch.handoffId)}`
      ),
      '读取 Retry Handoff',
      200
    );
    assert.match(
      JSON.stringify(handoffPayload.handoff || {}),
      new RegExp(retryInstruction),
      'Retry Handoff 未包含新指令'
    );
    const newWorkerCard = page.locator(
      `[data-testid="worker-card"][data-worker-id="${newDispatchId}"]`
    );
    await waitForVisibleText(newWorkerCard, '新 Worker 卡片', 30_000);
    await waitForVisibleText(
      newWorkerCard.getByText('模型 gpt-5.1', { exact: false }),
      '新 Worker 模型标记'
    );
    const retryScreenshot = path.join(artifactsDir, 'w11-retry-after-1440.png');
    await page.screenshot({ path: retryScreenshot, fullPage: true });

    globalThis.console.log('3/4 邮箱单条已读、全部已读与多 Run 切换');
    await openRun(page, serverUrl, queueRunId);
    await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/runs/${encodeURIComponent(queueRunId)}/use`,
        { method: 'POST', body: {} }
      ),
      '预绑定队列 Run 为 bridge 当前 Run',
      200
    );
    const mailboxButton = page
      .getByTestId('workspace-header')
      .getByRole('button', { name: '邮箱、线程与多 Run' });
    const mailboxOpenResponse = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'GET',
      `/orchestration/runs/${queueRunId}/mailbox`,
      15_000
    );
    await mailboxButton.click();
    const mailboxModal = page.getByTestId('mailbox-modal');
    await waitForVisibleText(mailboxModal, '邮箱弹窗');
    const mailboxResponse = await mailboxOpenResponse;
    assertResponseStatus(mailboxResponse, '打开邮箱加载 GET /mailbox', 200);
    const initialMailboxBridge = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/runs/${encodeURIComponent(queueRunId)}/mailbox`
      ),
      '读取真实 bridge 邮箱',
      200
    );
    const initialUnread = Number(initialMailboxBridge.unreadCount || 0);
    assert.ok(initialUnread > 0, '邮箱打开前未读消息数应大于 0');
    await page.waitForFunction(
      (count) =>
        globalThis.document
          .querySelector('[data-testid="mailbox-unread-total"]')
          ?.textContent?.trim() === String(count),
      initialUnread,
      { timeout: 10_000 }
    );
    assert.ok(
      (await mailboxModal.locator('[data-mail-read="unread"]').count()) > 0,
      '邮箱 UI 未显示未读消息标记'
    );
    const mailboxUnreadScreenshot = path.join(artifactsDir, 'w11-mailbox-unread-1440.png');
    await page.screenshot({ path: mailboxUnreadScreenshot, fullPage: true });

    const firstUnreadMessage = mailboxModal.locator(
      `[data-testid="mailbox-message-${editedMessageId}"]`
    );
    await firstUnreadMessage.waitFor({ state: 'visible', timeout: 10_000 });
    assert.equal(await firstUnreadMessage.getAttribute('data-mail-read'), 'unread');
    const singleReadResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      `/orchestration/runs/${queueRunId}/mark-read`,
      15_000
    );
    const singleMarkReadButton = firstUnreadMessage.getByRole('button', {
      name: `将消息 ${editedMessageId} 标记为已读`
    });
    const singleReadResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      `/orchestration/runs/${queueRunId}/mark-read`,
      '单条标记已读',
      async () => {
        await singleMarkReadButton.click();
        return singleReadResponsePromise;
      },
      async () => {
        await waitForVisibleText(
          firstUnreadMessage.getByText('标记中…', { exact: true }),
          '单条已读处理中态'
        );
        assert.equal(await firstUnreadMessage.getAttribute('aria-busy'), 'true');
        assert.equal(await singleMarkReadButton.isDisabled(), true);
      }
    );
    assertResponseStatus(singleReadResponse, 'UI 单条标记已读', 200);
    await page.waitForFunction(
      (id) =>
        globalThis.document
          .querySelector(`[data-testid="mailbox-message-${id}"]`)
          ?.getAttribute('data-mail-read') === 'read',
      editedMessageId,
      { timeout: 10_000 }
    );
    const afterSingleRead = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/runs/${encodeURIComponent(queueRunId)}/mailbox`
      ),
      '单条已读后读取 mailbox',
      200
    );
    const singleReadRow = (afterSingleRead.messages || []).find(
      (row) => row.id === editedMessageId
    );
    assert.equal(singleReadRow?.read, true, '单条消息在 bridge 中未变为已读');
    assert.equal(
      Number(afterSingleRead.unreadCount),
      initialUnread - 1,
      '单条已读后 unreadCount 未减少 1'
    );
    await waitForVisibleText(
      mailboxModal.getByRole('status').filter({ hasText: '已标记 1 条为已读' }),
      '单条已读成功提示'
    );
    await page.waitForFunction(
      (count) =>
        globalThis.document
          .querySelector('[data-testid="mailbox-unread-total"]')
          ?.textContent?.trim() === String(count),
      initialUnread - 1,
      { timeout: 10_000 }
    );

    assert.ok(
      (await mailboxModal.locator('[data-mail-read="unread"]').count()) > 0,
      '单条已读后应至少保留第二条未读消息'
    );
    const markAllButton = mailboxModal.getByRole('button', {
      name: '将当前 Run 全部消息标为已读'
    });
    const markAllResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      `/orchestration/runs/${queueRunId}/mark-read`,
      15_000
    );
    const markAllResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      `/orchestration/runs/${queueRunId}/mark-read`,
      '全部标记已读',
      async () => {
        await markAllButton.click();
        return markAllResponsePromise;
      },
      async () => {
        await waitForVisibleText(
          markAllButton.getByText('标记中…', { exact: true }),
          '全部已读处理中态'
        );
        assert.equal(await markAllButton.isDisabled(), true);
        assert.equal(await markAllButton.getAttribute('aria-busy'), 'true');
      }
    );
    assertResponseStatus(markAllResponse, 'UI 全部标记为已读', 200);
    const markAllPayload = await markAllResponse.json();
    assert.equal(markAllPayload.selector?.type, 'all');
    await waitForVisibleText(
      mailboxModal.getByRole('status').filter({ hasText: '全部标记为已读' }),
      '全部已读成功提示'
    );
    await page.waitForFunction(
      () => {
        const doc = globalThis.document;
        const total = doc.querySelector('[data-testid="mailbox-unread-total"]');
        return (
          total?.textContent?.trim() === '0' &&
          doc.querySelectorAll('[data-testid="mailbox-modal"] [data-mail-read="unread"]').length ===
            0
        );
      },
      null,
      { timeout: 10_000 }
    );
    const afterAllRead = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/runs/${encodeURIComponent(queueRunId)}/mailbox`
      ),
      '全部已读后读取 mailbox',
      200
    );
    assert.equal(Number(afterAllRead.unreadCount), 0, '全部已读后 bridge unreadCount 未归零');
    assert.ok(
      (afterAllRead.messages || []).every((row) => row.read === true),
      '全部已读后 bridge 仍有未读消息'
    );
    assert.equal(await markAllButton.isDisabled(), true, '未读归零后全部已读按钮未禁用');
    const mailboxReadScreenshot = path.join(artifactsDir, 'w11-mailbox-all-read-1440.png');
    await page.screenshot({ path: mailboxReadScreenshot, fullPage: true });

    const targetRunButton = mailboxModal.getByTestId(`mailbox-run-${retryRunId}`);
    await waitForVisibleText(targetRunButton, '多 Run 管理中的第二个 Run');
    const switchResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      `/orchestration/runs/${retryRunId}/use`,
      15_000
    );
    const switchResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      `/orchestration/runs/${retryRunId}/use`,
      '邮箱切换 Run',
      async () => {
        await targetRunButton.click();
        return switchResponsePromise;
      },
      async () => {
        await waitForVisibleText(
          targetRunButton.getByText('切换中…', { exact: true }),
          'Run 切换处理中态'
        );
        assert.equal(await targetRunButton.isDisabled(), true);
        assert.equal(await targetRunButton.getAttribute('aria-busy'), 'true');
      }
    );
    assertResponseStatus(switchResponse, 'UI 多 Run 切换', 200);
    await mailboxModal.waitFor({ state: 'hidden', timeout: 10_000 });
    await waitForSelectedRun(page, retryRunId);
    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      '/orchestration/runs/current',
      (payload) => payload.currentRunId === retryRunId,
      '切换后 GET /orchestration/runs/current',
      10_000
    );

    await mailboxButton.click();
    await waitForVisibleText(mailboxModal, '切换目标 Run 后的邮箱弹窗');
    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(retryRunId)}/mailbox`,
      (payload) => payload.runId === retryRunId,
      '第二个 Run 邮箱数据',
      10_000
    );
    const backRunButton = mailboxModal.getByTestId(`mailbox-run-${queueRunId}`);
    const switchBackResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      `/orchestration/runs/${queueRunId}/use`,
      15_000
    );
    const switchBackResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      `/orchestration/runs/${queueRunId}/use`,
      '邮箱切回原 Run',
      async () => {
        await backRunButton.click();
        return switchBackResponsePromise;
      },
      async () => {
        await waitForVisibleText(
          backRunButton.getByText('切换中…', { exact: true }),
          '切回 Run 处理中态'
        );
        assert.equal(await backRunButton.isDisabled(), true);
      }
    );
    assertResponseStatus(switchBackResponse, 'UI 切回原 Run', 200);
    await mailboxModal.waitFor({ state: 'hidden', timeout: 10_000 });
    await waitForSelectedRun(page, queueRunId);
    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      '/orchestration/runs/current',
      (payload) => payload.currentRunId === queueRunId,
      '切回后 GET /orchestration/runs/current',
      10_000
    );
    await delay(250);
    const runSwitchWrites =
      countObserved(observedResponses, 'POST', `/orchestration/runs/${retryRunId}/use`) +
      countObserved(observedResponses, 'POST', `/orchestration/runs/${queueRunId}/use`);

    globalThis.console.log('4/4 远程配置、配对码、设备审批与项目 Setup');
    const remoteButton = page
      .getByTestId('workspace-header')
      .getByRole('button', { name: '主机、配对与放置' });
    const hostsOpenResponse = waitForBridgeResponse(page, bridge.baseUrl, 'GET', '/hosts', 15_000);
    await remoteButton.click();
    const remoteModal = page.getByTestId('remote-hosts-modal');
    await waitForVisibleText(remoteModal, '远程主机弹窗');
    assertResponseStatus(await hostsOpenResponse, '远程弹窗加载 /hosts', 200);

    const placementTab = remoteModal.getByRole('tab', { name: 'Worker 放置' });
    const configGetPromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'GET',
      '/remote/config',
      15_000
    );
    await placementTab.click();
    const placementPanel = remoteModal.getByTestId('remote-panel-placement');
    await waitForVisibleText(placementPanel, 'Worker 放置面板');
    assertResponseStatus(await configGetPromise, '加载 /remote/config', 200);
    const initialConfig = await assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, '/remote/config'),
      '读取初始远程配置',
      200
    );
    assert.equal(initialConfig.server?.enabled, false, '隔离环境初始不应启用远程配对服务');

    const enablePairing = placementPanel.getByRole('checkbox', {
      name: '启用远程配对服务'
    });
    const hostNameInput = placementPanel.getByLabel('远程服务主机名');
    const environmentInput = placementPanel.getByLabel('远程服务环境标签');
    const endpointInput = placementPanel.getByLabel('配对服务 Endpoint');
    await enablePairing.check();
    await hostNameInput.fill('W11 Build Host');
    await environmentInput.fill('local');
    await endpointInput.fill(bridge.baseUrl);
    await placementPanel.getByRole('button', { name: '保存配置' }).click();
    await waitForVisibleText(
      placementPanel.getByRole('alert').filter({ hasText: 'environment local 为保留值' }),
      '远程配置保留环境校验'
    );
    await waitForVisibleText(
      placementPanel.getByRole('button', { name: '重试保存' }),
      '远程配置重试保存按钮'
    );
    await environmentInput.fill('w11');

    const configSaveResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      '/remote/config',
      15_000
    );
    const configSaveResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      '/remote/config',
      '保存远程配置',
      async () => {
        await placementPanel.getByRole('button', { name: '保存配置' }).click();
        return configSaveResponsePromise;
      },
      async () => {
        const savingButton = placementPanel.getByRole('button', { name: '保存中…' });
        await waitForVisibleText(savingButton, '远程配置保存中态');
        assert.equal(await savingButton.isDisabled(), true);
        assert.equal(await savingButton.getAttribute('aria-busy'), 'true');
      }
    );
    assertResponseStatus(configSaveResponse, 'UI 保存远程配置', 200);
    await waitForVisibleText(
      placementPanel.getByRole('status').filter({ hasText: '远程配对服务配置已保存' }),
      '远程配置保存成功提示'
    );
    const persistedConfig = await assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, '/remote/config'),
      '保存后读取 /remote/config',
      200
    );
    assert.equal(persistedConfig.server?.enabled, true, '远程配置 enabled 未持久化');
    assert.equal(persistedConfig.server?.name, 'W11 Build Host');
    assert.equal(persistedConfig.server?.environment, 'w11');
    assert.ok(
      (persistedConfig.server?.transports || []).some(
        (row) => row.kind === 'lan' && row.endpoint === bridge.baseUrl
      ),
      '远程配置 LAN endpoint 未持久化'
    );
    const configScreenshot = path.join(artifactsDir, 'w11-remote-config-1440.png');
    await page.screenshot({ path: configScreenshot, fullPage: true });

    const pairingTab = remoteModal.getByRole('tab', { name: '配对与设备' });
    const devicesLoadPromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'GET',
      '/remote/devices',
      15_000
    );
    await pairingTab.click();
    const pairingPanel = remoteModal.getByTestId('remote-panel-pairing');
    await waitForVisibleText(pairingPanel, '配对与设备面板');
    assertResponseStatus(await devicesLoadPromise, '加载 /remote/devices', 200);
    await waitForVisibleText(pairingPanel.getByText('还没有设备配对记录。'), '空设备列表');

    const ttlSelect = pairingPanel.getByLabel('配对码有效期');
    await ttlSelect.selectOption('60');
    const generateResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      '/remote/pairing-codes',
      15_000
    );
    const generateResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      '/remote/pairing-codes',
      '生成一次性配对码',
      async () => {
        await pairingPanel.getByRole('button', { name: '生成配对码' }).click();
        return generateResponsePromise;
      },
      async () => {
        const generatingButton = pairingPanel.getByRole('button', { name: '生成中…' });
        await waitForVisibleText(generatingButton, '配对码生成中态');
        assert.equal(await generatingButton.isDisabled(), true);
        assert.equal(await generatingButton.getAttribute('aria-busy'), 'true');
      }
    );
    assertResponseStatus(generateResponse, 'UI 生成一次性配对码', 200);
    const pairingCode = (
      (await pairingPanel.getByTestId('pairing-code').textContent()) || ''
    ).trim();
    const pairingPayload = (
      (await pairingPanel.getByTestId('pairing-payload').textContent()) || ''
    ).trim();
    assert.match(pairingCode, /^ao_pair_/, 'UI 未显示真实一次性配对码');
    assert.match(pairingPayload, /agent-office:\/\/pair\?/, 'UI 未显示真实配对载荷');
    const countdown = pairingPanel.locator('.ao-remote-countdown');
    await waitForVisibleText(countdown, '配对码倒计时');
    const countdownBefore = ((await countdown.textContent()) || '').trim();
    await delay(1200);
    const countdownAfter = ((await countdown.textContent()) || '').trim();
    assert.match(countdownBefore, /剩余 \d{2}:\d{2}/);
    assert.notEqual(countdownAfter, countdownBefore, '配对码倒计时未变化');
    const pairingScreenshot = path.join(artifactsDir, 'w11-remote-pairing-code-1440.png');
    await page.screenshot({ path: pairingScreenshot, fullPage: true });

    const claimPayload = await assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, '/remote/pair/claim', {
        method: 'POST',
        body: {
          code: pairingCode,
          deviceName: 'W11 Approve Device',
          requestedScope: 'supervised'
        }
      }),
      '设备使用一次性配对码 claim',
      200
    );
    const pendingDeviceId = claimPayload.deviceId;
    assert.ok(pendingDeviceId, 'claim 响应缺少 deviceId');
    assert.equal(claimPayload.status, 'pending');
    assert.ok(claimPayload.pollToken, 'claim 响应缺少 pollToken');

    const refreshDevicesPromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'GET',
      '/remote/devices',
      15_000
    );
    await pairingPanel.getByRole('button', { name: '刷新', exact: true }).click();
    assertResponseStatus(await refreshDevicesPromise, '刷新待审批设备', 200);
    const pendingDeviceRow = pairingPanel.locator(`[data-device-id="${pendingDeviceId}"]`);
    await waitForVisibleText(pendingDeviceRow, '待审批设备行');
    assert.match((await pendingDeviceRow.textContent()) || '', /待审批/);
    assert.match((await pendingDeviceRow.textContent()) || '', /W11 Approve Device/);

    const approveResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      `/remote/devices/${pendingDeviceId}/approve`,
      15_000
    );
    const approveResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      `/remote/devices/${pendingDeviceId}/approve`,
      '批准设备',
      async () => {
        await pendingDeviceRow.getByRole('button', { name: '批准设备' }).click();
        return approveResponsePromise;
      },
      async () => {
        await waitForVisibleText(
          pendingDeviceRow.getByRole('button', { name: '批准中…' }),
          '设备批准中态'
        );
        assert.equal(await pendingDeviceRow.getAttribute('aria-busy'), 'true');
        assert.equal(
          await pendingDeviceRow.getByRole('button', { name: '批准中…' }).isDisabled(),
          true
        );
      }
    );
    assertResponseStatus(approveResponse, 'UI 批准设备', 200);
    await waitForDeviceStatus(page, pendingDeviceId, '已批准', '设备批准终态');
    await waitForVisibleText(
      pairingPanel.getByRole('status').filter({ hasText: '已批准设备 W11 Approve Device' }),
      '设备批准提示'
    );
    const approvedDevices = await assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, '/remote/devices'),
      '读取已批准设备',
      200
    );
    const approvedDevice = (approvedDevices.devices || []).find(
      (row) => row.id === pendingDeviceId
    );
    assert.equal(approvedDevice?.status, 'approved');
    assert.equal(approvedDevice?.grantedScope, 'supervised');

    const revokeResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      `/remote/devices/${pendingDeviceId}/revoke`,
      15_000
    );
    const revokeResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      `/remote/devices/${pendingDeviceId}/revoke`,
      '撤销设备',
      async () => {
        await pendingDeviceRow.getByRole('button', { name: '撤销设备' }).click();
        return revokeResponsePromise;
      },
      async () => {
        await waitForVisibleText(
          pendingDeviceRow.getByRole('button', { name: '撤销中…' }),
          '设备撤销中态'
        );
        assert.equal(await pendingDeviceRow.getAttribute('aria-busy'), 'true');
      }
    );
    assertResponseStatus(revokeResponse, 'UI 撤销设备', 200);
    await waitForDeviceStatus(page, pendingDeviceId, '已撤销', '设备撤销终态');
    await waitForVisibleText(
      pairingPanel.getByRole('status').filter({ hasText: '已撤销设备 W11 Approve Device' }),
      '设备撤销提示'
    );
    const revokedDevices = await assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, '/remote/devices'),
      '读取已撤销设备',
      200
    );
    const revokedDevice = (revokedDevices.devices || []).find((row) => row.id === pendingDeviceId);
    assert.equal(revokedDevice?.status, 'revoked');
    assert.ok(revokedDevice?.revokedAt, '已撤销设备缺少 revokedAt');
    assert.equal(
      await pendingDeviceRow.getByRole('button', { name: '撤销设备' }).count(),
      0,
      '已撤销设备仍显示撤销操作'
    );
    const deviceScreenshot = path.join(artifactsDir, 'w11-remote-device-actions-1440.png');
    await page.screenshot({ path: deviceScreenshot, fullPage: true });

    const rejectPairing = await assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, '/remote/pairing-codes', {
        method: 'POST',
        body: { scopes: ['read', 'supervised'], ttlSeconds: 60 }
      }),
      'API 生成第二个配对码',
      200
    );
    const rejectClaim = await assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, '/remote/pair/claim', {
        method: 'POST',
        body: {
          code: rejectPairing.code,
          deviceName: 'W11 Reject Device',
          requestedScope: 'read'
        }
      }),
      '第二个设备 claim',
      200
    );
    const rejectDeviceId = rejectClaim.deviceId;
    assert.ok(rejectDeviceId, '第二个 claim 缺少 deviceId');
    const devicesForRejectPromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'GET',
      '/remote/devices',
      15_000
    );
    await pairingPanel.getByRole('button', { name: '刷新', exact: true }).click();
    assertResponseStatus(await devicesForRejectPromise, '刷新待拒绝设备', 200);
    const rejectDeviceRow = pairingPanel.locator(`[data-device-id="${rejectDeviceId}"]`);
    await waitForVisibleText(rejectDeviceRow, '待拒绝设备行');
    const rejectResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      `/remote/devices/${rejectDeviceId}/reject`,
      15_000
    );
    const rejectResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      `/remote/devices/${rejectDeviceId}/reject`,
      '拒绝设备',
      async () => {
        await rejectDeviceRow.getByRole('button', { name: '拒绝', exact: true }).click();
        return rejectResponsePromise;
      },
      async () => {
        await waitForVisibleText(
          rejectDeviceRow.getByRole('button', { name: '拒绝中…' }),
          '设备拒绝中态'
        );
        assert.equal(await rejectDeviceRow.getAttribute('aria-busy'), 'true');
      }
    );
    assertResponseStatus(rejectResponse, 'UI 拒绝设备', 200);
    await waitForDeviceStatus(page, rejectDeviceId, '已撤销', '设备拒绝终态');
    await waitForVisibleText(
      pairingPanel.getByRole('status').filter({ hasText: '已拒绝设备 W11 Reject Device' }),
      '设备拒绝提示'
    );
    const rejectedDevices = await assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, '/remote/devices'),
      '读取已拒绝设备',
      200
    );
    assert.equal(
      (rejectedDevices.devices || []).find((row) => row.id === rejectDeviceId)?.status,
      'revoked',
      '拒绝设备后 bridge 状态应为 revoked'
    );

    const setupsTab = remoteModal.getByRole('tab', { name: '项目 Setup' });
    const setupsEmptyPromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'GET',
      `/projects/${workspaceId}/setups`,
      15_000
    );
    await setupsTab.click();
    const setupsPanel = remoteModal.getByTestId('remote-panel-setups');
    await waitForVisibleText(setupsPanel, '项目 Setup 面板');
    assertResponseStatus(await setupsEmptyPromise, '加载项目 Setup 空列表', 200);
    await waitForVisibleText(
      setupsPanel.getByText('这个项目还没有配置 Setup。'),
      '项目 Setup 空态'
    );

    const seededSetup = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/projects/${encodeURIComponent(workspaceId)}/setups`,
        {
          method: 'POST',
          body: {
            hostId: 'local',
            command: 'echo W11_SETUP_READY',
            mode: 'run',
            path: repoDir,
            enabled: true
          }
        }
      ),
      'API 写入项目 Setup 作为读取前置条件',
      201
    );
    assert.equal(seededSetup.setup?.projectId, workspaceId);
    const setupsRefreshPromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'GET',
      `/projects/${workspaceId}/setups`,
      15_000
    );
    await setupsPanel.getByRole('button', { name: '刷新', exact: true }).click();
    assertResponseStatus(await setupsRefreshPromise, '刷新项目 Setup 列表', 200);
    await waitForVisibleText(setupsPanel.getByText('echo W11_SETUP_READY'), '项目 Setup 命令');
    await waitForVisibleText(setupsPanel.getByText('mode run', { exact: false }), 'Setup mode');
    await waitForVisibleText(setupsPanel.getByText('已启用', { exact: true }), 'Setup enabled');
    const bridgeSetups = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/projects/${encodeURIComponent(workspaceId)}/setups`
      ),
      '读取已写入的 Setup 列表',
      200
    );
    assert.ok(
      (bridgeSetups.setups || []).some(
        (row) =>
          row.projectId === workspaceId &&
          row.command === 'echo W11_SETUP_READY' &&
          row.mode === 'run'
      ),
      'bridge Setup 列表缺少刚写入的 Setup'
    );
    const setupScreenshot = path.join(artifactsDir, 'w11-project-setup-1440.png');
    await page.screenshot({ path: setupScreenshot, fullPage: true });

    await remoteModal.getByTestId('remote-hosts-close').click();
    await remoteModal.waitFor({ state: 'hidden', timeout: 5000 });

    globalThis.console.log('5/5 归档与移除运行');
    const archiveObjective = `W44 待归档空闲运行 ${runTag}`;
    const archiveRunPayload = await assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, '/orchestration/runs', {
        method: 'POST',
        body: {
          objective: archiveObjective,
          workspaceId,
          coordinatorAgent: 'w44-idle-coordinator',
          agentName: 'w44-idle-worker',
          agentCmd: workerCmd,
          permissionMode: 'auto-edits',
          concurrency: 1
        }
      }),
      '创建待归档空闲运行',
      201
    );
    const archiveRunId = archiveRunPayload.run?.id;
    assert.ok(archiveRunId, '创建待归档运行未返回 run.id');
    assert.equal(archiveRunPayload.run?.removed, false, '新建待归档运行不应已移除');
    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(archiveRunId)}/transcript`,
      (payload) => {
        const activeStatuses = new Set(['queued', 'starting', 'running', 'dispatched']);
        const dispatches = Array.isArray(payload.dispatches) ? payload.dispatches : [];
        const hasActive = dispatches.some((row) =>
          activeStatuses.has(String(row?.status || '').toLowerCase())
        );
        return payload.run?.coordinatorStatus === 'idle' && !hasActive ? payload : null;
      },
      '待归档运行无活跃协调者与 Worker',
      10_000
    );

    await openRun(page, serverUrl, queueRunId);
    const sidebar = page.getByTestId('workspace-sidebar');
    const archiveRunItem = sidebar.locator(`[data-run-id="${archiveRunId}"]`);
    await waitForVisibleText(archiveRunItem, '侧栏中的待归档运行');
    const archiveSelectResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      `/orchestration/runs/${archiveRunId}/use`,
      15_000
    );
    await archiveRunItem.click();
    assertResponseStatus(
      await archiveSelectResponsePromise,
      'UI 选中待归档运行并绑定 bridge current',
      200
    );
    await waitForSelectedRun(page, archiveRunId);
    const header = page.getByTestId('workspace-header');
    await waitForVisibleText(
      header.getByRole('heading', { name: archiveObjective }),
      '待归档运行标题'
    );
    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      '/orchestration/runs/current',
      (payload) => payload.currentRunId === archiveRunId,
      '待归档运行已绑定为 current',
      10_000
    );
    assert.equal(
      await page.evaluate(() => globalThis.localStorage.getItem('agent-office.current-bridge-run')),
      archiveRunId,
      '选中待归档运行后 localStorage 未写入 currentBridgeRunId'
    );

    const runsBeforeRemove = await assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, '/orchestration/runs'),
      '移除前读取活动运行列表',
      200
    );
    const expectedNextRunId = (runsBeforeRemove.runs || []).find(
      (row) => row.id !== archiveRunId
    )?.id;
    assert.ok(expectedNextRunId, '移除当前 Run 后应有可自动切换的剩余 Run');
    const archiveDeletePath = `/orchestration/runs/${archiveRunId}`;

    const moreButton = header.getByRole('button', { name: '更多操作' });
    await moreButton.click();
    const firstMenu = page.getByRole('menu', { name: '更多操作' });
    const removeItem = firstMenu.getByRole('menuitem', { name: '移除当前运行…' });
    await waitForVisibleText(removeItem, '更多操作中的移除当前运行入口');
    await removeItem.click();
    let removeDialog = page.getByTestId('remove-run-dialog');
    await waitForVisibleText(removeDialog, '移除运行对话框');
    assert.equal(
      await removeDialog.getByRole('heading', { name: '移除运行' }).isVisible(),
      true,
      '移除运行对话框缺少标题'
    );
    const initialDialogText = (await removeDialog.textContent()) || '';
    assert.match(initialDialogText, /从活动列表归档隐藏/);
    assert.match(initialDialogText, /历史数据会保留/);
    assert.match(initialDialogText, /不会删除 worktree、分支或文件/);
    assert.match(
      initialDialogText,
      new RegExp(archiveObjective.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    );
    assert.match(
      initialDialogText,
      new RegExp(archiveRunId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    );
    assert.equal(await removeDialog.getByTestId('remove-run-active-warning').count(), 0);
    assert.equal(await removeDialog.getByTestId('remove-run-confirm').isDisabled(), false);
    const removeDialogScreenshot = path.join(artifactsDir, 'w44-remove-run-dialog-1440.png');
    await page.screenshot({ path: removeDialogScreenshot, fullPage: true });

    await removeDialog.getByTestId('remove-run-cancel').click();
    await removeDialog.waitFor({ state: 'hidden', timeout: 5000 });
    await delay(200);
    assert.equal(
      countObserved(observedResponses, 'DELETE', archiveDeletePath),
      0,
      '取消移除后仍发送了 DELETE 请求'
    );
    const runsAfterCancel = await assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, '/orchestration/runs'),
      '取消后读取活动运行列表',
      200
    );
    assert.ok(
      (runsAfterCancel.runs || []).some((row) => row.id === archiveRunId),
      '取消移除后待归档运行从活动列表消失'
    );

    await moreButton.click();
    await page
      .getByRole('menu', { name: '更多操作' })
      .getByRole('menuitem', { name: '移除当前运行…' })
      .click();
    removeDialog = page.getByTestId('remove-run-dialog');
    await waitForVisibleText(removeDialog, '再次打开的移除运行对话框');

    let failedDeleteIntercepted = false;
    const failDeleteRoute = async (route) => {
      const request = route.request();
      let parsed;
      try {
        parsed = new URL(request.url());
      } catch {
        await route.continue();
        return;
      }
      if (
        !failedDeleteIntercepted &&
        request.method() === 'DELETE' &&
        parsed.origin === bridge.baseUrl &&
        parsed.pathname === archiveDeletePath
      ) {
        failedDeleteIntercepted = true;
        await route.fulfill({
          status: 500,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'access-control-allow-origin': '*'
          },
          body: JSON.stringify({
            error: 'simulated archive failure',
            code: 'archive_failed'
          })
        });
        return;
      }
      await route.continue();
    };
    const consoleCountBeforeRemoveFailure = consoleErrors.length;
    await page.route('**/orchestration/runs/**', failDeleteRoute);
    try {
      const failedResponsePromise = waitForBridgeResponse(
        page,
        bridge.baseUrl,
        'DELETE',
        archiveDeletePath,
        15_000
      );
      await removeDialog.getByTestId('remove-run-confirm').click();
      const failedResponse = await failedResponsePromise;
      assert.equal(failedResponse.status(), 500, '模拟归档失败未返回 500');
      const removeError = removeDialog.getByTestId('remove-run-error');
      await waitForVisibleText(removeError, '移除运行失败提示');
      assert.match((await removeError.textContent()) || '', /移除运行失败/);
      assert.match((await removeError.textContent()) || '', /simulated archive failure/);
      const retryButton = removeDialog.getByTestId('remove-run-confirm');
      assert.equal(await retryButton.isDisabled(), false, '移除失败后未恢复重试');
      assert.match((await retryButton.textContent()) || '', /确认移除/);
      assert.equal(
        await sidebar.locator(`[data-run-id="${archiveRunId}"]`).count(),
        1,
        '移除失败后不应提前从列表清除运行'
      );
      assert.equal(
        await page.getByTestId('workspace-header').getByRole('heading').textContent(),
        archiveObjective
      );
    } finally {
      await page.unroute('**/orchestration/runs/**', failDeleteRoute).catch(() => undefined);
    }
    const consoleFailureDeadline = Date.now() + 2000;
    while (
      consoleErrors.length <= consoleCountBeforeRemoveFailure &&
      Date.now() < consoleFailureDeadline
    ) {
      await delay(50);
    }
    const removeFailureWindowErrors = consoleErrors.splice(consoleCountBeforeRemoveFailure);
    const expectedRemoveNetworkErrors = removeFailureWindowErrors.filter((text) =>
      /Failed to load resource: the server responded with a status of 500/.test(text)
    );
    consoleErrors.push(
      ...removeFailureWindowErrors.filter((text) => !expectedRemoveNetworkErrors.includes(text))
    );
    assert.equal(
      expectedRemoveNetworkErrors.length,
      1,
      '模拟移除 500 未产生且仅产生一条预期控制台网络错误'
    );

    const removeSuccessResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'DELETE',
      archiveDeletePath,
      15_000
    );
    const removeSuccessResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'DELETE',
      archiveDeletePath,
      '真实移除运行重试',
      async () => {
        await removeDialog.getByTestId('remove-run-confirm').click();
        return removeSuccessResponsePromise;
      },
      async () => {
        const busyButton = removeDialog.getByRole('button', { name: '移除中…', exact: true });
        await waitForVisibleText(busyButton, '移除运行处理中态');
        assert.equal(await busyButton.isDisabled(), true, '移除处理中按钮未禁用');
        assert.equal(await busyButton.getAttribute('aria-busy'), 'true');
        assert.equal(
          await removeDialog.getByTestId('remove-run-cancel').isDisabled(),
          true,
          '移除处理中取消按钮未禁用'
        );
        assert.equal(await removeDialog.getByTestId('remove-run-error').count(), 0);
      }
    );
    assertResponseStatus(removeSuccessResponse, 'UI 确认移除运行', 200);
    await removeDialog.waitFor({ state: 'hidden', timeout: 15_000 });

    await sidebar
      .locator(`[data-run-id="${archiveRunId}"]`)
      .waitFor({ state: 'detached', timeout: 5000 });
    await waitForSelectedRun(page, expectedNextRunId);
    await page.waitForFunction(
      (expectedId) =>
        globalThis.localStorage.getItem('agent-office.current-bridge-run') === expectedId,
      expectedNextRunId,
      { timeout: 10_000 }
    );
    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      '/orchestration/runs/current',
      (payload) => payload.currentRunId === expectedNextRunId,
      '移除后 bridge current 自动切换到剩余首个 Run',
      10_000
    );
    assert.notEqual(
      await page.getByTestId('workspace-header').getByRole('heading').textContent(),
      archiveObjective,
      '移除后顶栏仍显示已归档运行'
    );

    const activeRunsAfterRemove = await assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, '/orchestration/runs'),
      '移除后读取默认活动列表',
      200
    );
    assert.equal(
      (activeRunsAfterRemove.runs || []).some((row) => row.id === archiveRunId),
      false,
      '默认 GET /orchestration/runs 仍包含已移除运行'
    );
    const allRunsAfterRemove = await assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, '/orchestration/runs?removed=1'),
      '移除后读取含归档历史列表',
      200
    );
    const archivedRun = (allRunsAfterRemove.runs || []).find((row) => row.id === archiveRunId);
    assert.ok(archivedRun, '?removed=1 列表未包含刚归档的运行');
    assert.equal(archivedRun.removed, true, '归档运行缺少 removed=true');
    assert.equal(archivedRun.archived, true, '归档运行缺少 archived=true');
    assert.ok(archivedRun.removedAt, '归档运行缺少 removedAt');
    assert.ok(
      countObserved(observedResponses, 'DELETE', archiveDeletePath) >= 1,
      '未观察到真实 DELETE 归档响应'
    );
    const removeAfterScreenshot = path.join(artifactsDir, 'w44-remove-run-after-1440.png');
    await page.screenshot({ path: removeAfterScreenshot, fullPage: true });

    assert.ok(
      countObserved(
        observedResponses,
        'PATCH',
        `/orchestration/runs/${queueRunId}/queue/${editedMessageId}`
      ) >= 1,
      '未观察到真实 PATCH 队列编辑响应'
    );
    assert.ok(
      countObserved(
        observedResponses,
        'POST',
        `/orchestration/runs/${queueRunId}/queue/${editedMessageId}/send-now`
      ) >= 1,
      '未观察到真实 POST send-now 响应'
    );
    assert.ok(
      countObserved(
        observedResponses,
        'DELETE',
        `/orchestration/runs/${queueRunId}/queue/${cancelledMessageId}`
      ) >= 1,
      '未观察到真实 DELETE 取消队列响应'
    );
    assert.ok(
      countObserved(
        observedResponses,
        'POST',
        `/orchestration/dispatches/${firstDispatchId}/retry`
      ) >= 1,
      '未观察到真实 Retry 响应'
    );
    assert.ok(
      countObserved(observedResponses, 'POST', `/orchestration/runs/${queueRunId}/mark-read`) >= 2,
      '未观察到两次真实 mark-read 响应'
    );
    assert.ok(
      countObserved(observedResponses, 'POST', '/remote/config') >= 1,
      '未观察到真实远程配置保存响应'
    );
    assert.ok(
      countObserved(observedResponses, 'POST', '/remote/pairing-codes') >= 1,
      '未观察到真实配对码生成响应'
    );
    assert.ok(
      countObserved(observedResponses, 'POST', `/remote/devices/${pendingDeviceId}/approve`) >= 1,
      '未观察到真实设备批准响应'
    );
    assert.ok(
      countObserved(observedResponses, 'POST', `/remote/devices/${pendingDeviceId}/revoke`) >= 1,
      '未观察到真实设备撤销响应'
    );
    assert.ok(
      countObserved(observedResponses, 'POST', `/remote/devices/${rejectDeviceId}/reject`) >= 1,
      '未观察到真实设备拒绝响应'
    );
    assert.deepEqual(pageErrors, [], `页面存在未捕获错误：${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `控制台存在错误：${consoleErrors.join(' | ')}`);

    globalThis.console.log('真实 bridge 写操作 E2E 通过：');
    globalThis.console.log(
      '  - 队列：queued 编辑 PATCH=200、立即发送 POST=202 后 delivered、取消 DELETE=200 后 cancelled'
    );
    globalThis.console.log(
      '  - Retry：失败 Worker 可见重试按钮，POST /retry=201，新 dispatch 带 retryOf/handoff/newInstruction/model=gpt-5.1'
    );
    globalThis.console.log('  - 邮箱：单条 mark-read=200、全部 mark-read=200，未读数下降并归零');
    globalThis.console.log(
      '  - 多 Run：UI 触发 POST /use=200，GET /orchestration/runs/current 与主界面同步切换并可切回'
    );
    globalThis.console.log(
      '  - 远程：UI 保存 /remote/config=200，生成配对码=200，claim 后 UI 批准/撤销/拒绝均 200'
    );
    globalThis.console.log('  - 项目 Setup：GET=200 空态与刷新后列表均显示真实 Setup');
    globalThis.console.log(
      '  - 归档：取消不发 DELETE；模拟 500 保留运行并恢复重试；真实 DELETE=200，自动切换到剩余首个 Run，默认列表隐藏且 ?removed=1 带 removed/archived 标记'
    );
    globalThis.console.log('  - 页面无未捕获异常、无控制台错误');
    if (runSwitchWrites > 2) {
      globalThis.console.log(
        `  - 观察：两次 Run 切换共记录 ${runSwitchWrites} 个成功 POST /use（切换流程幂等，但存在额外绑定写入）`
      );
    }
    globalThis.console.log(`队列截图：${queueScreenshot}`);
    globalThis.console.log(`Retry 弹窗截图：${retryDialogScreenshot}`);
    globalThis.console.log(`Retry 结果截图：${retryScreenshot}`);
    globalThis.console.log(`邮箱未读截图：${mailboxUnreadScreenshot}`);
    globalThis.console.log(`邮箱全部已读截图：${mailboxReadScreenshot}`);
    globalThis.console.log(`远程配置截图：${configScreenshot}`);
    globalThis.console.log(`配对码截图：${pairingScreenshot}`);
    globalThis.console.log(`设备审批截图：${deviceScreenshot}`);
    globalThis.console.log(`项目 Setup 截图：${setupScreenshot}`);
    globalThis.console.log(`移除运行弹窗截图：${removeDialogScreenshot}`);
    globalThis.console.log(`移除运行结果截图：${removeAfterScreenshot}`);
  } catch (error) {
    if (page && !page.isClosed()) {
      failureScreenshot = path.join(artifactsDir, 'w11-real-bridge-writes-failure.png');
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
    `真实 bridge 写操作 E2E 失败：${error instanceof Error ? error.stack : String(error)}`
  );
  process.exitCode = 1;
}
