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
  waitForVisibleText,
  writeExecutable
} from './real-bridge-harness.mjs';

const FAKE_CLAUDE = `#!/usr/bin/env python3
import json, os, sys

def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\\n")
    sys.stdout.flush()

if "--version" in sys.argv[1:]:
    print("fake-claude 1.0")
    sys.exit(0)
if sys.argv[1:3] == ["auth", "status"]:
    print(json.dumps({"loggedIn": True}))
    sys.exit(0)

resume_id = ""
args = sys.argv[1:]
if "--resume" in args:
    idx = args.index("--resume")
    if idx + 1 < len(args):
        resume_id = str(args[idx + 1])
session_id = resume_id or ("fake-session-" + os.urandom(4).hex())
init_done = False
waiting = None
perm_count = 0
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
        if not init_done:
            init_done = True
            emit({"type": "system", "subtype": "init", "session_id": session_id,
                  "cwd": os.getcwd(), "tools": ["Bash", "Read", "Edit", "Write"]})
        emit({"type": "assistant", "message": {"role": "assistant", "content": [
            {"type": "text", "text": "开始处理：" + text[:80]}]}})
        if "APPROVE" in text:
            perm_count += 1
            emit({"type": "assistant", "message": {"role": "assistant", "content": [
                {"type": "tool_use", "id": "tool-1", "name": "Bash",
                 "input": {"command": "echo approved-test > approved.txt"}}]}})
            emit({"type": "control_request", "request_id": "req-%d" % perm_count, "request": {
                "subtype": "can_use_tool", "tool_name": "Bash", "display_name": "Bash",
                "input": {"command": "echo approved-test > approved.txt"},
                "description": "Needs You E2E 审批测试"}})
            waiting = text
        else:
            with open(os.path.join(os.getcwd(), "notes.txt"), "a", encoding="utf-8") as fh:
                fh.write(text + "\\n")
            emit({"type": "assistant", "message": {"role": "assistant", "content": [
                {"type": "text", "text": "已完成：" + text[:80]}]}})
            emit({"type": "result", "subtype": "success", "is_error": False,
                  "session_id": session_id, "duration_ms": 12,
                  "total_cost_usd": 0.002, "result": "已完成"})
    elif typ == "control_response":
        if waiting is not None:
            resp = (obj.get("response") or {}).get("response") or {}
            behavior = resp.get("behavior")
            if behavior == "allow":
                with open(os.path.join(os.getcwd(), "approved.txt"), "w", encoding="utf-8") as fh:
                    fh.write("approved-test\\n")
            emit({"type": "user", "message": {"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": "tool-1",
                 "content": "命令已执行" if behavior == "allow" else "用户拒绝",
                 "is_error": behavior != "allow"}]}})
            emit({"type": "assistant", "message": {"role": "assistant", "content": [
                {"type": "text", "text": "审批结果：" + str(behavior)}]}})
            emit({"type": "result", "subtype": "success", "is_error": False,
                  "session_id": session_id, "duration_ms": 5,
                  "total_cost_usd": 0.001, "result": "审批完成"})
            waiting = None
    elif typ == "control_request":
        req = obj.get("request") or {}
        if req.get("subtype") == "interrupt":
            emit({"type": "result", "subtype": "error_during_execution", "is_error": True,
                  "session_id": session_id, "duration_ms": 20,
                  "total_cost_usd": 0.001, "result": "已打断"})
`;

const FAKE_CODEX = `#!/usr/bin/env python3
import os, sys

args = sys.argv[1:]
if "--version" in args or "exec" not in args:
    print("fake-codex 1.0")
    raise SystemExit(0)

state_dir = os.environ.get("BRIDGE_STATE_DIR") or os.getcwd()
marker = os.path.join(state_dir, "needs-you-first-failed.marker")
if not os.path.exists(marker):
    with open(marker, "w", encoding="utf-8") as fh:
        fh.write("first attempt fails\\n")
    sys.stderr.write("Needs You E2E: first worker attempt expected failure\\n")
    raise SystemExit(9)

with open(os.path.join(os.getcwd(), "needs-you-retry.txt"), "w", encoding="utf-8") as fh:
    fh.write("retry ok\\n")
print("Needs You E2E: retry worker completed", flush=True)
raise SystemExit(0)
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

async function main() {
  const chrome = findChromium();
  if (!chrome) {
    globalThis.console.log(
      'SKIP 真实 bridge Needs You E2E：未找到可执行的 Chromium/chrome-headless-shell。'
    );
    return;
  }
  runBuild();

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-needs-you-e2e-'));
  const stateDir = path.join(tempRoot, 'state');
  const binDir = path.join(tempRoot, 'bin');
  const repoDir = path.join(tempRoot, 'repo');
  const providersFile = path.join(tempRoot, 'providers.empty.json');
  const artifactsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-needs-you-e2e-shots-'));
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(stateDir, 0o700);
  fs.mkdirSync(binDir, { recursive: true });
  const fakeClaude = path.join(binDir, 'claude');
  const fakeCodex = path.join(binDir, 'codex');
  writeExecutable(fakeClaude, FAKE_CLAUDE);
  writeExecutable(fakeCodex, FAKE_CODEX);
  fs.writeFileSync(providersFile, '{}\n', { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(providersFile, 0o600);
  makeGitRepo(repoDir);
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
    AO_WORKFLOWS_AUTOTICK: '1',
    AO_WORKFLOWS_TICK_INTERVAL: '0.05'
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

  try {
    bridge = await startBridge({ port: bridgePort, env: bridgeEnv });
    server = await startServe({ port: servePort, env: serveEnv });

    const workspaceResult = await bridgeRequest(bridge.baseUrl, sessionToken, '/code/workspaces', {
      method: 'POST',
      body: { path: repoDir, name: 'Needs You E2E 仓库' }
    });
    assert.equal(workspaceResult.status, 201, bridgeFailure('创建临时工作区', workspaceResult));
    const workspaceId = workspaceResult.payload.workspace?.id;
    assert.ok(workspaceId, '创建临时工作区未返回 workspaceId');

    globalThis.console.log('制造 ① 工作流 pending ask');
    const workflowCreate = await bridgeRequest(bridge.baseUrl, sessionToken, '/workflows', {
      method: 'POST',
      body: {
        name: 'Needs You E2E 审批工作流',
        workspace: repoDir,
        steps: [
          {
            id: 'approve',
            type: 'ask',
            question: '批准 Needs You E2E 发布？',
            options: ['批准', '拒绝'],
            requiredReason: true
          }
        ]
      }
    });
    assert.equal(workflowCreate.status, 201, bridgeFailure('创建工作流定义', workflowCreate));
    const workflowId = workflowCreate.payload.workflow?.id;
    assert.ok(workflowId, '创建工作流未返回 workflow.id');
    const workflowStart = await bridgeRequest(
      bridge.baseUrl,
      sessionToken,
      `/workflows/${encodeURIComponent(workflowId)}/start`,
      { method: 'POST', body: {} }
    );
    assert.ok(
      workflowStart.status === 201 || workflowStart.status === 200,
      bridgeFailure('启动工作流', workflowStart)
    );
    const workflowRunId = workflowStart.payload.run?.id;
    assert.ok(workflowRunId, '启动工作流未返回 run.id');
    const ask = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      '/workflows/asks',
      (payload) => (payload.asks || []).find((row) => row.runId === workflowRunId) || null,
      '工作流进入待回答 ask',
      30_000
    );
    assert.ok(ask?.id, '待回答工作流 ask 缺少 id');
    assert.match(ask.question, /批准 Needs You E2E 发布？/);

    globalThis.console.log('制造 ② 失败 Worker');
    const workerCmd = `${shellQuote(fakeCodex)} exec --sandbox workspace-write "$AGENT_OFFICE_PROMPT"`;
    const workerRunResult = await bridgeRequest(
      bridge.baseUrl,
      sessionToken,
      '/orchestration/runs',
      {
        method: 'POST',
        body: {
          objective: 'Needs You E2E 失败 Worker',
          workspaceId,
          agentCmd: workerCmd,
          agentName: 'needs-you-e2e-worker',
          permissionMode: 'auto-edits',
          concurrency: 1
        }
      }
    );
    assert.equal(
      workerRunResult.status,
      201,
      bridgeFailure('创建失败 Worker 运行', workerRunResult)
    );
    const workerRunId = workerRunResult.payload.run?.id;
    assert.ok(workerRunId, '创建失败 Worker 运行未返回 run.id');
    const workerTaskResult = await bridgeRequest(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(workerRunId)}/tasks`,
      {
        method: 'POST',
        body: {
          title: 'Needs You E2E 失败任务',
          spec: '首次 Worker 运行预期失败，用于统一 Needs You 失败项。'
        }
      }
    );
    assert.equal(
      workerTaskResult.status,
      201,
      bridgeFailure('创建失败 Worker 任务', workerTaskResult)
    );
    const workerTaskId = workerTaskResult.payload.task?.id;
    assert.ok(workerTaskId, '创建失败 Worker 任务未返回 task.id');
    const workerDispatchResult = await bridgeRequest(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/tasks/${encodeURIComponent(workerTaskId)}/dispatch`,
      { method: 'POST', body: {} }
    );
    assert.equal(
      workerDispatchResult.status,
      201,
      bridgeFailure('派发失败 Worker', workerDispatchResult)
    );
    const firstDispatchId = workerDispatchResult.payload.dispatch?.id;
    assert.ok(firstDispatchId, '派发失败 Worker 未返回 dispatch.id');
    const failedDispatch = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(workerRunId)}/transcript`,
      (payload) =>
        (payload.dispatches || []).find(
          (row) => row.id === firstDispatchId && row.status === 'failed'
        ) || null,
      '首次 Worker 真实失败',
      45_000
    );
    assert.ok(failedDispatch.error, '失败 Worker 缺少 error 信息');

    globalThis.console.log('制造 ③ 主会话审批权限');
    const sessionResult = await bridgeRequest(bridge.baseUrl, sessionToken, '/agent-sessions', {
      method: 'POST',
      body: {
        workspaceId,
        agentKind: 'claude',
        title: 'Needs You E2E 审批会话',
        permissionMode: 'supervised'
      }
    });
    assert.equal(sessionResult.status, 201, bridgeFailure('创建主会话', sessionResult));
    sessionId = sessionResult.payload.session?.id;
    assert.ok(sessionId, '创建主会话未返回 session.id');
    const messageResult = await bridgeRequest(
      bridge.baseUrl,
      sessionToken,
      `/agent-sessions/${encodeURIComponent(sessionId)}/messages`,
      { method: 'POST', body: { text: 'APPROVE needs-you-e2e permission', mode: 'immediate' } }
    );
    assert.ok(
      messageResult.status >= 200 && messageResult.status < 300,
      bridgeFailure('发送主会话消息触发审批', messageResult)
    );

    const needsYouPayload = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      '/extensions/needs-you',
      (payload) => {
        if (payload.counts?.total !== 3) return null;
        const kinds = new Set((payload.items || []).map((item) => item.kind));
        return kinds.has('permission') && kinds.has('workflow_ask') && kinds.has('dispatch_failed')
          ? payload
          : null;
      },
      '统一 Needs You 返回 3 类待处理',
      45_000
    );
    const permissionItem = needsYouPayload.items.find((item) => item.kind === 'permission');
    const workflowAskItem = needsYouPayload.items.find((item) => item.kind === 'workflow_ask');
    const failedItem = needsYouPayload.items.find((item) => item.kind === 'dispatch_failed');
    assert.ok(permissionItem?.id, '统一 Needs You 缺少 permission 项');
    assert.ok(workflowAskItem?.id, '统一 Needs You 缺少 workflow_ask 项');
    assert.ok(failedItem?.id, '统一 Needs You 缺少 dispatch_failed 项');
    const permissionRequestId = String(permissionItem.deepLink?.requestId || 'req-1');
    assert.equal(permissionItem.deepLink?.sessionId, sessionId);
    assert.equal(failedItem.deepLink?.dispatchId, firstDispatchId);
    assert.equal(failedItem.deepLink?.taskId, workerTaskId);
    assert.equal(workflowAskItem.id, `workflow_ask:${ask.id}`);
    assert.equal(workflowAskItem.deepLink?.workflowRunId, workflowRunId);
    assert.equal(failedItem.deepLink?.view, 'worktrees');
    assert.equal(permissionItem.deepLink?.view, 'main');
    assert.equal(workflowAskItem.deepLink?.view, 'workflows');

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

    globalThis.console.log('打开工作台：顶栏显示「需要你处理（3 项）」');
    await page.goto(serverUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await waitForVisibleText(page.getByTestId('workspace-shell'), '工作区壳层');
    const headerNeedsYou3 = page
      .locator('[data-testid="open-needsyou"][aria-label="需要你处理（3 项）"]')
      .first();
    await headerNeedsYou3.waitFor({ state: 'visible', timeout: 20_000 });
    await waitForVisibleText(page.getByTestId('needsyou-badge'), '顶栏 Needs You 徽标');
    assert.equal((await page.getByTestId('needsyou-badge').first().innerText()).trim(), '3');

    globalThis.console.log('打开统一收件箱：三类分区、徽标、未读、已读与静音');
    await page.getByTestId('open-needsyou').first().click();
    const inbox = page.getByTestId('needsyou-modal');
    await inbox.waitFor({ state: 'visible', timeout: 10_000 });
    await waitForVisibleText(page.getByTestId('needs-you-toolbar'), '统一收件箱工具条');
    for (const kind of ['permission', 'dispatch_failed', 'workflow_ask']) {
      await waitForVisibleText(page.getByTestId(`needs-you-group-${kind}`), `${kind} 分区`);
    }
    const permissionRow = page.getByTestId(`needs-you-item-${permissionItem.id}`);
    const failedRow = page.getByTestId(`needs-you-item-${failedItem.id}`);
    const workflowRow = page.getByTestId(`needs-you-item-${workflowAskItem.id}`);
    await waitForVisibleText(permissionRow, '主会话审批条目');
    await waitForVisibleText(failedRow, 'Worker 失败条目');
    await waitForVisibleText(workflowRow, '工作流提问条目');
    assert.match(await permissionRow.innerText(), /主会话需要确认：Bash/);
    assert.match(await failedRow.innerText(), /Worker 失败：Needs You E2E 失败任务/);
    assert.match(await workflowRow.innerText(), /工作流需要回答：Needs You E2E 审批工作流/);
    assert.match(await permissionRow.getByTestId('needs-you-item-badge').innerText(), /审批/);
    assert.match(await failedRow.getByTestId('needs-you-item-badge').innerText(), /失败/);
    assert.match(await workflowRow.getByTestId('needs-you-item-badge').innerText(), /工作流/);
    assert.match(await page.getByTestId('needs-you-toolbar').innerText(), /共 3 项 · 3 项未读/);
    for (const item of [permissionItem, failedItem, workflowAskItem]) {
      await waitForVisibleText(
        page.getByTestId(`needs-you-item-unread-${item.id}`),
        `${item.id} 未读圆点`
      );
    }

    await page.getByTestId('needs-you-mark-all-read').click();
    await page.waitForFunction(
      (expected) => {
        try {
          const raw = globalThis.localStorage.getItem('agent-office.needs-you-seen.v1');
          const list = raw ? JSON.parse(raw) : [];
          return Array.isArray(list) && expected.every((id) => list.includes(id));
        } catch {
          return false;
        }
      },
      [permissionItem.id, failedItem.id, workflowAskItem.id],
      { timeout: 5_000 }
    );
    await page.waitForFunction(
      () => !globalThis.document.querySelector('[data-testid^="needs-you-item-unread-"]'),
      null,
      { timeout: 5_000 }
    );
    assert.equal(await page.getByTestId('needs-you-mark-all-read').isDisabled(), true);

    const muteToggle = page.getByTestId('needs-you-mute-toggle');
    await muteToggle.click();
    assert.equal(await muteToggle.getAttribute('aria-pressed'), 'true');
    assert.match(await muteToggle.innerText(), /已静音/);
    assert.equal(
      await page.evaluate(() => globalThis.localStorage.getItem('agent-office.needs-you-mute.v1')),
      '1'
    );
    await muteToggle.click();
    assert.equal(await muteToggle.getAttribute('aria-pressed'), 'false');
    assert.equal(
      await page.evaluate(() => globalThis.localStorage.getItem('agent-office.needs-you-mute.v1')),
      null
    );

    globalThis.console.log('390px 统一收件箱无横向溢出');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    const narrowLayout = await page.evaluate(() => {
      const doc = globalThis.document;
      const dialog = doc.querySelector('[data-testid="needsyou-modal"]');
      const rect = dialog ? dialog.getBoundingClientRect() : null;
      return {
        innerWidth: globalThis.window.innerWidth,
        scrollWidth: doc.documentElement.scrollWidth,
        left: rect ? rect.left : -1,
        right: rect ? rect.right : -1
      };
    });
    assert.ok(
      narrowLayout.scrollWidth <= narrowLayout.innerWidth + 1,
      `390px 收件箱横向溢出：${JSON.stringify(narrowLayout)}`
    );
    assert.ok(
      narrowLayout.left >= -1 && narrowLayout.right <= narrowLayout.innerWidth + 1,
      `390px 收件箱弹窗超出视口：${JSON.stringify(narrowLayout)}`
    );
    await page.screenshot({ path: path.join(artifactsDir, 'needs-you-inbox-390.png') });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.waitForTimeout(300);

    globalThis.console.log('处理 ① 主会话审批：深链跳转主会话并允许');
    await page.getByTestId(`needs-you-item-action-${permissionItem.id}`).click();
    await inbox.waitFor({ state: 'hidden', timeout: 8_000 });
    await page.waitForFunction(
      (expectedSession) => {
        try {
          const params = new URL(globalThis.window.location.href).searchParams;
          return (
            params.get('session') === expectedSession &&
            globalThis.localStorage.getItem('agent-office.main-session.selected') ===
              expectedSession
          );
        } catch {
          return false;
        }
      },
      sessionId,
      { timeout: 8_000 }
    );
    const mainView = page.getByTestId('main-session-view');
    await mainView.waitFor({ state: 'visible', timeout: 20_000 });
    const allowButton = page.getByTestId(`permission-allow-${permissionRequestId}`);
    await allowButton.waitFor({ state: 'visible', timeout: 20_000 });
    await allowButton.click();
    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      '/extensions/needs-you',
      (payload) =>
        payload.counts?.total === 2 &&
        !(payload.items || []).some((item) => item.kind === 'permission')
          ? payload
          : null,
      '审批允许后 Needs You 降为 2 项',
      25_000
    );
    await waitForText(page.getByTestId('main-session-thread'), '审批结果：allow', '主会话审批结果');

    globalThis.console.log('处理 ② 工作流 ask：深链跳转工作流面板并回答');
    await page.getByTestId('open-needsyou').first().click();
    await inbox.waitFor({ state: 'visible', timeout: 10_000 });
    await waitForVisibleText(page.getByTestId('needs-you-group-workflow_ask'), '工作流提问分区');
    await waitForText(page.getByTestId('needs-you-toolbar'), '共 2 项', '收件箱刷新为 2 项');
    await page.waitForFunction(
      (testId) => !globalThis.document.querySelector(`[data-testid="${testId}"]`),
      `needs-you-item-${permissionItem.id}`,
      { timeout: 5_000 }
    );
    await page.getByTestId(`needs-you-item-action-${workflowAskItem.id}`).click();
    await inbox.waitFor({ state: 'hidden', timeout: 8_000 });
    const workflowsPanel = page.getByTestId('workflows-panel');
    await workflowsPanel.waitFor({ state: 'visible', timeout: 10_000 });
    const workflowAskCard = page.getByTestId(`workflow-ask-${ask.id}`);
    await workflowAskCard.waitFor({ state: 'visible', timeout: 15_000 });
    await page.getByTestId(`workflow-ask-option-${ask.id}`).selectOption('批准');
    await page.getByTestId(`workflow-ask-reason-${ask.id}`).fill('Needs You E2E 批准');
    await page.getByTestId(`workflow-ask-submit-${ask.id}`).click();
    await workflowAskCard.waitFor({ state: 'detached', timeout: 15_000 });
    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      '/extensions/needs-you',
      (payload) =>
        payload.counts?.total === 1 &&
        (payload.items || []).length === 1 &&
        payload.items[0]?.kind === 'dispatch_failed'
          ? payload
          : null,
      '工作流回答后 Needs You 降为 1 项',
      20_000
    );
    await page.getByTestId('workflows-close').click();
    await workflowsPanel.waitFor({ state: 'hidden', timeout: 5_000 });

    globalThis.console.log('处理 ③ 失败 Worker：深链跳转工作树看板并重试/验收');
    await page.getByTestId('open-needsyou').first().click();
    await inbox.waitFor({ state: 'visible', timeout: 10_000 });
    await waitForText(page.getByTestId('needs-you-toolbar'), '共 1 项', '收件箱刷新为 1 项');
    await waitForVisibleText(
      page.getByTestId('needs-you-group-dispatch_failed'),
      'Worker 失败分区'
    );
    await page.getByTestId(`needs-you-item-action-${failedItem.id}`).click();
    await inbox.waitFor({ state: 'hidden', timeout: 8_000 });
    const worktreeBoard = page.getByTestId('worktree-board');
    await worktreeBoard.waitFor({ state: 'visible', timeout: 10_000 });

    const retryResult = await bridgeRequest(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/dispatches/${encodeURIComponent(firstDispatchId)}/retry`,
      { method: 'POST', body: {} }
    );
    assert.equal(retryResult.status, 201, bridgeFailure('重试失败 Worker', retryResult));
    const retryDispatchId = retryResult.payload.dispatch?.id;
    assert.ok(retryDispatchId, '重试未返回新 dispatch.id');
    assert.notEqual(retryDispatchId, firstDispatchId, '重试未创建新的 dispatch');
    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(workerRunId)}/transcript`,
      (payload) =>
        (payload.dispatches || []).find(
          (row) => row.id === retryDispatchId && row.status === 'completed'
        ) || null,
      '重试 Worker 完成',
      45_000
    );
    const acceptResult = await bridgeRequest(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/tasks/${encodeURIComponent(workerTaskId)}/accept`,
      {
        method: 'POST',
        body: { dispatchId: retryDispatchId, note: 'Needs You E2E 重试验收' }
      }
    );
    assert.equal(acceptResult.status, 200, bridgeFailure('验收重试 Worker', acceptResult));
    assert.equal(acceptResult.payload.task?.status, 'done');
    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      '/extensions/needs-you',
      (payload) => (payload.counts?.total === 0 ? payload : null),
      '处理完全部事项后 Needs You 归零',
      25_000
    );
    if (await page.getByTestId('worktree-close').count()) {
      await page.getByTestId('worktree-close').click();
      await worktreeBoard.waitFor({ state: 'hidden', timeout: 5_000 });
    }

    globalThis.console.log('等待 10s 轮询把顶栏计数归 0 并确认空收件箱');
    const headerNeedsYou0 = page
      .locator('[data-testid="open-needsyou"][aria-label="需要你处理"]')
      .first();
    await headerNeedsYou0.waitFor({ state: 'visible', timeout: 20_000 });
    assert.equal(await page.getByTestId('needsyou-badge').count(), 0);
    await page.getByTestId('open-needsyou').first().click();
    await inbox.waitFor({ state: 'visible', timeout: 10_000 });
    await waitForVisibleText(page.getByTestId('needs-you-empty'), '空收件箱');
    await waitForText(
      page.getByTestId('needs-you-empty'),
      '现在没有需要你处理的事项',
      '空收件箱文案'
    );
    await page.getByTestId('needsyou-close').click();
    await inbox.waitFor({ state: 'hidden', timeout: 5_000 });

    globalThis.console.log('390px 主页面无横向溢出');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    const finalLayout = await page.evaluate(() => ({
      innerWidth: globalThis.window.innerWidth,
      scrollWidth: globalThis.document.documentElement.scrollWidth
    }));
    assert.ok(
      finalLayout.scrollWidth <= finalLayout.innerWidth + 1,
      `390px 横向溢出：${JSON.stringify(finalLayout)}`
    );
    await page.screenshot({ path: path.join(artifactsDir, 'needs-you-390.png') });

    const needsYouCalls = observed.filter(
      (item) =>
        item.method === 'GET' && item.pathname === '/extensions/needs-you' && item.status === 200
    );
    assert.ok(
      needsYouCalls.length >= 4,
      `页面未轮询/刷新 /extensions/needs-you：${needsYouCalls.length}`
    );
    assert.ok(
      observed.some(
        (item) =>
          item.method === 'POST' &&
          item.pathname ===
            `/agent-sessions/${encodeURIComponent(sessionId)}/permissions/${encodeURIComponent(permissionRequestId)}` &&
          item.status === 200
      ),
      '主会话审批未通过真实 bridge 提交'
    );
    assert.ok(
      observed.some(
        (item) =>
          item.method === 'POST' &&
          item.pathname ===
            `/workflows/runs/${encodeURIComponent(workflowRunId)}/ask/approve/resolve` &&
          item.status === 200
      ),
      '工作流 ask 未通过真实 bridge 提交'
    );
    assert.deepEqual(pageErrors, [], `页面未捕获错误：${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `控制台错误：${consoleErrors.join(' | ')}`);

    globalThis.console.log('真实 bridge Needs You E2E 通过：');
    globalThis.console.log(
      '  - 主会话审批 + 工作流 ask + 失败 Worker 同时存在 → 顶栏「需要你处理（3 项）」'
    );
    globalThis.console.log(
      '  - 统一收件箱展示 3 类分区/徽标/未读；全部已读与静音写入 localStorage'
    );
    globalThis.console.log(
      '  - 深链跳转主会话/工作流/工作树；审批允许、ask 回答、失败重试验收后 10s 轮询归 0'
    );
    globalThis.console.log('  - 390px 无横向溢出、零控制台/页面错误');
    globalThis.console.log(`截图目录：${artifactsDir}`);
  } catch (error) {
    if (page && !page.isClosed()) {
      failureScreenshot = path.join(artifactsDir, 'needs-you-failure.png');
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
    `真实 bridge Needs You E2E 失败：${error instanceof Error ? error.stack : String(error)}`
  );
  process.exitCode = 1;
}
