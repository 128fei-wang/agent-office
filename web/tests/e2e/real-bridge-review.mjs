import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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
  runChecked,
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

const EXPECTED_PR_URL = 'https://github.com/example/agent-office/pull/7';
const EXPECTED_FILE = 'review-e2e.txt';
const EXPECTED_FILE_CONTENT = '真实审阅闭环：提交 / Push / 创建 PR\n';
const EXPECTED_409_CONSOLE_MESSAGE =
  /Failed to load resource: the server responded with a status of 409/;

function shellQuote(value) {
  return `'${String(value).replace(/'/g, "'\"'\"'")}'`;
}

function writePrivateFile(file, content) {
  fs.writeFileSync(file, content, { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

function installFakeTools(binDir, { ghModeFile, ghCallsFile }) {
  fs.mkdirSync(binDir, { recursive: true });

  const workerScript = `#!/usr/bin/env python3
import os
import sys
from pathlib import Path

if "--version" in sys.argv[1:]:
    print("review-e2e-worker 1.0.0")
    raise SystemExit(0)

prompt = os.environ.get("AGENT_OFFICE_PROMPT", "")
worktree = Path(os.environ.get("AGENT_OFFICE_WORKTREE") or os.getcwd())
if "AO_REVIEW_ACTION_TARGET" in prompt:
    (worktree / ${JSON.stringify(EXPECTED_FILE)}).write_text(
        ${JSON.stringify(EXPECTED_FILE_CONTENT)},
        encoding="utf-8",
    )
    print("AO_REVIEW_ACTION_TARGET file written", flush=True)
else:
    print("review-e2e worker no-op", flush=True)
`;
  writeExecutable(path.join(binDir, 'codex'), workerScript);
  writeExecutable(path.join(binDir, 'claude'), workerScript);

  const ghScript = `#!/bin/sh
MODE="fail"
if [ -f ${shellQuote(ghModeFile)} ]; then
  IFS= read -r MODE < ${shellQuote(ghModeFile)} || MODE="fail"
fi
{
  printf 'CALL\\n'
  for arg in "$@"; do
    printf 'ARG_BEGIN\\n%s\\nARG_END\\n' "$arg"
  done
} >> ${shellQuote(ghCallsFile)}
case "$MODE" in
  ok)
    printf '%s\\n' '${EXPECTED_PR_URL}'
    exit 0
    ;;
  *)
    printf '%s\\n' 'fake gh failure: simulated GitHub auth outage' >&2
    exit 1
    ;;
esac
`;
  writeExecutable(path.join(binDir, 'gh'), ghScript);
}

function findExecutableInPath(command, env) {
  for (const dir of String(env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, command);
    try {
      if (fs.statSync(candidate).isFile()) {
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      }
    } catch {
      // 继续查找 PATH 中的下一个目录。
    }
  }
  return '';
}

function readGhCalls(logPath) {
  if (!fs.existsSync(logPath)) return [];
  const raw = fs.readFileSync(logPath, 'utf8');
  if (!raw.trim()) return [];
  return raw
    .split(/(?:^|\n)CALL\n/)
    .filter(Boolean)
    .map((block) =>
      Array.from(block.matchAll(/ARG_BEGIN\n([\s\S]*?)\nARG_END/g), (match) => match[1])
    );
}

function assertGhCallArgs(call, { title, body, branch, base, draft }, label) {
  assert.equal(call[0], 'pr', `${label} gh 首个参数不是 pr`);
  assert.equal(call[1], 'create', `${label} gh 第二个参数不是 create`);
  const valueAfter = (flag) => {
    const index = call.indexOf(flag);
    assert.ok(index >= 0 && index + 1 < call.length, `${label} gh 参数缺少 ${flag}`);
    return call[index + 1];
  };
  assert.equal(valueAfter('--title'), title, `${label} gh --title 参数不一致`);
  assert.equal(valueAfter('--body'), body, `${label} gh --body 参数不一致`);
  assert.equal(valueAfter('--head'), branch, `${label} gh --head 参数不一致`);
  assert.equal(valueAfter('--base'), base, `${label} gh --base 参数不一致`);
  assert.equal(call.includes('--draft'), draft, `${label} gh --draft 参数不一致`);
}

async function assertBridgeOk(result, label, expectedStatus = null) {
  assert.ok(result.status >= 200 && result.status < 300, bridgeFailure(label, result));
  if (expectedStatus !== null) {
    assert.equal(result.status, expectedStatus, bridgeFailure(label, result));
  }
  return result.payload;
}

async function waitForText(locator, pattern, label, timeout = 15_000) {
  const matching = locator.filter({ hasText: pattern }).first();
  await waitForVisibleText(matching, label, timeout);
  return matching;
}

function assertResponseStatus(response, label, expected = null) {
  assert.ok(
    response.status() >= 200 && response.status() < 300,
    `${label} 失败：HTTP ${response.status()}`
  );
  if (typeof expected === 'number') {
    assert.equal(response.status(), expected, `${label} 期望 HTTP ${expected}`);
  }
  return response;
}

function pathMatches(pathname, matcher) {
  if (typeof matcher === 'string') return pathname === matcher;
  if (matcher instanceof RegExp) {
    matcher.lastIndex = 0;
    return matcher.test(pathname);
  }
  return matcher(pathname);
}

function observeBridgeTraffic(page, bridgeBase, observedRequests, observedResponses) {
  page.on('request', (request) => {
    let parsed;
    try {
      parsed = new URL(request.url());
    } catch {
      return;
    }
    if (parsed.origin !== bridgeBase) return;
    observedRequests.push({
      method: request.method(),
      pathname: parsed.pathname
    });
  });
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

function countRequests(observedRequests, method, pathMatcher) {
  return observedRequests.filter(
    (entry) => entry.method === method && pathMatches(entry.pathname, pathMatcher)
  ).length;
}

function countResponses(observedResponses, method, pathMatcher, expectedStatus = null) {
  return observedResponses.filter(
    (entry) =>
      entry.method === method &&
      pathMatches(entry.pathname, pathMatcher) &&
      (expectedStatus === null || entry.status === expectedStatus)
  ).length;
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

async function openRun(page, serverUrl, runId) {
  await page.goto(`${serverUrl}?run=${encodeURIComponent(runId)}`, {
    waitUntil: 'domcontentloaded',
    timeout: 30_000
  });
  await waitForVisibleText(page.getByTestId('workspace-shell'), '工作区壳层');
  await waitForSelectedRun(page, runId);
}

async function waitForAnimationFrames(page) {
  await page.evaluate(async () => {
    await new Promise((resolve) => globalThis.requestAnimationFrame(() => resolve(undefined)));
    await new Promise((resolve) => globalThis.requestAnimationFrame(() => resolve(undefined)));
  });
}

async function pageWidthMetrics(page) {
  await waitForAnimationFrames(page);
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

async function assertWithinViewportWidth(locator, label, width) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  assert.ok(box, `${label}缺少可测量边界框`);
  assert.ok(box.x >= -1, `${label}左侧越界：${JSON.stringify(box)}`);
  assert.ok(box.x + box.width <= width + 1, `${label}右侧越界：${JSON.stringify(box)}`);
}

async function assertModalFitsViewport(page, modal, label, width) {
  await assertNoHorizontalOverflow(page, `${label}页面`, width);
  await waitForAnimationFrames(page);
  const metrics = await modal.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      left: rect.left,
      right: rect.right,
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth
    };
  });
  assert.ok(
    metrics.left >= -1 && metrics.right <= width + 1,
    `${label}超出视口：${JSON.stringify(metrics)}`
  );
  assert.ok(
    metrics.scrollWidth <= metrics.clientWidth + 1,
    `${label}内部横向溢出：${JSON.stringify(metrics)}`
  );
}

async function openDesktopChanges(page) {
  const inspector = page.getByTestId('inspector');
  await waitForVisibleText(inspector, '桌面 Inspector');
  await inspector.getByRole('tab', { name: 'Changes', exact: true }).click();
  const changes = inspector.getByTestId('changes-pane');
  await waitForVisibleText(changes, 'Changes 面板');
  return { inspector, changes };
}

async function waitForMobileLayout(page) {
  await page.setViewportSize({ width: 390, height: 844 });
  await waitForAnimationFrames(page);
  await page.waitForFunction(
    () => {
      const doc = globalThis.document;
      const sidebar = doc.querySelector('[data-testid="workspace-sidebar"]');
      const slot = doc.querySelector('[data-testid="inspector-slot"]');
      if (!sidebar || !slot) return false;
      const sidebarStyle = globalThis.getComputedStyle(sidebar);
      const sidebarRect = sidebar.getBoundingClientRect();
      return (
        (sidebarStyle.visibility === 'hidden' || sidebarRect.right <= 0) &&
        !slot.classList.contains('is-mobile-open')
      );
    },
    null,
    { timeout: 5000 }
  );
}

async function openMobileInspector(page) {
  await waitForMobileLayout(page);
  await assertNoHorizontalOverflow(page, '390px 打开 Inspector 前', 390);
  const toggle = page.getByTestId('workspace-header').getByRole('button', { name: '打开审查面板' });
  await waitForVisibleText(toggle, '390px 打开审查面板按钮');
  await toggle.click();
  await page.waitForFunction(
    () =>
      globalThis.document
        .querySelector('[data-testid="inspector-slot"]')
        ?.classList.contains('is-mobile-open') === true,
    null,
    { timeout: 5000 }
  );
  const slot = page.getByTestId('inspector-slot');
  await slot.waitFor({ state: 'visible', timeout: 5000 });
  return slot;
}

async function openMobileChanges(page) {
  const slot = await openMobileInspector(page);
  const tab = slot.getByRole('tab', { name: 'Changes', exact: true });
  await waitForVisibleText(tab, '390px Changes 标签');
  await tab.click();
  const changes = slot.getByTestId('changes-pane');
  await waitForVisibleText(changes, '390px Changes 面板');
  return { slot, changes };
}

async function closeMobileInspector(page, slot) {
  await slot.getByRole('button', { name: '关闭审查面板' }).last().click();
  await slot.waitFor({ state: 'hidden', timeout: 5000 });
  await page.waitForFunction(
    () =>
      globalThis.document
        .querySelector('[data-testid="inspector-slot"]')
        ?.classList.contains('is-mobile-open') === false,
    null,
    { timeout: 5000 }
  );
}

async function switchToDesktop(page) {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await waitForAnimationFrames(page);
  await waitForVisibleText(page.getByTestId('inspector'), '1440px Inspector');
}

function runGit(args) {
  return spawnSync('git', args, { encoding: 'utf8' });
}

async function main() {
  const chrome = findChromium();
  if (!chrome) {
    globalThis.console.log(
      'SKIP 真实 bridge 审阅闭环 E2E：未找到可执行的 Chromium/chrome-headless-shell。请设置 CHROME_BIN 或安装浏览器。'
    );
    return;
  }

  runBuild();

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-real-bridge-review-'));
  const stateDir = path.join(tempRoot, 'state');
  const binDir = path.join(tempRoot, 'bin');
  const repoDir = path.join(tempRoot, 'repo');
  const bareRemoteDir = path.join(tempRoot, 'remote.git');
  const providersFile = path.join(tempRoot, 'providers.empty.json');
  const ghModeFile = path.join(tempRoot, 'gh-mode');
  const ghCallsFile = path.join(tempRoot, 'gh-calls.log');
  const artifactsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-real-bridge-review-shots-'));

  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(stateDir, 0o700);
  writePrivateFile(providersFile, '{}\n');
  writePrivateFile(ghModeFile, 'fail\n');
  writePrivateFile(ghCallsFile, '');
  assert.equal(fs.statSync(providersFile).mode & 0o777, 0o600, '空 providers 文件权限不是 0600');

  const sessionToken = randomBytes(32).toString('hex');
  writePrivateFile(path.join(stateDir, 'browser-session.token'), `${sessionToken}\n`);
  installFakeTools(binDir, { ghModeFile, ghCallsFile });
  makeGitRepo(repoDir);
  runChecked('git', ['init', '--bare', '-q', bareRemoteDir]);
  runChecked('git', ['-C', repoDir, 'remote', 'add', 'origin', bareRemoteDir]);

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

  assert.equal(
    findExecutableInPath('gh', bridgeEnv),
    path.join(binDir, 'gh'),
    'bridge PATH 未优先命中临时 fake gh'
  );

  let bridge = null;
  let server = null;
  let browser = null;
  let page = null;
  let failureScreenshot = '';
  const screenshotPaths = [];

  globalThis.console.log(`审阅闭环 E2E 截图目录：${artifactsDir}`);

  try {
    globalThis.console.log(`启动临时真实 bridge：${bridgeUrl}`);
    bridge = await startBridge({ port: bridgePort, env: bridgeEnv });
    globalThis.console.log(`启动 serve.py：${serverUrl}`);
    server = await startServe({ port: servePort, env: serveEnv });

    const workspacePayload = await assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, '/code/workspaces', {
        method: 'POST',
        body: { path: repoDir, name: 'W41 审阅闭环真实仓库' }
      }),
      '创建临时代码工作区',
      201
    );
    const workspaceId = workspacePayload.workspace?.id;
    assert.ok(workspaceId, '真实 bridge 未返回 workspaceId');

    const runTag = `${Date.now().toString(36)}-${randomBytes(2).toString('hex')}`;
    const codexBin = path.join(binDir, 'codex');
    const workerCmd = `${shellQuote(codexBin)} exec --sandbox workspace-write "$AGENT_OFFICE_PROMPT"`;
    const objective = `AO_REVIEW_ACTION_TARGET 真实审阅闭环 ${runTag}`;

    globalThis.console.log('1/6 创建真实等待审核 Run 并校验真实 diff');
    const orchestrationRunPayload = await assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, '/orchestration/runs', {
        method: 'POST',
        body: {
          objective,
          workspaceId,
          agentCmd: workerCmd,
          agentName: 'w41-review-worker',
          permissionMode: 'auto-edits',
          concurrency: 1
        }
      }),
      '创建审阅闭环运行',
      201
    );
    const orchestrationRunId = orchestrationRunPayload.run?.id;
    assert.ok(orchestrationRunId, '创建运行未返回 run.id');

    const taskPayload = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/runs/${encodeURIComponent(orchestrationRunId)}/tasks`,
        {
          method: 'POST',
          body: {
            title: '生成待审核代码改动',
            spec: 'AO_REVIEW_ACTION_TARGET 在 worktree 写入 review-e2e.txt 后正常退出。'
          }
        }
      ),
      '创建审阅任务',
      201
    );
    const taskId = taskPayload.task?.id;
    assert.ok(taskId, '创建任务未返回 task.id');

    const dispatchPayload = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/tasks/${encodeURIComponent(taskId)}/dispatch`,
        { method: 'POST', body: {} }
      ),
      '派发审阅 Worker',
      201
    );
    const codeRunId = dispatchPayload.dispatch?.codeRunId || dispatchPayload.codeRun?.id || '';
    assert.ok(codeRunId, '派发 Worker 未返回 codeRunId');

    const waitingCodeRun = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/code/runs/${encodeURIComponent(codeRunId)}`,
      (payload) => (payload.run?.status === 'waiting_approval' ? payload.run : null),
      'fake worker 产生 waiting_approval code run',
      40_000
    );
    const branch = waitingCodeRun.branch;
    assert.ok(branch, '待审核 code run 缺少 branch');
    assert.equal(waitingCodeRun.exitCode, 0, 'fake worker 未正常退出');
    assert.equal(waitingCodeRun.committedAt || '', '', '提交前 committedAt 应仍为空');
    assert.equal(waitingCodeRun.mergeCommit || '', '', '提交前 mergeCommit 应仍为空');
    assert.equal(waitingCodeRun.pushedAt || '', '', '提交前 pushedAt 应仍为空');
    assert.equal(waitingCodeRun.prUrl || '', '', '提交前 prUrl 应仍为空');

    await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/code/runs/${encodeURIComponent(codeRunId)}/diff?scope=turn`,
      (payload) =>
        String(payload.diff || '').includes(EXPECTED_FILE_CONTENT.trim()) ? payload : null,
      'fake worker 文件改动进入 turn diff',
      30_000
    );

    browser = await launchBrowser(chrome);
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      locale: 'zh-CN'
    });
    page = await context.newPage();

    const pageErrors = [];
    const consoleErrors = [];
    const observedRequests = [];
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
    observeBridgeTraffic(page, bridge.baseUrl, observedRequests, observedResponses);

    await openRun(page, serverUrl, orchestrationRunId);
    let { changes } = await openDesktopChanges(page);
    let status = changes.getByTestId('code-run-status');
    await waitForText(status, /待审核提交/, '待审核 code-run-status');
    assert.match((await status.textContent()) || '', /等待审批/);
    assert.match((await status.textContent()) || '', /待审核提交/);

    const commitButton = changes.getByTestId('code-run-commit');
    await waitForVisibleText(commitButton, 'code-run-commit 按钮');
    assert.equal(await commitButton.isEnabled(), true, '待审核提交按钮不可用');
    assert.equal(
      await changes.getByTestId('code-run-open-pr').count(),
      0,
      '未提交时出现创建 PR 按钮'
    );
    assert.equal(await changes.getByTestId('code-run-pr-link').count(), 0, '未提交时出现 PR 链接');
    assert.equal(
      await changes.getByTestId('code-run-push').count(),
      0,
      '未提交时出现 code-run-push'
    );

    globalThis.console.log('2/6 390px 打开 Changes 与提交弹窗，验证取消不发请求');
    const mobileView = await openMobileChanges(page);
    const mobileSlot = mobileView.slot;
    const mobileChanges = mobileView.changes;
    await assertNoHorizontalOverflow(page, '390px 待审核 Changes', 390);
    const mobileCommitButton = mobileChanges.getByTestId('code-run-commit');
    await waitForVisibleText(mobileCommitButton, '390px code-run-commit');
    await assertWithinViewportWidth(mobileCommitButton, '390px code-run-commit', 390);
    await assertWithinViewportWidth(
      mobileChanges.getByTestId('code-run-actions'),
      '390px code-run-actions',
      390
    );
    await mobileCommitButton.click();
    const mobileCommitModal = page.getByTestId('code-run-commit-modal');
    await waitForVisibleText(mobileCommitModal, '390px 提交确认弹窗');
    await assertModalFitsViewport(page, mobileCommitModal, '390px 提交确认弹窗', 390);
    const mobileCommitShot = path.join(artifactsDir, 'review-commit-modal-390.png');
    await page.screenshot({ path: mobileCommitShot, fullPage: true });
    screenshotPaths.push(mobileCommitShot);

    await mobileCommitModal.getByTestId('code-run-commit-cancel').click();
    await mobileCommitModal.waitFor({ state: 'hidden', timeout: 5000 });
    await waitForAnimationFrames(page);
    assert.equal(
      countRequests(observedRequests, 'POST', `/code/runs/${codeRunId}/commit`),
      0,
      '取消提交确认后仍发出 POST /commit 请求'
    );
    const afterCommitCancel = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/code/runs/${encodeURIComponent(codeRunId)}`
      ),
      '读取取消提交后的 code run',
      200
    );
    assert.equal(afterCommitCancel.run?.committedAt || '', '', '取消提交后 committedAt 已写入');
    await closeMobileInspector(page, mobileSlot);
    await switchToDesktop(page);
    ({ changes } = await openDesktopChanges(page));
    assert.equal(
      countRequests(observedRequests, 'POST', `/code/runs/${codeRunId}/commit`),
      0,
      '取消后切回桌面仍发出了 POST /commit'
    );

    globalThis.console.log('3/6 UI 确认提交，校验 mergeCommit、持久化与刷新后状态');
    await changes.getByTestId('code-run-commit').click();
    const commitModal = page.getByTestId('code-run-commit-modal');
    await waitForVisibleText(commitModal, '桌面提交确认弹窗');
    const commitResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      `/code/runs/${codeRunId}/commit`,
      30_000
    );
    const commitResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      `/code/runs/${codeRunId}/commit`,
      '确认提交',
      async () => {
        await commitModal.getByTestId('code-run-commit-confirm').click();
        return commitResponsePromise;
      },
      async () => {
        const confirm = commitModal.getByTestId('code-run-commit-confirm');
        await waitForVisibleText(confirm.getByText('提交中…', { exact: true }), '提交处理中态');
        assert.equal(await confirm.isDisabled(), true, '提交处理中按钮未禁用');
        assert.equal(await confirm.getAttribute('aria-busy'), 'true');
        assert.equal(
          await commitModal.getByTestId('code-run-commit-cancel').isDisabled(),
          true,
          '提交处理中取消按钮未禁用'
        );
      }
    );
    assertResponseStatus(commitResponse, 'UI 确认提交', 200);
    const commitPayload = await commitResponse.json();
    const mergeCommit = commitPayload.mergeCommit || commitPayload.run?.mergeCommit || '';
    assert.match(mergeCommit, /^[0-9a-f]{40}$/, 'commit 响应缺少完整 mergeCommit');
    assert.ok(commitPayload.run?.committedAt, 'commit 响应缺少 committedAt');
    assert.match(String(commitPayload.run?.status || ''), /^(done|completed)$/);

    const commitResult = commitModal.getByTestId('code-run-commit-result');
    await waitForVisibleText(commitResult, '提交成功回执');
    assert.match((await commitResult.textContent()) || '', /提交成功/);
    assert.match((await commitResult.textContent()) || '', new RegExp(mergeCommit.slice(0, 7)));
    const commitDoneButton = commitModal.getByTestId('code-run-commit-confirm');
    assert.equal(await commitDoneButton.isDisabled(), true, '提交成功后确认按钮未禁用');
    assert.match((await commitDoneButton.textContent()) || '', /已提交/);
    await commitModal.getByTestId('code-run-commit-cancel').click();
    await commitModal.waitFor({ state: 'hidden', timeout: 5000 });

    const committedRun = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/code/runs/${encodeURIComponent(codeRunId)}`,
      (payload) =>
        payload.run?.committedAt &&
        payload.run?.mergeCommit === mergeCommit &&
        /^(done|completed)$/.test(String(payload.run?.status || ''))
          ? payload.run
          : null,
      'bridge 持久化提交状态',
      15_000
    );
    assert.equal(committedRun.pushedAt || '', '', '提交后尚未 Push 但 pushedAt 非空');
    await waitForVisibleText(changes.getByTestId('code-run-push'), 'code-run-push 按钮');
    await waitForVisibleText(changes.getByTestId('open-push'), '兼容的 open-push 按钮');
    assert.equal(await changes.getByTestId('code-run-commit').count(), 0, '提交后仍显示提交按钮');
    assert.equal(
      await changes.getByTestId('code-run-open-pr').count(),
      0,
      'Push 前出现创建 PR 按钮'
    );
    assert.equal(await changes.getByTestId('code-run-pr-link').count(), 0, 'Push 前出现 PR 链接');

    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 });
    await waitForVisibleText(page.getByTestId('workspace-shell'), '刷新后的工作区壳层');
    await waitForSelectedRun(page, orchestrationRunId);
    ({ changes } = await openDesktopChanges(page));
    status = changes.getByTestId('code-run-status');
    await waitForText(status, /已提交，待推送/, '刷新后的 code-run-status');
    assert.match((await status.textContent()) || '', /已完成/);
    assert.match((await status.textContent()) || '', /已提交，待推送/);
    assert.equal(await changes.getByTestId('code-run-commit').count(), 0, '刷新后提交按钮重现');
    await waitForVisibleText(changes.getByTestId('code-run-push'), '刷新后的 code-run-push');

    globalThis.console.log('4/6 通过 PushConfirm 推送并核对临时裸远端');
    const refName = `refs/heads/${branch}`;
    assert.notEqual(
      runGit(['--git-dir', bareRemoteDir, 'show-ref', '--verify', refName]).status,
      0,
      'Push 前裸远端已存在目标分支'
    );
    await changes.getByTestId('code-run-push').click();
    const pushModal = page.getByTestId('push-confirm');
    await waitForVisibleText(pushModal, 'PushConfirm 弹窗');
    assert.match((await pushModal.textContent()) || '', /origin/);
    assert.match(
      (await pushModal.textContent()) || '',
      new RegExp(branch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    );

    const pushResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      `/code/runs/${codeRunId}/push`,
      30_000
    );
    const pushResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      `/code/runs/${codeRunId}/push`,
      '确认 Push',
      async () => {
        await pushModal.getByTestId('confirm-push').click();
        return pushResponsePromise;
      },
      async () => {
        const confirm = pushModal.getByTestId('confirm-push');
        await waitForVisibleText(confirm.getByText('推送中…', { exact: true }), 'Push 处理中态');
        assert.equal(await confirm.isDisabled(), true, 'Push 处理中按钮未禁用');
        assert.equal(await confirm.getAttribute('aria-busy'), 'true');
        assert.equal(
          await pushModal.getByRole('button', { name: '取消', exact: true }).isDisabled(),
          true,
          'Push 处理中取消按钮未禁用'
        );
      }
    );
    assertResponseStatus(pushResponse, 'UI 确认 Push', 200);
    const pushPayload = await pushResponse.json();
    assert.equal(pushPayload.ok, true);
    assert.equal(pushPayload.run?.pushedRemote, 'origin');
    assert.equal(pushPayload.run?.pushedBranch, branch);
    assert.ok(pushPayload.run?.pushedAt, 'Push 响应缺少 pushedAt');
    assert.ok(pushPayload.run?.pushConfirmedAt, 'Push 响应缺少 pushConfirmedAt');
    await waitForVisibleText(pushModal.getByTestId('push-success'), 'Push 成功回执');

    const pushedRun = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/code/runs/${encodeURIComponent(codeRunId)}`,
      (payload) =>
        payload.run?.pushedAt &&
        payload.run?.pushedRemote === 'origin' &&
        payload.run?.pushedBranch === branch
          ? payload.run
          : null,
      'bridge 持久化 pushedAt',
      15_000
    );
    assert.equal(pushedRun.mergeCommit, mergeCommit);
    assert.equal(pushedRun.prUrl || '', '', 'Push 后、PR 前 prUrl 应为空');
    const remoteCommit = runChecked('git', [
      '--git-dir',
      bareRemoteDir,
      'rev-parse',
      refName
    ]).trim();
    assert.equal(remoteCommit, mergeCommit, '裸远端分支未指向 mergeCommit');
    const remoteSubject = runChecked('git', [
      '--git-dir',
      bareRemoteDir,
      'log',
      '-1',
      '--pretty=%s',
      refName
    ]).trim();
    assert.match(remoteSubject, /agent-office merge/);
    const remoteFile = runChecked('git', [
      '--git-dir',
      bareRemoteDir,
      'show',
      `${refName}:${EXPECTED_FILE}`
    ]);
    assert.equal(remoteFile, EXPECTED_FILE_CONTENT);

    await pushModal.getByRole('button', { name: '关闭推送确认' }).click();
    await pushModal.waitFor({ state: 'hidden', timeout: 5000 });
    await waitForVisibleText(changes.getByTestId('code-run-open-pr'), 'code-run-open-pr 按钮');
    assert.equal(await changes.getByTestId('code-run-push').count(), 0, 'Push 后仍显示 Push 按钮');
    await waitForText(status, /已推送，可创建 PR/, 'Push 后 code-run-status');
    assert.match((await status.textContent()) || '', /已推送，可创建 PR/);

    globalThis.console.log('5/6 390px 创建 PR：取消、空标题、真实 409、失败保留输入与成功重试');
    const prTitle = `审阅闭环 ${runTag}：提交/Push/创建 PR <img src=x onerror="window.__reviewXss=1"> & "引号" '单引号'`;
    const prBody = [
      `真实浏览器闭环验证 ${runTag}`,
      '- 中文与特殊字符 <script>window.__reviewXss=1</script>',
      '- shell 元字符：$HOME $(uname) `id` & "quoted" \'single\'',
      '- 不应发生任何注入或命令执行'
    ].join('\n');
    const prBase = 'main';
    const prDraft = true;

    const prMobileView = await openMobileChanges(page);
    const prMobileSlot = prMobileView.slot;
    const prMobileChanges = prMobileView.changes;
    await assertNoHorizontalOverflow(page, '390px Push 后 Changes', 390);
    const mobileOpenPr = prMobileChanges.getByTestId('code-run-open-pr');
    await waitForVisibleText(mobileOpenPr, '390px code-run-open-pr');
    await assertWithinViewportWidth(mobileOpenPr, '390px code-run-open-pr', 390);
    await assertWithinViewportWidth(
      prMobileChanges.getByTestId('code-run-actions'),
      '390px PR 前 code-run-actions',
      390
    );

    await mobileOpenPr.click();
    let prModal = page.getByTestId('create-pr-modal');
    await waitForVisibleText(prModal, '390px 创建 PR 弹窗');
    await assertModalFitsViewport(page, prModal, '390px 创建 PR 弹窗', 390);
    await prModal.getByTestId('pr-cancel').click();
    await prModal.waitFor({ state: 'hidden', timeout: 5000 });
    await waitForAnimationFrames(page);
    assert.equal(
      countRequests(observedRequests, 'POST', `/code/runs/${codeRunId}/pr`),
      0,
      '取消创建 PR 后仍发出 POST /pr'
    );
    assert.equal(readGhCalls(ghCallsFile).length, 0, '取消创建 PR 后调用了 gh');

    await mobileOpenPr.click();
    prModal = page.getByTestId('create-pr-modal');
    await waitForVisibleText(prModal, '390px 校验标题的创建 PR 弹窗');
    const titleInput = prModal.getByTestId('pr-title-input');
    const bodyInput = prModal.getByTestId('pr-body-input');
    const baseInput = prModal.getByTestId('pr-base-input');
    const draftCheckbox = prModal.getByTestId('pr-draft-checkbox');
    const prSubmit = prModal.getByTestId('pr-submit');

    await titleInput.fill('');
    await prSubmit.click();
    const validationError = prModal.getByTestId('pr-error');
    await waitForVisibleText(validationError, '空标题校验错误');
    assert.match((await validationError.textContent()) || '', /PR 标题不能为空/);
    assert.equal(await titleInput.getAttribute('aria-invalid'), 'true');
    assert.equal(
      countRequests(observedRequests, 'POST', `/code/runs/${codeRunId}/pr`),
      0,
      '空标题校验后仍发出 POST /pr'
    );
    assert.equal(readGhCalls(ghCallsFile).length, 0, '空标题校验后调用了 gh');

    await titleInput.fill(prTitle);
    await bodyInput.fill(prBody);
    await baseInput.fill(prBase);
    await draftCheckbox.check();
    await titleInput.evaluate((input) => {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
    await waitForAnimationFrames(page);
    const longTitleMetrics = await titleInput.evaluate((input) => ({
      clientWidth: input.clientWidth,
      scrollWidth: input.scrollWidth,
      scrollLeft: input.scrollLeft
    }));
    assert.ok(
      longTitleMetrics.scrollWidth > longTitleMetrics.clientWidth,
      `390px 长标题未形成输入框内部滚动：${JSON.stringify(longTitleMetrics)}`
    );
    assert.ok(
      longTitleMetrics.scrollLeft > 0,
      `390px 长标题输入框未滚动到光标位置：${JSON.stringify(longTitleMetrics)}`
    );
    await assertModalFitsViewport(page, prModal, '390px 填写长标题后的创建 PR 弹窗', 390);
    assert.equal(await prModal.locator('img[src="x"]').count(), 0, 'PR 标题中的标记被注入 DOM');

    assert.equal(readGhCalls(ghCallsFile).length, 0, 'PR 提交前已调用 gh');
    const prFailureResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      `/code/runs/${codeRunId}/pr`,
      30_000
    );
    const prFailureResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      `/code/runs/${codeRunId}/pr`,
      '创建 PR 失败路径',
      async () => {
        await prSubmit.click();
        return prFailureResponsePromise;
      },
      async () => {
        const busyButton = prModal.getByRole('button', { name: '创建中…', exact: true });
        await waitForVisibleText(busyButton, '创建 PR 处理中态');
        assert.equal(await busyButton.isDisabled(), true, '创建 PR 处理中按钮未禁用');
        assert.equal(await busyButton.getAttribute('aria-busy'), 'true');
        assert.equal(await prModal.getAttribute('aria-busy'), 'true');
        assert.equal(
          await prModal.getByTestId('pr-cancel').isDisabled(),
          true,
          '创建 PR 处理中取消按钮未禁用'
        );
        await prModal.locator('form').evaluate((form) => {
          form.dispatchEvent(new globalThis.Event('submit', { bubbles: true, cancelable: true }));
        });
      }
    );
    assert.equal(prFailureResponse.status(), 409, 'fake gh 失败时 POST /pr 未返回 409');
    const prError = prModal.getByTestId('pr-error');
    await waitForVisibleText(prError, 'PR 创建失败提示');
    const prErrorText = (await prError.textContent()) || '';
    assert.match(prErrorText, /创建 PR 失败/);
    assert.match(prErrorText, /pr_failed/);
    assert.equal(await prModal.getByTestId('pr-success').count(), 0);
    assert.equal(await titleInput.inputValue(), prTitle, 'PR 失败后标题未保留');
    assert.equal(await bodyInput.inputValue(), prBody, 'PR 失败后正文未保留');
    assert.equal(await baseInput.inputValue(), prBase, 'PR 失败后 base 未保留');
    assert.equal(await draftCheckbox.isChecked(), prDraft, 'PR 失败后 draft 未保留');
    assert.equal(await prSubmit.isDisabled(), false, 'PR 失败后重试按钮不可用');
    assert.match((await prSubmit.textContent()) || '', /创建 PR/);
    assert.equal(
      countRequests(observedRequests, 'POST', `/code/runs/${codeRunId}/pr`),
      1,
      'PR 失败路径请求次数不是 1（可能发生重复提交）'
    );
    const afterPrFailure = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/code/runs/${encodeURIComponent(codeRunId)}`
      ),
      '读取 PR 失败后的 code run',
      200
    );
    assert.equal(afterPrFailure.run?.prUrl || '', '', 'PR 失败后后端 prUrl 不为空');
    let ghCalls = readGhCalls(ghCallsFile);
    assert.equal(ghCalls.length, 1, 'PR 失败后 gh 调用次数不是 1');
    assertGhCallArgs(
      ghCalls[0],
      { title: prTitle, body: prBody, branch, base: prBase, draft: prDraft },
      'PR 失败调用'
    );
    const prErrorShot = path.join(artifactsDir, 'review-pr-error-390.png');
    await page.screenshot({ path: prErrorShot, fullPage: true });
    screenshotPaths.push(prErrorShot);

    writePrivateFile(ghModeFile, 'ok\n');
    const prSuccessResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      `/code/runs/${codeRunId}/pr`,
      30_000
    );
    const prSuccessResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      `/code/runs/${codeRunId}/pr`,
      '创建 PR 成功重试',
      async () => {
        await prSubmit.click();
        return prSuccessResponsePromise;
      },
      async () => {
        const busyButton = prModal.getByRole('button', { name: '创建中…', exact: true });
        await waitForVisibleText(busyButton, '重试创建 PR 处理中态');
        assert.equal(await busyButton.isDisabled(), true, '重试创建 PR 处理中按钮未禁用');
        assert.equal(await busyButton.getAttribute('aria-busy'), 'true');
        await prModal.locator('form').evaluate((form) => {
          form.dispatchEvent(new globalThis.Event('submit', { bubbles: true, cancelable: true }));
        });
      }
    );
    assertResponseStatus(prSuccessResponse, 'UI 重试创建 PR', 200);
    const prSuccessPayload = await prSuccessResponse.json();
    assert.equal(prSuccessPayload.ok, true);
    assert.equal(prSuccessPayload.url, EXPECTED_PR_URL);
    assert.equal(prSuccessPayload.run?.prUrl, EXPECTED_PR_URL);

    const prSuccess = prModal.getByTestId('pr-success');
    await waitForVisibleText(prSuccess, 'PR 创建成功回执');
    assert.match((await prSuccess.textContent()) || '', /PR 已创建/);
    const prResultLink = prModal.getByTestId('pr-result-link');
    await waitForVisibleText(prResultLink, 'PR 成功链接');
    assert.equal(await prResultLink.getAttribute('href'), EXPECTED_PR_URL);
    assert.equal(await prResultLink.getAttribute('target'), '_blank');
    assert.match((await prResultLink.getAttribute('rel')) || '', /noopener/);
    assert.match((await prResultLink.getAttribute('rel')) || '', /noreferrer/);
    assert.equal((await prResultLink.textContent()) || '', EXPECTED_PR_URL);
    assert.equal(await prSubmit.isDisabled(), true, 'PR 成功后提交按钮未禁用');
    assert.match((await prSubmit.textContent()) || '', /已创建/);
    assert.equal(await prModal.getByTestId('pr-cancel').isDisabled(), false);
    assert.match((await prModal.getByTestId('pr-cancel').textContent()) || '', /关闭/);
    assert.equal(await page.evaluate(() => globalThis.__reviewXss), undefined);
    await assertModalFitsViewport(page, prModal, '390px PR 成功弹窗', 390);
    const mobilePrSuccessShot = path.join(artifactsDir, 'review-pr-success-390.png');
    await page.screenshot({ path: mobilePrSuccessShot, fullPage: true });
    screenshotPaths.push(mobilePrSuccessShot);

    await prModal.getByTestId('pr-cancel').click();
    await prModal.waitFor({ state: 'hidden', timeout: 5000 });
    const mobilePrLink = prMobileChanges.getByTestId('code-run-pr-link');
    await waitForVisibleText(mobilePrLink, '390px 持久 PR 链接');
    assert.equal(await mobilePrLink.getAttribute('href'), EXPECTED_PR_URL);
    assert.equal(await mobilePrLink.getAttribute('target'), '_blank');
    assert.match((await mobilePrLink.getAttribute('rel')) || '', /noopener/);
    assert.equal(await prMobileChanges.getByTestId('code-run-open-pr').count(), 0);
    await assertNoHorizontalOverflow(page, '390px PR 成功后 Changes', 390);
    await assertWithinViewportWidth(mobilePrLink, '390px code-run-pr-link', 390);
    await closeMobileInspector(page, prMobileSlot);
    await switchToDesktop(page);
    ({ changes } = await openDesktopChanges(page));
    const desktopPrLink = changes.getByTestId('code-run-pr-link');
    await waitForVisibleText(desktopPrLink, '1440px PR 链接');
    assert.equal(await desktopPrLink.getAttribute('href'), EXPECTED_PR_URL);
    await waitForText(changes.getByTestId('code-run-status'), /PR 已创建/, '1440px PR 成功状态');
    assert.match((await changes.getByTestId('code-run-status').textContent()) || '', /PR 已创建/);
    assert.equal(await changes.getByTestId('code-run-open-pr').count(), 0);
    assert.equal(await changes.getByTestId('code-run-push').count(), 0);
    assert.equal(await changes.getByTestId('code-run-commit').count(), 0);
    const desktopShot = path.join(artifactsDir, 'review-success-1440.png');
    await page.screenshot({ path: desktopShot, fullPage: true });
    screenshotPaths.push(desktopShot);

    globalThis.console.log('6/6 刷新后校验 PR 持久化、请求计数与 gh 参数');
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 });
    await waitForVisibleText(page.getByTestId('workspace-shell'), '最终刷新后的工作区壳层');
    await waitForSelectedRun(page, orchestrationRunId);
    ({ changes } = await openDesktopChanges(page));
    const reloadedPrLink = changes.getByTestId('code-run-pr-link');
    await waitForVisibleText(reloadedPrLink, '刷新后的 PR 链接');
    assert.equal(await reloadedPrLink.getAttribute('href'), EXPECTED_PR_URL);
    assert.equal(await changes.getByTestId('code-run-open-pr').count(), 0);
    assert.equal(await changes.getByTestId('code-run-push').count(), 0);
    assert.equal(await changes.getByTestId('code-run-commit').count(), 0);
    await waitForText(changes.getByTestId('code-run-status'), /PR 已创建/, '刷新后的 PR 成功状态');
    assert.match((await changes.getByTestId('code-run-status').textContent()) || '', /PR 已创建/);

    const finalRun = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/code/runs/${encodeURIComponent(codeRunId)}`
      ),
      '读取 PR 成功后的最终 code run',
      200
    );
    assert.equal(finalRun.run?.prUrl, EXPECTED_PR_URL);
    assert.equal(finalRun.run?.mergeCommit, mergeCommit);
    assert.ok(finalRun.run?.committedAt, '最终 run 缺少 committedAt');
    assert.ok(finalRun.run?.pushedAt, '最终 run 缺少 pushedAt');
    assert.equal(finalRun.run?.pushedRemote, 'origin');
    assert.equal(finalRun.run?.pushedBranch, branch);

    ghCalls = readGhCalls(ghCallsFile);
    assert.equal(
      ghCalls.length,
      2,
      `gh 调用次数应为失败 1 次 + 成功 1 次，实际 ${ghCalls.length} 次`
    );
    for (const [index, call] of ghCalls.entries()) {
      assertGhCallArgs(
        call,
        { title: prTitle, body: prBody, branch, base: prBase, draft: prDraft },
        index === 0 ? 'PR 失败调用' : 'PR 成功调用'
      );
    }

    assert.equal(
      countRequests(observedRequests, 'POST', `/code/runs/${codeRunId}/commit`),
      1,
      '提交 POST /commit 请求次数不是 1'
    );
    assert.equal(
      countResponses(observedResponses, 'POST', `/code/runs/${codeRunId}/commit`, 200),
      1,
      '提交成功响应次数不是 1'
    );
    assert.equal(
      countRequests(observedRequests, 'POST', `/code/runs/${codeRunId}/push`),
      1,
      'Push POST /push 请求次数不是 1'
    );
    assert.equal(
      countResponses(observedResponses, 'POST', `/code/runs/${codeRunId}/push`, 200),
      1,
      'Push 成功响应次数不是 1'
    );
    assert.equal(
      countRequests(observedRequests, 'POST', `/code/runs/${codeRunId}/pr`),
      2,
      'PR POST /pr 请求次数应为失败 + 成功共 2 次'
    );
    assert.equal(
      countResponses(observedResponses, 'POST', `/code/runs/${codeRunId}/pr`, 409),
      1,
      'PR 失败 409 响应次数不是 1'
    );
    assert.equal(
      countResponses(observedResponses, 'POST', `/code/runs/${codeRunId}/pr`, 200),
      1,
      'PR 成功 200 响应次数不是 1'
    );

    const expected409ConsoleErrors = consoleErrors.filter((text) =>
      EXPECTED_409_CONSOLE_MESSAGE.test(text)
    );
    const unexpectedConsoleErrors = consoleErrors.filter(
      (text) => !EXPECTED_409_CONSOLE_MESSAGE.test(text)
    );
    assert.equal(
      expected409ConsoleErrors.length,
      1,
      `应仅出现 1 条预期 PR 409 网络错误，实际：${JSON.stringify(consoleErrors)}`
    );
    assert.deepEqual(
      unexpectedConsoleErrors,
      [],
      `存在未解释的控制台错误：${unexpectedConsoleErrors.join(' | ')}`
    );
    assert.deepEqual(pageErrors, [], `页面存在未捕获错误：${pageErrors.join(' | ')}`);

    globalThis.console.log('审阅闭环真实 E2E 通过：提交 / Push / 创建 PR / 错误重试 / 390px');
    globalThis.console.log(
      `  - Run=${orchestrationRunId}，codeRun=${codeRunId}，branch=${branch}，mergeCommit=${mergeCommit}`
    );
    globalThis.console.log(
      '  - 提交：取消不发请求；确认 POST /commit 200；刷新后仍显示已提交，push 按钮可见'
    );
    globalThis.console.log(
      '  - Push：POST /push 200；临时裸远端收到目标分支并指向 mergeCommit，文件内容一致'
    );
    globalThis.console.log(
      '  - PR：取消/空标题不发请求；fake gh 失败 409 后保留输入并显示中文错误；恢复后重试 200，链接持久化'
    );
    globalThis.console.log(
      `  - gh 调用：${ghCalls.length} 次（失败 1 次 + 成功 1 次），参数含 --title/--body/--head/--base/--draft`
    );
    globalThis.console.log(
      '  - 390px：Changes、提交弹窗、创建 PR 弹窗、错误/成功态与 PR 链接均无页面横向溢出，长标题内部滚动'
    );
    globalThis.console.log(
      '  - 页面无未捕获异常；仅 1 条预期 POST /pr 409 网络控制台错误已精确白名单，无其他控制台错误'
    );
    for (const screenshot of screenshotPaths) {
      globalThis.console.log(`截图：${screenshot}`);
    }
  } catch (error) {
    if (page && !page.isClosed()) {
      failureScreenshot = path.join(artifactsDir, 'review-e2e-failure.png');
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
    const ghCalls = readGhCalls(ghCallsFile);
    if (ghCalls.length) {
      globalThis.console.error(`fake gh 调用记录：${JSON.stringify(ghCalls)}`);
    } else {
      globalThis.console.error('fake gh 调用记录：无');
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
    `真实 bridge 审阅闭环 E2E 失败：${error instanceof Error ? error.stack : String(error)}`
  );
  process.exitCode = 1;
}
