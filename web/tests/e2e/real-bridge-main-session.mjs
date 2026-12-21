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
  runBuild,
  startBridge,
  startServe,
  stopProcess,
  stopTrackedRunners
} from './real-bridge-harness.mjs';

const FAKE_CLAUDE = `#!/usr/bin/env python3
import json, os, sys, time

def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\\n")
    sys.stdout.flush()

if "--version" in sys.argv[1:]:
    print("fake-claude 1.0")
    sys.exit(0)
if sys.argv[1:3] == ["auth", "status"]:
    print(json.dumps({"loggedIn": True}))
    sys.exit(0)
if "-p" in sys.argv[1:] and "--input-format" not in sys.argv[1:]:
    import urllib.request
    worker_args = sys.argv[1:]
    prompt = worker_args[worker_args.index("-p") + 1] if worker_args.index("-p") + 1 < len(worker_args) else ""
    base = os.environ.get("AGENT_OFFICE_BRIDGE_URL", "")
    dispatch_id = os.environ.get("AGENT_OFFICE_ORCH_DISPATCH", "")
    orch_token = os.environ.get("AGENT_OFFICE_ORCH_TOKEN", "")
    def worker_post(path, payload, timeout=10):
        req = urllib.request.Request(base + path,
            data=json.dumps(payload).encode("utf-8"), method="POST",
            headers={"Content-Type": "application/json",
                     "X-Orchestration-Token": orch_token})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except Exception as exc:
            return {"error": str(exc)}
    print("Worker 开始处理任务", flush=True)
    worker_post("/orchestration/dispatches/%s/tool" % dispatch_id,
                {"tool": "Read", "args": {"path": "README.md"}, "result": "读取说明"})
    answer = "直接完成"
    if "WORKER_ASK" in prompt:
        print("Worker 提问：要使用蓝色主题吗？", flush=True)
        reply = worker_post("/orchestration/dispatches/%s/ask" % dispatch_id,
                            {"question": "要使用蓝色主题吗？",
                             "options": ["蓝色", "红色"], "waitSeconds": 30}, timeout=40)
        answer = str(reply.get("answer") or "蓝色")
    with open(os.path.join(os.getcwd(), "worker-result.txt"), "w", encoding="utf-8") as fh:
        fh.write("answer=" + answer)
    worker_post("/orchestration/dispatches/%s/tool" % dispatch_id,
                {"tool": "Write", "args": {"path": "worker-result.txt"},
                 "result": "已写入 worker-result.txt"})
    print("Worker 完成：answer=" + answer, flush=True)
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
                "description": "写入测试文件"}})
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

async function waitForText(locator, text, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  let last = '';
  while (Date.now() < deadline) {
    last = await locator.innerText().catch(() => '');
    if (last.includes(text)) return;
    await new Promise((resolve) => globalThis.setTimeout(resolve, 120));
  }
  throw new Error(`等待文本「${text}」超时；当前内容：${last.slice(0, 400)}`);
}

async function main() {
  const chrome = findChromium();
  if (!chrome) {
    globalThis.console.log(
      'SKIP 真实 bridge 主会话 E2E：未找到可执行的 Chromium/chrome-headless-shell。'
    );
    return;
  }
  runBuild();

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-main-session-e2e-'));
  const stateDir = path.join(tempRoot, 'state');
  const binDir = path.join(tempRoot, 'bin');
  const repoDir = path.join(tempRoot, 'repo');
  const providersFile = path.join(tempRoot, 'providers.empty.json');
  const artifactsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-main-session-e2e-shots-'));
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(stateDir, 0o700);
  fs.mkdirSync(binDir, { recursive: true });
  const fakeClaude = path.join(binDir, 'claude');
  fs.writeFileSync(fakeClaude, FAKE_CLAUDE, { encoding: 'utf8', mode: 0o755 });
  fs.chmodSync(fakeClaude, 0o755);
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
  let sessionId = '';

  try {
    bridge = await startBridge({ port: bridgePort, env: bridgeEnv });
    server = await startServe({ port: servePort, env: serveEnv });

    const workspaceResult = await bridgeRequest(bridge.baseUrl, sessionToken, '/code/workspaces', {
      method: 'POST',
      body: { path: repoDir, name: '主会话 E2E 仓库' }
    });
    assert.equal(
      workspaceResult.status,
      201,
      bridgeFailure('创建临时主会话工作区', workspaceResult)
    );
    const workspaceId = workspaceResult.payload.workspace?.id;
    assert.ok(workspaceId, '未返回 workspaceId');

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

    globalThis.console.log('打开全新工作台（无运行）→ 主会话 Onboarding');
    await page.goto(serverUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    const root = page.getByTestId('main-session-root');
    await root.waitFor({ state: 'visible', timeout: 20_000 });
    const onboarding = page.getByTestId('main-session-onboarding');
    await onboarding.waitFor({ state: 'visible', timeout: 15_000 });
    const workspaceSelect = page.getByTestId('main-session-workspace');
    const currentWorkspace = await workspaceSelect.inputValue();
    if (currentWorkspace !== workspaceId) {
      await workspaceSelect.selectOption(workspaceId);
    }
    const claudeCard = page.getByTestId('main-session-agent-claude');
    if (await claudeCard.count()) {
      await claudeCard.first().click();
    }
    await page.getByTestId('main-session-advanced').locator('summary').click();
    await page.getByTestId('main-session-title').fill('浏览器主会话');
    const permissionSelect = page.getByTestId('main-session-permission');
    if ((await permissionSelect.locator('option').count()) > 1) {
      await permissionSelect.selectOption('supervised');
    }
    await page.screenshot({ path: path.join(artifactsDir, 'main-session-onboarding-1440.png') });

    globalThis.console.log('设置面板：检测 Agent 与 Provider 列表');
    await page.getByTestId('main-session-onboarding-setup').click();
    const setupModal = page.getByTestId('main-session-setup-modal');
    await setupModal.waitFor({ state: 'visible', timeout: 10_000 });
    await waitForText(setupModal, 'Claude Code', 10_000);
    await waitForText(setupModal, 'Claude', 10_000);
    const agentState = page.getByTestId('setup-agent-state-claude');
    await agentState.waitFor({ state: 'visible', timeout: 10_000 });
    await waitForText(agentState, '已就绪', 10_000);
    await page.screenshot({ path: path.join(artifactsDir, 'main-session-setup-1440.png') });
    await page.getByTestId('setup-close').click();
    await setupModal.waitFor({ state: 'hidden', timeout: 5000 });

    globalThis.console.log('用快捷模板 + 第一句话一步创建主会话');
    await page.getByTestId('main-session-prompt-bug').click();
    const initialPrompt = page.getByTestId('main-session-initial-prompt');
    assert.match(await initialPrompt.inputValue(), /修复/);
    await initialPrompt.fill('浏览器测试消息');
    await page.getByTestId('main-session-create').click();
    const view = page.getByTestId('main-session-view');
    await view.waitFor({ state: 'visible', timeout: 20_000 });
    const input = page.getByTestId('main-session-composer-input');
    await input.waitFor({ state: 'visible', timeout: 10_000 });
    await waitForText(page.getByTestId('main-session-thread'), '已完成：浏览器测试消息');
    await waitForText(page.getByTestId('main-session-status'), '空闲', 10_000);

    const listItem = page.locator('[data-testid^="main-session-list-item-"]').first();
    await listItem.waitFor({ state: 'visible', timeout: 10_000 });
    const uiSessionId = String((await listItem.getAttribute('data-testid')) || '').replace(
      'main-session-list-item-',
      ''
    );
    assert.ok(uiSessionId, '会话列表项缺少会话 ID');

    globalThis.console.log('会话中心：搜索、重命名');
    const searchInput = page.getByTestId('main-session-search');
    await searchInput.fill('zzz-没有这个会话');
    await page.getByTestId('main-session-list-empty').waitFor({ state: 'visible', timeout: 5000 });
    await page.getByTestId('main-session-search-clear').click();
    await page.getByTestId(`main-session-list-item-${uiSessionId}`).waitFor({ state: 'visible' });
    await page.getByTestId(`main-session-item-menu-${uiSessionId}`).click();
    await page.getByTestId(`main-session-rename-${uiSessionId}`).click();
    await page.getByTestId(`main-session-rename-input-${uiSessionId}`).fill('浏览器主会话·改名');
    await page.getByTestId(`main-session-rename-save-${uiSessionId}`).click();
    await waitForText(page.getByTestId('main-session-view').locator('h1'), '浏览器主会话·改名');

    globalThis.console.log('任务与活动抽屉：显示绑定 Run，新建 Run 带入会话绑定');
    const boundRun = await bridgeRequest(bridge.baseUrl, sessionToken, '/orchestration/runs', {
      method: 'POST',
      headers: { Origin: new URL(serverUrl).origin },
      body: {
        objective: 'E2E 主会话绑定 Run',
        workspaceId,
        mainSessionId: uiSessionId,
        workerCmd: 'true',
        agentName: 'E2E Worker',
        permissionMode: 'auto-edits',
        concurrency: 1
      }
    });
    assert.equal(boundRun.status, 201, bridgeFailure('创建绑定 Run', boundRun));
    await page.getByTestId('main-session-work-toggle').click();
    const workPanel = page.getByTestId('main-session-work-panel');
    await workPanel.waitFor({ state: 'visible', timeout: 10_000 });
    await waitForText(workPanel, 'E2E 主会话绑定 Run', 10_000);
    await page.screenshot({ path: path.join(artifactsDir, 'main-session-work-panel-1440.png') });
    await page.getByTestId('main-session-work-create-run').click();
    const boundNewRun = page.getByTestId('new-run-modal');
    await boundNewRun.waitFor({ state: 'visible', timeout: 10_000 });
    await page.getByTestId('new-run-close').click();
    await boundNewRun.waitFor({ state: 'hidden', timeout: 5000 });
    await page.getByTestId('main-session-work-close').click();
    await workPanel.waitFor({ state: 'hidden', timeout: 5000 });

    globalThis.console.log('审批卡：风险标识、作用域、允许一次与按项目始终允许');
    await input.fill('APPROVE browser write');
    await page.getByTestId('main-session-composer-send').click();
    const allowButton = page.getByTestId('permission-allow-req-1');
    await allowButton.waitFor({ state: 'visible', timeout: 15_000 });
    await waitForText(page.getByTestId('permission-risk-req-1'), '中风险', 10_000);
    await page.screenshot({ path: path.join(artifactsDir, 'main-session-permission-1440.png') });
    await allowButton.click();
    await waitForText(page.getByTestId('main-session-thread'), '审批结果：allow');
    await waitForText(page.getByTestId('main-session-thread'), '命令已执行', 10_000);
    await waitForText(page.getByTestId('main-session-status'), '空闲', 10_000);

    await input.fill('APPROVE second write');
    await page.getByTestId('main-session-composer-send').click();
    const scopeSelect = page.getByTestId('permission-scope-req-2');
    await scopeSelect.waitFor({ state: 'visible', timeout: 15_000 });
    await scopeSelect.selectOption('project');
    await page.getByTestId('permission-allow-always-req-2').click();
    await page.waitForFunction(
      () =>
        globalThis.document
          .querySelector('[data-testid="permission-card-req-2"]')
          ?.getAttribute('data-resolved') === 'true',
      null,
      { timeout: 15_000 }
    );
    await waitForText(page.getByTestId('main-session-status'), '空闲', 10_000);

    globalThis.console.log('权限规则与审计：查看项目规则、撤销、查看审计链');
    await page.getByTestId('main-session-permissions-open').click();
    const policyModal = page.getByTestId('permission-policy-modal');
    await policyModal.waitFor({ state: 'visible', timeout: 10_000 });
    const revokeRule = policyModal.locator('[data-testid^="permission-rule-revoke-"]').first();
    await revokeRule.waitFor({ state: 'visible', timeout: 10_000 });
    await page.screenshot({ path: path.join(artifactsDir, 'main-session-permissions-1440.png') });
    await revokeRule.click();
    await page.waitForFunction(
      () => !globalThis.document.querySelector('[data-testid^="permission-rule-revoke-"]'),
      null,
      { timeout: 10_000 }
    );
    await page.getByTestId('permission-policy-close').click();
    await policyModal.waitFor({ state: 'hidden', timeout: 5000 });
    await page.getByTestId('main-session-audit-open').click();
    const auditPanel = page.getByTestId('permission-audit-panel');
    await auditPanel.waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForFunction(
      () =>
        globalThis.document.querySelectorAll('[data-testid^="permission-audit-entry-"]').length >=
        3,
      null,
      { timeout: 10_000 }
    );
    await page.screenshot({ path: path.join(artifactsDir, 'main-session-audit-1440.png') });
    await page.getByTestId('permission-audit-close').click();
    await auditPanel.waitFor({ state: 'hidden', timeout: 5000 });

    globalThis.console.log('改动面板：展示主会话工作区未提交改动');
    await page.getByTestId('main-session-diff-toggle').click();
    const diffPanel = page.getByTestId('main-session-diff-panel');
    await diffPanel.waitFor({ state: 'visible', timeout: 10_000 });
    await waitForText(diffPanel, 'notes.txt', 10_000);
    const diffText = await diffPanel.innerText();
    assert.ok(diffText.includes('notes.txt'), `diff 缺少 notes.txt：${diffText.slice(0, 300)}`);
    assert.ok(
      diffText.includes('approved.txt'),
      `diff 缺少 approved.txt：${diffText.slice(0, 300)}`
    );
    await page.screenshot({ path: path.join(artifactsDir, 'main-session-diff-1440.png') });
    await page.getByTestId('main-session-diff-toggle').click();

    globalThis.console.log('改动收口面板：检查点列表与提交');
    await page.getByTestId('main-session-changes-open').click();
    const changesModal = page.getByTestId('main-session-changes-modal');
    await changesModal.waitFor({ state: 'visible', timeout: 10_000 });
    await waitForText(changesModal, 'notes.txt', 10_000);
    await page.getByTestId('changes-commit-message').fill('test: e2e main session commit');
    await page.getByTestId('changes-commit-submit').click();
    const commitSuccess = page.getByTestId('changes-commit-success');
    await commitSuccess.waitFor({ state: 'visible', timeout: 15_000 });
    const commitText = await commitSuccess.innerText();
    assert.ok(
      commitText.includes('e2e main session commit'),
      `提交成功提示缺少说明：${commitText.slice(0, 200)}`
    );
    const checkpointsSection = await page.getByTestId('changes-checkpoints-section').innerText();
    assert.ok(checkpointsSection.length > 0, '检查点区域为空');
    await page.screenshot({ path: path.join(artifactsDir, 'main-session-changes-1440.png') });
    await page.getByTestId('changes-close').click();
    await changesModal.waitFor({ state: 'hidden', timeout: 5000 });

    globalThis.console.log('主会话直接派 Worker：派工 → 日志 → 提问回答 → 验收合入');
    await page.getByTestId('main-session-dispatch-open').click();
    const dispatchPanel = page.getByTestId('worker-dispatch-panel');
    await dispatchPanel.waitFor({ state: 'visible', timeout: 10_000 });
    const claudeAgent = dispatchPanel.getByTestId('worker-dispatch-agent-claude');
    await claudeAgent.waitFor({ state: 'visible', timeout: 15_000 });
    await claudeAgent.click();
    await dispatchPanel.getByTestId('worker-dispatch-title').fill('Worker 写结果文件');
    await dispatchPanel
      .getByTestId('worker-dispatch-spec')
      .fill('WORKER_ASK 请先询问主题，再在当前 worktree 写入 worker-result.txt');
    await page.screenshot({
      path: path.join(artifactsDir, 'main-session-worker-dispatch-1440.png')
    });
    await dispatchPanel.getByTestId('worker-dispatch-submit').click();
    const workerDrawer = page.getByTestId('worker-detail-drawer');
    await workerDrawer.waitFor({ state: 'visible', timeout: 20_000 });
    const gateCard = workerDrawer
      .locator('[data-testid^="worker-gate-"]')
      .filter({ has: page.locator('[data-testid^="worker-gate-submit-"]') })
      .first();
    await gateCard.waitFor({ state: 'visible', timeout: 30_000 });
    const gateTestId = (await gateCard.getAttribute('data-testid')) || '';
    const gateId = gateTestId.replace('worker-gate-', '');
    assert.ok(gateId, 'Worker 提问 gate id 缺失');
    await workerDrawer.getByTestId(`worker-gate-answer-${gateId}`).fill('蓝色');
    await workerDrawer.getByTestId(`worker-gate-submit-${gateId}`).click();
    await workerDrawer
      .getByTestId('worker-gate-success')
      .waitFor({ state: 'visible', timeout: 15_000 });
    await waitForText(workerDrawer.getByTestId('worker-detail-status'), '已完成', 30_000);
    const acceptPanel = workerDrawer.getByTestId('worker-accept-panel');
    await acceptPanel.waitFor({ state: 'visible', timeout: 15_000 });
    const workerLogList = workerDrawer.getByTestId('worker-log-list');
    await waitForText(workerLogList, 'Worker 提问', 15_000);
    await workerDrawer.getByTestId('worker-log-search').fill('Worker 完成');
    await waitForText(workerLogList, 'Worker 完成', 10_000);
    await workerDrawer.getByTestId('worker-log-search').fill('');
    await page.screenshot({
      path: path.join(artifactsDir, 'main-session-worker-detail-1440.png')
    });
    await workerDrawer.getByTestId('worker-accept-submit').click();
    const acceptResult = workerDrawer.getByTestId('worker-accept-result');
    await acceptResult.waitFor({ state: 'visible', timeout: 30_000 });
    const acceptResultText = (await acceptResult.innerText()).trim();
    assert.ok(acceptResultText.includes('已合入'), `验收未合入：${acceptResultText}`);
    const mergedFile = path.join(repoDir, 'worker-result.txt');
    const mergeDeadline = Date.now() + 10_000;
    while (!fs.existsSync(mergedFile) && Date.now() < mergeDeadline) {
      await new Promise((resolve) => globalThis.setTimeout(resolve, 200));
    }
    assert.ok(fs.existsSync(mergedFile), 'worker-result.txt 未合入主仓库');
    assert.ok(
      fs.readFileSync(mergedFile, 'utf8').includes('answer=蓝色'),
      'Worker 回答未写入结果文件'
    );
    await page.screenshot({
      path: path.join(artifactsDir, 'main-session-worker-accepted-1440.png')
    });
    await workerDrawer.getByTestId('worker-detail-close').click();
    await workerDrawer.waitFor({ state: 'hidden', timeout: 5000 });
    const workerBar = page.getByTestId('main-session-worker-bar');
    await workerBar.waitFor({ state: 'visible', timeout: 10_000 });
    const workerBarText = (await workerBar.innerText()).replace(/\s+/g, ' ');
    assert.ok(
      workerBarText.includes('Worker 写结果文件'),
      `Worker 条缺少标题：${workerBarText.slice(0, 200)}`
    );

    globalThis.console.log('主会话文件面板：文件树、编辑保存与逐文件 diff');
    await page.getByTestId('main-session-files-open').click();
    const filesPanel = page.getByTestId('main-session-files-panel');
    await filesPanel.waitFor({ state: 'visible', timeout: 10_000 });
    const notesEntry = filesPanel.getByTestId('files-entry-notes.txt');
    await notesEntry.waitFor({ state: 'visible', timeout: 15_000 });
    await notesEntry.click();
    const filesEditor = filesPanel.getByTestId('files-editor');
    await filesEditor.waitFor({ state: 'visible', timeout: 10_000 });
    const notesBefore = await filesEditor.inputValue();
    assert.ok(
      notesBefore.includes('浏览器测试消息'),
      `编辑器未加载 notes.txt：${notesBefore.slice(0, 120)}`
    );
    await filesEditor.fill(`${notesBefore}\nFILES_EDIT_OK`);
    await filesPanel.getByTestId('files-editor-save').click();
    await filesPanel
      .getByTestId('files-editor-success')
      .waitFor({ state: 'visible', timeout: 15_000 });
    const notesOnDisk = fs.readFileSync(path.join(repoDir, 'notes.txt'), 'utf8');
    assert.ok(notesOnDisk.includes('FILES_EDIT_OK'), '文件保存未写入磁盘');
    await filesPanel.getByTestId('files-tab-changes').click();
    const changedNotes = filesPanel.getByTestId('files-changes-file-notes.txt');
    await changedNotes.waitFor({ state: 'visible', timeout: 10_000 });
    await changedNotes.click();
    const filePatch = filesPanel.getByTestId('files-changes-patch');
    await waitForText(filePatch, 'FILES_EDIT_OK', 10_000);
    await page.screenshot({ path: path.join(artifactsDir, 'main-session-files-1440.png') });
    await filesPanel.getByTestId('files-panel-close').click();
    await filesPanel.waitFor({ state: 'hidden', timeout: 5000 });

    globalThis.console.log('主会话终端面板：orca.yaml 命令按钮与交互输入');
    fs.writeFileSync(
      path.join(repoDir, 'orca.yaml'),
      'testCommand: echo E2E_TEST_OK\nrunCommand: echo E2E_RUN_OK\n',
      'utf8'
    );
    await page.getByTestId('main-session-terminal-open').click();
    const terminalPanel = page.getByTestId('main-session-terminal-panel');
    await terminalPanel.waitFor({ state: 'visible', timeout: 10_000 });
    const testCommandButton = terminalPanel.getByTestId('terminal-command-test');
    await testCommandButton.waitFor({ state: 'visible', timeout: 15_000 });
    await testCommandButton.click();
    const terminalOutput = terminalPanel.getByTestId('terminal-output');
    await waitForText(terminalOutput, 'E2E_TEST_OK', 25_000);
    const terminalInput = terminalPanel.getByTestId('terminal-input');
    await terminalInput.fill('echo E2E_INPUT_OK');
    await terminalPanel.getByTestId('terminal-send').click();
    await waitForText(terminalOutput, 'E2E_INPUT_OK', 20_000);
    await page.screenshot({ path: path.join(artifactsDir, 'main-session-terminal-1440.png') });
    await terminalPanel.getByTestId('terminal-panel-close').click();
    await terminalPanel.waitFor({ state: 'hidden', timeout: 5000 });

    globalThis.console.log('390px 布局无横向溢出');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(500);
    const layout = await page.evaluate(() => ({
      innerWidth: globalThis.window.innerWidth,
      scrollWidth: globalThis.document.documentElement.scrollWidth
    }));
    assert.ok(
      layout.scrollWidth <= layout.innerWidth + 1,
      `390px 横向溢出：${JSON.stringify(layout)}`
    );
    await page.screenshot({ path: path.join(artifactsDir, 'main-session-390.png') });
    await page.getByTestId('main-session-work-toggle').click();
    const narrowWorkPanel = page.getByTestId('main-session-work-panel');
    await narrowWorkPanel.waitFor({ state: 'visible', timeout: 5000 });
    await page.waitForTimeout(250);
    const narrowPanelLayout = await page.evaluate(() => ({
      innerWidth: globalThis.window.innerWidth,
      scrollWidth: globalThis.document.documentElement.scrollWidth
    }));
    assert.ok(
      narrowPanelLayout.scrollWidth <= narrowPanelLayout.innerWidth + 1,
      `390px 活动抽屉横向溢出：${JSON.stringify(narrowPanelLayout)}`
    );
    await page.screenshot({ path: path.join(artifactsDir, 'main-session-work-panel-390.png') });
    await page.getByTestId('main-session-work-close').click();
    await narrowWorkPanel.waitFor({ state: 'hidden', timeout: 5000 });
    const narrowWorkerCard = page.locator('[data-testid^="worker-card-disp-"]').first();
    await narrowWorkerCard.waitFor({ state: 'visible', timeout: 10_000 });
    await narrowWorkerCard.click();
    const narrowWorkerDrawer = page.getByTestId('worker-detail-drawer');
    await narrowWorkerDrawer.waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForTimeout(250);
    const narrowWorkerLayout = await page.evaluate(() => ({
      innerWidth: globalThis.window.innerWidth,
      scrollWidth: globalThis.document.documentElement.scrollWidth
    }));
    assert.ok(
      narrowWorkerLayout.scrollWidth <= narrowWorkerLayout.innerWidth + 1,
      `390px Worker 抽屉横向溢出：${JSON.stringify(narrowWorkerLayout)}`
    );
    await page.screenshot({
      path: path.join(artifactsDir, 'main-session-worker-detail-390.png')
    });
    await narrowWorkerDrawer.getByTestId('worker-detail-close').click();
    await narrowWorkerDrawer.waitFor({ state: 'hidden', timeout: 5000 });
    await page.setViewportSize({ width: 1440, height: 1000 });

    globalThis.console.log('停止会话：二次确认后状态变为已停止');
    const stopButton = page.getByTestId('main-session-stop');
    await stopButton.click();
    await stopButton.click();
    await waitForText(page.getByTestId('main-session-status'), '已停止', 15_000);

    globalThis.console.log('归档 / 取消归档：归档后只读，取消归档恢复输入');
    await page.getByTestId(`main-session-item-menu-${uiSessionId}`).click();
    await page.getByTestId(`main-session-archive-${uiSessionId}`).click();
    await page
      .getByTestId('main-session-onboarding')
      .waitFor({ state: 'visible', timeout: 10_000 });
    await page.getByTestId('main-session-archived-toggle').click();
    await page.getByTestId(`main-session-item-${uiSessionId}`).waitFor({ state: 'visible' });
    await page.getByTestId(`main-session-item-${uiSessionId}`).click();
    const archivedBadge = page.getByTestId('main-session-archived-badge');
    await archivedBadge.waitFor({ state: 'visible', timeout: 10_000 });
    await page.getByTestId('main-session-archived-note').waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId('main-session-composer').count(),
      0,
      '已归档会话不应显示可输入 Composer'
    );
    await page.getByTestId('main-session-unarchive').click();
    await archivedBadge.waitFor({ state: 'hidden', timeout: 10_000 });
    await page.getByTestId('main-session-composer').waitFor({ state: 'visible', timeout: 10_000 });

    const sessionsResult = await bridgeRequest(bridge.baseUrl, sessionToken, '/agent-sessions');
    assert.equal(sessionsResult.status, 200);
    const sessions = sessionsResult.payload.sessions || [];
    assert.equal(sessions.length, 1, `会话数量异常：${JSON.stringify(sessions.map((s) => s.id))}`);
    sessionId = sessions[0].id;
    assert.equal(sessions[0].workspaceId, workspaceId);
    assert.equal(sessions[0].status, 'stopped');
    assert.ok(
      observed.some(
        (item) =>
          item.method === 'POST' && item.pathname === '/agent-sessions' && item.status === 201
      ),
      '页面未通过真实 bridge 创建主会话'
    );
    assert.ok(
      observed.some(
        (item) =>
          item.method === 'POST' &&
          item.pathname === `/agent-sessions/${sessionId}/permissions/req-1` &&
          item.status === 200
      ),
      '页面未通过真实 bridge 提交审批'
    );
    assert.deepEqual(pageErrors, [], `页面未捕获错误：${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `控制台错误：${consoleErrors.join(' | ')}`);

    globalThis.console.log('真实 bridge 主会话 E2E 通过：');
    globalThis.console.log(
      '  - 全新/已有工作台默认进入主会话；Onboarding 快捷模板 + 第一句话一步创建'
    );
    globalThis.console.log('  - 对话流、工具调用、审批卡允许/拒绝通路、改动 diff 面板');
    globalThis.console.log('  - 设置面板（Agent 检测 + Provider 列表）、检查点列表与真实提交');
    globalThis.console.log('  - 会话停止、真实 bridge API、390px 无溢出、零控制台错误');
    globalThis.console.log(`截图目录：${artifactsDir}`);
  } catch (error) {
    if (page && !page.isClosed()) {
      failureScreenshot = path.join(artifactsDir, 'main-session-failure.png');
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
    `真实 bridge 主会话 E2E 失败：${error instanceof Error ? error.stack : String(error)}`
  );
  process.exitCode = 1;
}
