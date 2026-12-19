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

function installFakeAgents(binDir, markdownFile) {
  fs.mkdirSync(binDir, { recursive: true });
  const orchctlLiteral = JSON.stringify(orchctlScript);
  const markdownLiteral = JSON.stringify(markdownFile);
  const claudeScript = `#!/usr/bin/env python3
import json
import os
import subprocess
import sys
from pathlib import Path

ORCHCTL = ${orchctlLiteral}
MARKDOWN_FILE = ${markdownLiteral}

if "--version" in sys.argv[1:]:
    print("claude-golden-e2e 1.0.0")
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
marker = state_dir / "golden-markdown-said"
try:
    if "AO_GOLDEN_MARKDOWN" in prompt and not marker.exists():
        text = Path(MARKDOWN_FILE).read_text(encoding="utf-8")
        orch("say", "--text", text)
        marker.write_text("done\\n", encoding="utf-8")
except Exception as exc:
    sys.stderr.write("fake golden coordinator error: " + str(exc) + "\\n")
    raise SystemExit(1)
print("fake golden coordinator turn complete")
`;
  const codexScript = `#!/usr/bin/env python3
import sys

if "--version" in sys.argv[1:]:
    print("codex-golden-e2e 1.0.0")
    raise SystemExit(0)

print("fake golden worker not dispatched")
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

function assertResponseOk(response, label) {
  assert.ok(
    response.status() >= 200 && response.status() < 300,
    `${label} 失败：HTTP ${response.status()}`
  );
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

function mailboxButton(page) {
  return page.getByTestId('workspace-header').getByRole('button', { name: '邮箱、线程与多 Run' });
}

async function openMailbox(page, bridgeBase, runId, label) {
  const responsePromise = waitForBridgeResponse(
    page,
    bridgeBase,
    'GET',
    `/orchestration/runs/${runId}/mailbox`,
    15_000
  );
  await mailboxButton(page).click();
  const modal = page.getByTestId('mailbox-modal');
  await waitForVisibleText(modal, label);
  const response = await responsePromise;
  assertResponseOk(response, label);
  assert.ok((await response.json()).messages, `${label} 响应缺少 messages`);
  return modal;
}

async function assertReplyContext(page, threadId, parentMessageId, label) {
  const context = page.getByTestId('composer-reply-context');
  await waitForVisibleText(context, label);
  assert.equal(
    await context.getByTestId('composer-reply-parent').getAttribute('title'),
    parentMessageId,
    `${label}的父消息 ID 不匹配`
  );
  assert.equal(
    await context.getByTestId('composer-reply-thread').getAttribute('title'),
    threadId,
    `${label}的线程 ID 不匹配`
  );
}

async function assertNoReplyContext(page, label) {
  await page
    .getByTestId('composer-reply-context')
    .waitFor({ state: 'hidden', timeout: 10_000 })
    .catch((error) => {
      throw new Error(`${label}：${error instanceof Error ? error.message : String(error)}`);
    });
}

async function sendComposerMessage({ page, bridgeBase, runId, text, label, observedRequests }) {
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

      await composer.evaluate((form) => {
        form.dispatchEvent(new globalThis.Event('submit', { bubbles: true, cancelable: true }));
      });
      await delay(120);
    }
  );
  assertResponseOk(response, label);
  const requestPayload = responseRequestJson(response, label);
  const payload = await response.json();
  await waitForVisibleText(composer.getByTestId('composer-notice'), `${label}成功提示`);
  await page.waitForFunction(
    () => {
      const textarea = globalThis.document.querySelector('[data-testid="composer-input"]');
      return textarea?.value === '';
    },
    null,
    { timeout: 10_000 }
  );
  await delay(180);
  assert.equal(
    countMessagePosts(observedRequests, runId, text),
    requestsBefore + 1,
    `${label}发生了重复提交`
  );
  return {
    response,
    requestPayload,
    payload,
    message: payload.queueMessage || payload.message || {}
  };
}

async function waitForSidebarUnread(page, runId, expectedCount, timeout = 8_000) {
  await page.waitForFunction(
    ({ id, count }) => {
      const row = Array.from(globalThis.document.querySelectorAll('.ao-run-item')).find(
        (node) => node.getAttribute('data-run-id') === id
      );
      const badge = row?.querySelector('[data-testid="sidebar-unread-badge"]');
      return badge?.textContent?.trim() === String(count);
    },
    { id: runId, count: expectedCount },
    { timeout }
  );
}

async function pageWidthMetrics(page) {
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

async function main() {
  const chrome = findChromium();
  if (!chrome) {
    globalThis.console.log(
      'SKIP 真实 bridge 黄金流程 E2E：未找到可执行的 Chromium/chrome-headless-shell。请设置 CHROME_BIN 或安装浏览器。'
    );
    return;
  }
  globalThis.console.log(`真实 bridge 黄金流程使用浏览器：${chrome}`);

  runBuild();

  const runTag = `${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-real-bridge-golden-'));
  const stateDir = path.join(tempRoot, 'state');
  const binDir = path.join(tempRoot, 'bin');
  const replyRepoDir = path.join(tempRoot, 'repo-reply');
  const markdownRepoDir = path.join(tempRoot, 'repo-markdown');
  const providersFile = path.join(tempRoot, 'providers.empty.json');
  const artifactsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-real-bridge-golden-shots-'));
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(stateDir, 0o700);
  fs.writeFileSync(providersFile, '{}\n', { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(providersFile, 0o600);
  const sessionToken = randomBytes(32).toString('hex');
  const tokenFile = path.join(stateDir, 'browser-session.token');
  fs.writeFileSync(tokenFile, `${sessionToken}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(tokenFile, 0o600);

  const codeMarker = `W22_GOLDEN_CODE_${runTag}`;
  const longCodeValue = `${codeMarker}_${'x'.repeat(220)}`;
  const markdownText = [
    `AO_GOLDEN_MARKDOWN_${runTag}`,
    '',
    '**安全加粗** 和 `inline-safe`',
    '',
    '[安全链接](https://example.com) [危险链接](javascript:alert(1)) <script>window.__xss=1</script>',
    '',
    '```js',
    `const marker = "${codeMarker}";`,
    `const longValue = "${longCodeValue}";`,
    '```'
  ].join('\n');
  const markdownFile = path.join(stateDir, 'golden-markdown.md');
  fs.writeFileSync(markdownFile, markdownText, { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(markdownFile, 0o600);

  installFakeAgents(binDir, markdownFile);
  makeGitRepo(replyRepoDir);
  makeGitRepo(markdownRepoDir);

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

  try {
    globalThis.console.log(`启动临时真实 bridge：${bridgeUrl}`);
    bridge = await startBridge({ port: bridgePort, env: bridgeEnv });
    globalThis.console.log(`启动 serve.py：${serverUrl}`);
    server = await startServe({ port: servePort, env: serveEnv });

    const replyWorkspace = (
      await assertBridgeOk(
        await bridgeRequest(bridge.baseUrl, sessionToken, '/code/workspaces', {
          method: 'POST',
          body: { path: replyRepoDir, name: 'W22 邮箱回复仓库' }
        }),
        '创建邮箱回复临时工作区',
        201
      )
    ).workspace;
    const markdownWorkspace = (
      await assertBridgeOk(
        await bridgeRequest(bridge.baseUrl, sessionToken, '/code/workspaces', {
          method: 'POST',
          body: { path: markdownRepoDir, name: 'W22 Markdown 仓库' }
        }),
        '创建 Markdown 临时工作区',
        201
      )
    ).workspace;
    assert.ok(replyWorkspace?.id, '邮箱回复工作区缺少 id');
    assert.ok(markdownWorkspace?.id, 'Markdown 工作区缺少 id');
    assert.notEqual(replyWorkspace.id, markdownWorkspace.id, '两个临时工作区 id 不应相同');

    const replyRun = (
      await assertBridgeOk(
        await bridgeRequest(bridge.baseUrl, sessionToken, '/orchestration/runs', {
          method: 'POST',
          body: {
            objective: `W22 邮箱回复黄金流程 ${runTag}`,
            workspaceId: replyWorkspace.id,
            agentCmd: 'true',
            agentName: 'golden-board-worker'
          }
        }),
        '创建邮箱回复 Run',
        201
      )
    ).run;
    assert.ok(replyRun?.id, '邮箱回复 Run 缺少 id');

    const claudeBin = path.join(binDir, 'claude');
    const codexBin = path.join(binDir, 'codex');
    const coordinatorCmd = `${shellQuote(claudeBin)} -p "$AGENT_OFFICE_PROMPT" --permission-mode acceptEdits --output-format stream-json`;
    const workerCmd = `${shellQuote(codexBin)} exec --skip-git-repo-check "$AGENT_OFFICE_PROMPT"`;
    const markdownRun = (
      await assertBridgeOk(
        await bridgeRequest(bridge.baseUrl, sessionToken, '/orchestration/runs', {
          method: 'POST',
          body: {
            objective: `AO_GOLDEN_MARKDOWN ${runTag}`,
            workspaceId: markdownWorkspace.id,
            coordinatorCmd,
            coordinatorAgent: 'golden-coordinator',
            agentCmd: workerCmd,
            agentName: 'golden-markdown-worker',
            permissionMode: 'auto-edits',
            concurrency: 2
          }
        }),
        '创建 Markdown 协调者 Run',
        201
      )
    ).run;
    assert.ok(markdownRun?.id, 'Markdown Run 缺少 id');

    await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/runs/${encodeURIComponent(replyRun.id)}/use`,
        { method: 'POST', body: {} }
      ),
      '预绑定邮箱回复 Run 为 bridge 当前 Run',
      200
    );

    const bridgeMarkdownMessage = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(markdownRun.id)}/transcript`,
      (payload) =>
        (payload.messages || []).find(
          (message) => message.type === 'coordinator' && message.body === markdownText
        ),
      '假协调者 Markdown 消息落库',
      30_000
    );
    assert.equal(bridgeMarkdownMessage.body, markdownText, 'bridge Markdown 消息正文不匹配');
    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(markdownRun.id)}/transcript`,
      (payload) => (payload.run?.coordinatorStatus === 'idle' ? payload.run : null),
      '假协调者首轮结束',
      20_000
    );

    browser = await launchBrowser(chrome);
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      locale: 'zh-CN'
    });
    page = await context.newPage();

    const pageErrors = [];
    const consoleErrors = [];
    const httpErrors = [];
    const observedRequests = [];
    page.on('pageerror', (error) => {
      pageErrors.push(error instanceof Error ? error.message : String(error));
    });
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      const text = message.text();
      const url = message.location().url || '';
      if (/favicon\.ico/i.test(`${text} ${url}`)) return;
      consoleErrors.push(url ? `${text} (${url})` : text);
    });
    page.on('response', (response) => {
      if (response.status() < 400) return;
      const url = response.url();
      if (/favicon\.ico/i.test(url)) return;
      httpErrors.push(`${response.status()} ${response.request().method()} ${url}`);
    });
    observeBridgeRequests(page, bridge.baseUrl, observedRequests);

    const startUrl = `${serverUrl}?run=${encodeURIComponent(replyRun.id)}&legacy=1`;
    globalThis.console.log(`打开真实页面：${startUrl}`);
    await page.goto(startUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await waitForVisibleText(page.getByTestId('workspace-shell'), '工作区壳层');
    await waitForSelectedRun(page, replyRun.id);

    const injection = await page.evaluate(() => ({
      token: globalThis.window.AGENT_OFFICE_SESSION || '',
      bridgeUrl: globalThis.localStorage.getItem('agent-office.bridge-url') || '',
      version: globalThis.window.AGENT_OFFICE_VERSION || ''
    }));
    assert.equal(injection.token, sessionToken, 'serve.py 未注入临时 session token');
    assert.equal(injection.bridgeUrl, bridge.baseUrl, 'serve.py 未注入 bridge URL');
    assert.ok(injection.version, 'serve.py 未注入版本号');

    const sidebar = page.getByTestId('workspace-sidebar');
    const expectedVersion = injection.version.startsWith('v')
      ? injection.version
      : `v${injection.version}`;
    assert.equal(
      (await sidebar.getByTestId('sidebar-version').textContent())?.trim(),
      expectedVersion,
      '侧栏版本未与 window.AGENT_OFFICE_VERSION 对齐'
    );
    const workbenchLink = page
      .getByTestId('workspace-header')
      .getByRole('link', { name: '打开 Workbench' });
    assert.equal(await workbenchLink.getAttribute('href'), '/workbench.html');
    assert.equal(await workbenchLink.getAttribute('title'), '打开 Workbench');

    const headerLayout = await page.evaluate(() => {
      const header = globalThis.document.querySelector('[data-testid="workspace-header"]');
      const actions = header?.querySelector('.ao-header-actions');
      const title = header?.querySelector('.ao-header-title');
      if (!header || !actions || !title) return null;
      const headerRect = header.getBoundingClientRect();
      const actionsRect = actions.getBoundingClientRect();
      const titleRect = title.getBoundingClientRect();
      const visibleButtons = Array.from(actions.querySelectorAll('a,button')).filter(
        (element) => element.getClientRects().length > 0
      );
      return {
        actionsWidth: Math.round(actionsRect.width),
        actionsLeft: Math.round(actionsRect.left),
        actionsRight: Math.round(actionsRect.right),
        headerRight: Math.round(headerRect.right),
        titleRight: Math.round(titleRect.right),
        visibleButtonCount: visibleButtons.length,
        buttonsOutside: visibleButtons.filter(
          (element) => element.getBoundingClientRect().right > headerRect.right + 1
        ).length
      };
    });
    assert.ok(
      headerLayout &&
        headerLayout.actionsWidth > 0 &&
        headerLayout.actionsRight <= headerLayout.headerRight + 1 &&
        headerLayout.buttonsOutside === 0 &&
        headerLayout.actionsLeft >= headerLayout.titleRight - 1 &&
        headerLayout.visibleButtonCount >= 5,
      `顶栏操作区布局异常（溢出/重叠）：${JSON.stringify(headerLayout)}`
    );

    await waitForVisibleText(
      sidebar.locator(`.ao-run-item[data-run-id="${replyRun.id}"]`),
      '侧栏邮箱回复 Run'
    );
    await waitForVisibleText(
      sidebar.locator(`.ao-run-item[data-run-id="${markdownRun.id}"]`),
      '侧栏 Markdown Run'
    );
    const groups = sidebar.getByTestId('sidebar-group');
    assert.equal(await groups.count(), 2, '侧栏应按两个临时 workspaceId 分成两组');
    const replyGroup = sidebar.locator(
      `[data-testid="sidebar-group"][data-group-key="${replyWorkspace.id}"]`
    );
    const markdownGroup = sidebar.locator(
      `[data-testid="sidebar-group"][data-group-key="${markdownWorkspace.id}"]`
    );
    assert.equal(await replyGroup.count(), 1, '侧栏未按 reply workspaceId 建立分组');
    assert.equal(await markdownGroup.count(), 1, '侧栏未按 markdown workspaceId 建立分组');
    assert.equal(
      await replyGroup.locator(`.ao-run-item[data-run-id="${replyRun.id}"]`).count(),
      1,
      '邮箱回复 Run 未落入正确分组'
    );
    assert.equal(
      await markdownGroup.locator(`.ao-run-item[data-run-id="${markdownRun.id}"]`).count(),
      1,
      'Markdown Run 未落入正确分组'
    );
    const bridgeRuns = await assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, '/orchestration/runs'),
      '读取真实 runs 列表',
      200
    );
    assert.equal(
      bridgeRuns.runs.find((run) => run.id === replyRun.id)?.workspaceId,
      replyWorkspace.id
    );
    assert.equal(
      bridgeRuns.runs.find((run) => run.id === markdownRun.id)?.workspaceId,
      markdownWorkspace.id
    );

    globalThis.console.log('1/4 邮箱回复上下文、真实发送与清除上下文');
    const composer = page.getByTestId('composer');
    assert.equal(
      await composer.getByTestId('composer-input').inputValue(),
      '',
      'Composer 初始输入不应残留'
    );
    assert.equal(
      await composer.getByTestId('composer-send').isDisabled(),
      true,
      '空输入时 Composer 发送按钮应处于初始禁用态'
    );

    const initialText = `AO_GOLDEN_REPLY_INITIAL_${runTag}`;
    const initialSend = await sendComposerMessage({
      page,
      bridgeBase: bridge.baseUrl,
      runId: replyRun.id,
      text: initialText,
      label: '首次准备未读消息',
      observedRequests
    });
    assert.equal(initialSend.requestPayload.text, initialText);
    assert.equal(Object.hasOwn(initialSend.requestPayload, 'threadId'), false);
    assert.equal(Object.hasOwn(initialSend.requestPayload, 'parentMessageId'), false);
    const initialMessageId = initialSend.message.id;
    const initialThreadId = initialSend.message.threadId;
    assert.ok(initialMessageId, '首次发送响应缺少消息 id');
    assert.ok(initialThreadId, '首次发送响应缺少线程 id');
    const initialBridgeRow = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(replyRun.id)}/queue`,
      (payload) => (payload.queue || []).find((row) => row.id === initialMessageId),
      '首次消息在真实 bridge 队列落库',
      15_000
    );
    assert.equal(initialBridgeRow.text, initialText);
    assert.equal(initialBridgeRow.parentMessageId, '');
    const initialQueueRow = page
      .getByTestId('queue-panel')
      .locator(`[data-testid="queue-item"][data-queue-id="${initialMessageId}"]`);
    await waitForVisibleText(initialQueueRow, '队列面板中的首次消息');
    assert.match((await initialQueueRow.textContent()) || '', new RegExp(initialText));

    const unreadRun = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      '/orchestration/runs',
      (payload) => {
        const run = (payload.runs || []).find((row) => row.id === replyRun.id);
        return run && Number(run.unreadCount) > 0 ? run : null;
      },
      '真实 runs 返回未读数',
      10_000
    );
    const unreadCount = Number(unreadRun.unreadCount);
    await waitForSidebarUnread(page, replyRun.id, unreadCount);
    const mailboxUnread = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/runs/${encodeURIComponent(replyRun.id)}/mailbox`
      ),
      '读取邮箱未读数',
      200
    );
    assert.equal(Number(mailboxUnread.unreadCount), unreadCount, '侧栏与邮箱未读数不一致');

    let mailboxModal = await openMailbox(page, bridge.baseUrl, replyRun.id, '桌面邮箱弹窗');
    await waitForVisibleText(
      mailboxModal.getByTestId(`mailbox-run-${markdownRun.id}`),
      '邮箱多 Run 列表中的第二个 Run'
    );
    const initialMailboxCard = mailboxModal.getByTestId(`mailbox-message-${initialMessageId}`);
    await waitForVisibleText(initialMailboxCard, '邮箱中的未读消息');
    assert.equal(
      await initialMailboxCard.getAttribute('data-mail-read'),
      'unread',
      '邮箱消息初始应为未读'
    );
    const mailboxScreenshot = path.join(artifactsDir, 'w22-golden-mailbox-1440.png');
    await page.screenshot({ path: mailboxScreenshot, fullPage: true });
    screenshotPaths.push(mailboxScreenshot);

    await initialMailboxCard.getByTestId(`mailbox-reply-${initialMessageId}`).click();
    await mailboxModal.waitFor({ state: 'hidden', timeout: 5000 });
    await assertReplyContext(
      page,
      initialThreadId,
      initialMessageId,
      '邮箱回复后的 Composer 上下文'
    );
    assert.equal(
      await composer.getByTestId('composer-input').isEnabled(),
      true,
      '邮箱回复后 Composer 输入框不可编辑'
    );
    const desktopContextScreenshot = path.join(artifactsDir, 'w22-golden-reply-context-1440.png');
    await page.screenshot({ path: desktopContextScreenshot, fullPage: true });
    screenshotPaths.push(desktopContextScreenshot);

    const replyText = `AO_GOLDEN_REPLY_SENT_${runTag}`;
    const replySend = await sendComposerMessage({
      page,
      bridgeBase: bridge.baseUrl,
      runId: replyRun.id,
      text: replyText,
      label: 'Composer 回复发送',
      observedRequests
    });
    assert.equal(replySend.requestPayload.threadId, initialThreadId);
    assert.equal(replySend.requestPayload.parentMessageId, initialMessageId);
    assert.ok(replySend.response.status() >= 200 && replySend.response.status() < 300);
    const replyMessageId = replySend.message.id;
    assert.ok(replyMessageId, '回复发送响应缺少消息 id');
    const replyBridgeRow = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(replyRun.id)}/queue`,
      (payload) => (payload.queue || []).find((row) => row.id === replyMessageId),
      '回复消息在真实 bridge 队列落库',
      15_000
    );
    assert.equal(replyBridgeRow.text, replyText);
    assert.equal(replyBridgeRow.threadId, initialThreadId);
    assert.equal(replyBridgeRow.parentMessageId, initialMessageId);
    const replyTranscript = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/runs/${encodeURIComponent(replyRun.id)}/transcript`
      ),
      '读取回复后的真实 transcript',
      200
    );
    const replyTranscriptRow = (replyTranscript.queue || []).find(
      (row) => row.id === replyMessageId
    );
    assert.equal(replyTranscriptRow?.parentMessageId, initialMessageId);
    assert.equal(replyTranscriptRow?.threadId, initialThreadId);
    const replyQueueRow = page
      .getByTestId('queue-panel')
      .locator(`[data-testid="queue-item"][data-queue-id="${replyMessageId}"]`);
    await waitForVisibleText(replyQueueRow, '队列面板中的回复消息');
    assert.match((await replyQueueRow.textContent()) || '', new RegExp(replyText));
    await assertNoReplyContext(page, '回复发送成功后上下文未清除');

    mailboxModal = await openMailbox(page, bridge.baseUrl, replyRun.id, '再次打开邮箱');
    await waitForVisibleText(
      mailboxModal.getByTestId(`mailbox-message-${replyMessageId}`),
      '邮箱中的回复消息'
    );
    await mailboxModal.getByTestId(`mailbox-reply-${replyMessageId}`).click();
    await mailboxModal.waitFor({ state: 'hidden', timeout: 5000 });
    await assertReplyContext(page, initialThreadId, replyMessageId, '清除前的 Composer 回复上下文');
    await composer.getByTestId('composer-clear-context').click();
    await assertNoReplyContext(page, '点击清除上下文后上下文未消失');
    assert.equal(
      await composer.getByTestId('composer-input').isEnabled(),
      true,
      '清除上下文后 Composer 输入框不可编辑'
    );

    const clearText = `AO_GOLDEN_NO_CONTEXT_${runTag}`;
    const clearSend = await sendComposerMessage({
      page,
      bridgeBase: bridge.baseUrl,
      runId: replyRun.id,
      text: clearText,
      label: '清除上下文后的普通发送',
      observedRequests
    });
    assert.equal(Object.hasOwn(clearSend.requestPayload, 'threadId'), false);
    assert.equal(Object.hasOwn(clearSend.requestPayload, 'parentMessageId'), false);
    const clearMessageId = clearSend.message.id;
    assert.ok(clearMessageId, '清除上下文后的发送响应缺少消息 id');
    const clearBridgeRow = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(replyRun.id)}/queue`,
      (payload) => (payload.queue || []).find((row) => row.id === clearMessageId),
      '清除上下文后的消息在 bridge 落库',
      15_000
    );
    assert.equal(clearBridgeRow.text, clearText);
    assert.equal(clearBridgeRow.parentMessageId, '');
    assert.ok(clearBridgeRow.threadId, 'bridge 应为普通消息生成默认线程');
    assert.notEqual(clearBridgeRow.threadId, initialThreadId, '清除上下文后仍沿用旧线程');
    const clearQueueRow = page
      .getByTestId('queue-panel')
      .locator(`[data-testid="queue-item"][data-queue-id="${clearMessageId}"]`);
    await waitForVisibleText(clearQueueRow, '队列面板中的普通消息');
    assert.match((await clearQueueRow.textContent()) || '', new RegExp(clearText));
    await assertNoReplyContext(page, '普通发送后不应出现回复上下文');

    globalThis.console.log('2/4 当前 bridge Run、Markdown 安全渲染与轮询未读');
    const markdownRunItem = sidebar.locator(`.ao-run-item[data-run-id="${markdownRun.id}"]`);
    const useMarkdownResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      `/orchestration/runs/${markdownRun.id}/use`,
      15_000
    );
    await markdownRunItem.click();
    assertResponseOk(await useMarkdownResponsePromise, '侧栏切换到 Markdown Run');
    await waitForSelectedRun(page, markdownRun.id);
    const currentBridgeRun = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      '/orchestration/runs/current',
      (payload) => (payload.currentRunId === markdownRun.id ? payload : null),
      'bridge 当前 Run 切换',
      10_000
    );
    assert.equal(currentBridgeRun.currentRunId, markdownRun.id);
    const currentRunCard = sidebar.getByTestId('sidebar-current-run');
    await waitForVisibleText(currentRunCard, '侧栏当前 bridge Run');
    const currentRunButton = currentRunCard.locator('button[data-current-run-id]');
    assert.equal(
      await currentRunButton.getAttribute('data-current-run-id'),
      markdownRun.id,
      '侧栏当前 Run 卡片未指向切换后的 run'
    );
    assert.equal(await currentRunButton.getAttribute('data-current-selected'), 'true');
    assert.match(
      (await currentRunButton.textContent()) || '',
      new RegExp(`AO_GOLDEN_MARKDOWN|${markdownRun.id}`)
    );

    const markdownStreamMessage = page
      .getByTestId('session-stream')
      .locator('[data-testid="stream-message"]')
      .filter({ hasText: codeMarker });
    await waitForVisibleText(markdownStreamMessage, '真实 Markdown 消息', 20_000);
    const markdownRoot = markdownStreamMessage.getByTestId('markdown-message');
    await waitForVisibleText(markdownRoot, 'Markdown 渲染根节点');
    const codeBlock = markdownRoot.getByTestId('markdown-code-block');
    await waitForVisibleText(codeBlock, 'Markdown 代码块');
    assert.equal(
      (await codeBlock.getByTestId('markdown-code-language').textContent())?.trim(),
      'js',
      'Markdown 代码块语言标签不是 js'
    );
    const codeText = (await codeBlock.locator('code.ao-markdown-code').textContent()) || '';
    assert.match(codeText, new RegExp(codeMarker));
    assert.match(codeText, new RegExp(longCodeValue));

    assert.ok(
      (await markdownRoot.locator('.ao-markdown-paragraph').count()) >= 1,
      'Markdown 未渲染段落'
    );
    const strong = markdownRoot.locator('strong').filter({ hasText: '安全加粗' }).first();
    await waitForVisibleText(strong, 'Markdown 加粗文本');
    assert.equal(await strong.evaluate((node) => node.tagName), 'STRONG');
    const inlineCode = markdownRoot
      .locator('code.ao-markdown-inline-code')
      .filter({ hasText: 'inline-safe' })
      .first();
    await waitForVisibleText(inlineCode, 'Markdown 行内代码');

    const safeLink = markdownRoot.getByRole('link', { name: '安全链接' });
    await waitForVisibleText(safeLink, 'Markdown 安全链接');
    assert.equal(await safeLink.getAttribute('href'), 'https://example.com');
    assert.equal(await safeLink.getAttribute('rel'), 'noopener noreferrer');
    assert.equal(await safeLink.getAttribute('target'), '_blank');
    assert.equal(
      await markdownRoot.locator('a[href^="javascript:"]').count(),
      0,
      '危险 javascript: 链接不应生成 href'
    );
    assert.equal(
      await markdownRoot.getByRole('link', { name: '危险链接' }).count(),
      0,
      '危险链接不应渲染为可点击 a 标签'
    );
    await waitForVisibleText(
      markdownRoot.getByText(/\[危险链接\]\(javascript:alert\(1\)\)/),
      '危险链接原始文本'
    );
    await waitForVisibleText(
      markdownRoot.getByText('<script>window.__xss=1</script>', { exact: false }),
      'script 原始文本'
    );
    assert.equal(
      await markdownRoot.locator('script').count(),
      0,
      'Markdown 内不应注入 script 元素'
    );
    const xssState = await page.evaluate(() => ({
      executed: typeof globalThis.window.__xss,
      injectedScript: Array.from(globalThis.document.scripts).some((script) =>
        (script.textContent || '').includes('window.__xss=1')
      )
    }));
    assert.equal(xssState.executed, 'undefined', 'Markdown 中的脚本被执行');
    assert.equal(xssState.injectedScript, false, '页面存在 Markdown 注入的 script 节点');

    const markdownBadgeBefore = markdownRunItem.getByTestId('sidebar-unread-badge');
    assert.equal(
      await markdownBadgeBefore.count(),
      0,
      'Markdown Run 发送消息前不应已有邮箱未读徽标'
    );
    const mobileSeedText = `AO_GOLDEN_MOBILE_SEED_${runTag}`;
    const seededPayload = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/runs/${encodeURIComponent(markdownRun.id)}/messages`,
        {
          method: 'POST',
          body: {
            type: 'user',
            subject: '用户',
            text: mobileSeedText,
            target: 'coordinator',
            mode: 'queue',
            priority: 'normal',
            requestId: `golden-mobile-seed-${runTag}`
          }
        }
      ),
      '为 Markdown Run 写入未读邮箱消息'
    );
    const seededMessage = seededPayload.queueMessage || seededPayload.message || {};
    assert.ok(seededMessage.id, '未读种子消息缺少 id');
    assert.ok(seededMessage.threadId, '未读种子消息缺少 threadId');
    const polledUnreadRun = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      '/orchestration/runs',
      (payload) => {
        const run = (payload.runs || []).find((row) => row.id === markdownRun.id);
        return run && Number(run.unreadCount) > 0 ? run : null;
      },
      'Markdown Run 未读数落库',
      10_000
    );
    const polledUnreadCount = Number(polledUnreadRun.unreadCount);
    await waitForSidebarUnread(page, markdownRun.id, polledUnreadCount, 6_000);
    const polledMailbox = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/runs/${encodeURIComponent(markdownRun.id)}/mailbox`
      ),
      '读取 Markdown Run 邮箱',
      200
    );
    assert.equal(
      Number(polledMailbox.unreadCount),
      polledUnreadCount,
      '轮询后的 sidebar 未读与 mailbox 不一致'
    );
    assert.ok(
      (polledMailbox.messages || []).some((row) => row.id === seededMessage.id),
      'Markdown Run 邮箱缺少未读种子消息'
    );

    const desktopScreenshot = path.join(artifactsDir, 'w22-golden-desktop-1440.png');
    await page.screenshot({ path: desktopScreenshot, fullPage: true });
    screenshotPaths.push(desktopScreenshot);

    globalThis.console.log('3/4 390px 移动端邮箱回复上下文与 Markdown 无溢出');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 });
    await waitForVisibleText(page.getByTestId('workspace-shell'), '390px 重载后的工作区壳层');
    await waitForSelectedRun(page, markdownRun.id);
    await waitForVisibleText(markdownStreamMessage, '390px 重载后的 Markdown 消息');
    await waitForVisibleText(codeBlock, '390px 重载后的 Markdown 代码块');
    await assertNoHorizontalOverflow(page, '390px Markdown 页面', 390);
    const codeScrollMetrics = await codeBlock
      .locator('pre.ao-markdown-code-scroll')
      .evaluate((pre) => {
        const style = globalThis.getComputedStyle(pre);
        pre.scrollLeft = 64;
        return {
          clientWidth: pre.clientWidth,
          scrollWidth: pre.scrollWidth,
          scrollLeft: pre.scrollLeft,
          overflowX: style.overflowX
        };
      });
    assert.ok(
      codeScrollMetrics.scrollWidth > codeScrollMetrics.clientWidth,
      `390px 下代码块未形成内部横向滚动：${JSON.stringify(codeScrollMetrics)}`
    );
    assert.match(codeScrollMetrics.overflowX, /auto|scroll/);
    assert.ok(codeScrollMetrics.scrollLeft > 0, '390px 下代码块无法内部滚动');

    mailboxModal = await openMailbox(page, bridge.baseUrl, markdownRun.id, '390px 邮箱弹窗');
    const mobileMailboxBox = await mailboxModal.boundingBox();
    assert.ok(
      mobileMailboxBox &&
        mobileMailboxBox.width <= 390 &&
        mobileMailboxBox.x >= -1 &&
        mobileMailboxBox.x + mobileMailboxBox.width <= 391,
      `390px 邮箱弹窗越界：${JSON.stringify(mobileMailboxBox)}`
    );
    const mobileSeedCard = mailboxModal.getByTestId(`mailbox-message-${seededMessage.id}`);
    await waitForVisibleText(mobileSeedCard, '390px 邮箱未读消息');
    await mobileSeedCard.scrollIntoViewIfNeeded();
    await assertNoHorizontalOverflow(page, '390px 打开邮箱弹窗', 390);
    const mobileMailboxScreenshot = path.join(artifactsDir, 'w22-golden-mobile-mailbox-390.png');
    await page.screenshot({ path: mobileMailboxScreenshot, fullPage: false });
    screenshotPaths.push(mobileMailboxScreenshot);

    await mobileSeedCard.getByTestId(`mailbox-reply-${seededMessage.id}`).click();
    await mailboxModal.waitFor({ state: 'hidden', timeout: 5000 });
    await assertReplyContext(
      page,
      seededMessage.threadId,
      seededMessage.id,
      '390px 邮箱回复上下文'
    );
    assert.ok(await markdownRoot.isVisible(), '390px 邮箱回复后 Markdown 消息不再可见');
    await codeBlock.scrollIntoViewIfNeeded();
    const mobileCodeBox = await codeBlock.boundingBox();
    assert.ok(
      mobileCodeBox &&
        mobileCodeBox.x >= -1 &&
        mobileCodeBox.x + mobileCodeBox.width <= 391 &&
        mobileCodeBox.y >= -1 &&
        mobileCodeBox.y + mobileCodeBox.height <= 845,
      `390px Markdown 代码块未完整进入视口：${JSON.stringify(mobileCodeBox)}`
    );
    const mobileMarkdownScreenshot = path.join(artifactsDir, 'w22-golden-mobile-markdown-390.png');
    await page.screenshot({ path: mobileMarkdownScreenshot, fullPage: false });
    screenshotPaths.push(mobileMarkdownScreenshot);

    const replyContext = page.getByTestId('composer-reply-context');
    await replyContext.scrollIntoViewIfNeeded();
    await page.evaluate(async () => {
      await new Promise((resolve) => globalThis.requestAnimationFrame(() => resolve(undefined)));
    });
    const mobileContextBox = await replyContext.boundingBox();
    assert.ok(
      mobileContextBox &&
        mobileContextBox.x >= -1 &&
        mobileContextBox.x + mobileContextBox.width <= 391 &&
        mobileContextBox.y >= -1 &&
        mobileContextBox.y + mobileContextBox.height <= 845,
      `390px 回复上下文未完整进入视口：${JSON.stringify(mobileContextBox)}`
    );
    await assertNoHorizontalOverflow(page, '390px 回复上下文', 390);
    const mobileContextScreenshot = path.join(artifactsDir, 'w22-golden-mobile-context-390.png');
    await page.screenshot({ path: mobileContextScreenshot, fullPage: false });
    screenshotPaths.push(mobileContextScreenshot);

    const mobileReplyText = `AO_GOLDEN_MOBILE_REPLY_${runTag}`;
    const mobileSendButton = composer.getByTestId('composer-send');
    await composer.getByTestId('composer-input').fill(mobileReplyText);
    await page.waitForFunction(
      () => {
        const button = globalThis.document.querySelector('[data-testid="composer-send"]');
        return button?.disabled === false;
      },
      null,
      { timeout: 5000 }
    );
    await mobileSendButton.scrollIntoViewIfNeeded();
    const mobileSendBox = await mobileSendButton.boundingBox();
    assert.ok(
      mobileSendBox &&
        mobileSendBox.x >= -1 &&
        mobileSendBox.x + mobileSendBox.width <= 391 &&
        mobileSendBox.y >= -1 &&
        mobileSendBox.y + mobileSendBox.height <= 845,
      `390px Composer 发送按钮未进入可点击视口：${JSON.stringify(mobileSendBox)}`
    );
    await composer.getByTestId('composer-input').fill('');

    const mobileSend = await sendComposerMessage({
      page,
      bridgeBase: bridge.baseUrl,
      runId: markdownRun.id,
      text: mobileReplyText,
      label: '390px 邮箱回复发送',
      observedRequests
    });
    assert.equal(mobileSend.requestPayload.threadId, seededMessage.threadId);
    assert.equal(mobileSend.requestPayload.parentMessageId, seededMessage.id);
    assert.ok(
      mobileSend.response.status() >= 200 && mobileSend.response.status() < 300,
      `390px 邮箱回复响应非 2xx：${mobileSend.response.status()}`
    );
    const mobileReplyBridgeRow = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(markdownRun.id)}/queue`,
      (payload) =>
        (payload.queue || []).find(
          (row) =>
            row.text === mobileReplyText &&
            row.threadId === seededMessage.threadId &&
            row.parentMessageId === seededMessage.id
        ),
      '390px 回复消息在 bridge 落库',
      15_000
    );
    assert.equal(mobileReplyBridgeRow.parentMessageId, seededMessage.id);
    await assertNoReplyContext(page, '390px 回复发送后上下文未清除');
    await assertNoHorizontalOverflow(page, '390px 回复发送完成', 390);
    await markdownRoot.scrollIntoViewIfNeeded();
    const mobileFinalScreenshot = path.join(artifactsDir, 'w22-golden-mobile-390.png');
    await page.screenshot({ path: mobileFinalScreenshot, fullPage: false });
    screenshotPaths.push(mobileFinalScreenshot);

    globalThis.console.log('4/4 页面异常与回归边界');
    assert.deepEqual(pageErrors, [], `页面存在未捕获错误：${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `控制台存在错误：${consoleErrors.join(' | ')}`);
    assert.deepEqual(httpErrors, [], `页面存在失败请求：${httpErrors.join(' | ')}`);

    globalThis.console.log('真实 bridge 黄金流程 E2E 通过：');
    globalThis.console.log('  - 邮箱回复卡片关闭弹窗并预填 threadId/parentMessageId 到 Composer');
    globalThis.console.log('  - 回复 POST /messages 请求、真实队列、transcript 与 UI 三者一致');
    globalThis.console.log('  - 清除上下文后再次发送的请求体不含 threadId/parentMessageId');
    globalThis.console.log(
      '  - 真实协调者 Markdown 安全渲染，安全链接与代码块正确、危险链接与脚本未执行'
    );
    globalThis.console.log(
      '  - 两个 workspaceId 分组、当前 bridge Run、版本、Workbench 与轮询未读徽标可见'
    );
    globalThis.console.log('  - 390px 邮箱回复上下文可操作，代码块内部滚动且页面无横向溢出');
    for (const screenshot of screenshotPaths) {
      globalThis.console.log(`截图：${screenshot}`);
    }
  } catch (error) {
    if (page && !page.isClosed()) {
      failureScreenshot = path.join(artifactsDir, 'real-bridge-golden-failure.png');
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
    `真实 bridge 黄金流程 E2E 失败：${error instanceof Error ? error.stack : String(error)}`
  );
  process.exitCode = 1;
}
