import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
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
  stopTrackedRunners,
  waitForBridgeJson,
  writeExecutable
} from './real-bridge-harness.mjs';

const FIRST_REQUEST_KEY = 'FIRST_REQUEST_KEY_SENTENCE';
const SECRET_MIDDLE_MARKER = 'SECRET_MIDDLE_MARKER';
const INITIAL_PROMPT = `LONG_HISTORY ${FIRST_REQUEST_KEY} 请先梳理项目历史`;
const SESSION_TITLE = '快问快答 E2E 会话';
const QUICK_QUESTION = '现在进展如何？';
const MOCK_ANSWER = '当前进展：已完成长历史梳理；卡点：无明显卡点；下一步：继续推进。';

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
for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    try:
        obj = json.loads(raw)
    except Exception:
        continue
    if obj.get("type") != "user":
        continue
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
    if text.strip().startswith("LONG_HISTORY"):
        emit({"type": "assistant", "message": {"role": "assistant", "content": [
            {"type": "text", "text": "开始处理长历史请求"}]}})
        for i in range(160):
            if i == 80:
                body = "SECRET_MIDDLE_MARKER 仅存在于历史中段的标记，" + ("历史背景说明。" * 12)
            else:
                body = "历史进展 %d：已检查模块并记录状态。" % i
            emit({"type": "assistant", "message": {"role": "assistant", "content": [
                {"type": "text", "text": body}]}})
        for i in range(24):
            emit({"type": "assistant", "message": {"role": "assistant", "content": [
                {"type": "tool_use", "id": "long-tool-%d" % i, "name": "Read",
                 "input": {"path": "file-%d.txt" % i}}]}})
            emit({"type": "user", "message": {"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": "long-tool-%d" % i,
                 "content": "工具结果 %d：读取完成" % i, "is_error": False}]}})
        emit({"type": "result", "subtype": "success", "is_error": False,
              "session_id": session_id, "duration_ms": 42,
              "total_cost_usd": 0.012,
              "usage": {"input_tokens": 12345, "cache_read_input_tokens": 2000,
                        "output_tokens": 640},
              "result": "长历史处理完成"})
    else:
        emit({"type": "assistant", "message": {"role": "assistant", "content": [
            {"type": "text", "text": "开始处理：" + text[:80]}]}})
        with open(os.path.join(os.getcwd(), "notes.txt"), "a", encoding="utf-8") as fh:
            fh.write(text + "\\n")
        emit({"type": "assistant", "message": {"role": "assistant", "content": [
            {"type": "text", "text": "已完成：" + text[:80]}]}})
        emit({"type": "result", "subtype": "success", "is_error": False,
              "session_id": session_id, "duration_ms": 12,
              "total_cost_usd": 0.002, "result": "已完成"})
`;

function estimateTokens(value) {
  let weighted = 0;
  for (const char of String(value || '')) {
    weighted += char.codePointAt(0) > 127 ? 1 : 0.25;
  }
  return weighted ? Math.ceil(weighted) : 0;
}

function startMockProvider() {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += String(chunk);
    });
    req.on('end', () => {
      let body = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        body = { raw };
      }
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const text = messages
        .map((message) =>
          typeof message?.content === 'string'
            ? message.content
            : JSON.stringify(message?.content ?? '')
        )
        .join('\n');
      requests.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body,
        text,
        length: text.length
      });
      if (req.method !== 'POST' || !String(req.url || '').endsWith('/chat/completions')) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'not found' }));
        return;
      }
      const payload = JSON.stringify({
        id: 'chatcmpl-e2e',
        object: 'chat.completion',
        model: body.model || 'mock-model',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: MOCK_ANSWER },
            finish_reason: 'stop'
          }
        ],
        usage: { prompt_tokens: 120, completion_tokens: 36, total_tokens: 156 }
      });
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Content-Length': globalThis.Buffer.byteLength(payload)
      });
      res.end(payload);
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      resolve({
        server,
        url: `http://127.0.0.1:${port}`,
        requests,
        close: () =>
          new Promise((done) => {
            if (typeof server.closeAllConnections === 'function') {
              server.closeAllConnections();
            }
            server.close(() => done());
          })
      });
    });
  });
}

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
      'SKIP 真实 bridge 快问快答 E2E：未找到可执行的 Chromium/chrome-headless-shell。'
    );
    return;
  }
  runBuild();

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-quick-ask-e2e-'));
  const stateDir = path.join(tempRoot, 'state');
  const binDir = path.join(tempRoot, 'bin');
  const repoDir = path.join(tempRoot, 'repo');
  const providersFile = path.join(tempRoot, 'providers.empty.json');
  const artifactsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-quick-ask-e2e-shots-'));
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
  let mockProvider = null;
  let failureScreenshot = '';
  let sessionId = '';

  try {
    mockProvider = await startMockProvider();
    bridge = await startBridge({ port: bridgePort, env: bridgeEnv });
    server = await startServe({ port: servePort, env: serveEnv });

    const providerBody = {
      baseUrl: `${mockProvider.url}/v1`,
      apiKey: 'sk-e2e-fake-key',
      model: 'mock-model'
    };
    for (const providerId of ['openai', 'workbuddy']) {
      // 主会话是 Claude（agentKind=claude）且未记录 session.providerId 时，
      // bridge 按目录顺序回退到第一个 configured Provider；workbuddy 是
      // keyOptional 的本地 Provider，会排在 openai 之前，因此一并指向 mock，
      // 确保快问快答走本地 mock 而不是 127.0.0.1:10108。
      const configureResult = await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/providers/${providerId}/configure`,
        { method: 'POST', body: providerBody }
      );
      assert.equal(
        configureResult.status,
        200,
        bridgeFailure(`配置本地 mock Provider ${providerId}`, configureResult)
      );
      assert.equal(configureResult.payload.ok, true, `mock Provider ${providerId} 配置未返回 ok`);
    }
    assert.ok(
      mockProvider.requests.length >= 2,
      '配置 Provider 时未向本地 mock Provider 发起测试请求'
    );

    const workspaceResult = await bridgeRequest(bridge.baseUrl, sessionToken, '/code/workspaces', {
      method: 'POST',
      body: { path: repoDir, name: '快问快答 E2E 仓库' }
    });
    assert.equal(
      workspaceResult.status,
      201,
      bridgeFailure('创建临时快问快答工作区', workspaceResult)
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
    page.on('pageerror', (error) => {
      pageErrors.push(error instanceof Error ? error.message : String(error));
    });
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      const text = message.text();
      if (/favicon\.ico/i.test(text)) return;
      consoleErrors.push(text);
    });

    globalThis.console.log('打开工作台 → 创建长历史主会话');
    await page.goto(serverUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    const root = page.getByTestId('main-session-root');
    await root.waitFor({ state: 'visible', timeout: 20_000 });
    const onboarding = page.getByTestId('main-session-onboarding');
    await onboarding.waitFor({ state: 'visible', timeout: 15_000 });
    const workspaceSelect = page.getByTestId('main-session-workspace');
    await workspaceSelect.waitFor({ state: 'visible', timeout: 15_000 });
    const currentWorkspace = await workspaceSelect.inputValue();
    if (currentWorkspace !== workspaceId) {
      await workspaceSelect.selectOption(workspaceId);
    }
    const claudeCard = page.getByTestId('main-session-agent-claude');
    if (await claudeCard.count()) {
      await claudeCard.first().click();
    }
    await page.getByTestId('main-session-advanced').locator('summary').click();
    await page.getByTestId('main-session-title').fill(SESSION_TITLE);
    const permissionSelect = page.getByTestId('main-session-permission');
    if ((await permissionSelect.locator('option').count()) > 1) {
      await permissionSelect.selectOption('supervised');
    }
    await page.getByTestId('main-session-initial-prompt').fill(INITIAL_PROMPT);
    await page.getByTestId('main-session-create').click();
    const view = page.getByTestId('main-session-view');
    await view.waitFor({ state: 'visible', timeout: 20_000 });

    const createdSession = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      '/agent-sessions',
      (payload) => {
        const list = Array.isArray(payload.sessions) ? payload.sessions : [];
        return list.find(
          (item) => item.workspaceId === workspaceId && item.title === SESSION_TITLE
        );
      },
      '主会话创建',
      20_000
    );
    sessionId = createdSession.id;
    assert.ok(sessionId, '主会话缺少 sessionId');

    const longEvents = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/agent-sessions/${sessionId}/events?since=0`,
      (payload) => {
        const events = Array.isArray(payload.events) ? payload.events : [];
        if (events.length < 200) return null;
        const complete = events.some(
          (event) =>
            event.type === 'turn_complete' &&
            event.usage &&
            Number(event.usage.input_tokens) === 12345
        );
        return complete ? events : null;
      },
      '长历史主会话事件',
      30_000
    );
    assert.ok(longEvents.length >= 200, `会话事件数不足 200：${longEvents.length}`);
    const assistantCount = longEvents.filter((event) => event.type === 'assistant_text').length;
    assert.ok(assistantCount >= 150, `assistant_text 事件不足 150：${assistantCount}`);
    assert.ok(
      longEvents.some((event) => event.type === 'tool_use'),
      '长历史缺少 tool_use 事件'
    );
    assert.ok(
      longEvents.some((event) => event.type === 'tool_result'),
      '长历史缺少 tool_result 事件'
    );
    const firstUserMessage = longEvents.find((event) => event.type === 'user_message');
    assert.ok(firstUserMessage, '主会话缺少首条 user_message');
    assert.equal(firstUserMessage.text, INITIAL_PROMPT, '首条用户消息内容不符合预期');
    await waitForText(page.getByTestId('main-session-thread'), '历史进展 159', 20_000);
    await waitForText(page.getByTestId('main-session-status'), '空闲', 15_000);

    globalThis.console.log('上下文仪表显示估算数字');
    const meter = page.getByTestId('context-meter');
    await meter.waitFor({ state: 'visible', timeout: 10_000 });
    const meterDeadline = Date.now() + 15_000;
    let meterText = '';
    while (Date.now() < meterDeadline) {
      meterText = (await meter.innerText().catch(() => '')).replace(/\s+/g, ' ');
      if (meterText.includes('上下文') && /14\.3k|14,?345/.test(meterText)) break;
      await page.waitForTimeout(200);
    }
    assert.ok(
      meterText.includes('上下文') && /\d/.test(meterText),
      `上下文仪表未显示数字：${meterText}`
    );
    assert.ok(/14\.3k|14,?345/.test(meterText), `上下文仪表未更新为 provider 用量：${meterText}`);

    const beforeEventsResult = await bridgeRequest(
      bridge.baseUrl,
      sessionToken,
      `/agent-sessions/${sessionId}/events?since=0`
    );
    assert.equal(
      beforeEventsResult.status,
      200,
      bridgeFailure('读取快问快答前事件', beforeEventsResult)
    );
    const beforeEvents = beforeEventsResult.payload.events || [];
    const beforeLastSeq = Math.max(
      Number(beforeEventsResult.payload.latestSeq) || 0,
      ...beforeEvents.map((event) => Number(event.seq) || 0)
    );
    const beforeUserCount = beforeEvents.filter((event) => event.type === 'user_message').length;

    globalThis.console.log('快问快答：只读状态摘要 → mock Provider → 不写入主会话');
    await page.getByTestId('main-session-quick-ask-open').click();
    const quickAskPanel = page.getByTestId('quick-ask-panel');
    await quickAskPanel.waitFor({ state: 'visible', timeout: 10_000 });
    await quickAskPanel.getByTestId('quick-ask-input').fill(QUICK_QUESTION);
    await quickAskPanel.getByTestId('quick-ask-submit').click();
    const answer = quickAskPanel.getByTestId('quick-ask-answer');
    await answer.waitFor({ state: 'visible', timeout: 30_000 });
    await waitForText(answer, '当前进展：已完成长历史梳理', 10_000);
    const quickAskMeta = await quickAskPanel.getByTestId('quick-ask-meta').innerText();
    assert.ok(quickAskMeta.includes('Provider：'), `快问快答元数据缺少 Provider：${quickAskMeta}`);
    assert.ok(quickAskMeta.includes('模型：mock-model'), `快问快答元数据缺少模型：${quickAskMeta}`);
    assert.ok(quickAskMeta.includes('tokens'), `快问快答元数据缺少 tokens：${quickAskMeta}`);

    const quickAskRequest = mockProvider.requests.find((item) =>
      item.text.includes(QUICK_QUESTION)
    );
    assert.ok(quickAskRequest, 'mock Provider 未收到快问快答请求');
    assert.ok(
      quickAskRequest.headers.authorization === 'Bearer sk-e2e-fake-key',
      'mock Provider 未收到临时 API Key'
    );
    assert.ok(quickAskRequest.text.includes('只读状态助手'), '快问快答请求缺少只读状态系统提示');
    assert.ok(
      !quickAskRequest.text.includes(SECRET_MIDDLE_MARKER),
      '快问快答请求泄漏了历史中段标记'
    );
    const quickAskMessages = Array.isArray(quickAskRequest.body.messages)
      ? quickAskRequest.body.messages
      : [];
    const quickAskUserMessage = quickAskMessages.find((message) => message.role === 'user');
    const quickAskPrompt = String(quickAskUserMessage?.content ?? '');
    const questionMarker = '\n\n【用户问题】\n';
    const markerIndex = quickAskPrompt.indexOf(questionMarker);
    const packText = markerIndex >= 0 ? quickAskPrompt.slice(0, markerIndex) : quickAskPrompt;
    const packTokens = estimateTokens(packText);
    assert.ok(
      packTokens <= 4000,
      `快问快答状态摘要超出预算：${packTokens} tokens（字符数 ${packText.length}）`
    );
    assert.ok(
      packText.includes('历史进展 159'),
      `快问快答状态摘要缺少最近进展：${packText.slice(0, 240)}`
    );

    const afterEventsResult = await bridgeRequest(
      bridge.baseUrl,
      sessionToken,
      `/agent-sessions/${sessionId}/events?since=0`
    );
    assert.equal(
      afterEventsResult.status,
      200,
      bridgeFailure('读取快问快答后事件', afterEventsResult)
    );
    const afterEvents = afterEventsResult.payload.events || [];
    const afterLastSeq = Math.max(
      Number(afterEventsResult.payload.latestSeq) || 0,
      ...afterEvents.map((event) => Number(event.seq) || 0)
    );
    const afterUserCount = afterEvents.filter((event) => event.type === 'user_message').length;
    assert.equal(afterUserCount, beforeUserCount, '快问快答新增了主会话 user_message');
    assert.equal(afterLastSeq, beforeLastSeq, '快问快答改写了主会话事件序列');
    assert.equal(afterEvents.length, beforeEvents.length, '快问快答新增了主会话事件');

    await quickAskPanel.getByTestId('quick-ask-close').click();
    await quickAskPanel.waitFor({ state: 'hidden', timeout: 5000 });

    globalThis.console.log('生成交接 → 新建会话并写入首条交接消息');
    await meter.click();
    const meterDetail = page.getByTestId('context-meter-detail');
    await meterDetail.waitFor({ state: 'visible', timeout: 10_000 });
    await meterDetail.getByTestId('context-meter-handoff').click();
    const handoffDialog = page.getByTestId('handoff-dialog');
    await handoffDialog.waitFor({ state: 'visible', timeout: 10_000 });
    const handoffTextArea = handoffDialog.getByTestId('handoff-text');
    await handoffTextArea.waitFor({ state: 'visible', timeout: 15_000 });
    const handoffText = await handoffTextArea.inputValue();
    assert.ok(handoffText.includes('## 原请求'), '交接文本缺少「原请求」');
    assert.ok(
      handoffText.includes(FIRST_REQUEST_KEY),
      `交接文本缺少首条提示词关键句：${handoffText.slice(0, 300)}`
    );
    const handoffStats = await handoffDialog.getByTestId('handoff-stats').innerText();
    assert.ok(handoffStats.includes('估算'), `交接统计缺少估算信息：${handoffStats}`);
    assert.ok(handoffStats.includes('tokens'), `交接统计缺少 tokens：${handoffStats}`);
    assert.ok(handoffStats.includes('已包含'), `交接统计缺少包含计数：${handoffStats}`);
    await page.screenshot({ path: path.join(artifactsDir, 'quick-ask-handoff-1440.png') });

    await handoffDialog.getByTestId('handoff-create-session').click();
    const newSession = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      '/agent-sessions',
      (payload) => {
        const list = Array.isArray(payload.sessions) ? payload.sessions : [];
        return list.find((item) => item.id !== sessionId) || null;
      },
      '交接新建会话',
      30_000
    );
    assert.ok(newSession.id, '交接新建会话缺少 id');
    assert.ok(
      String(newSession.title || '').includes('· 续'),
      `交接新会话标题不符合预期：${newSession.title}`
    );
    const newSessionFirstUser = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/agent-sessions/${newSession.id}/events?since=0`,
      (payload) => {
        const events = Array.isArray(payload.events) ? payload.events : [];
        return events.find((event) => event.type === 'user_message') || null;
      },
      '交接新会话首条 user_message',
      30_000
    );
    assert.ok(
      String(newSessionFirstUser.text || '').includes(handoffText) ||
        String(newSessionFirstUser.text || '').includes(FIRST_REQUEST_KEY),
      '新会话首条 user_message 未包含交接文本'
    );
    assert.ok(
      String(newSessionFirstUser.text || '').includes(FIRST_REQUEST_KEY),
      '新会话首条 user_message 未包含原请求关键句'
    );
    await page.waitForFunction(
      () => !globalThis.document.querySelector('[data-testid="handoff-dialog"]'),
      null,
      { timeout: 15_000 }
    );
    await waitForText(view.locator('h1'), `${SESSION_TITLE} · 续`, 15_000);
    const listCount = await page.locator('[data-testid^="main-session-list-item-"]').count();
    assert.ok(listCount >= 2, `会话列表未出现新会话（数量 ${listCount}）`);

    globalThis.console.log('390px 布局无横向溢出');
    await page.screenshot({ path: path.join(artifactsDir, 'quick-ask-done-1440.png') });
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
    await page.screenshot({ path: path.join(artifactsDir, 'quick-ask-390.png') });

    assert.deepEqual(pageErrors, [], `页面未捕获错误：${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `控制台错误：${consoleErrors.join(' | ')}`);

    globalThis.console.log('真实 bridge 快问快答 E2E 通过：');
    globalThis.console.log('  - 长历史会话累计 ≥200 事件，上下文仪表显示 provider 估算数字');
    globalThis.console.log('  - 快问快答只发送预算内状态摘要，不泄漏历史中段，不新增主会话事件');
    globalThis.console.log('  - 交接文本保留原请求，新会话首条消息写入交接文本');
    globalThis.console.log('  - 390px 无溢出、零控制台错误');
    globalThis.console.log(`截图目录：${artifactsDir}`);
  } catch (error) {
    if (page && !page.isClosed()) {
      failureScreenshot = path.join(artifactsDir, 'quick-ask-failure.png');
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
    if (mockProvider) await mockProvider.close().catch(() => undefined);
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
    `真实 bridge 快问快答 E2E 失败：${error instanceof Error ? error.stack : String(error)}`
  );
  process.exitCode = 1;
}
