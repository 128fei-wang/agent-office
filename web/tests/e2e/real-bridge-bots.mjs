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

const WORKSPACE_NAME = 'AI 同事 E2E 仓库';
const AUTOMATION_NAME = '仓库巡检钩子';
const AUTOMATION_OBJECTIVE = 'AI 同事巡检';
const BOT_NAME = '修 CI 的同事';
const BOT_AVATAR = '🔧';
const MEMORY_TEXT = '先跑 lint 再跑测试。';
const SESSION_TITLE = 'AI 同事 · 修 CI 的同事';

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

async function waitForCondition(check, label, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  let lastError = '';
  while (Date.now() < deadline) {
    try {
      if (await check()) return;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await delay(120);
  }
  throw new Error(`等待条件超时（${label}）${lastError ? `：${lastError}` : ''}`);
}

async function waitForSelectOption(selectLocator, value, label, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  let lastValues = [];
  while (Date.now() < deadline) {
    lastValues = await selectLocator
      .locator('option')
      .evaluateAll((options) => options.map((option) => option.value))
      .catch(() => []);
    if (lastValues.includes(value)) return;
    await delay(120);
  }
  throw new Error(`等待下拉选项 ${value} 超时（${label}）；当前选项：${lastValues.join(', ')}`);
}

function normalizeDoc(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .trim();
}

async function main() {
  const chrome = findChromium();
  if (!chrome) {
    globalThis.console.log(
      'SKIP 真实 bridge AI 同事 E2E：未找到可执行的 Chromium/chrome-headless-shell。'
    );
    return;
  }
  runBuild();

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-bots-e2e-'));
  const stateDir = path.join(tempRoot, 'state');
  const binDir = path.join(tempRoot, 'bin');
  const repoDir = path.join(tempRoot, 'repo');
  const providersFile = path.join(tempRoot, 'providers.empty.json');
  const artifactsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-bots-e2e-shots-'));
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(stateDir, 0o700);
  fs.mkdirSync(binDir, { recursive: true });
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
  const origin = `http://127.0.0.1:${servePort}`;
  const serverUrl = `${origin}/workspace/`;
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
  let failureScreenshot = '';
  let chatSessionId = '';

  try {
    globalThis.console.log('1/10 启动真实 bridge 与静态服务（临时 state/bin/repo）');
    bridge = await startBridge({ port: bridgePort, env: bridgeEnv });
    server = await startServe({ port: servePort, env: serveEnv });

    globalThis.console.log('2/10 准备工作区、webhook 自动化与 AI 同事模板');
    const workspaceResult = await bridgeRequest(bridge.baseUrl, sessionToken, '/code/workspaces', {
      method: 'POST',
      body: { path: repoDir, name: WORKSPACE_NAME }
    });
    assert.equal(workspaceResult.status, 201, bridgeFailure('创建临时工作区', workspaceResult));
    const workspaceId = workspaceResult.payload?.workspace?.id;
    assert.ok(
      workspaceId,
      `创建工作区未返回 workspaceId：${JSON.stringify(workspaceResult.payload)}`
    );

    const automationResult = await bridgeRequest(bridge.baseUrl, sessionToken, '/automations', {
      method: 'POST',
      body: {
        name: AUTOMATION_NAME,
        trigger: { type: 'webhook' },
        action: { type: 'create_run', workspaceId, objective: AUTOMATION_OBJECTIVE }
      }
    });
    assert.equal(
      automationResult.status,
      200,
      bridgeFailure('创建 webhook 自动化', automationResult)
    );
    const automationId = automationResult.payload?.automation?.id;
    assert.ok(automationId, `创建自动化未返回 id：${JSON.stringify(automationResult.payload)}`);
    assert.ok(
      automationResult.payload?.webhookUrl,
      `创建 webhook 自动化未返回 webhookUrl：${JSON.stringify(automationResult.payload)}`
    );

    const botsMeta = await bridgeRequest(
      bridge.baseUrl,
      sessionToken,
      '/extensions/workbench/bots'
    );
    assert.equal(botsMeta.status, 200, bridgeFailure('读取 AI 同事模板', botsMeta));
    const fixCiTemplate = (botsMeta.payload?.templates || []).find(
      (template) => template && template.id === 'fix-ci'
    );
    assert.ok(fixCiTemplate, `AI 同事模板缺少 fix-ci：${JSON.stringify(botsMeta.payload)}`);
    assert.ok(String(fixCiTemplate.soul || '').trim().length > 0, 'fix-ci 模板 SOUL 为空');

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

    globalThis.console.log('3/10 打开工作台 → 主导航 6 项 → 点击「AI 同事」空态');
    await page.goto(serverUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await waitForVisibleText(page.getByTestId('workspace-shell'), '工作区壳层');
    const nav = page.getByTestId('workspace-nav');
    await nav.waitFor({ state: 'visible', timeout: 20_000 });
    await page.waitForFunction(
      () =>
        globalThis.document.querySelectorAll('[data-testid="workspace-nav"] .ao-workspace-nav-item')
          .length === 6,
      null,
      { timeout: 15_000 }
    );
    assert.equal(await nav.locator('.ao-workspace-nav-item').count(), 6, '主导航入口数量应为 6');
    const navBotsText = normalizeDoc(await page.getByTestId('nav-bots').innerText());
    assert.equal(navBotsText, 'AI 同事', `nav-bots 文案不符合预期：${navBotsText}`);
    await page.getByTestId('nav-bots').click();
    const board = page.getByTestId('bots-board');
    await board.waitFor({ state: 'visible', timeout: 20_000 });
    await waitForVisibleText(page.getByTestId('bots-empty'), 'AI 同事空态');
    await waitForText(page.getByTestId('bots-empty'), '还没有 AI 同事', 'AI 同事空态文案');

    globalThis.console.log('4/10 新建「修 CI 的同事」：模板 → 名称/头像/工作区 → 创建');
    await page.getByTestId('bots-create').click();
    const editor = page.getByTestId('bot-editor');
    await editor.waitFor({ state: 'visible', timeout: 15_000 });
    const templateButton = page.getByTestId('bot-editor-template-fix-ci');
    await templateButton.waitFor({ state: 'visible', timeout: 15_000 });
    await templateButton.click();
    const templatePurpose = await page.getByTestId('bot-editor-purpose').inputValue();
    const templateSoul = await page.getByTestId('bot-editor-soul').inputValue();
    assert.ok(templatePurpose.trim().length > 0, '选择 fix-ci 模板后职责任务应为空');
    assert.ok(templateSoul.trim().length > 0, '选择 fix-ci 模板后 SOUL 应为空');
    assert.equal(
      normalizeDoc(templatePurpose),
      normalizeDoc(fixCiTemplate.purpose),
      '编辑器职责与 fix-ci 模板不一致'
    );
    assert.equal(
      normalizeDoc(templateSoul),
      normalizeDoc(fixCiTemplate.soul),
      '编辑器 SOUL 与 fix-ci 模板不一致'
    );
    await page.getByTestId('bot-editor-name').fill(BOT_NAME);
    await page.getByTestId('bot-editor-avatar').fill(BOT_AVATAR);
    const workspaceSelect = page.getByTestId('bot-editor-workspace');
    await waitForSelectOption(workspaceSelect, workspaceId, '编辑器工作区下拉');
    await workspaceSelect.selectOption(workspaceId);
    await page.getByTestId('bot-editor-submit').click();
    await editor.waitFor({ state: 'hidden', timeout: 15_000 });
    const botCard = page.getByTestId('bot-card').filter({ hasText: BOT_NAME }).first();
    await waitForVisibleText(botCard, '新建的 AI 同事卡片', 15_000);
    await waitForText(page.getByTestId('bot-detail-name'), BOT_NAME, '同事详情名称');
    const renderedSoul = await page.getByTestId('bot-soul').innerText();
    assert.ok(
      normalizeDoc(renderedSoul).includes(normalizeDoc(fixCiTemplate.soul)),
      `详情 SOUL 缺少模板文本：${renderedSoul.slice(0, 300)}`
    );
    await waitForText(page.getByTestId('bot-memory'), '（空）', '新建同事的记忆为空');
    assert.equal(
      normalizeDoc(await page.getByTestId('bot-memory').innerText()),
      '（空）',
      '新建同事的 MEMORY.md 应显示（空）'
    );
    const botId = await botCard.getAttribute('data-bot-id');
    assert.match(String(botId || ''), /^bot-[0-9a-f]{12}$/, `bot-card 缺少有效 botId：${botId}`);

    globalThis.console.log('5/10 校验临时 state 落盘与权限（bots.json / SOUL.md / MEMORY.md）');
    const botsStateFile = path.join(stateDir, 'bots.json');
    const botDir = path.join(stateDir, 'bots', botId);
    const soulFile = path.join(botDir, 'SOUL.md');
    const memoryFile = path.join(botDir, 'MEMORY.md');
    for (const [label, file] of [
      ['bots.json', botsStateFile],
      ['SOUL.md', soulFile],
      ['MEMORY.md', memoryFile]
    ]) {
      assert.ok(fs.existsSync(file), `${label} 未落盘：${file}`);
      assert.equal(
        fs.statSync(file).mode & 0o777,
        0o600,
        `${label} 权限应为 0600，实际 ${(fs.statSync(file).mode & 0o777).toString(8)}`
      );
    }
    const soulOnDisk = fs.readFileSync(soulFile, 'utf8');
    assert.ok(soulOnDisk.trim().length > 0, 'SOUL.md 内容为空');
    assert.ok(
      normalizeDoc(soulOnDisk).includes(normalizeDoc(fixCiTemplate.soul)),
      'SOUL.md 未包含模板 SOUL 文本'
    );
    const botsState = JSON.parse(fs.readFileSync(botsStateFile, 'utf8'));
    const storedBot = (botsState.bots || []).find((row) => row && row.id === botId);
    assert.ok(storedBot, 'bots.json 缺少新建的同事记录');
    assert.equal(storedBot.name, BOT_NAME, 'bots.json 中的名称不匹配');
    assert.equal(storedBot.workspaceId, workspaceId, 'bots.json 中的工作区不匹配');
    assert.ok(
      !('soul' in storedBot) && !('memory' in storedBot),
      'bots.json 记录不应内嵌 soul/memory'
    );

    globalThis.console.log('6/10 编辑 MEMORY.md 并绑定已有 webhook 自动化');
    await page.getByTestId('bot-detail-edit').click();
    await editor.waitFor({ state: 'visible', timeout: 15_000 });
    await page.getByTestId('bot-editor-memory-input').fill(MEMORY_TEXT);
    await page.getByTestId('bot-editor-memory-append').click();
    await waitForText(
      page.getByTestId('bot-editor-memory-view'),
      MEMORY_TEXT,
      '编辑器 MEMORY 视图更新'
    );
    const automationCheckbox = page.getByTestId(`bot-editor-automation-${automationId}`);
    await automationCheckbox.waitFor({ state: 'visible', timeout: 15_000 });
    await automationCheckbox.click();
    await waitForCondition(
      async () =>
        (await automationCheckbox.isChecked()) && !(await automationCheckbox.isDisabled()),
      '自动化绑定勾选生效',
      15_000
    );
    await page.getByTestId('bot-editor-close').click();
    await editor.waitFor({ state: 'hidden', timeout: 15_000 });
    await waitForText(
      page.getByTestId('bot-detail-automations'),
      AUTOMATION_NAME,
      '详情已绑定自动化'
    );
    await waitForText(page.getByTestId('bot-memory'), MEMORY_TEXT, '详情 MEMORY 更新');
    const memoryOnDisk = fs.readFileSync(memoryFile, 'utf8');
    assert.ok(memoryOnDisk.includes(MEMORY_TEXT), `磁盘 MEMORY.md 未同步：${memoryOnDisk}`);

    globalThis.console.log('7/10 触发自动化并等待运行记录出现「仓库巡检钩子」成功');
    const runNowResult = await bridgeRequest(
      bridge.baseUrl,
      sessionToken,
      `/automations/${encodeURIComponent(automationId)}/run-now`,
      { method: 'POST', body: {} }
    );
    assert.equal(runNowResult.status, 200, bridgeFailure('触发自动化运行', runNowResult));
    assert.equal(
      runNowResult.payload?.ok,
      true,
      `自动化运行未成功：${JSON.stringify(runNowResult.payload)}`
    );
    await page.getByTestId('bots-refresh').click();
    await page.waitForFunction(
      () => {
        const runs = Array.from(
          globalThis.document.querySelectorAll('[data-testid="bot-runs"] [data-testid="bot-run"]')
        );
        return runs.some((node) => {
          const text = node.textContent || '';
          return text.includes('仓库巡检钩子') && text.includes('成功');
        });
      },
      null,
      { timeout: 15_000, polling: 150 }
    );
    const runRowsText = await page.getByTestId('bot-runs').innerText();
    assert.ok(
      runRowsText.includes(AUTOMATION_NAME) && runRowsText.includes('成功'),
      `运行记录内容不符合预期：${runRowsText.slice(0, 300)}`
    );

    globalThis.console.log('8/10 停用 → 已停用/对话禁用 → 启用 → 启用中/对话可用');
    const toggleButton = page.getByTestId('bot-detail-toggle');
    const cardStatus = botCard.getByTestId('bot-card-status');
    const detailChat = page.getByTestId('bot-detail-chat');
    await toggleButton.click();
    await waitForText(cardStatus, '已停用', '停用后卡片状态', 15_000);
    await waitForCondition(() => detailChat.isDisabled(), '停用后「对话」按钮禁用', 15_000);
    await waitForCondition(() => toggleButton.isEnabled(), '停用后「启用」按钮可用', 15_000);
    await toggleButton.click();
    await waitForText(cardStatus, '启用中', '启用后卡片状态', 15_000);
    await waitForCondition(() => detailChat.isEnabled(), '启用后「对话」按钮可用', 15_000);

    globalThis.console.log('9/10 对话：创建主会话并发送首条注入消息，校验事件与页面');
    await detailChat.click();
    await page
      .waitForFunction(
        () =>
          !globalThis.document.querySelector('[data-testid="bots-board"]') &&
          Boolean(globalThis.document.querySelector('[data-testid="main-session-view"]')),
        null,
        { timeout: 30_000, polling: 150 }
      )
      .catch((error) => {
        throw new Error(
          `等待关闭 AI 同事看板并进入主会话超时：${
            error instanceof Error ? error.message : String(error)
          }`
        );
      });
    const sessionView = page.getByTestId('main-session-view');
    await sessionView.waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForFunction(
      () =>
        Boolean(new globalThis.URLSearchParams(globalThis.window.location.search).get('session')),
      null,
      { timeout: 15_000 }
    );
    const urlSessionId = new URL(page.url()).searchParams.get('session');
    assert.ok(urlSessionId, `URL 缺少 session=：${page.url()}`);

    const matchedSession = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      '/agent-sessions',
      (payload) => {
        const sessions = Array.isArray(payload.sessions) ? payload.sessions : [];
        const matches = sessions.filter((session) => session && session.title === SESSION_TITLE);
        if (!matches.length) return null;
        matches.sort((a, b) =>
          String(b.createdAt || b.updatedAt || '').localeCompare(
            String(a.createdAt || a.updatedAt || '')
          )
        );
        return matches[0];
      },
      `AI 同事会话（${SESSION_TITLE}）创建`,
      15_000
    );
    chatSessionId = matchedSession.id;
    assert.ok(chatSessionId, '匹配到的 AI 同事会话缺少 id');
    assert.equal(urlSessionId, chatSessionId, 'URL session= 与新建 AI 同事会话不一致');

    const sessionEvents = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/agent-sessions/${encodeURIComponent(chatSessionId)}/events?since=0`,
      (payload) => {
        const events = Array.isArray(payload.events) ? payload.events : [];
        const hit = events.find(
          (event) =>
            event &&
            event.type === 'user_message' &&
            typeof event.text === 'string' &&
            event.text.includes(`你是 ${BOT_NAME}`) &&
            event.text.includes('请先自我介绍并等待任务。') &&
            event.text.includes(MEMORY_TEXT)
        );
        return hit ? events : null;
      },
      '首条注入用户消息写入会话事件',
      15_000
    );
    const injectedMessage = sessionEvents.find(
      (event) =>
        event &&
        event.type === 'user_message' &&
        typeof event.text === 'string' &&
        event.text.includes(`你是 ${BOT_NAME}`) &&
        event.text.includes('请先自我介绍并等待任务。') &&
        event.text.includes(MEMORY_TEXT)
    );
    assert.ok(injectedMessage, '会话事件缺少首条注入用户消息');

    const thread = page.getByTestId('main-session-thread');
    await thread.waitFor({ state: 'visible', timeout: 20_000 });
    await waitForCondition(
      async () => {
        const text = await thread.innerText().catch(() => '');
        return text.includes(SESSION_TITLE) || text.includes(`你是 ${BOT_NAME}`);
      },
      '主会话线程显示会话标题或首条消息',
      15_000
    );

    globalThis.console.log('10/10 390px 回到 AI 同事看板，校验无横向溢出并截图');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    const navBots = page.getByTestId('nav-bots');
    await navBots.scrollIntoViewIfNeeded().catch(() => undefined);
    await navBots.click();
    await board.waitFor({ state: 'visible', timeout: 20_000 });
    await waitForText(page.getByTestId('bots-counts'), '共 1 位', '390px 同事计数', 15_000);
    await waitForVisibleText(page.getByTestId('bot-card'), '390px 同事卡片', 15_000);
    await page.waitForTimeout(300);
    const narrowLayout = await page.evaluate(() => ({
      innerWidth: globalThis.window.innerWidth,
      scrollWidth: globalThis.document.documentElement.scrollWidth
    }));
    assert.ok(
      narrowLayout.scrollWidth <= narrowLayout.innerWidth + 1,
      `390px AI 同事看板横向溢出：${JSON.stringify(narrowLayout)}`
    );
    await page.screenshot({ path: path.join(artifactsDir, 'bots-board-390.png') });

    assert.deepEqual(pageErrors, [], `页面未捕获错误：${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `控制台错误：${consoleErrors.join(' | ')}`);
    assert.ok(
      observed.some(
        (item) =>
          item.method === 'POST' &&
          item.pathname === '/extensions/workbench/bots' &&
          item.status === 201
      ),
      '页面未通过真实 bridge 创建 AI 同事'
    );
    assert.ok(
      observed.some(
        (item) =>
          item.method === 'POST' &&
          /^\/extensions\/workbench\/bots\/[^/]+\/memory$/.test(item.pathname) &&
          item.status === 200
      ),
      '页面未通过真实 bridge 写入 MEMORY.md'
    );
    assert.ok(
      observed.some(
        (item) =>
          item.method === 'POST' &&
          /^\/extensions\/workbench\/bots\/[^/]+\/bind-automation$/.test(item.pathname) &&
          item.status === 200
      ),
      '页面未通过真实 bridge 绑定自动化'
    );
    assert.ok(
      observed.some(
        (item) =>
          item.method === 'POST' && /^\/agent-sessions$/.test(item.pathname) && item.status === 201
      ),
      '页面未通过真实 bridge 创建主会话'
    );

    globalThis.console.log('真实 bridge AI 同事 E2E 通过：');
    globalThis.console.log(
      '  - 主导航 6 项，AI 同事空态 → 模板 fix-ci 新建「修 CI 的同事」（名称/头像/工作区）'
    );
    globalThis.console.log(
      '  - 临时 state 落盘：bots.json / bots/<id>/SOUL.md / MEMORY.md 均 0600，SOUL.md 非空'
    );
    globalThis.console.log(
      '  - 编辑 MEMORY 追加并绑定 webhook 自动化「仓库巡检钩子」→ run-now 成功 → 运行记录显示成功'
    );
    globalThis.console.log(
      '  - 停用（已停用/对话禁用）→ 启用（启用中/对话可用）→ 对话创建主会话并注入首条消息'
    );
    globalThis.console.log(
      '  - 会话标题/事件文本校验通过；390px 看板无横向溢出；零 console/page error'
    );
    globalThis.console.log(`截图目录：${artifactsDir}`);
  } catch (error) {
    if (page && !page.isClosed()) {
      failureScreenshot = path.join(artifactsDir, 'bots-failure.png');
      await page.screenshot({ path: failureScreenshot, fullPage: true }).catch(() => undefined);
      const pageText = await page
        .locator('body')
        .innerText({ timeout: 2000 })
        .catch(() => '');
      if (pageText.trim()) {
        globalThis.console.error(`页面文本（截断）：\n${pageText.slice(0, 2000)}`);
      }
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
    if (bridge?.baseUrl) {
      try {
        const listed = await bridgeRequest(bridge.baseUrl, sessionToken, '/agent-sessions', {
          method: 'GET'
        });
        const ids = new Set(
          (listed.payload?.sessions || []).map((item) => item && item.id).filter(Boolean)
        );
        if (chatSessionId) ids.add(chatSessionId);
        for (const id of ids) {
          await bridgeRequest(
            bridge.baseUrl,
            sessionToken,
            `/agent-sessions/${encodeURIComponent(id)}/stop`,
            { method: 'POST', body: {} }
          ).catch(() => undefined);
        }
      } catch {
        // bridge 可能已经停止。
      }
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
    `真实 bridge AI 同事 E2E 失败：${error instanceof Error ? error.stack : String(error)}`
  );
  process.exitCode = 1;
}
