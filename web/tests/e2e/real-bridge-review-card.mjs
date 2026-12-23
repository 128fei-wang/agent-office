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
  runBuild,
  startBridge,
  startServe,
  stopProcess,
  stopTrackedRunners,
  waitForBridgeJson,
  writeExecutable
} from './real-bridge-harness.mjs';

const FAKE_CLAUDE = `#!/usr/bin/env python3
import json, os, sys

def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\\n")
    sys.stdout.flush()

def record_received(text):
    target = os.environ.get("AO_E2E_RECORD_FILE", "")
    if not target:
        return
    try:
        with open(target, "a", encoding="utf-8") as fh:
            fh.write(text + "\\n===END===\\n")
    except Exception:
        pass

if "--version" in sys.argv[1:]:
    print("fake-claude 1.0")
    sys.exit(0)
if sys.argv[1:3] == ["auth", "status"]:
    print(json.dumps({"loggedIn": True}))
    sys.exit(0)
if "-p" in sys.argv[1:] and "--input-format" not in sys.argv[1:]:
    with open(os.path.join(os.getcwd(), "delivery-output.txt"), "w", encoding="utf-8") as fh:
        fh.write("交付卡 E2E Worker 输出\\n")
    print("Worker 完成交付卡测试文件", flush=True)
    sys.exit(0)

resume_id = ""
args = sys.argv[1:]
if "--resume" in args:
    idx = args.index("--resume")
    if idx + 1 < len(args):
        resume_id = str(args[idx + 1])
session_id = resume_id or ("fake-session-" + os.urandom(4).hex())
init_done = False
for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    try:
        obj = json.loads(raw)
    except Exception:
        continue
    typ = obj.get("type")
    if typ == "user":
        content = (obj.get("message") or {}).get("content") or []
        text = ""
        if isinstance(content, list):
            for block in content:
                if isinstance(block, dict) and block.get("type") == "text":
                    text += str(block.get("text") or "")
        elif isinstance(content, str):
            text = content
        record_received(text)
        if not init_done:
            init_done = True
            emit({"type": "system", "subtype": "init", "session_id": session_id,
                  "cwd": os.getcwd(), "tools": ["Bash", "Read", "Edit", "Write"]})
        emit({"type": "assistant", "message": {"role": "assistant", "content": [
            {"type": "text", "text": "收到：" + text[:120]}]}})
        emit({"type": "result", "subtype": "success", "is_error": False,
              "session_id": session_id, "duration_ms": 12,
              "total_cost_usd": 0.002, "result": "已完成"})
    elif typ == "control_request":
        req = obj.get("request") or {}
        if req.get("subtype") == "interrupt":
            emit({"type": "result", "subtype": "error_during_execution", "is_error": True,
                  "session_id": session_id, "duration_ms": 20,
                  "total_cost_usd": 0.001, "result": "已打断"})
`;

function shellQuote(value) {
  return `'${String(value).replace(/'/g, "'\"'\"'")}'`;
}

async function waitForText(locator, text, label, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  let last = '';
  while (Date.now() < deadline) {
    last = await locator.innerText().catch(() => '');
    if (last.includes(text)) return;
    await delay(120);
  }
  throw new Error(`等待文本「${text}」超时（${label}）；当前内容：${last.slice(0, 400)}`);
}

async function waitForFileContent(filePath, predicate, label, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  let last = '';
  while (Date.now() < deadline) {
    try {
      last = fs.readFileSync(filePath, 'utf8');
    } catch {
      last = '';
    }
    if (predicate(last)) return last;
    await delay(150);
  }
  throw new Error(`等待文件内容超时（${label}）；当前内容：${last.slice(0, 400)}`);
}

const BODY_ONE = '第一条批注：请检查标题下方内容';
const BODY_TWO = '第二条批注：请补充目标说明';

async function main() {
  const chrome = findChromium();
  if (!chrome) {
    globalThis.console.log(
      'SKIP 真实 bridge 批注与交付卡 E2E：未找到可执行的 Chromium/chrome-headless-shell。'
    );
    return;
  }
  runBuild();

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-review-card-e2e-'));
  const stateDir = path.join(tempRoot, 'state');
  const binDir = path.join(tempRoot, 'bin');
  const repoDir = path.join(tempRoot, 'repo');
  const providersFile = path.join(tempRoot, 'providers.empty.json');
  const recordFile = path.join(tempRoot, 'fake-claude-received.log');
  const artifactsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-review-card-e2e-shots-'));
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(stateDir, 0o700);
  fs.mkdirSync(binDir, { recursive: true });
  const fakeClaude = path.join(binDir, 'claude');
  writeExecutable(fakeClaude, FAKE_CLAUDE);
  fs.writeFileSync(providersFile, '{}\n', { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(providersFile, 0o600);
  makeGitRepo(repoDir);
  fs.writeFileSync(
    path.join(repoDir, 'README.md'),
    ['# Real bridge E2E', '', '批注目标第一行', '批注目标第二行', '批注目标第三行', ''].join('\n'),
    'utf8'
  );

  const sessionToken = randomBytes(32).toString('hex');
  const tokenFile = path.join(stateDir, 'browser-session.token');
  fs.writeFileSync(tokenFile, `${sessionToken}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(tokenFile, 0o600);

  const baseEnv = isolatedEnv(tempRoot, binDir);
  const [bridgePort, servePort] = await Promise.all([findFreePort(), findServeOriginPort()]);
  const bridgeUrl = `http://127.0.0.1:${bridgePort}`;
  const serverUrl = `http://127.0.0.1:${servePort}/`;
  const bridgeEnv = {
    ...baseEnv,
    BRIDGE_STATE_DIR: stateDir,
    BRIDGE_STATE: path.join(stateDir, 'bridge-state.json'),
    BRIDGE_PROVIDERS: providersFile,
    AGENT_OFFICE_UPDATE_API: 'http://127.0.0.1:1/disabled',
    AO_E2E_RECORD_FILE: recordFile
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
  let sessionId = '';
  let workerRunId = '';
  let workerTaskId = '';
  let workerCodeRunId = '';

  try {
    bridge = await startBridge({ port: bridgePort, env: bridgeEnv });
    server = await startServe({ port: servePort, env: serveEnv });

    const workspaceResult = await bridgeRequest(bridge.baseUrl, sessionToken, '/code/workspaces', {
      method: 'POST',
      body: { path: repoDir, name: '批注与交付卡 E2E 仓库' }
    });
    assert.equal(
      workspaceResult.status,
      201,
      bridgeFailure('创建临时批注与交付卡工作区', workspaceResult)
    );
    const workspaceId = workspaceResult.payload.workspace?.id;
    assert.ok(workspaceId, '创建临时工作区未返回 workspaceId');

    globalThis.console.log('创建运行中的主会话（fake claude 持有 owner）');
    const sessionResult = await bridgeRequest(bridge.baseUrl, sessionToken, '/agent-sessions', {
      method: 'POST',
      body: {
        workspaceId,
        agentKind: 'claude',
        title: '批注与交付卡 E2E 会话',
        permissionMode: 'auto-edits'
      }
    });
    assert.equal(sessionResult.status, 201, bridgeFailure('创建主会话', sessionResult));
    sessionId = sessionResult.payload.session?.id;
    assert.ok(sessionId, '创建主会话未返回 session.id');

    globalThis.console.log('创建 Worker 并以真实 bridge 聚合交付卡');
    const workerRunResult = await bridgeRequest(
      bridge.baseUrl,
      sessionToken,
      '/orchestration/runs',
      {
        method: 'POST',
        body: {
          objective: '批注与交付卡 E2E Worker',
          workspaceId,
          mainSessionId: sessionId,
          agentCmd: `${shellQuote(fakeClaude)} -p "$AGENT_OFFICE_PROMPT"`,
          agentName: 'review-card-e2e-worker',
          permissionMode: 'auto-edits',
          concurrency: 1
        }
      }
    );
    assert.equal(
      workerRunResult.status,
      201,
      bridgeFailure('创建交付卡 Worker 运行', workerRunResult)
    );
    workerRunId = workerRunResult.payload.run?.id;
    assert.ok(workerRunId, '创建 Worker 运行未返回 run.id');
    const workerTaskResult = await bridgeRequest(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(workerRunId)}/tasks`,
      {
        method: 'POST',
        body: {
          title: '交付卡 E2E Worker 任务',
          spec: '在当前 worktree 写入 delivery-output.txt，供交付卡展示改动摘要。'
        }
      }
    );
    assert.equal(
      workerTaskResult.status,
      201,
      bridgeFailure('创建交付卡 Worker 任务', workerTaskResult)
    );
    workerTaskId = workerTaskResult.payload.task?.id;
    assert.ok(workerTaskId, '创建 Worker 任务未返回 task.id');
    const workerDispatchResult = await bridgeRequest(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/tasks/${encodeURIComponent(workerTaskId)}/dispatch`,
      { method: 'POST', body: {} }
    );
    assert.equal(
      workerDispatchResult.status,
      201,
      bridgeFailure('派发交付卡 Worker', workerDispatchResult)
    );
    const workerDispatchId = workerDispatchResult.payload.dispatch?.id;
    assert.ok(workerDispatchId, '派发 Worker 未返回 dispatch.id');
    const completedDispatch = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(workerRunId)}/transcript`,
      (payload) =>
        (payload.dispatches || []).find(
          (row) => row.id === workerDispatchId && row.status === 'completed'
        ) || null,
      '交付卡 Worker 真实完成',
      60_000
    );
    workerCodeRunId = String(completedDispatch.codeRunId || '');
    const workerCardInfo = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      '/extensions/workbench/worktrees',
      (payload) =>
        (payload.cards || []).find(
          (card) =>
            card.title === '交付卡 E2E Worker 任务' &&
            card.codeRunId &&
            ['review', 'done'].includes(card.status)
        ) || null,
      '工作树看板出现交付卡 Worker 卡片',
      45_000
    );
    if (!workerCodeRunId) workerCodeRunId = String(workerCardInfo.codeRunId || '');
    assert.ok(workerCodeRunId, 'Worker 未关联 codeRunId');
    const deliveryPayload = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/extensions/workbench/delivery?codeRunId=${encodeURIComponent(workerCodeRunId)}`,
      (payload) => (payload.ok && payload.delivery ? payload : null),
      '真实 bridge 返回交付卡',
      20_000
    );
    assert.equal(deliveryPayload.delivery.target.codeRunId, workerCodeRunId);
    assert.ok(
      deliveryPayload.delivery.diff.filesChanged >= 1 ||
        (deliveryPayload.delivery.diff.files || []).length >= 1,
      `交付卡缺少改动摘要：${JSON.stringify(deliveryPayload.delivery.diff)}`
    );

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

    globalThis.console.log('打开工作台主会话 → 改动收口面板显示 DiffViewer');
    await page.goto(serverUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.getByTestId('workspace-shell').waitFor({ state: 'visible', timeout: 20_000 });
    await page.getByTestId('main-session-view').waitFor({ state: 'visible', timeout: 20_000 });
    await waitForText(page.getByTestId('main-session-view'), '批注与交付卡 E2E 会话', 15_000);
    await page.getByTestId('main-session-changes-open').click();
    const changesModal = page.getByTestId('main-session-changes-modal');
    await changesModal.waitFor({ state: 'visible', timeout: 15_000 });
    const diffViewer = page.getByTestId('diff-viewer');
    await diffViewer.waitFor({ state: 'visible', timeout: 15_000 });
    await waitForText(diffViewer, 'README.md', 15_000);
    const row3 = diffViewer.locator('.ao-diff-row[data-line="3"]');
    const row4 = diffViewer.locator('.ao-diff-row[data-line="4"]');
    await row3.waitFor({ state: 'visible', timeout: 10_000 });
    await row4.waitFor({ state: 'visible', timeout: 10_000 });

    globalThis.console.log('点击 2 个不同 diff 行各添加 1 条批注');
    await row3.click();
    await waitForText(page.getByTestId('annotations-anchor'), 'README.md:3', '第一处批注锚点');
    await page.getByTestId('annotations-input').fill(BODY_ONE);
    await page.getByTestId('annotations-add').click();
    await waitForText(page.getByTestId('annotations-list'), BODY_ONE, '列表出现第一条批注');
    await waitForText(page.getByTestId('annotations-count-open'), '待发送 1', '待发送计数 1');

    await row4.click();
    await waitForText(page.getByTestId('annotations-anchor'), 'README.md:4', '第二处批注锚点');
    await page.getByTestId('annotations-input').fill(BODY_TWO);
    await page.getByTestId('annotations-add').click();
    await waitForText(page.getByTestId('annotations-list'), BODY_TWO, '列表出现第二条批注');
    await waitForText(page.getByTestId('annotations-count-open'), '待发送 2', '待发送计数 2');
    assert.equal(
      await page.locator('[data-testid="annotations-list"] .ao-annotations-item').count(),
      2,
      '批注列表应有 2 条'
    );
    const openBadges = await page
      .locator('[data-testid="annotations-list"] .ao-annotations-badge')
      .allInnerTexts();
    assert.deepEqual(
      openBadges.map((text) => text.trim()),
      ['待发送', '待发送'],
      `批注初始状态应为待发送：${openBadges.join(' | ')}`
    );
    await page.screenshot({
      path: path.join(artifactsDir, 'review-card-annotations-open-1440.png')
    });

    globalThis.console.log('点击「发送给主 Agent（2 条）」→ 列表变已发送');
    const sendButton = page.getByTestId('annotations-send');
    await waitForText(sendButton, '发送给主 Agent（2 条）', '发送按钮文案');
    await sendButton.click();
    await waitForText(
      page.getByTestId('annotations-count-sent'),
      '已发送 2',
      '已发送计数 2',
      20_000
    );
    const sentBadges = await page
      .locator('[data-testid="annotations-list"] .ao-annotations-badge')
      .allInnerTexts();
    assert.deepEqual(
      sentBadges.map((text) => text.trim()),
      ['已发送', '已发送'],
      `批注发送后状态应为已发送：${sentBadges.join(' | ')}`
    );
    await waitForText(page.getByTestId('annotations-count-open'), '待发送 0', '待发送计数归零');
    await page.screenshot({
      path: path.join(artifactsDir, 'review-card-annotations-sent-1440.png')
    });

    globalThis.console.log('校验主会话事件 user_message 与 fake agent 收到内容');
    const eventsPayload = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/agent-sessions/${encodeURIComponent(sessionId)}/events?since=0`,
      (payload) => {
        const messages = (payload.events || []).filter(
          (event) =>
            event &&
            event.type === 'user_message' &&
            typeof event.text === 'string' &&
            event.text.includes('README.md:3') &&
            event.text.includes('README.md:4') &&
            event.text.includes(BODY_ONE) &&
            event.text.includes(BODY_TWO)
        );
        return messages.length === 1 ? payload : null;
      },
      '主会话事件新增 1 条含两条批注的 user_message',
      20_000
    );
    const matchingMessages = (eventsPayload.events || []).filter(
      (event) =>
        event &&
        event.type === 'user_message' &&
        typeof event.text === 'string' &&
        event.text.includes('README.md:3') &&
        event.text.includes('README.md:4') &&
        event.text.includes(BODY_ONE) &&
        event.text.includes(BODY_TWO)
    );
    assert.equal(
      matchingMessages.length,
      1,
      `应只有 1 条包含两条批注的 user_message：${matchingMessages.length}`
    );
    const receivedText = await waitForFileContent(
      recordFile,
      (content) =>
        content.includes('README.md:3') &&
        content.includes('README.md:4') &&
        content.includes(BODY_ONE) &&
        content.includes(BODY_TWO),
      'fake claude 收到批注消息',
      15_000
    );
    assert.ok(receivedText.includes(BODY_ONE) && receivedText.includes(BODY_TWO));

    const annotationsAfterSend = await bridgeRequest(
      bridge.baseUrl,
      sessionToken,
      `/agent-sessions/${encodeURIComponent(sessionId)}/annotations`
    );
    assert.equal(annotationsAfterSend.status, 200);
    const storedRows = annotationsAfterSend.payload.annotations || [];
    assert.equal(storedRows.length, 2, 'bridge 应保存 2 条批注');
    for (const row of storedRows) {
      assert.equal(row.status, 'sent', `批注 ${row.id} 应为已发送`);
      assert.ok(row.sentAt, `批注 ${row.id} 缺少 sentAt`);
      assert.ok(row.requestId, `批注 ${row.id} 缺少 requestId`);
    }
    assert.equal(annotationsAfterSend.payload.counts?.sent, 2);

    globalThis.console.log('刷新页面后 2 条批注仍在且为已发送');
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.getByTestId('main-session-view').waitFor({ state: 'visible', timeout: 20_000 });
    await page.getByTestId('main-session-changes-open').click();
    await page.getByTestId('main-session-changes-modal').waitFor({
      state: 'visible',
      timeout: 15_000
    });
    await waitForText(page.getByTestId('annotations-list'), BODY_ONE, '刷新后第一条批注');
    await waitForText(page.getByTestId('annotations-list'), BODY_TWO, '刷新后第二条批注');
    await waitForText(page.getByTestId('annotations-count-sent'), '已发送 2', '刷新后已发送计数');
    const reloadedBadges = await page
      .locator('[data-testid="annotations-list"] .ao-annotations-badge')
      .allInnerTexts();
    assert.deepEqual(
      reloadedBadges.map((text) => text.trim()),
      ['已发送', '已发送'],
      `刷新后批注状态应为已发送：${reloadedBadges.join(' | ')}`
    );
    await waitForText(page.getByTestId('annotations-list'), 'README.md:3', '刷新后第一条批注锚点');
    await waitForText(page.getByTestId('annotations-list'), 'README.md:4', '刷新后第二条批注锚点');

    globalThis.console.log('390px：批注区无横向溢出');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    const annotationsLayout = await page.evaluate(() => {
      const doc = globalThis.document;
      const annotations = doc.querySelector('[data-testid="session-annotations"]');
      const modal = doc.querySelector('[data-testid="main-session-changes-modal"]');
      const annotationRect = annotations ? annotations.getBoundingClientRect() : null;
      const modalRect = modal ? modal.getBoundingClientRect() : null;
      return {
        innerWidth: globalThis.window.innerWidth,
        scrollWidth: doc.documentElement.scrollWidth,
        annotationsScrollWidth: annotations ? annotations.scrollWidth : 0,
        annotationsClientWidth: annotations ? annotations.clientWidth : 0,
        annotationsLeft: annotationRect ? annotationRect.left : -1,
        annotationsRight: annotationRect ? annotationRect.right : -1,
        modalLeft: modalRect ? modalRect.left : -1,
        modalRight: modalRect ? modalRect.right : -1
      };
    });
    assert.ok(
      annotationsLayout.scrollWidth <= annotationsLayout.innerWidth + 1,
      `390px 批注面板横向溢出：${JSON.stringify(annotationsLayout)}`
    );
    assert.ok(
      annotationsLayout.annotationsScrollWidth <= annotationsLayout.annotationsClientWidth + 1,
      `390px 批注区内部横向溢出：${JSON.stringify(annotationsLayout)}`
    );
    assert.ok(
      annotationsLayout.annotationsLeft >= -1 &&
        annotationsLayout.annotationsRight <= annotationsLayout.innerWidth + 1,
      `390px 批注区超出视口：${JSON.stringify(annotationsLayout)}`
    );
    assert.ok(
      annotationsLayout.modalLeft >= -1 &&
        annotationsLayout.modalRight <= annotationsLayout.innerWidth + 1,
      `390px 改动弹窗超出视口：${JSON.stringify(annotationsLayout)}`
    );
    await page.screenshot({ path: path.join(artifactsDir, 'review-card-annotations-390.png') });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.waitForTimeout(300);
    await page.getByTestId('changes-close').click();
    await changesModal.waitFor({ state: 'hidden', timeout: 10_000 });

    globalThis.console.log('打开工作树看板 → 交付卡显示改动/证据/操作并复制摘要');
    await page.getByTestId('nav-worktrees').click();
    const board = page.getByTestId('worktree-board');
    await board.waitFor({ state: 'visible', timeout: 20_000 });
    const workerCard = board
      .locator('article.ao-worktree-card')
      .filter({ hasText: '交付卡 E2E Worker 任务' })
      .first();
    await workerCard.waitFor({ state: 'visible', timeout: 30_000 });
    const deliveryButton = workerCard.locator('[data-testid^="worktree-card-delivery-"]').first();
    await deliveryButton.waitFor({ state: 'visible', timeout: 15_000 });
    assert.equal((await deliveryButton.innerText()).trim(), '交付卡');
    await deliveryButton.click();
    const deliveryModal = page.getByTestId('worktree-delivery-modal');
    await deliveryModal.waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForFunction(
      () => {
        const card = globalThis.document.querySelector('[data-testid="delivery-card"]');
        return Boolean(card && card.getAttribute('data-state') === 'ready');
      },
      null,
      { timeout: 20_000 }
    );
    await waitForText(page.getByTestId('delivery-title'), '交付卡 E2E Worker 任务', '交付卡标题');
    const diffStats = await page.getByTestId('delivery-diff-stats').innerText();
    assert.match(diffStats, /\d+ 个文件 \+\d+ -\d+/, `交付卡改动摘要格式异常：${diffStats}`);
    const evidenceItems = await page
      .locator('[data-testid="delivery-evidence-item"]')
      .allInnerTexts();
    assert.ok(evidenceItems.length >= 4, `交付卡证据项不足：${JSON.stringify(evidenceItems)}`);
    const evidenceText = evidenceItems.join(' | ');
    for (const label of ['改动', '测试', 'Commit', 'PR']) {
      assert.ok(evidenceText.includes(label), `交付卡证据缺少「${label}」：${evidenceText}`);
    }
    const actionsSection = page.getByTestId('delivery-actions-section');
    await actionsSection.waitFor({ state: 'visible', timeout: 10_000 });
    assert.equal(
      (await page.getByTestId('delivery-action-copy_summary').innerText()).trim(),
      '复制摘要'
    );
    assert.ok(await page.getByTestId('delivery-action-open_worker').isVisible());
    assert.match(
      await page.getByTestId('delivery-annotations').innerText(),
      /批注 2 条/,
      '交付卡批注计数应关联主会话'
    );
    await page.screenshot({ path: path.join(artifactsDir, 'review-card-delivery-1440.png') });

    await page.getByTestId('delivery-action-copy_summary').click();
    await waitForText(page.getByTestId('delivery-copied'), '已复制', '复制摘要反馈', 5_000);

    globalThis.console.log('390px：交付卡无横向溢出');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    const deliveryLayout = await page.evaluate(() => {
      const doc = globalThis.document;
      const card = doc.querySelector('[data-testid="delivery-card"]');
      const dialog = doc.querySelector('[data-testid="worktree-delivery-modal"]');
      const cardRect = card ? card.getBoundingClientRect() : null;
      const dialogRect = dialog ? dialog.getBoundingClientRect() : null;
      return {
        innerWidth: globalThis.window.innerWidth,
        scrollWidth: doc.documentElement.scrollWidth,
        cardScrollWidth: card ? card.scrollWidth : 0,
        cardClientWidth: card ? card.clientWidth : 0,
        cardLeft: cardRect ? cardRect.left : -1,
        cardRight: cardRect ? cardRect.right : -1,
        dialogLeft: dialogRect ? dialogRect.left : -1,
        dialogRight: dialogRect ? dialogRect.right : -1
      };
    });
    assert.ok(
      deliveryLayout.scrollWidth <= deliveryLayout.innerWidth + 1,
      `390px 交付卡页面横向溢出：${JSON.stringify(deliveryLayout)}`
    );
    assert.ok(
      deliveryLayout.cardScrollWidth <= deliveryLayout.cardClientWidth + 1,
      `390px 交付卡内部横向溢出：${JSON.stringify(deliveryLayout)}`
    );
    assert.ok(
      deliveryLayout.cardLeft >= -1 && deliveryLayout.cardRight <= deliveryLayout.innerWidth + 1,
      `390px 交付卡超出视口：${JSON.stringify(deliveryLayout)}`
    );
    assert.ok(
      deliveryLayout.dialogLeft >= -1 &&
        deliveryLayout.dialogRight <= deliveryLayout.innerWidth + 1,
      `390px 交付卡弹窗超出视口：${JSON.stringify(deliveryLayout)}`
    );
    await page.screenshot({ path: path.join(artifactsDir, 'review-card-delivery-390.png') });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.waitForTimeout(300);

    await page.getByTestId('delivery-close').click();
    await deliveryModal.waitFor({ state: 'hidden', timeout: 10_000 });
    await board.waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForFunction(
      (expectedPrefix) =>
        Boolean(
          globalThis.document.activeElement &&
          (globalThis.document.activeElement.getAttribute('data-testid') || '').startsWith(
            expectedPrefix
          )
        ),
      'worktree-card-delivery-',
      { timeout: 5_000 }
    );

    assert.ok(
      observed.filter(
        (item) =>
          item.method === 'POST' &&
          item.pathname === `/agent-sessions/${encodeURIComponent(sessionId)}/annotations` &&
          item.status === 201
      ).length >= 2,
      '页面未通过真实 bridge 创建 2 条批注'
    );
    assert.ok(
      observed.some(
        (item) =>
          item.method === 'POST' &&
          item.pathname === `/agent-sessions/${encodeURIComponent(sessionId)}/annotations/send` &&
          item.status === 200
      ),
      '页面未通过真实 bridge 发送批注'
    );
    assert.ok(
      observed.some(
        (item) =>
          item.method === 'GET' &&
          item.pathname === '/extensions/workbench/delivery' &&
          item.status === 200
      ),
      '页面未通过真实 bridge 读取交付卡'
    );
    assert.deepEqual(pageErrors, [], `页面未捕获错误：${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `控制台错误：${consoleErrors.join(' | ')}`);

    globalThis.console.log('真实 bridge 批注与交付卡 E2E 通过：');
    globalThis.console.log(
      '  - DiffViewer 点击 2 行添加批注 → 待发送 2 → 发送给主 Agent（2 条）→ 已发送'
    );
    globalThis.console.log(
      '  - 主会话事件新增 1 条 user_message，同时包含两条批注的文件:行与正文；fake agent 实际收到'
    );
    globalThis.console.log('  - 刷新后 2 条批注仍在且为已发送；390px 批注区无横向溢出');
    globalThis.console.log(
      '  - 工作树卡片 → 交付卡显示改动摘要/证据/操作，复制摘要出现「已复制」，关闭恢复焦点'
    );
    globalThis.console.log('  - 390px 交付卡无横向溢出、零控制台/页面错误');
    globalThis.console.log(`截图目录：${artifactsDir}`);
  } catch (error) {
    if (page && !page.isClosed()) {
      failureScreenshot = path.join(artifactsDir, 'review-card-failure.png');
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
    if (failureScreenshot) globalThis.console.error(`失败截图：${failureScreenshot}`);
    throw error;
  } finally {
    try {
      const listed = await bridgeRequest(bridge.baseUrl, sessionToken, '/agent-sessions', {
        method: 'GET'
      });
      const ids = new Set(
        (listed.payload?.sessions || []).map((item) => item && item.id).filter(Boolean)
      );
      if (sessionId) ids.add(sessionId);
      for (const id of ids) {
        await bridgeRequest(bridge.baseUrl, sessionToken, `/agent-sessions/${id}/stop`, {
          method: 'POST',
          body: {}
        }).catch(() => undefined);
      }
    } catch {
      // bridge may already be gone
    }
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
    `真实 bridge 批注与交付卡 E2E 失败：${error instanceof Error ? error.stack : String(error)}`
  );
  process.exitCode = 1;
}
